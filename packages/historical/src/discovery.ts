// Discover new historical datasets without shipping a new app release.
// - BTS: probe the predictable monthly archive URLs.
// - MrAirspace: read the public GitHub releases API.
//
// The worker runs this at most once a day (or on demand from Settings). A
// manual "check for updates" forces it immediately.

import { eq } from 'drizzle-orm'
import { historicalDatasets, instanceSettings } from '@gfloge/db'
import type { Db } from '@gfloge/db'
import { btsDataset } from './catalog.js'
import { seedCatalog } from './catalog.js'

const STATE_KEY = 'historical_catalog_state'
const GITHUB_RELEASES = 'https://api.github.com/repos/MrAirspace/aircraft-flight-schedules/releases?per_page=20'
const USER_AGENT = 'Gfloge/0.1 (+https://github.com/Swissschoggi/Gfloge)'
const DAY_MS = 24 * 60 * 60 * 1000
const RETRY_AFTER_ERROR_MS = 60 * 60 * 1000

export type HistoricalCatalogState = {
  lastCheckedAt: string | null
  errors: string[]
}

export type CatalogSyncResult = HistoricalCatalogState & {
  skipped: boolean
  discovered: number
}

type Probe = { state: 'available' | 'missing' | 'error'; sizeBytes: number | null }

type GhRelease = {
  tag_name?: string
  draft?: boolean
  prerelease?: boolean
  published_at?: string | null
  assets?: Array<{ name?: string; size?: number; browser_download_url?: string }>
}

export async function readCatalogState(db: Db): Promise<HistoricalCatalogState> {
  const row = (await db.select().from(instanceSettings).where(eq(instanceSettings.key, STATE_KEY)).limit(1))[0]
  const value = (row?.value ?? {}) as Partial<HistoricalCatalogState>
  return {
    lastCheckedAt: typeof value.lastCheckedAt === 'string' ? value.lastCheckedAt : null,
    errors: Array.isArray(value.errors) ? value.errors.filter((entry): entry is string => typeof entry === 'string') : [],
  }
}

async function writeCatalogState(db: Db, state: HistoricalCatalogState): Promise<void> {
  await db
    .insert(instanceSettings)
    .values({ key: STATE_KEY, value: state })
    .onConflictDoUpdate({ target: instanceSettings.key, set: { value: state, updatedAt: new Date() } })
}

export async function syncCatalog(
  db: Db,
  options: { force?: boolean; fetcher?: typeof fetch; now?: Date } = {}
): Promise<CatalogSyncResult> {
  const fetcher = options.fetcher ?? fetch
  const now = options.now ?? new Date()
  const previous = await readCatalogState(db)
  if (!options.force && previous.lastCheckedAt) {
    const age = now.getTime() - new Date(previous.lastCheckedAt).getTime()
    const interval = previous.errors.length ? RETRY_AFTER_ERROR_MS : DAY_MS
    if (Number.isFinite(age) && age >= 0 && age < interval) {
      return { ...previous, skipped: true, discovered: 0 }
    }
  }

  await seedCatalog(db)
  const errors: string[] = []
  let discovered = 0
  try {
    discovered += await discoverBts(db, fetcher, now)
  } catch (error) {
    errors.push(`BTS discovery failed: ${error instanceof Error ? error.message : String(error)}`)
  }
  try {
    discovered += await discoverMrAirspace(db, fetcher, now)
  } catch (error) {
    errors.push(`MrAirspace discovery failed: ${error instanceof Error ? error.message : String(error)}`)
  }
  const state: HistoricalCatalogState = { lastCheckedAt: now.toISOString(), errors }
  await writeCatalogState(db, state)
  return { ...state, skipped: false, discovered }
}

