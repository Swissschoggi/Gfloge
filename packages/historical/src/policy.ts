// Admin policy for historical dataset retention and automatic installation.
// Stored in instance_settings so it applies to the whole instance.

import { eq } from 'drizzle-orm'
import { instanceSettings } from '@gfloge/db'
import type { Db } from '@gfloge/db'

const POLICY_KEY = 'historical_policy'
const GB = 1024 * 1024 * 1024

export type HistoricalPolicy = {
  /** Queue newly discovered datasets inside the retention window. */
  autoInstall: boolean
  /** 0 keeps every installed BTS month. */
  keepBtsMonths: number
  /** 0 keeps every installed MrAirspace quarter. */
  keepMrAirspaceQuarters: number
  /** null disables the soft budget. */
  diskBudgetBytes: number | null
}

export const DEFAULT_HISTORICAL_POLICY: HistoricalPolicy = {
  autoInstall: false,
  keepBtsMonths: 12,
  keepMrAirspaceQuarters: 4,
  diskBudgetBytes: 50 * GB,
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const number = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.min(max, Math.max(min, Math.round(number)))
}

export async function readHistoricalPolicy(db: Db): Promise<HistoricalPolicy> {
  const row = (await db.select().from(instanceSettings).where(eq(instanceSettings.key, POLICY_KEY)).limit(1))[0]
  const value = (row?.value ?? {}) as Partial<HistoricalPolicy>
  const hasBudget = Object.prototype.hasOwnProperty.call(value, 'diskBudgetBytes')
  const budget = value.diskBudgetBytes
  return {
    autoInstall: typeof value.autoInstall === 'boolean' ? value.autoInstall : DEFAULT_HISTORICAL_POLICY.autoInstall,
    keepBtsMonths: clampInt(value.keepBtsMonths, DEFAULT_HISTORICAL_POLICY.keepBtsMonths, 0, 120),
    keepMrAirspaceQuarters: clampInt(value.keepMrAirspaceQuarters, DEFAULT_HISTORICAL_POLICY.keepMrAirspaceQuarters, 0, 40),
    diskBudgetBytes:
      !hasBudget
        ? DEFAULT_HISTORICAL_POLICY.diskBudgetBytes
        : budget === null
          ? null
          : typeof budget === 'number' && Number.isFinite(budget) && budget >= 0
            ? Math.round(budget)
            : DEFAULT_HISTORICAL_POLICY.diskBudgetBytes,
  }
}

export async function writeHistoricalPolicy(db: Db, input: HistoricalPolicy): Promise<HistoricalPolicy> {
  const policy: HistoricalPolicy = {
    autoInstall: input.autoInstall === true,
    keepBtsMonths: clampInt(input.keepBtsMonths, DEFAULT_HISTORICAL_POLICY.keepBtsMonths, 0, 120),
    keepMrAirspaceQuarters: clampInt(input.keepMrAirspaceQuarters, DEFAULT_HISTORICAL_POLICY.keepMrAirspaceQuarters, 0, 40),
    diskBudgetBytes:
      input.diskBudgetBytes === null || input.diskBudgetBytes === undefined
        ? null
        : Math.max(0, Math.round(input.diskBudgetBytes)),
  }
  await db
    .insert(instanceSettings)
    .values({ key: POLICY_KEY, value: policy })
    .onConflictDoUpdate({ target: instanceSettings.key, set: { value: policy, updatedAt: new Date() } })
  return policy
}

export { GB }
