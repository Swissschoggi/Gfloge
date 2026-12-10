import test from 'node:test'
import assert from 'node:assert/strict'
import { clearOpenSkyCaches, getOpenSkyToken, searchOpenSkyFlights, testOpenSkyConnection } from '../src/providers/opensky.js'

const credentials = { clientId: 'client', clientSecret: 'secret' }

function tokenResponse(): Response {
  return new Response(JSON.stringify({ access_token: 'token-1', expires_in: 1800 }), { status: 200, headers: { 'content-type': 'application/json' } })
}

test('opensky: obtains a token and maps airport flights', async () => {
  clearOpenSkyCaches()
  const calls: Array<{ url: string; auth: string | null }> = []
  const fetcher = (async (url: string | URL | Request, init?: RequestInit) => {
    const text = String(url)
    calls.push({ url: text, auth: new Headers(init?.headers).get('authorization') })
    if (text.startsWith('https://auth.opensky-network.org/')) return tokenResponse()
    return new Response(JSON.stringify([
      { icao24: 'abc123', callsign: 'DLH123 ', firstSeen: 1764547200, lastSeen: 1764550800, estDepartureAirport: 'EDDF', estArrivalAirport: 'EDDM' },
      { icao24: 'def456', callsign: 'DLH456 ', firstSeen: 1764540000, lastSeen: 1764543600, estDepartureAirport: 'EDDF', estArrivalAirport: 'EDDB' },
    ]), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch

  const result = await searchOpenSkyFlights({ departureIcao: 'EDDF', date: '2026-12-01', tz: 'Europe/Berlin' }, credentials, fetcher)
  assert.equal(result.state, 'searched')
  assert.equal(result.flights.length, 2)
  assert.equal(result.flights[0]?.callsign, 'DLH123')
  assert.equal(result.flights[0]?.departureAirport, 'EDDF')
  assert.ok(calls.some((call) => call.url.includes('/flights/departure?airport=EDDF&begin=')))
  assert.ok(calls.some((call) => call.auth === 'Bearer token-1'))
})

test('opensky: caches repeated airport/day queries', async () => {
  clearOpenSkyCaches()
  let flightCalls = 0
  const fetcher = (async (url: string | URL | Request) => {
    if (String(url).startsWith('https://auth.opensky-network.org/')) return tokenResponse()
    flightCalls++
    return new Response(JSON.stringify([{ icao24: 'a', callsign: 'TEST1', firstSeen: 1764547200, lastSeen: 1764550800 }]), { status: 200 })
  }) as typeof fetch
  await searchOpenSkyFlights({ arrivalIcao: 'EDDM', date: '2026-12-01', tz: 'Europe/Berlin' }, credentials, fetcher)
  await searchOpenSkyFlights({ arrivalIcao: 'EDDM', date: '2026-12-01', tz: 'Europe/Berlin' }, credentials, fetcher)
  assert.equal(flightCalls, 1)
})

test('opensky: reports 404, 429 and bad credentials honestly', async () => {
  clearOpenSkyCaches()
  const notFound = await searchOpenSkyFlights({ departureIcao: 'EDDF', date: '2026-12-01', tz: 'UTC' }, credentials, (async (url: string | URL | Request) => {
    if (String(url).startsWith('https://auth.opensky-network.org/')) return tokenResponse()
    return new Response('', { status: 404 })
  }) as typeof fetch)
  assert.equal(notFound.state, 'no_results')

  clearOpenSkyCaches()
  const limited = await searchOpenSkyFlights({ departureIcao: 'EDDF', date: '2026-12-01', tz: 'UTC' }, credentials, (async (url: string | URL | Request) => {
    if (String(url).startsWith('https://auth.opensky-network.org/')) return tokenResponse()
    return new Response('', { status: 429 })
  }) as typeof fetch)
  assert.equal(limited.state, 'rate_limited')

  clearOpenSkyCaches()
  const denied = await getOpenSkyToken(credentials, (async () => new Response('', { status: 401 })) as typeof fetch)
  assert.equal(denied.ok, false)
})

test('opensky: connection test distinguishes missing and valid credentials', async () => {
  clearOpenSkyCaches()
  const missing = await testOpenSkyConnection(null)
  assert.equal(missing.status, 'unconfigured')

  const ready = await testOpenSkyConnection(credentials, (async () => tokenResponse()) as typeof fetch)
  assert.equal(ready.ok, true)
})
