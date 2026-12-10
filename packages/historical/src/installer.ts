import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, stat, unlink } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { eq } from 'drizzle-orm'
import { historicalDatasets } from '@gfloge/db'
import type { Db } from '@gfloge/db'

const requireModule = createRequire(import.meta.url)

export type DatasetRow = typeof historicalDatasets.$inferSelect

export async function claimDataset(db: Db, id: string): Promise<{ ok: true; row: DatasetRow } | { ok: false; status: string; message: string }> {
  const [row] = await db.select().from(historicalDatasets).where(eq(historicalDatasets.id, id)).limit(1)
  if (!row) return { ok: false, status: 'missing', message: 'No dataset with that id.' }
  if (row.status === 'installed') return { ok: false, status: 'installed', message: 'Already installed.' }
  if (row.status === 'expected') return { ok: false, status: 'expected', message: 'This dataset has not been released yet.' }
  if (row.status === 'downloading' || row.status === 'verifying' || row.status === 'queued') {
    return { ok: false, status: row.status, message: 'Download already in progress.' }
  }
  // Atomic claim: only one request can move available/failed -> queued.
  const updated = await db
    .update(historicalDatasets)
    .set({
      status: 'queued',
      progressBytes: 0,
      error: null,
      attempts: row.attempts + 1,
      lastAttemptAt: new Date(),
      heartbeatAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(historicalDatasets.id, id))
    .returning()
  if (!updated.length) return { ok: false, status: 'busy', message: 'Download could not be claimed.' }
  return { ok: true, row: updated[0]! }
}

export async function installDataset(db: Db, id: string, dataDirectory: string): Promise<void> {
  const [row] = await db.select().from(historicalDatasets).where(eq(historicalDatasets.id, id)).limit(1)
  if (!row) throw new Error('Dataset not found')
  if (row.status !== 'queued' && row.status !== 'downloading' && row.status !== 'verifying') {
    throw new Error(`Dataset is ${row.status}; it is not queued for download.`)
  }
  const targetDir = path.join(dataDirectory, 'historical')
  // Fail early and visibly if the storage directory is not writable; the route
  // maps this to an HTTP 500 instead of a silent 200.
  await mkdir(targetDir, { recursive: true })
  const probe = path.join(targetDir, '.write-test')
  const fs = await import('node:fs/promises')
  await fs.writeFile(probe, 'ok')
  await fs.unlink(probe)
  const finalPath = path.join(targetDir, row.assetName)
  const tempPath = `${finalPath}.part`
  let startOffset = await stat(tempPath).then((s) => s.size).catch(() => 0)

  await db.update(historicalDatasets).set({
    status: 'downloading',
    progressBytes: startOffset,
    error: null,
    heartbeatAt: new Date(),
    lastAttemptAt: new Date(),
    updatedAt: new Date(),
  }).where(eq(historicalDatasets.id, id))

  let downloaded = startOffset
  try {
    const headers: Record<string, string> = { 'user-agent': 'Gfloge/0.1 (+https://github.com/Swissschoggi/Gfloge)' }
    if (startOffset > 0) headers.Range = `bytes=${startOffset}-`
    const response = await fetch(row.downloadUrl, { headers })
    if (!response.ok && response.status !== 206) throw new Error(`Download failed with HTTP ${response.status}`)
    if (!response.body) throw new Error('Empty response body')

    // A server that ignores Range must restart the file rather than appending
    // a full response to an existing partial file.
    if (startOffset > 0 && response.status !== 206) {
      startOffset = 0
      downloaded = 0
    }
    const stream = createWriteStream(tempPath, { flags: startOffset > 0 ? 'a' : 'w' })
    const reader = response.body.getReader()
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (value) {
        await new Promise<void>((resolve, reject) => {
          stream.write(Buffer.from(value), (err) => (err ? reject(err) : resolve()))
        })
        downloaded += value.byteLength
        // Only update progress if the row is still in downloading state;
        // a removal in flight aborts the update (and the download).
        const current = await db.select({ status: historicalDatasets.status }).from(historicalDatasets).where(eq(historicalDatasets.id, id)).limit(1)
        if (current[0]?.status !== 'downloading') {
          throw new Error('Download cancelled.')
        }
        await db.update(historicalDatasets).set({
          progressBytes: downloaded,
          heartbeatAt: new Date(),
          updatedAt: new Date(),
        }).where(eq(historicalDatasets.id, id))
      }
    }
    await new Promise<void>((resolve, reject) => stream.end((err?: Error | null) => (err ? reject(err) : resolve())))
    if (row.source === 'bts') {
      await installBtsArchive(db, id, tempPath, finalPath, row)
    } else {
      await verifyAndInstall(db, id, tempPath, finalPath, row.sha256, row.sizeBytes ?? undefined)
    }
  } catch (error) {
    const current = await db.select({ status: historicalDatasets.status }).from(historicalDatasets).where(eq(historicalDatasets.id, id)).limit(1)
    // If the dataset was removed while downloading, do not clobber its state.
    if (current[0]?.status !== 'available') {
      await db.update(historicalDatasets).set({
        status: 'failed',
        error: error instanceof Error ? error.message : 'Download failed',
        heartbeatAt: null,
        updatedAt: new Date(),
      }).where(eq(historicalDatasets.id, id))
    }
    // Keep the .part file so the next attempt can resume with Range. Size or
    // checksum failures are already cleaned up by verifyDownloaded().
    throw error
  }
}

