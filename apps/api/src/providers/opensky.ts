// OpenSky Network REST API (https://openskynetwork.github.io/opensky-api/).
// Historical flight batches now require OAuth2 client credentials (a free
// OpenSky account), so this adapter is keyless only in the sense that there is
// no paid API key. The REST API exposes flights by airport and time window,
// not by flight number, so searches need a departure or arrival airport.

import { localToUtc } from '@gfloge/shared'

const TOKEN_URL = 'https://auth.opensky-network.org/auth/realms/opensky-network/protocol/openid-connect/token'
const API = 'https://opensky-network.org/api'
const CACHE_TTL_MS = 6 * 60 * 60 * 1000
const MAX_CACHE_ENTRIES = 120

export type OpenSkyCredentials = { clientId: string; clientSecret: string }

export type OpenSkyFlight = {
  icao24: string
  callsign: string
  departureAirport: string | null
  arrivalAirport: string | null
  firstSeen: string
  lastSeen: string
}

export type OpenSkyResult =
  | { state: 'searched'; flights: OpenSkyFlight[]; message: string }
  | { state: 'unavailable' | 'no_results' | 'rate_limited' | 'error'; flights: []; message: string }

type TokenCacheEntry = { token: string; expires: number }
const tokenCache = new Map<string, TokenCacheEntry>()
const resultCache = new Map<string, { expires: number; flights: OpenSkyFlight[] }>()

function cacheKey(input: { departureIcao?: string | null; arrivalIcao?: string | null; date: string; tz: string }): string {
  return `${input.departureIcao ?? ''}-${input.arrivalIcao ?? ''}-${input.date}-${input.tz}`
}

function dateWindow(date: string, tz: string): { begin: number; end: number } | null {
  const start = new Date(`${date}T00:00:00.000Z`)
  if (!Number.isFinite(start.getTime())) return null
  const next = new Date(start)
  next.setUTCDate(next.getUTCDate() + 1)
  const nextDate = next.toISOString().slice(0, 10)
  // localToUtc keeps wall-clock conversion consistent with the rest of the server.
  const begin = localToUtc(`${date}T00:00`, tz).getTime()
  const end = localToUtc(`${nextDate}T00:00`, tz).getTime()
  return { begin: Math.floor(begin / 1000), end: Math.floor(end / 1000) }
}

export async function getOpenSkyToken(
  credentials: OpenSkyCredentials,
  fetcher: typeof fetch = fetch
): Promise<{ ok: true; token: string } | { ok: false; message: string }> {
  if (!credentials.clientId || !credentials.clientSecret) {
    return { ok: false, message: 'OpenSky needs GF_OPENSKY_CLIENT_ID and GF_OPENSKY_CLIENT_SECRET.' }
  }
  const cached = tokenCache.get(credentials.clientId)
  if (cached && cached.expires > Date.now()) return { ok: true, token: cached.token }
  try {
    const response = await fetcher(TOKEN_URL, {
      method: 'POST',
      signal: AbortSignal.timeout(8_000),
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'client_credentials',
        client_id: credentials.clientId,
        client_secret: credentials.clientSecret,
      }),
    })
    if (response.status === 401 || response.status === 403) {
      return { ok: false, message: 'OpenSky rejected the configured client credentials.' }
    }
    if (response.status === 429) return { ok: false, message: 'OpenSky authentication is rate limited. Try again later.' }
    if (!response.ok) return { ok: false, message: `OpenSky authentication returned HTTP ${response.status}.` }
    const body = await response.json() as { access_token?: string; expires_in?: number }
    if (!body.access_token) return { ok: false, message: 'OpenSky returned no access token.' }
    tokenCache.set(credentials.clientId, {
      token: body.access_token,
      expires: Date.now() + Math.max(60_000, (body.expires_in ?? 1800) * 1000 - 30_000),
    })
    return { ok: true, token: body.access_token }
  } catch (cause) {
    const timeout = cause instanceof Error && (cause.name === 'TimeoutError' || cause.name === 'AbortError')
    return { ok: false, message: timeout ? 'OpenSky authentication did not respond within 8 seconds.' : 'OpenSky authentication could not be reached.' }
  }
}

