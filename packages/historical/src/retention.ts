// Apply the admin retention policy: prune old installed datasets and, when
// auto-install is enabled, queue available datasets inside the keep window.

import { and, desc, eq } from 'drizzle-orm'
import { historicalDatasets } from '@gfloge/db'
import type { Db } from '@gfloge/db'
import { claimDataset, removeDataset } from './installer.js'
import { readHistoricalPolicy, type HistoricalPolicy } from './policy.js'

export type HistoricalPolicyResult = { pruned: number; queued: number }

function monthStart(date: Date, monthsBack: number): string {
  const value = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() - monthsBack, 1))
  return value.toISOString().slice(0, 10)
}

async function prune(db: Db, source: string, keep: number, dataDirectory: string): Promise<number> {
  if (keep <= 0) return 0
  const installed = await db
    .select()
    .from(historicalDatasets)
    .where(and(eq(historicalDatasets.source, source), eq(historicalDatasets.status, 'installed')))
    .orderBy(desc(historicalDatasets.dateEnd))
  let pruned = 0
  for (const row of installed.slice(keep)) {
    await removeDataset(db, row.id, dataDirectory)
    pruned += 1
  }
  return pruned
}

async function queueAvailable(db: Db, source: string, cutoff: string | null): Promise<number> {
  const rows = await db
    .select()
    .from(historicalDatasets)
    .where(and(eq(historicalDatasets.source, source), eq(historicalDatasets.status, 'available')))
    .orderBy(historicalDatasets.dateStart)
  let queued = 0
  for (const row of rows) {
    if (cutoff && row.dateEnd < cutoff) continue
    const claim = await claimDataset(db, row.id)
    if (claim.ok) queued += 1
  }
  return queued
}

export async function applyHistoricalPolicy(
  db: Db,
  dataDirectory: string,
  now = new Date(),
  policyOverride?: HistoricalPolicy
): Promise<HistoricalPolicyResult> {
  const policy = policyOverride ?? await readHistoricalPolicy(db)
  const pruned = await prune(db, 'bts', policy.keepBtsMonths, dataDirectory)
    + await prune(db, 'mrairspace', policy.keepMrAirspaceQuarters, dataDirectory)
  if (!policy.autoInstall) return { pruned, queued: 0 }

  const btsCutoff = policy.keepBtsMonths > 0 ? monthStart(now, policy.keepBtsMonths - 1) : null
  const quarterCutoff = policy.keepMrAirspaceQuarters > 0 ? monthStart(now, policy.keepMrAirspaceQuarters * 3 - 1) : null
  const queued = await queueAvailable(db, 'bts', btsCutoff)
    + await queueAvailable(db, 'mrairspace', quarterCutoff)
  return { pruned, queued }
}
