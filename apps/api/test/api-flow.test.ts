// Integration flow tests. Skipped unless DATABASE_URL points at a database
// with migrations + demo seed applied (see scripts in DEPLOYMENT.md).
import test from 'node:test'
import assert from 'node:assert/strict'
import { buildServer } from '../src/app.js'
import { signFlightCandidate } from '../src/flight-search/candidate-token.js'
import { searchAirports } from '../src/reference/search.js'

const hasDb = !!process.env.DATABASE_URL

test('formats: /api/health responds even without a session', { skip: !hasDb }, async (t) => {
  const app = await buildServer()
  t.after(async () => app.close())
  const res = await app.inject({ method: 'GET', url: '/api/health' })
  assert.equal(res.statusCode, 200)
  const body = res.json() as { ok: boolean; db: { ok: boolean } }
  assert.equal(body.ok, true)
})

test('regression: authed GET /me completes (no request-level preHandler hang)', { skip: !hasDb }, async (t) => {
  const app = await buildServer()
  t.after(async () => app.close())
  const login = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    payload: { email: 'marta@gfloge.demo', password: 'flighty-demo-1' },
  })
  assert.equal(login.statusCode, 200, 'demo login should work with seeded data')
  const cookie = login.cookies.map((c) => `${c.name}=${c.value}`).join('; ')
  const meStart = Date.now()
  const me = (await Promise.race([
    app.inject({ method: 'GET', url: '/api/v1/me', headers: { cookie } }),
    new Promise((_, reject) => setTimeout(() => reject(new Error('/me hung')), 4000)),
  ])) as { statusCode: number; json(): { me: { email: string } } }
  assert.equal(me.statusCode, 200, `me must not hang, took ${Date.now() - meStart}ms`)
  assert.ok((me.json() as { me: { email: string } }).me.email.includes('marta@'))
})

test('regression: board lists own flights and hides other users', { skip: !hasDb }, async (t) => {
  const app = await buildServer()
  t.after(async () => app.close())
  const asMarta = await loginAs(app, 'marta@gfloge.demo', 'flighty-demo-1')
  const admin = await loginAs(app, 'admin@gfloge.demo', 'demo-admin-1')
  const board = await app.inject({ method: 'GET', url: '/api/v1/board', headers: { cookie: asMarta } })
  assert.equal(board.statusCode, 200)
  const payload = board.json() as { active: unknown[]; upcoming: unknown[]; landed: unknown[] }
  assert.ok(payload.active.length >= 1, 'demo data seeds active flights')
  const logbook = await app.inject({ method: 'GET', url: '/api/v1/logbook', headers: { cookie: asMarta } })
  assert.equal(logbook.statusCode, 200)
  const adminLog = await app.inject({ method: 'GET', url: '/api/v1/logbook', headers: { cookie: admin } })
  assert.equal((adminLog.json() as { flown: unknown[] }).flown.length, 0, 'admin must not see Marta rows via API')
})

test('regression: unauthenticated protected route answers 401, public answers 200', { skip: !hasDb }, async (t) => {
  const app = await buildServer()
  t.after(async () => app.close())
  const me = await app.inject({ method: 'GET', url: '/api/v1/me' })
  assert.equal(me.statusCode, 401)
  const health = await app.inject({ method: 'GET', url: '/api/health' })
  assert.equal(health.statusCode, 200)
})

test('setup endpoint is closed once an instance has users', { skip: !hasDb }, async (t) => {
  const app = await buildServer()
  t.after(async () => app.close())
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/setup',
    payload: { email: 'attacker@gfloge.demo', password: 'not-allowed-here', displayName: 'Nope' },
  })
  assert.equal(res.statusCode, 409)
})

test('manual flight creation is private to its owner', { skip: !hasDb }, async (t) => {
  const app = await buildServer()
  t.after(async () => app.close())
  const cookie = await loginAs(app, 'marta@gfloge.demo', 'flighty-demo-1')
  const created = await app.inject({
    method: 'POST',
    url: '/api/v1/manual-flights',
    headers: { cookie },
    payload: {
      flightNumber: 'AB 123',
      departureIata: 'MUC',
      arrivalIata: 'VIE',
      departureLocal: '2025-06-01T10:20',
      arrivalLocal: '2025-06-01T11:25',
      aircraftIcaoType: 'A320',
    },
  })
  assert.equal(created.statusCode, 200, created.body)
  const manual = created.json() as { manualFlightId: string }
  const detail = await app.inject({ method: 'GET', url: `/api/v1/flights/manual:${manual.manualFlightId}`, headers: { cookie } })
  assert.equal(detail.statusCode, 200)
  // A different account must get a 404 (owner-only read).
  const admin = await loginAs(app, 'admin@gfloge.demo', 'demo-admin-1')
  const otherDetail = await app.inject({ method: 'GET', url: `/api/v1/flights/manual:${manual.manualFlightId}`, headers: { cookie: admin } })
  assert.equal(otherDetail.statusCode, 404)
})