async function verifyAndInstall(db: Db, id: string, tempPath: string, finalPath: string, expectedSha: string | null, expectedSize: number | undefined): Promise<void> {
  await db.update(historicalDatasets).set({ status: 'verifying', heartbeatAt: new Date(), updatedAt: new Date() }).where(eq(historicalDatasets.id, id))
  const size = await verifyDownloaded(tempPath, expectedSha, expectedSize)
  const fs = await import('node:fs/promises')
  await fs.rename(tempPath, finalPath)
  await db.update(historicalDatasets).set({
    status: 'installed',
    localPath: finalPath,
    installedAt: new Date(),
    lastVerifiedAt: new Date(),
    progressBytes: size,
    diskBytes: size,
    error: null,
    heartbeatAt: null,
    updatedAt: new Date(),
  }).where(eq(historicalDatasets.id, id))
}

async function verifyDownloaded(tempPath: string, expectedSha: string | null, expectedSize: number | undefined): Promise<number> {
  const fs = await import('node:fs/promises')
  const info = await fs.stat(tempPath)
  if (expectedSize && info.size !== expectedSize) {
    await fs.unlink(tempPath).catch(() => undefined)
    throw new Error(`Size mismatch: expected ${expectedSize}, got ${info.size}`)
  }
  if (expectedSha) {
    const hash = createHash('sha256')
    const stream = createReadStream(tempPath)
    for await (const chunk of stream) hash.update(chunk)
    const digest = hash.digest('hex')
    if (digest !== expectedSha) {
      await fs.unlink(tempPath).catch(() => undefined)
      throw new Error(`Checksum mismatch: expected ${expectedSha}, got ${digest}`)
    }
  }
  return info.size
}

/**
 * BTS publishes a ZIP containing one CSV. Download it, extract the CSV, and
 * convert it to Parquet with the same DuckDB binding the query path uses.
 */
async function installBtsArchive(db: Db, id: string, zipPath: string, finalPath: string, row: DatasetRow): Promise<void> {
  const csvPath = `${finalPath}.csv.part`
  const parquetPath = `${finalPath}.parquet.part`
  await db.update(historicalDatasets).set({ status: 'verifying', heartbeatAt: new Date(), updatedAt: new Date() }).where(eq(historicalDatasets.id, id))
  try {
    await verifyDownloaded(zipPath, row.sha256, row.sizeBytes ?? undefined)
    await extractFirstCsv(zipPath, csvPath)
    await convertCsvToParquet(csvPath, parquetPath)
    const info = await stat(parquetPath)
    await unlink(zipPath).catch(() => undefined)
    await unlink(csvPath).catch(() => undefined)
    await (await import('node:fs/promises')).rename(parquetPath, finalPath)
    await db.update(historicalDatasets).set({
      status: 'installed',
      localPath: finalPath,
      installedAt: new Date(),
      lastVerifiedAt: new Date(),
      progressBytes: info.size,
      diskBytes: info.size,
      error: null,
      heartbeatAt: null,
      updatedAt: new Date(),
    }).where(eq(historicalDatasets.id, id))
  } catch (error) {
    await unlink(csvPath).catch(() => undefined)
    await unlink(parquetPath).catch(() => undefined)
    throw error
  }
}

