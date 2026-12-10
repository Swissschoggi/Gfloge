import test from 'node:test'
import assert from 'node:assert/strict'
import { eq } from 'drizzle-orm'
import { historicalDatasets } from '@gfloge/db'
import { syncCatalog } from '@gfloge/historical'
import { buildServer } from '../src/app.js'

const hasDb = !!process.env.DATABASE_URL

test('catalog discovery adds BTS months and MrAirspace releases without a new app build', { skip: !hasDb }, async (t) => {
  const app = await buildServer()
  t.after(async () => app.close())
  const now = new Date('2026-12-10T00:00:00.000Z')
  const year = 2300 + Math.floor(Math.random() * 500)
  const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    if (url.includes('api.github.com')) {
      return new Response(JSON.stringify([
        {
          tag_name: `aircraft_flight_schedules_${year}_quarter1`,
          draft: false,
          prerelease: false,
          assets: [
            { name: `${year}_Q1_detailed_github.parquet`, size: 123456789, browser_download_url: `https://example.test/${year}_Q1.parquet` },
          ],
        },
      ]), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (init?.method === 'HEAD') {
      return new Response(null, { status: 200, headers: { 'content-length': '12345678' } })
    }
    return new Response('', { status: 404 })
  }) as typeof fetch

  const result = await syncCatalog(app.db, { force: true, fetcher, now })
  assert.equal(result.skipped, false)
  assert.ok(result.discovered >= 1)
  assert.deepEqual(result.errors, [])

  const month = (await app.db.select().from(historicalDatasets).where(eq(historicalDatasets.datasetKey, '2026-11')).limit(1))[0]
  assert.equal(month?.status, 'available')
  assert.equal(month?.sizeBytes, 12345678)

  const quarter = (await app.db.select().from(historicalDatasets).where(eq(historicalDatasets.datasetKey, `${year}_Q1`)).limit(1))[0]
  assert.equal(quarter?.status, 'available')
  assert.equal(quarter?.sizeBytes, 123456789)
  assert.equal(quarter?.downloadUrl, `https://example.test/${year}_Q1.parquet`)

  const expected = (await app.db.select().from(historicalDatasets).where(eq(historicalDatasets.datasetKey, `${year}_Q2`)).limit(1))[0]
  assert.equal(expected?.status, 'expected')
  assert.ok(expected?.nextExpectedAt)
})