test('push devices are listed per account and revocation is owner-only', { skip: !hasDb }, async (t) => {
  const app = await buildServer()
  t.after(async () => app.close())
  const marta = await loginAs(app, 'marta@gfloge.demo', 'flighty-demo-1')
  const admin = await loginAs(app, 'admin@gfloge.demo', 'demo-admin-1')
  const endpoint = `https://push.example.test/${Date.now()}`

  const created = await app.inject({
    method: 'POST',
    url: '/api/v1/push/subscriptions',
    headers: { cookie: marta },
    payload: { endpoint, keys: { p256dh: 'test-p256dh', auth: 'test-auth' }, userAgent: 'TestBrowser/1.0' },
  })
  assert.equal(created.statusCode, 200, created.body)

  const list = await app.inject({ method: 'GET', url: '/api/v1/push/subscriptions', headers: { cookie: marta } })
  assert.equal(list.statusCode, 200)
  const mine = (list.json() as { subscriptions: Array<{ id: string; endpoint: string; userAgent: string | null }> }).subscriptions
  const device = mine.find((row) => row.endpoint === endpoint)
  assert.ok(device, 'the subscribed device must be listed')
  assert.equal(device.userAgent, 'TestBrowser/1.0')

  const adminList = await app.inject({ method: 'GET', url: '/api/v1/push/subscriptions', headers: { cookie: admin } })
  assert.equal((adminList.json() as { subscriptions: Array<{ endpoint: string }> }).subscriptions.some((row) => row.endpoint === endpoint), false, 'other accounts must not see the device')

  const stolen = await app.inject({ method: 'DELETE', url: `/api/v1/push/subscriptions/${device.id}`, headers: { cookie: admin } })
  assert.equal(stolen.statusCode, 404, 'only the owner can revoke a device')

  const removed = await app.inject({ method: 'DELETE', url: `/api/v1/push/subscriptions/${device.id}`, headers: { cookie: marta } })
  assert.equal(removed.statusCode, 200)
  const after = await app.inject({ method: 'GET', url: '/api/v1/push/subscriptions', headers: { cookie: marta } })
  assert.equal((after.json() as { subscriptions: Array<{ endpoint: string }> }).subscriptions.some((row) => row.endpoint === endpoint), false)
})

test('account export contains only the requesting user and no secrets', { skip: !hasDb }, async (t) => {
  const app = await buildServer()
  t.after(async () => app.close())
  const marta = await loginAs(app, 'marta@gfloge.demo', 'flighty-demo-1')

  const res = await app.inject({ method: 'GET', url: '/api/v1/export/account.json', headers: { cookie: marta } })
  assert.equal(res.statusCode, 200)
  assert.match(res.headers['content-disposition'] as string, /attachment/)
  const body = res.json() as Record<string, unknown> & { account: { email: string }; flights: unknown[] }
  assert.equal(body.format, 'gfloge.account.v1')
  assert.ok(body.account.email.includes('marta@'))
  assert.ok(Array.isArray(body.flights))
  const serialized = JSON.stringify(body)
  assert.equal(serialized.includes('passwordHash'), false, 'export must not include password hashes')
  assert.equal(serialized.includes('tokenHash'), false, 'export must not include hashed share or calendar tokens')
  assert.equal(serialized.includes('admin@gfloge.demo'), false, 'export must not include other accounts')

  const anonymous = await app.inject({ method: 'GET', url: '/api/v1/export/account.json' })
  assert.equal(anonymous.statusCode, 401)
})

