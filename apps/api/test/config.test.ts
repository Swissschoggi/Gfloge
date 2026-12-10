// Pure configuration tests. These do not need a database or network.
import test from 'node:test'
import assert from 'node:assert/strict'
import { envFlag, loadConfig } from '@gfloge/shared/config'

const SECRET = 'a'.repeat(32)

function env(overrides: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  return { GF_SECRET: SECRET, ...overrides }
}

test('envFlag parses real booleans and rejects typos', () => {
  assert.equal(envFlag('1', false, 'X'), true)
  assert.equal(envFlag('true', false, 'X'), true)
  assert.equal(envFlag('YES', false, 'X'), true)
  assert.equal(envFlag('on', false, 'X'), true)
  assert.equal(envFlag('0', true, 'X'), false)
  assert.equal(envFlag('false', true, 'X'), false)
  assert.equal(envFlag('off', true, 'X'), false)
  assert.equal(envFlag('', true, 'X'), true)
  assert.equal(envFlag(undefined, true, 'X'), true)
  assert.throws(() => envFlag('maybe', false, 'X'), /X must be one of/)
})

test('GF_SEED_DEMO=0 really disables demo mode', () => {
  // Regression: z.coerce.boolean() treated "0" as true.
  assert.equal(loadConfig(env({ GF_SEED_DEMO: '0' })).seedDemo, false)
  assert.equal(loadConfig(env({ GF_SEED_DEMO: 'false' })).seedDemo, false)
  assert.equal(loadConfig(env({ GF_SEED_DEMO: '1' })).seedDemo, true)
  assert.equal(loadConfig(env()).seedDemo, false)
  assert.throws(() => loadConfig(env({ GF_SEED_DEMO: 'seed' })), /GF_SEED_DEMO must be one of/)
})

test('proxy and cookie flags default sensibly', () => {
  const plain = loadConfig(env())
  assert.equal(plain.trustProxy, false)
  assert.equal(plain.cookieSecure, false)

  const proxied = loadConfig(env({ GF_TRUST_PROXY: '1' }))
  assert.equal(proxied.trustProxy, true)
  assert.equal(proxied.cookieSecure, true, 'secure cookies follow trust-proxy by default')

  const proxiedHttp = loadConfig(env({ GF_TRUST_PROXY: '1', GF_COOKIE_SECURE: '0' }))
  assert.equal(proxiedHttp.cookieSecure, false, 'explicit GF_COOKIE_SECURE wins')
})

test('defaults and numeric validation', () => {
  const config = loadConfig(env())
  assert.equal(config.httpPort, 8080)
  assert.equal(config.host, '0.0.0.0')
  assert.equal(config.sessionDays, 7)
  assert.equal(config.logLevel, 'info')
  assert.throws(() => loadConfig(env({ GF_SECRET: 'short' })), /secret/)
  assert.throws(() => loadConfig(env({ GF_SESSION_DAYS: '0' })), /sessionDays/)
})

test('GF_LISTEN_PORT wins over GF_HTTP_PORT for the container port', () => {
  // Compose pins the listen port and publishes GF_HTTP_PORT separately.
  assert.equal(loadConfig(env({ GF_HTTP_PORT: '8090' })).httpPort, 8090)
  assert.equal(loadConfig(env({ GF_HTTP_PORT: '8090', GF_LISTEN_PORT: '8080' })).httpPort, 8080)
})

test('database URL composition and precedence', () => {
  const fromParts = loadConfig(env({ GF_DB_HOST: 'db', GF_DB_USER: 'u', GF_DB_PASSWORD: 'p@ss', GF_DB_PORT: '6543', GF_DB_NAME: 'flights' }))
  assert.equal(fromParts.databaseUrl, 'postgres://u:p%40ss@db:6543/flights')

  const localPassword = loadConfig(env({ GF_DB_PASSWORD: 'demo-pass' }))
  assert.equal(localPassword.databaseUrl, 'postgres://gfloge:demo-pass@localhost:5432/gfloge', 'a bare local run should use GF_DB_PASSWORD')

  const noPassword = loadConfig(env({ GF_DB_USER: 'someone' }))
  assert.equal(noPassword.databaseUrl, 'postgres://someone@localhost:5432/gfloge')

  const none = loadConfig(env())
  assert.equal(none.databaseUrl, 'postgres://localhost:5432/gfloge')

  const explicit = loadConfig(env({ DATABASE_URL: 'postgres://direct/db', GF_DB_HOST: 'db' }))
  assert.equal(explicit.databaseUrl, 'postgres://direct/db', 'DATABASE_URL takes precedence')
})

test('provider lists and env credentials are parsed', () => {
  const config = loadConfig(env({
    GF_PROVIDERS_SCHEDULE: ' airlabs, TravelRisk ,,',
    GF_PROVIDERS_LIVE: 'adsb.lol',
    GF_AIRLABS_API_KEY: 'airlabs-key',
    GF_AERODATABOX_RAPIDAPI_KEY: 'aero-key',
  }))
  assert.deepEqual(config.providers.schedule, ['airlabs', 'travelrisk'])
  assert.deepEqual(config.providers.live, ['adsb.lol'])
  assert.equal(config.providers.route.length, 0)
  assert.equal(config.envCredentials.airlabs?.apiKey, 'airlabs-key')
  assert.equal(config.envCredentials.aerodatabox?.rapidApiKey, 'aero-key')
  assert.equal(loadConfig(env()).envCredentials.airlabs, undefined)
})