async function discoverBts(db: Db, fetcher: typeof fetch, now: Date): Promise<number> {
  const rows = await db.select().from(historicalDatasets).where(eq(historicalDatasets.source, 'bts'))
  const existingByKey = new Map(rows.map((row) => [row.datasetKey, row]))
  const latestKey = rows.map((row) => row.datasetKey).sort().at(-1)
  const latest = latestKey ? new Date(`${latestKey}-01T00:00:00.000Z`) : now
  const start = new Date(Date.UTC(latest.getUTCFullYear(), latest.getUTCMonth() - 2, 1))
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1))
  let probes = 0
  let discovered = 0
  for (let cursor = start; cursor <= end; cursor = new Date(Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth() + 1, 1))) {
    if (probes >= 6) break
    const key = cursor.toISOString().slice(0, 7)
    const existing = existingByKey.get(key)
    const checkedAt = new Date()
    if (existing && ['installed', 'queued', 'downloading', 'verifying'].includes(existing.status)) {
      await db.update(historicalDatasets).set({ lastCheckedAt: checkedAt, updatedAt: checkedAt }).where(eq(historicalDatasets.id, existing.id))
      continue
    }

    const base = btsDataset(key)
    const expectedAt = new Date(Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth() + 2, 1))
    if (!existing && expectedAt > now) {
      await insertExpected(db, base, expectedAt, checkedAt)
      discovered += 1
      continue
    }

    probes += 1
    const probe = await probeRemote(base.downloadUrl, fetcher)
    if (probe.state === 'available') {
      if (existing) {
        await db.update(historicalDatasets).set({
          sizeBytes: probe.sizeBytes ?? existing.sizeBytes,
          status: existing.status === 'expected' ? 'available' : existing.status,
          error: existing.status === 'expected' ? null : existing.error,
          nextExpectedAt: null,
          lastCheckedAt: checkedAt,
          updatedAt: checkedAt,
        }).where(eq(historicalDatasets.id, existing.id))
      } else {
        await db.insert(historicalDatasets).values({
          ...base,
          sizeBytes: probe.sizeBytes,
          status: 'available',
          lastCheckedAt: checkedAt,
        }).onConflictDoNothing()
        discovered += 1
      }
    } else if (probe.state === 'missing') {
      if (existing) {
        await db.update(historicalDatasets).set({ lastCheckedAt: checkedAt, nextExpectedAt: expectedAt, updatedAt: checkedAt }).where(eq(historicalDatasets.id, existing.id))
      } else {
        await insertExpected(db, base, expectedAt, checkedAt)
        discovered += 1
      }
    } else if (existing) {
      await db.update(historicalDatasets).set({ lastCheckedAt: checkedAt, updatedAt: checkedAt }).where(eq(historicalDatasets.id, existing.id))
    }
  }
  return discovered
}

async function insertExpected(
  db: Db,
  base: ReturnType<typeof btsDataset> | {
    source: 'mrairspace'
    datasetKey: string
    title: string
    releaseTag: string
    assetName: string
    downloadUrl: string
    sizeBytes: number | null
    sha256: string | null
    dateStart: string
    dateEnd: string
    license: string
    attribution: string
  },
  expectedAt: Date,
  checkedAt: Date
): Promise<void> {
  await db.insert(historicalDatasets).values({
    ...base,
    status: 'expected',
    nextExpectedAt: expectedAt,
    lastCheckedAt: checkedAt,
  }).onConflictDoNothing()
}

async function probeRemote(url: string, fetcher: typeof fetch): Promise<Probe> {
  const headers = { 'user-agent': USER_AGENT, accept: '*/*' }
  try {
    const head = await fetcher(url, { method: 'HEAD', headers, signal: AbortSignal.timeout(10_000) })
    if (head.ok) return { state: 'available', sizeBytes: contentLength(head) }
    if (head.status === 404) return { state: 'missing', sizeBytes: null }
    if (![403, 405, 501].includes(head.status)) return { state: 'error', sizeBytes: null }
  } catch {
    return { state: 'error', sizeBytes: null }
  }

  try {
    const range = await fetcher(url, { headers: { ...headers, range: 'bytes=0-0' }, signal: AbortSignal.timeout(10_000) })
    if (range.status === 404) return { state: 'missing', sizeBytes: null }
    if (!range.ok && range.status !== 206) return { state: 'error', sizeBytes: null }
    const rangeTotal = range.headers.get('content-range')?.split('/')[1]
    return { state: 'available', sizeBytes: rangeTotal ? Number(rangeTotal) : contentLength(range) }
  } catch {
    return { state: 'error', sizeBytes: null }
  }
}

function contentLength(response: Response): number | null {
  const value = response.headers.get('content-length')
  if (!value) return null
  const number = Number(value)
  return Number.isFinite(number) && number > 0 ? number : null
}