export function extractFirstCsv(zipPath: string, csvPath: string): Promise<void> {
  const yauzl = requireModule('yauzl') as typeof import('yauzl')
  return new Promise((resolve, reject) => {
    yauzl.open(zipPath, { lazyEntries: true }, (openError, zipfile) => {
      if (openError || !zipfile) {
        reject(openError ?? new Error('Could not open the dataset archive.'))
        return
      }
      let settled = false
      const fail = (cause: Error) => {
        if (settled) return
        settled = true
        try { zipfile.close() } catch { /* already closed */ }
        reject(cause)
      }
      zipfile.on('error', fail)
      zipfile.on('end', () => fail(new Error('The archive did not contain a CSV file.')))
      zipfile.on('entry', (entry) => {
        if (settled) return
        if (!/\.csv$/i.test(entry.fileName)) {
          zipfile.readEntry()
          return
        }
        zipfile.openReadStream(entry, (streamError, stream) => {
          if (streamError || !stream) {
            fail(streamError ?? new Error('Could not read the CSV inside the archive.'))
            return
          }
          const output = createWriteStream(csvPath)
          stream.on('error', fail)
          output.on('error', fail)
          output.on('finish', () => {
            if (settled) return
            settled = true
            zipfile.close()
            resolve()
          })
          stream.pipe(output)
        })
      })
      zipfile.readEntry()
    })
  })
}

export function convertCsvToParquet(csvPath: string, parquetPath: string): Promise<void> {
  return new Promise((resolve, reject) => {
    type DuckConnection = { run: (sql: string, callback: (error: Error | null) => void) => void }
    type DuckDatabase = { connect: () => DuckConnection; close: (callback?: (error: Error | null) => void) => void }
    let duckdb: { Database: new (path: string) => DuckDatabase }
    try {
      duckdb = requireModule('duckdb') as { Database: new (path: string) => DuckDatabase }
    } catch {
      reject(new Error('Installing US DOT months needs the optional DuckDB binding (npm install duckdb).'))
      return
    }
    const quote = (value: string) => value.replace(/'/g, "''")
    const database = new duckdb.Database(':memory:')
    const connection = database.connect()
    const sqlText = `COPY (SELECT * FROM read_csv_auto('${quote(csvPath)}', header = true, union_by_name = true, sample_size = 20000)) TO '${quote(parquetPath)}' (FORMAT PARQUET)`
    connection.run(sqlText, (error) => {
      database.close(() => (error ? reject(error) : resolve()))
    })
  })
}

export async function removeDataset(db: Db, id: string, dataDirectory?: string): Promise<void> {
  const [row] = await db.select().from(historicalDatasets).where(eq(historicalDatasets.id, id)).limit(1)
  if (!row) throw new Error('Dataset not found')
  const fs = await import('node:fs/promises')
  const pathMod = await import('node:path')
  const { dataDir } = await import('./catalog.js')
  const directory = dataDirectory ?? dataDir()
  const finalPath = row.localPath ?? pathMod.join(directory, 'historical', row.assetName)
  await fs.unlink(finalPath).catch(() => undefined)
  await fs.unlink(`${finalPath}.part`).catch(() => undefined)
  await db.update(historicalDatasets).set({
    status: 'available',
    localPath: null,
    installedAt: null,
    progressBytes: 0,
    diskBytes: null,
    error: null,
    heartbeatAt: null,
    updatedAt: new Date(),
  }).where(eq(historicalDatasets.id, id))
}
