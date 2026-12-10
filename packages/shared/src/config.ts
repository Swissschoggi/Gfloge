import { z } from 'zod'

// Environment configuration. All GF_* variables are mapped explicitly into
// schema keys (a bare passthrough would read the wrong names); structured
// extra values (providers, env credentials) are attached afterwards. Health
// endpoint reports configured-ness, never values.

/**
 * Parse a 0/1-style flag. `z.coerce.boolean()` is unusable here because every
 * non-empty string (including "0" and "false") becomes true.
 */
export function envFlag(value: string | undefined, fallback: boolean, name: string): boolean {
  if (value === undefined || value.trim() === '') return fallback
  const normalised = value.trim().toLowerCase()
  if (['1', 'true', 'yes', 'on'].includes(normalised)) return true
  if (['0', 'false', 'no', 'off'].includes(normalised)) return false
  throw new Error(`Configuration problem: ${name} must be one of 1/0, true/false, yes/no or on/off (got "${value}").`)
}

const configSchema = z.object({
  databaseUrl: z.string(),
  secret: z.string().min(32),
  httpPort: z.coerce.number().int().positive().default(8080),
  host: z.string().default('0.0.0.0'),
  webDist: z.string().optional(), // serve built SPA when present
  seedDemo: z.boolean().default(false),
  logLevel: z.string().default('info'),
  cookieSecure: z.boolean(),
  sessionDays: z.coerce.number().int().positive().default(7),
})

export type AppConfig = z.infer<typeof configSchema> & {
  trustProxy: boolean
  providers: {
    airframe: string[]
    route: string[]
    live: string[]
    weather: string[]
    schedule: string[]
    status: string[]
  }
  /** Raw credential values from env (bootstrap source; never logged). */
  envCredentials: Record<string, Record<string, string>>
}

function parseList(v: string | undefined): string[] {
  return (v ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
}

/**
 * Resolve the connection string. DATABASE_URL wins. Otherwise assemble one from
 * the GF_DB_* parts whenever any of them is supplied, so a bare local run that
 * exports `.env` uses GF_DB_PASSWORD instead of silently connecting without a
 * password. With no parts at all, keep the historical local default.
 */
export function databaseUrlFromEnv(env = process.env): string {
  if (env.DATABASE_URL) return env.DATABASE_URL
  const host = env.GF_DB_HOST
  const hasParts = Boolean(host || env.GF_DB_USER || env.GF_DB_PASSWORD || env.GF_DB_NAME || env.GF_DB_PORT)
  if (!hasParts) return 'postgres://localhost:5432/gfloge'
  const user = env.GF_DB_USER ?? 'gfloge'
  const password = env.GF_DB_PASSWORD ? `:${encodeURIComponent(env.GF_DB_PASSWORD)}` : ''
  return `postgres://${user}${password}@${host ?? 'localhost'}:${env.GF_DB_PORT ?? '5432'}/${env.GF_DB_NAME ?? 'gfloge'}`
}

export function loadConfig(env = process.env): AppConfig {
  const databaseUrl = databaseUrlFromEnv(env)

  // GF_* names are mapped to config keys explicitly; boolean strings are
  // parsed by envFlag so "0"/"false" really mean off.
  const trustProxy = envFlag(env.GF_TRUST_PROXY, false, 'GF_TRUST_PROXY')
  const cookieSecure =
    env.GF_COOKIE_SECURE === undefined || env.GF_COOKIE_SECURE.trim() === ''
      ? trustProxy
      : envFlag(env.GF_COOKIE_SECURE, trustProxy, 'GF_COOKIE_SECURE')
  const input = {
    databaseUrl,
    secret: env.GF_SECRET ?? '',
    // GF_LISTEN_PORT is the container listen port (compose pins it to 8080);
    // GF_HTTP_PORT is the published host port and the bare-run fallback.
    httpPort: env.GF_LISTEN_PORT ?? env.GF_HTTP_PORT,
    host: env.GF_HTTP_HOST,
    seedDemo: envFlag(env.GF_SEED_DEMO, false, 'GF_SEED_DEMO'),
    logLevel: env.GF_LOG_LEVEL,
    cookieSecure,
    sessionDays: env.GF_SESSION_DAYS,
    webDist: env.GF_WEB_DIST,
  }
  const schema = configSchema.safeParse(input)
  if (!schema.success) {
    const missing = schema.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')
    throw new Error(`Configuration problem: ${missing}. Set GF_SECRET (32+ random chars) and the GF_DB_* database coordinates.`)
  }
  const envCredentials: Record<string, Record<string, string>> = {}
  const put = (id: string, key: string, val: string | undefined): void => {
    if (val) envCredentials[id] = { ...(envCredentials[id] ?? {}), [key]: val }
  }
  put('opensky', 'clientId', env.GF_OPENSKY_CLIENT_ID)
  put('opensky', 'clientSecret', env.GF_OPENSKY_CLIENT_SECRET)
  put('airlabs', 'apiKey', env.GF_AIRLABS_API_KEY)
  put('aerodatabox', 'rapidApiKey', env.GF_AERODATABOX_RAPIDAPI_KEY)
  return {
    ...schema.data,
    trustProxy,
    cookieSecure,
    providers: {
      airframe: parseList(env.GF_PROVIDERS_AIRFRAME),
      route: parseList(env.GF_PROVIDERS_ROUTE),
      live: parseList(env.GF_PROVIDERS_LIVE),
      weather: parseList(env.GF_PROVIDERS_WEATHER),
      schedule: parseList(env.GF_PROVIDERS_SCHEDULE),
      status: parseList(env.GF_PROVIDERS_STATUS),
    },
    envCredentials,
  }
}

export const healthConfigSource = 'schema-mapped-env'