test('bulk logbook changes are owner-scoped and delete manual records', { skip: !hasDb }, async (t) => {
  const app = await buildServer()
  t.after(async () => app.close())
  const marta = await loginAs(app, 'marta@gfloge.demo', 'flighty-demo-1')
  const admin = await loginAs(app, 'admin@gfloge.demo', 'demo-admin-1')

  async function createLogged(code: string, dep: string, arr: string) {
    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/manual-flights',
      headers: { cookie: marta },
      payload: { flightNumber: code, departureIata: dep, arrivalIata: arr, departureLocal: '2025-07-01T10:00', arrivalLocal: '2025-07-01T11:30' },
    })
    assert.equal(created.statusCode, 200, created.body)
    const { manualFlightId } = created.json() as { manualFlightId: string }
    const relation = await app.inject({
      method: 'POST',
      url: '/api/v1/user-flights',
      headers: { cookie: marta },
      payload: { manualFlightId, follow: false, logging: { state: 'flown', cabin: 'none' } },
    })
    assert.equal(relation.statusCode, 200, relation.body)
    return { manualFlightId, userFlightId: (relation.json() as { userFlightId: string }).userFlightId }
  }

  const first = await createLogged('ZZ 901', 'MUC', 'VIE')
  const second = await createLogged('ZZ 902', 'VIE', 'MUC')

  const stolen = await app.inject({
    method: 'POST',
    url: '/api/v1/user-flights/bulk',
    headers: { cookie: admin },
    payload: { ids: [first.userFlightId], cabin: 'business' },
  })
  assert.equal(stolen.statusCode, 404, 'another account cannot bulk-edit these rows')

  const updated = await app.inject({
    method: 'POST',
    url: '/api/v1/user-flights/bulk',
    headers: { cookie: marta },
    payload: { ids: [first.userFlightId, second.userFlightId], cabin: 'business' },
  })
  assert.equal(updated.statusCode, 200, updated.body)
  assert.equal((updated.json() as { updated: number }).updated, 2)

  const logbook = await app.inject({ method: 'GET', url: '/api/v1/logbook', headers: { cookie: marta } })
  const manual = (logbook.json() as { manual: Array<{ id: string; cabin: string }> }).manual
  assert.equal(manual.find((row) => row.id === first.userFlightId)?.cabin, 'business')
  assert.equal(manual.find((row) => row.id === second.userFlightId)?.cabin, 'business')

  const deleted = await app.inject({
    method: 'POST',
    url: '/api/v1/user-flights/bulk',
    headers: { cookie: marta },
    payload: { ids: [first.userFlightId, second.userFlightId], delete: true },
  })
  assert.equal(deleted.statusCode, 200, deleted.body)
  assert.equal((deleted.json() as { deleted: number }).deleted, 2)

  const gone = await app.inject({ method: 'GET', url: `/api/v1/flights/manual:${first.manualFlightId}`, headers: { cookie: marta } })
  assert.equal(gone.statusCode, 404, 'deleting a relation removes its private manual record')
})

test('historical candidate resolve creates a complete manual record', { skip: !hasDb }, async (t) => {
  const app = await buildServer()
  t.after(async () => app.close())
  const cookie = await loginAs(app, 'marta@gfloge.demo', 'flighty-demo-1')
  const me = await app.inject({ method: 'GET', url: '/api/v1/me', headers: { cookie } })
  const userId = (me.json() as { me: { id: string } }).me.id
  const [departure] = await searchAirports(app.db, 'MUC', 5)
  const [arrival] = await searchAirports(app.db, 'VIE', 5)
  assert.ok(departure && arrival, 'demo reference data must include MUC and VIE')

  // Regression: the resolve path inserts every schema column, so a database
  // missing any manual_flights column used to fail with a 500.
  const token = signFlightCandidate(process.env.GF_SECRET ?? '', userId, {
    id: 'opensky:test-historical',
    flightId: null,
    kind: 'historical',
    evidence: 'historical_observation',
    flightCode: 'OS 201',
    airlineCode: 'AUA',
    departureCode: departure.iata ?? departure.icao,
    arrivalCode: arrival.iata ?? arrival.icao,
    airline: null,
    departure,
    arrival,
    departureTimeUtc: '2025-06-01T08:00:00.000Z',
    arrivalTimeUtc: '2025-06-01T09:00:00.000Z',
    aircraftRegistration: null,
    aircraftType: null,
    status: 'arrived',
    depTerminal: null,
    depGate: null,
    arrTerminal: null,
    arrGate: null,
    arrBaggage: null,
    source: { id: 'opensky', name: 'OpenSky Network', attribution: 'OpenSky Network · historical flight batch', license: null },
    additionalSources: [],
    missingFields: ['aircraftRegistration', 'aircraftType'],
  })
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/flights/resolve',
    headers: { cookie },
    payload: { token },
  })
  assert.equal(res.statusCode, 200, res.body)
  const { manualFlightId } = res.json() as { manualFlightId: string }
  const detail = await app.inject({ method: 'GET', url: `/api/v1/flights/manual:${manualFlightId}`, headers: { cookie } })
  assert.equal(detail.statusCode, 200, detail.body)
})

test('stats: aircraft rankings include type and registration', { skip: !hasDb }, async (t) => {
  const app = await buildServer()
  t.after(async () => app.close())
  const cookie = await loginAs(app, 'marta@gfloge.demo', 'flighty-demo-1')
  const res = await app.inject({ method: 'GET', url: '/api/v1/stats', headers: { cookie } })
  assert.equal(res.statusCode, 200)
  const stats = res.json() as { uniqueAircraftTypes: number; topAircraftTypes: Array<{ icaoType: string | null; flights: number }>; topAircraft: Array<{ registration: string; flights: number }> }
  assert.ok(stats.uniqueAircraftTypes > 0, 'demo logbook should carry aircraft types')
  assert.ok(stats.topAircraftTypes.length > 0 && stats.topAircraftTypes[0]!.flights > 0)
  assert.ok(stats.topAircraft.length > 0 && stats.topAircraft[0]!.registration.length > 0)
})

