// Airframe enrichment persistence. Skipped unless DATABASE_URL is configured.
import test from 'node:test'
import assert from 'node:assert/strict'
import { eq } from 'drizzle-orm'
import { aircraft } from '@gfloge/db'
import { buildServer } from '../src/app.js'
import { enrichAircraft } from '../src/reference/airframe.js'

const hasDb = !!process.env.DATABASE_URL

test('airframe enrichment persists owner and type for later reads', { skip: !hasDb }, async (t) => {
  const app = await buildServer()
  t.after(async () => app.close())
  const registration = `ZZ${Date.now().toString(36).toUpperCase()}`.slice(0, 16)
  const fetcher = (async () => new Response(JSON.stringify({
    response: {
      aircraft: {
        type: 'Boeing 777-300ER',
        icao_type: 'B77W',
        manufacturer: 'Boeing',
        mode_s: 'ABCDEF',
        registration,
        registered_owner: 'Test Air',
        registered_owner_country_name: 'Switzerland',
      },
    },
  }), { status: 200, headers: { 'content-type': 'application/json' } })) as typeof fetch

  const result = await enrichAircraft(app.db, registration, fetcher)
  assert.equal(result?.icaoType, 'B77W')
  const row = (await app.db.select().from(aircraft).where(eq(aircraft.registration, registration)).limit(1))[0]
  assert.equal(row?.registeredOwner, 'Test Air')
  assert.equal(row?.registeredOwnerCountry, 'Switzerland')
  assert.equal(row?.hexIcao, 'ABCDEF')
  assert.ok(row?.aircraftTypeId, 'enrichment must link the aircraft type')
})
