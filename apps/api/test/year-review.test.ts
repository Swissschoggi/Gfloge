import test from 'node:test'
import assert from 'node:assert/strict'
import { computeYearReview, type YearReviewFlight } from '@gfloge/shared'

const airport = (iata: string, city: string, country: string) => ({
  id: iata,
  iata,
  icao: `K${iata}`,
  name: `${city} Airport`,
  city,
  country,
})

function flight(overrides: Partial<YearReviewFlight> = {}): YearReviewFlight {
  return {
    flightCode: 'AA 100',
    departure: airport('JFK', 'New York', 'US'),
    arrival: airport('LHR', 'London', 'GB'),
    scheduledDeparture: '2026-01-10T10:00:00.000Z',
    actualDeparture: null,
    scheduledArrival: '2026-01-10T16:00:00.000Z',
    actualArrival: null,
    distanceKm: 5000,
    airline: { name: 'American Airlines', iata: 'AA', icao: 'AAL' },
    aircraft: { registration: 'N100AA', icaoType: 'A320', typeName: 'Airbus A320' },
    ...overrides,
  }
}

test('year review: zero flights is a friendly empty result', () => {
  const review = computeYearReview([], '2026')
  assert.equal(review.year, '2026')
  assert.equal(review.flights, 0)
  assert.equal(review.distanceKm, 0)
  assert.equal(review.earthLoops, 0)
  assert.equal(review.topRoute, null)
  assert.equal(review.busiestMonth, null)
  assert.deepEqual(review.months, Array.from({ length: 12 }, () => 0))
})

test('year review: totals, records, rankings and new airports', () => {
  const review = computeYearReview([
    flight({ scheduledDeparture: '2025-12-20T10:00:00.000Z', scheduledArrival: '2025-12-20T16:00:00.000Z', distanceKm: 5000 }),
    flight({ scheduledDeparture: '2026-01-10T10:00:00.000Z', scheduledArrival: '2026-01-10T16:00:00.000Z', distanceKm: 5000 }),
    flight({ scheduledDeparture: '2026-02-10T10:00:00.000Z', scheduledArrival: '2026-02-10T15:50:00.000Z', distanceKm: 5000 }),
    flight({
      flightCode: 'LH 900',
      departure: airport('CDG', 'Paris', 'FR'),
      arrival: airport('FRA', 'Frankfurt', 'DE'),
      scheduledDeparture: '2026-03-10T08:00:00.000Z',
      scheduledArrival: '2026-03-10T09:30:00.000Z',
      distanceKm: 500,
      airline: { name: 'Lufthansa', iata: 'LH', icao: 'DLH' },
      aircraft: { registration: 'D-AIZW', icaoType: 'A320', typeName: 'Airbus A320' },
    }),
  ], '2026')

  assert.equal(review.flights, 3)
  assert.equal(review.distanceKm, 10500)
  assert.equal(review.minutes, 800)
  assert.equal(review.earthLoops, 10500 / 40075)
  assert.equal(review.longestFlight?.distanceKm, 5000)
  assert.equal(review.shortestFlight?.distanceKm, 500)
  assert.deepEqual(review.topRoute, { route: 'JFK → LHR', flights: 2 })
  assert.deepEqual(review.topAirline, { name: 'American Airlines', code: 'AA', flights: 2 })
  assert.deepEqual(review.topAircraftType, { label: 'Airbus A320', icaoType: 'A320', flights: 3 })
  assert.equal(review.busiestMonth?.label, 'January')
  assert.deepEqual(review.months, [1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0])
  assert.equal(review.countriesVisited, 4)
  assert.deepEqual(review.newAirports.map((entry) => entry.code), ['CDG', 'FRA'])
  assert.equal(review.airportsVisited, 4)
})
