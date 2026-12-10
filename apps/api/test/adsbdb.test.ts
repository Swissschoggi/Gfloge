import test from 'node:test'
import assert from 'node:assert/strict'
import { lookupAdsbdbAircraft, testAdsbdbConnection } from '../src/providers/adsbdb.js'

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

test('adsbdb: maps an airframe response and uppercases codes', async () => {
  let requested = ''
  const fetcher = (async (url: string | URL | Request) => {
    requested = String(url)
    return json({
      response: {
        aircraft: {
          type: 'Boeing 777-3B5(ER)',
          icao_type: 'b77w',
          manufacturer: 'Boeing',
          mode_s: '4ca8a8',
          registration: 'HB-JNA',
          registered_owner: 'Swiss International Air Lines',
          registered_owner_country_name: 'Switzerland',
        },
      },
    })
  }) as typeof fetch

  const result = await lookupAdsbdbAircraft('hb-jna', fetcher)
  assert.equal(result.state, 'found')
  assert.equal(result.aircraft?.registration, 'HB-JNA')
  assert.equal(result.aircraft?.icaoType, 'B77W')
  assert.equal(result.aircraft?.hexIcao, '4CA8A8')
  assert.equal(result.aircraft?.owner, 'Swiss International Air Lines')
  assert.match(requested, /\/aircraft\/HB-JNA$/)
})

test('adsbdb: reports missing aircraft, rate limits and network failure honestly', async () => {
  const notFound = await lookupAdsbdbAircraft('N00000', (async () => json({ response: 'unknown aircraft' }, 404)) as typeof fetch)
  assert.equal(notFound.state, 'not_found')
  assert.equal(notFound.aircraft, null)

  const limited = await lookupAdsbdbAircraft('HB-JNA', (async () => new Response('', { status: 429 })) as typeof fetch)
  assert.equal(limited.state, 'rate_limited')

  const broken = await lookupAdsbdbAircraft('HB-JNA', (async () => { throw new Error('offline') }) as typeof fetch)
  assert.equal(broken.state, 'error')
})

test('adsbdb: connection test succeeds without credentials', async () => {
  const ready = await testAdsbdbConnection((async () => json({ response: 'unknown aircraft' }, 404)) as typeof fetch)
  assert.equal(ready.ok, true)
  assert.equal(ready.status, 'ready')
})
