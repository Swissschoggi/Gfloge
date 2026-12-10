// Background sync for historical datasets: resumes interrupted downloads,
// starts queued work, and checks installed files once a day.
//
// The worker calls this on a short cadence. An advisory lock keeps multiple
// worker replicas from downloading the same archive.

import { stat, statfs } from 'node:fs/promises'
import { and, eq, inArray, isNull, lt, or, sql } from 'drizzle-orm'
import { historicalDatasets } from '@gfloge/db'
import type { Db } from '@gfloge/db'
import { dataDir } from './catalog.js'
import { installDataset } from './installer.js'
import { readHistoricalPolicy, type HistoricalPolicy } from './policy.js'

const SYNC_LOCK = 738_321_004
const STALE_AFTER_MS = 30 * 60 * 1000
const VERIFY_AFTER_MS = 24 * 60 * 60 * 1000

export type HistoricalSyncResult = {
  resumed: number
  installed: number
  failed: number
  blocked: number
  verified: number
  missing: number
}

const NO_CHANGES: HistoricalSyncResult = { resumed: 0, installed: 0, failed: 0, blocked: 0, verified: 0, missing: 0 }

export async function runHistoricalSyncOnce(
  db: Db,
  dataDirectory = dataDir(),
  now = new Date(),
  policyOverride?: HistoricalPolicy
): Promise<HistoricalSyncResult> {
  const lock = await db.execute(sql`SELECT pg_try_advisory_lock(${SYNC_LOCK}) AS locked`)
  const locked = (lock.rows[0] as { locked?: boolean } | undefined)?.locked === true
  if (!locked) return { ...NO_CHANGES }

  const result: HistoricalSyncResult = { ...NO_CHANGES }
  try {
    const staleBefore = new Date(now.getTime() - STALE_AFTER_MS)
    const stale = await db
      .select()
      .from(historicalDatasets)
      .where(and(
        inArray(historicalDatasets.status, ['downloading', 'verifying']),
        sql`coalesce(${historicalDatasets.heartbeatAt}, ${historicalDatasets.updatedAt}) < ${staleBefore}`
      ))
    for (const row of stale) {
      const updated = await db
        .update(historicalDatasets)
        .set({ status: 'queued', error: 'Resuming interrupted download.', updatedAt: now })
        .where(and(
          eq(historicalDatasets.id, row.id),
          inArray(historicalDatasets.status, ['downloading', 'verifying'])
        ))
        .returning({ id: historicalDatasets.id })
      if (updated.length) result.resumed += 1
    }

    const queued = await db
      .select()
      .from(historicalDatasets)
      .where(eq(historicalDatasets.status, 'queued'))
      .orderBy(historicalDatasets.dateStart)
    const policy = policyOverride ?? await readHistoricalPolicy(db)
    const installedRows = await db
      .select({ diskBytes: historicalDatasets.diskBytes })
      .from(historicalDatasets)
      .where(eq(historicalDatasets.status, 'installed'))
    let usedBytes = installedRows.reduce((sum, row) => sum + (row.diskBytes ?? 0), 0)
    for (const row of queued) {
      const estimate = row.sizeBytes ?? 512 * 1024 * 1024
      if (policy.diskBudgetBytes !== null && policy.diskBudgetBytes > 0 && usedBytes + estimate > policy.diskBudgetBytes) {
        await markBlocked(db, row.id, `Disk budget exceeded: ${formatBytes(usedBytes)} used, ${formatBytes(estimate)} needed, ${formatBytes(policy.diskBudgetBytes)} budget.`, now)
        result.blocked += 1
        continue
      }
      const freeBytes = await freeDiskBytes(dataDirectory)
      if (freeBytes !== null && freeBytes < estimate + 256 * 1024 * 1024) {
        await markBlocked(db, row.id, `Not enough free disk space: ${formatBytes(freeBytes)} available, ${formatBytes(estimate)} needed.`, now)
        result.blocked += 1
        continue
      }
      try {
        await installDataset(db, row.id, dataDirectory)
        result.installed += 1
        usedBytes += estimate
      } catch {
        // installDataset records its own failure state; keep going with the rest.
        result.failed += 1
      }
    }

    const verifyBefore = new Date(now.getTime() - VERIFY_AFTER_MS)
    const toVerify = await db
      .select()
      .from(historicalDatasets)
      .where(and(
        eq(historicalDatasets.status, 'installed'),
        or(isNull(historicalDatasets.lastVerifiedAt), lt(historicalDatasets.lastVerifiedAt, verifyBefore))
      ))
    for (const row of toVerify) {
      if (!row.localPath) {
        await markMissing(db, row.id, 'No local file is recorded for this dataset.', now)
        result.missing += 1
        continue
      }
      try {
        const info = await stat(row.localPath)
        if (row.diskBytes !== null && info.size !== row.diskBytes) {
          await markMissing(db, row.id, `Installed file changed size (expected ${row.diskBytes} bytes, found ${info.size}).`, now)
          result.missing += 1
          continue
        }
        await db
          .update(historicalDatasets)
          .set({ diskBytes: info.size, lastVerifiedAt: now, updatedAt: now })
          .where(eq(historicalDatasets.id, row.id))
        result.verified += 1
      } catch {
        await markMissing(db, row.id, 'Installed file is missing. Download it again.', now)
        result.missing += 1
      }
    }

    return result
  } finally {
    await db.execute(sql`SELECT pg_advisory_unlock(${SYNC_LOCK})`)
  }
}

async function markMissing(db: Db, id: string, message: string, now: Date): Promise<void> {
  await db
    .update(historicalDatasets)
    .set({ status: 'missing', error: message, heartbeatAt: null, updatedAt: now })
    .where(eq(historicalDatasets.id, id))
}

async function markBlocked(db: Db, id: string, message: string, now: Date): Promise<void> {
  await db
    .update(historicalDatasets)
    .set({ status: 'blocked', error: message, heartbeatAt: null, updatedAt: now })
    .where(eq(historicalDatasets.id, id))
}

async function freeDiskBytes(directory: string): Promise<number | null> {
  try {
    const stats = await statfs(directory)
    return Number(stats.bavail) * Number(stats.bsize)
  } catch {
    return null
  }
}

function formatBytes(value: number): string {
  const mb = value / 1024 / 1024
  return mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${Math.round(mb)} MB`
}