async function discoverMrAirspace(db: Db, fetcher: typeof fetch, now: Date): Promise<number> {
  const response = await fetcher(GITHUB_RELEASES, {
    headers: { 'user-agent': USER_AGENT, accept: 'application/vnd.github+json' },
    signal: AbortSignal.timeout(10_000),
  })
  if (!response.ok) throw new Error(`GitHub releases returned HTTP ${response.status}`)
  const releases = (await response.json()) as GhRelease[]
  const existing = await db.select().from(historicalDatasets).where(eq(historicalDatasets.source, 'mrairspace'))
  const existingByKey = new Map(existing.map((row) => [row.datasetKey, row]))
  let discovered = 0
  let latestQuarter: { year: number; quarter: number } | null = null

  for (const release of releases) {
    if (release.draft || release.prerelease) continue
    const match = (release.tag_name ?? '').match(/aircraft_flight_schedules_(\d{4})_quarter([1-4])/i)
    if (!match) continue
    const year = Number(match[1])
    const quarter = Number(match[2])
    const dates = quarterDates(year, quarter)
    const asset = (release.assets ?? []).find((entry) => /\.parquet$/i.test(entry.name ?? '') && /detailed/i.test(entry.name ?? ''))
      ?? (release.assets ?? []).find((entry) => /\.parquet$/i.test(entry.name ?? ''))
    if (!asset?.browser_download_url) continue
    const key = `${year}_Q${quarter}`
    const row = existingByKey.get(key)
    const checkedAt = new Date()
    const values = {
      title: `Aircraft Flight Schedules ${year} Q${quarter} (detailed)`,
      releaseTag: `aircraft_flight_schedules_${year}_quarter${quarter}`,
      assetName: asset.name ?? `${year}_Q${quarter}_detailed_github.parquet`,
      downloadUrl: asset.browser_download_url,
      sizeBytes: asset.size ?? null,
      dateStart: dates.start,
      dateEnd: dates.end,
      license: 'ODbL',
      attribution: 'MrAirspace / adsblol initiative',
      lastCheckedAt: checkedAt,
      updatedAt: checkedAt,
    }
    if (row) {
      await db.update(historicalDatasets).set({
        ...values,
        status: row.status === 'expected' ? 'available' : row.status,
        error: row.status === 'expected' ? null : row.error,
        nextExpectedAt: null,
        sha256: row.sha256,
      }).where(eq(historicalDatasets.id, row.id))
    } else {
      await db.insert(historicalDatasets).values({
        source: 'mrairspace',
        datasetKey: key,
        ...values,
        sha256: null,
        status: 'available',
      }).onConflictDoNothing()
      discovered += 1
    }
    if (!latestQuarter || year > latestQuarter.year || (year === latestQuarter.year && quarter > latestQuarter.quarter)) {
      latestQuarter = { year, quarter }
    }
  }

  const expected = latestQuarter
    ? nextQuarter(latestQuarter.year, latestQuarter.quarter)
    : nextQuarter(now.getUTCFullYear(), Math.floor(now.getUTCMonth() / 3) + 1)
  if (expected && !existingByKey.has(`${expected.year}_Q${expected.quarter}`)) {
    const dates = quarterDates(expected.year, expected.quarter)
    const expectedAt = new Date(new Date(`${dates.end}T00:00:00.000Z`).getTime() + 45 * DAY_MS)
    await insertExpected(db, {
      source: 'mrairspace',
      datasetKey: `${expected.year}_Q${expected.quarter}`,
      title: `Aircraft Flight Schedules ${expected.year} Q${expected.quarter} (detailed)`,
      releaseTag: `aircraft_flight_schedules_${expected.year}_quarter${expected.quarter}`,
      assetName: `${expected.year}_Q${expected.quarter}_detailed_github.parquet`,
      downloadUrl: 'https://github.com/MrAirspace/aircraft-flight-schedules/releases',
      sizeBytes: null,
      sha256: null,
      dateStart: dates.start,
      dateEnd: dates.end,
      license: 'ODbL',
      attribution: 'MrAirspace / adsblol initiative',
    }, expectedAt, new Date())
    discovered += 1
  }
  return discovered
}

function quarterDates(year: number, quarter: number): { start: string; end: string } {
  const startMonth = (quarter - 1) * 3
  const start = new Date(Date.UTC(year, startMonth, 1))
  const end = new Date(Date.UTC(year, startMonth + 3, 0))
  return { start: start.toISOString().slice(0, 10), end: end.toISOString().slice(0, 10) }
}

function nextQuarter(year: number, quarter: number): { year: number; quarter: number } {
  return quarter >= 4 ? { year: year + 1, quarter: 1 } : { year, quarter: quarter + 1 }
}

export { quarterDates }