test('regression: Travel Risk is not advertised as a schedule source', { skip: !hasDb }, async (t) => {
  const app = await buildServer()
  t.after(async () => app.close())
  const res = await app.inject({ method: 'GET', url: '/api/health' })
  assert.equal(res.statusCode, 200)
  const body = res.json() as { providers: Array<{ id: string; capabilities: string[] }> }
  const travelrisk = body.providers.find((provider) => provider.id === 'travelrisk')
  assert.ok(travelrisk, 'travelrisk provider must be registered')
  assert.equal(travelrisk.capabilities.includes('schedule'), false, 'Travel Risk must not be queried during flight search')
})

test('historical management is admin-only, search stays available to users', { skip: !hasDb }, async (t) => {
  const app = await buildServer()
  t.after(async () => app.close())
  const user = await loginAs(app, 'marta@gfloge.demo', 'flighty-demo-1')
  const admin = await loginAs(app, 'admin@gfloge.demo', 'demo-admin-1')

  for (const url of ['/api/v1/historical/datasets', '/api/v1/historical/status']) {
    const denied = await app.inject({ method: 'GET', url, headers: { cookie: user } })
    assert.equal(denied.statusCode, 403, `${url} must be admin-only`)
    const allowed = await app.inject({ method: 'GET', url, headers: { cookie: admin } })
    assert.equal(allowed.statusCode, 200, `${url} must work for admin`)
  }

  const status = (await app.inject({ method: 'GET', url: '/api/v1/historical/status', headers: { cookie: admin } })).json() as {
    summary: { installed: number; available: number; totalBytes: number; coverage: unknown[] }
    datasets: Array<{ id: string }>
  }
  assert.equal(typeof status.summary.installed, 'number')
  assert.ok(status.summary.available >= 1, 'seeded catalog must be visible')
  assert.ok(Array.isArray(status.summary.coverage))

  const policy = await app.inject({
    method: 'PUT',
    url: '/api/v1/historical/policy',
    headers: { cookie: admin },
    payload: { autoInstall: false, keepBtsMonths: 6, keepMrAirspaceQuarters: 2, diskBudgetBytes: 25 * 1024 * 1024 * 1024 },
  })
  assert.equal(policy.statusCode, 200)
  assert.equal((policy.json() as { policy: { keepBtsMonths: number } }).policy.keepBtsMonths, 6)
  const deniedPolicy = await app.inject({
    method: 'PUT',
    url: '/api/v1/historical/policy',
    headers: { cookie: user },
    payload: { autoInstall: true, keepBtsMonths: 1, keepMrAirspaceQuarters: 1, diskBudgetBytes: null },
  })
  assert.equal(deniedPolicy.statusCode, 403)

  const search = await app.inject({
    method: 'POST',
    url: '/api/v1/historical/search',
    headers: { cookie: user },
    payload: { flightNumber: 'LH400', date: '2026-12-01' },
  })
  assert.equal(search.statusCode, 200, 'normal users can still search installed historical data')
})

test('year review: current year and an empty year are both valid', { skip: !hasDb }, async (t) => {
  const app = await buildServer()
  t.after(async () => app.close())
  const cookie = await loginAs(app, 'marta@gfloge.demo', 'flighty-demo-1')
  const currentYear = String(new Date().getUTCFullYear())
  const current = await app.inject({ method: 'GET', url: `/api/v1/stats/${currentYear}`, headers: { cookie } })
  assert.equal(current.statusCode, 200, current.body)
  const review = current.json() as { year: string; flights: number; months: number[]; availableYears: string[] }
  assert.equal(review.year, currentYear)
  assert.ok(review.flights > 0, 'demo logbook has flown flights this year')
  assert.equal(review.months.length, 12)
  assert.ok(review.availableYears.includes(currentYear))

  const empty = await app.inject({ method: 'GET', url: '/api/v1/stats/1900', headers: { cookie } })
  assert.equal(empty.statusCode, 200)
  assert.equal((empty.json() as { flights: number }).flights, 0)

  const invalid = await app.inject({ method: 'GET', url: '/api/v1/stats/not-a-year', headers: { cookie } })
  assert.equal(invalid.statusCode, 400)
})

async function loginAs(app: Awaited<ReturnType<typeof buildServer>>, email: string, password: string): Promise<string> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    payload: { email, password },
  })
  assert.equal(res.statusCode, 200, `login ${email} must succeed`)
  return res.cookies.map((c) => `${c.name}=${c.value}`).join('; ')
}
