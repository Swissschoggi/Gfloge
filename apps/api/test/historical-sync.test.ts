// Worker-owned historical sync. Skipped unless DATABASE_URL is configured.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { eq } from 'drizzle-orm'
import { historicalDatasets } from '@gfloge/db'
import { runHistoricalSyncOnce, type HistoricalPolicy } from '@gfloge/historical'
import { buildServer } from '../src/app.js'

const hasDb = !!process.env.DATABASE_URL

test('historical sync resumes a partial download and verifies the result', { skip: !hasDb }, async (t) => {
  const app = await buildServer()
  const directory = await mkdtemp(path.join(tmpdir(), 'gfloge-historical-'))
  t.after(async () => { await rm(directory, { recursive: true, force: true }) })

  const content = Buffer.from('gfloge-historical-dataset-payload-'.repeat(400))
  const sha256 = createHash('sha256').update(content).digest('hex')
  const ranges: Array<string | null> = []
  const server = createServer((req, res) => {
    ranges.push(req.headers.range ?? null)
    const match = typeof req.headers.range === 'string' ? req.headers.range.match(/bytes=(\d+)-/) : null
    const start = match ? Number(match[1]) : 0
    if (start > 0) {
      const body = content.subarray(start)
      res.writeHead(206, {
        'content-type': 'application/octet-stream',
        'content-length': body.length,
        'content-range': `bytes ${start}-${content.length - 1}/${content.length}`,
      })
      res.end(body)
      return
    }
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': content.length })
    res.end(content)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(async () => {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  })
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0

  const datasetKey = `test-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  const assetName = `${datasetKey}.bin`
  await mkdir(path.join(directory, 'historical'), { recursive: true })
  await writeFile(path.join(directory, 'historical', `${assetName}.part`), content.subarray(0, 4096))

  const [row] = await app.db.insert(historicalDatasets).values({
    source: 'test',
    datasetKey,
    title: 'Worker sync test dataset',
    releaseTag: datasetKey,
    assetName,
    downloadUrl: `http://127.0.0.1:${port}/dataset.bin`,
    sizeBytes: content.length,
    sha256,
    dateStart: '2026-01-01',
    dateEnd: '2026-01-31',
    license: 'test',
    attribution: 'test',
    status: 'queued',
    progressBytes: 4096,
  }).returning({ id: historicalDatasets.id })
  t.after(async () => {
    await app.db.delete(historicalDatasets).where(eq(historicalDatasets.id, row.id))
    await app.close()
  })

  const result = await runHistoricalSyncOnce(app.db, directory)
  assert.equal(result.installed, 1)

  const installed = (await app.db.select().from(historicalDatasets).where(eq(historicalDatasets.id, row.id)).limit(1))[0]
  assert.equal(installed?.status, 'installed')
  assert.equal(installed?.diskBytes, content.length)
  assert.ok(installed?.lastVerifiedAt, 'install should record a verification time')
  assert.deepEqual(await readFile(path.join(directory, 'historical', assetName)), content)
  assert.ok(ranges.some((range) => range?.startsWith('bytes=4096-')), 'the worker should resume with a Range request')
})

test('historical sync marks a missing installed file so it is no longer queried', { skip: !hasDb }, async (t) => {
  const app = await buildServer()
  const directory = await mkdtemp(path.join(tmpdir(), 'gfloge-historical-'))
  t.after(async () => { await rm(directory, { recursive: true, force: true }) })

  const datasetKey = `missing-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  const [row] = await app.db.insert(historicalDatasets).values({
    source: 'test',
    datasetKey,
    title: 'Missing file test',
    releaseTag: datasetKey,
    assetName: `${datasetKey}.bin`,
    downloadUrl: 'http://127.0.0.1:9/not-used',
    sizeBytes: 100,
    dateStart: '2026-01-01',
    dateEnd: '2026-01-31',
    license: 'test',
    attribution: 'test',
    status: 'installed',
    localPath: path.join(directory, 'historical', `${datasetKey}.bin`),
    diskBytes: 100,
  }).returning({ id: historicalDatasets.id })
  t.after(async () => {
    await app.db.delete(historicalDatasets).where(eq(historicalDatasets.id, row.id))
    await app.close()
  })

  const result = await runHistoricalSyncOnce(app.db, directory)
  assert.equal(result.missing, 1)
  const after = (await app.db.select().from(historicalDatasets).where(eq(historicalDatasets.id, row.id)).limit(1))[0]
  assert.equal(after?.status, 'missing')
  assert.match(after?.error ?? '', /missing/i)
})

test('historical sync blocks a download that exceeds the disk policy', { skip: !hasDb }, async (t) => {
  const app = await buildServer()
  const directory = await mkdtemp(path.join(tmpdir(), 'gfloge-historical-'))
  t.after(async () => { await rm(directory, { recursive: true, force: true }) })

  const datasetKey = `blocked-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  const [row] = await app.db.insert(historicalDatasets).values({
    source: 'test',
    datasetKey,
    title: 'Blocked dataset test',
    releaseTag: datasetKey,
    assetName: `${datasetKey}.bin`,
    downloadUrl: 'http://127.0.0.1:9/not-used',
    sizeBytes: 1536 * 1024 * 1024,
    dateStart: '2026-01-01',
    dateEnd: '2026-01-31',
    license: 'test',
    attribution: 'test',
    status: 'queued',
  }).returning({ id: historicalDatasets.id })
  t.after(async () => {
    await app.db.delete(historicalDatasets).where(eq(historicalDatasets.id, row.id))
    await app.close()
  })

  const policy: HistoricalPolicy = { autoInstall: false, keepBtsMonths: 12, keepMrAirspaceQuarters: 4, diskBudgetBytes: 512 * 1024 * 1024 }
  const result = await runHistoricalSyncOnce(app.db, directory, new Date(), policy)
  assert.equal(result.blocked, 1)
  const after = (await app.db.select().from(historicalDatasets).where(eq(historicalDatasets.id, row.id)).limit(1))[0]
  assert.equal(after?.status, 'blocked')
  assert.match(after?.error ?? '', /budget|disk/i)
})
