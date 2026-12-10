import test from 'node:test'
import assert from 'node:assert/strict'
import { clearRyanairCache, searchRyanairSchedules } from '../src/providers/ryanair.js'

function futureDate(days = 30): string {
  return new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10)
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

function scheduleFor(date: string) {
  return {
    month: Number(date.slice(5, 7)),
    days: [
      { day: Number(date.slice(8, 10)), flights: [
        { carrierCode: 'FR', number: '272', departureTime: '20:00', arrivalTime: '21:20' },
        { carrierCode: 'FR', number: '290', departureTime: '22:00', arrivalTime: '23:20' },
      ] },
    ],
  }
}

test('ryanair: maps a month schedule to the requested day', async () => {
  clearRyanairCache()
  const date = futureDate()
  const requested: string[] = []
  const fetcher = (async (url: string | URL | Request) => {
    requested.push(String(url))
    return jsonResponse(scheduleFor(date))
  }) as typeof fetch

  const result = await searchRyanairSchedules({ departure: 'dub', arrival: 'stn', date }, fetcher)
  assert.equal(result.state, 'searched')
  assert.equal(result.flights.length, 2)
  assert.equal(result.flights[0]?.flightNumber, 'FR272')
  assert.equal(result.flights[0]?.departureLocalTime, '20:00')
  assert.match(requested[0] ?? '', /\/schedules\/DUB\/STN\/years\/\d{4}\/months\/\d+$/)
})

test('ryanair: caches the monthly route response', async () => {
  clearRyanairCache()
  const date = futureDate()
  let calls = 0
  const fetcher = (async () => {
    calls++
    return jsonResponse(scheduleFor(date))
  }) as typeof fetch
  await searchRyanairSchedules({ departure: 'DUB', arrival: 'STN', date }, fetcher)
  await searchRyanairSchedules({ departure: 'DUB', arrival: 'STN', date }, fetcher)
  assert.equal(calls, 1)
})

test('ryanair: refuses past dates and incomplete routes without calling out', async () => {
  clearRyanairCache()
  let calls = 0
  const fetcher = (async () => {
    calls++
    return jsonResponse(scheduleFor(futureDate()))
  }) as typeof fetch

  const past = await searchRyanairSchedules({ departure: 'DUB', arrival: 'STN', date: '2000-01-01' }, fetcher)
  assert.equal(past.state, 'unsupported')
  const missing = await searchRyanairSchedules({ departure: 'DUB', arrival: null, date: futureDate() }, fetcher)
  assert.equal(missing.state, 'unsupported')
  assert.equal(calls, 0)
})

test('ryanair: reports rate limits and no flights honestly', async () => {
  clearRyanairCache()
  const date = futureDate()
  const limited = await searchRyanairSchedules({ departure: 'DUB', arrival: 'STN', date }, (async () => new Response('', { status: 429 })) as typeof fetch)
  assert.equal(limited.state, 'rate_limited')

  clearRyanairCache()
  const empty = await searchRyanairSchedules({ departure: 'DUB', arrival: 'STN', date }, (async () => jsonResponse({ month: 1, days: [] })) as typeof fetch)
  assert.equal(empty.state, 'no_results')
})