export async function searchOpenSkyFlights(
  input: { departureIcao?: string | null; arrivalIcao?: string | null; date: string; tz: string },
  credentials: OpenSkyCredentials,
  fetcher: typeof fetch = fetch
): Promise<OpenSkyResult> {
  if (!input.departureIcao && !input.arrivalIcao) {
    return { state: 'unavailable', flights: [], message: 'OpenSky historical search needs a departure or arrival airport.' }
  }
  const window = dateWindow(input.date, input.tz)
  if (!window) return { state: 'unavailable', flights: [], message: 'OpenSky needs a valid date.' }

  const key = cacheKey(input)
  const cached = resultCache.get(key)
  if (cached && cached.expires > Date.now()) return { state: 'searched', flights: cached.flights, message: `OpenSky returned ${cached.flights.length} flight${cached.flights.length === 1 ? '' : 's'}.` }

  const auth = await getOpenSkyToken(credentials, fetcher)
  if (!auth.ok) return { state: 'error', flights: [], message: auth.message }

  const useDeparture = Boolean(input.departureIcao)
  const airport = (useDeparture ? input.departureIcao : input.arrivalIcao)!.toUpperCase()
  const endpoint = `${API}/flights/${useDeparture ? 'departure' : 'arrival'}?airport=${encodeURIComponent(airport)}&begin=${window.begin}&end=${window.end}`

  async function request(token: string): Promise<Response> {
    return fetcher(endpoint, {
      signal: AbortSignal.timeout(10_000),
      headers: { accept: 'application/json', authorization: `Bearer ${token}` },
    })
  }

  let response: Response
  try {
    response = await request(auth.token)
    if (response.status === 401) {
      tokenCache.delete(credentials.clientId)
      const retry = await getOpenSkyToken(credentials, fetcher)
      if (!retry.ok) return { state: 'error', flights: [], message: retry.message }
      response = await request(retry.token)
    }
  } catch (cause) {
    const timeout = cause instanceof Error && (cause.name === 'TimeoutError' || cause.name === 'AbortError')
    return { state: 'error', flights: [], message: timeout ? 'OpenSky did not respond within 10 seconds.' : 'OpenSky could not be reached.' }
  }

  if (response.status === 404) {
    resultCache.set(key, { expires: Date.now() + CACHE_TTL_MS, flights: [] })
    return { state: 'no_results', flights: [], message: 'OpenSky has no recorded flights for this airport and day.' }
  }
  if (response.status === 429) return { state: 'rate_limited', flights: [], message: 'OpenSky rate limit reached. Try again later.' }
  if (response.status === 401 || response.status === 403) return { state: 'error', flights: [], message: 'OpenSky rejected the access token or this account cannot read historical flights.' }
  if (!response.ok) return { state: 'error', flights: [], message: `OpenSky returned HTTP ${response.status}.` }

  let rows: Array<Record<string, unknown>>
  try {
    rows = await response.json() as Array<Record<string, unknown>>
  } catch {
    return { state: 'error', flights: [], message: 'OpenSky returned an unexpected response.' }
  }

  const flights = rows.flatMap((row) => {
    const callsign = typeof row.callsign === 'string' ? row.callsign.trim() : ''
    const firstSeen = Number(row.firstSeen)
    const lastSeen = Number(row.lastSeen)
    if (!callsign || !Number.isFinite(firstSeen) || !Number.isFinite(lastSeen)) return []
    return [{
      icao24: typeof row.icao24 === 'string' ? row.icao24 : '',
      callsign,
      departureAirport: typeof row.estDepartureAirport === 'string' ? row.estDepartureAirport : null,
      arrivalAirport: typeof row.estArrivalAirport === 'string' ? row.estArrivalAirport : null,
      firstSeen: new Date(firstSeen * 1000).toISOString(),
      lastSeen: new Date(lastSeen * 1000).toISOString(),
    }]
  })

  if (resultCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = resultCache.keys().next().value
    if (oldest) resultCache.delete(oldest)
  }
  resultCache.set(key, { expires: Date.now() + CACHE_TTL_MS, flights })
  if (flights.length === 0) return { state: 'no_results', flights: [], message: 'OpenSky has no recorded flights for this airport and day.' }
  return { state: 'searched', flights, message: `OpenSky returned ${flights.length} flight${flights.length === 1 ? '' : 's'}.` }
}

export async function testOpenSkyConnection(credentials: OpenSkyCredentials | null, fetcher: typeof fetch = fetch): Promise<{ ok: boolean; status: string; message: string }> {
  if (!credentials?.clientId || !credentials?.clientSecret) {
    return { ok: false, status: 'unconfigured', message: 'Set GF_OPENSKY_CLIENT_ID and GF_OPENSKY_CLIENT_SECRET (a free OpenSky account).' }
  }
  const token = await getOpenSkyToken(credentials, fetcher)
  return token.ok
    ? { ok: true, status: 'ready', message: 'OpenSky OAuth2 client credentials are valid.' }
    : { ok: false, status: 'invalid_credentials', message: token.message }
}

/** Exposed for tests. */
export function clearOpenSkyCaches(): void {
  tokenCache.clear()
  resultCache.clear()
}
