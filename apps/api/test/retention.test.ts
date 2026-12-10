import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { eq } from 'drizzle-orm'
import { historicalDatasets } from '@gfloge/db'
import { applyHistoricalPolicy, type HistoricalPolicy } from '@gfloge/historical'
import { buildServer } from '../src/app.js'

const hasDb = !!process.env.DATABASE_URL

test('retention keeps the newest BTS months and resets older installed files', { skip: !hasDb }, async (t) => {
  const app = await buildServer()
  const directory = await mkdtemp(path.join(tmpdir(), 'gfloge-retention-'))
  t.after(async () => { await rm(directory, { recursive: true, force: true }) })
  await mkdir(path.join(directory, 'historical'), { recursive: true })
  const rows: Array<{ id: string; asset: string }> = []
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  for (const month of ['2026-06', '2026-07', '2026-08']) {
    const asset = `${month}-${suffix}.parquet`
    const file = path.join(directory, 'historical', asset)
    await writeFile(file, 'x')
    const [row] = await app.db.insert(historicalDatasets).values({
      source: 'bts',
      datasetKey: `test-${month}-${suffix}`,
      title: `Test BTS ${month}`,
      releaseTag: `bts-${month}-${suffix}`,
      assetName: asset,
      downloadUrl: 'https://example.test/bts.zip',
      sizeBytes: 1,
      diskBytes: 1,
      dateStart: `${month}-01`,
      dateEnd: `${month}-28`,
      license: 'test',
      attribution: 'test',
      status: 'installed',
      localPath: file,
    }).returning({ id: historicalDatasets.id })
    rows.push({ id: row.id, asset })
  }
  t.after(async () => {
    for (const row of rows) await app.db.delete(historicalDatasets).where(eq(historicalDatasets.id, row.id))
    await app.close()
  })

  const policy: HistoricalPolicy = {
    autoInstall: false,
    keepBtsMonths: 1,
    keepMrAirspaceQuarters: 4,
    diskBudgetBytes: 10 * 1024 * 1024 * 1024,
  }
  const result = await applyHistoricalPolicy(app.db, directory, new Date('2026-12-10T00:00:00Z'), policy)
  assert.equal(result.pruned, 2)
  assert.equal(result.queued, 0)

  const newest = (await app.db.select().from(historicalDatasets).where(eq(historicalDatasets.id, rows[2]!.id)).limit(1))[0]
  assert.equal(newest?.status, 'installed')
  const older = (await app.db.select().from(historicalDatasets).where(eq(historicalDatasets.id, rows[0]!.id)).limit(1))[0]
  assert.equal(older?.status, 'available')
  assert.equal(older?.localPath, null)
})
