import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { eq, or } from 'drizzle-orm'
import { mkdir, unlink, writeFile } from "node:fs/promises"
import path from 'node:path'
import { airports, airlines, historicalDatasets, manualFlights, userFlights } from '@gfloge/db'
import { distanceKm, utcDateKey } from '@gfloge/shared'
import { claimDataset, dataDir, listDatasets, mergeCoverage, readCatalogState, readHistoricalPolicy, removeDataset, seedCatalog, sourceLabel, syncCatalog, writeHistoricalPolicy, type HistoricalPolicy } from '@gfloge/historical'
import { searchHistorical } from '../historical/query.js'

export function registerHistoricalRoutes(app: FastifyInstance): void {
  const db = app.db

  function requireAdmin(req: FastifyRequest, reply: FastifyReply): boolean {
    if ((req.user as { role?: string } | undefined)?.role === 'admin') return true
    void reply.code(403).send({ error: { code: 'forbidden', message: 'Only administrators can manage historical datasets.' } })
    return false
  }

  app.get('/api/v1/historical/datasets', async (req, reply) => {
    if (!requireAdmin(req, reply)) return
    await seedCatalog(db)
    return { datasets: await listDatasets(db) }
  })

  app.get('/api/v1/historical/status', async (req, reply) => {
    if (!requireAdmin(req, reply)) return
    await seedCatalog(db)
    const datasets = await listDatasets(db)
    const installed = datasets.filter((dataset) => dataset.status === 'installed')
    const coverage = mergeCoverage(installed.map((dataset) => ({
      source: dataset.source,
      dateStart: dataset.dateStart,
      dateEnd: dataset.dateEnd,
    })))
    const count = (status: string) => datasets.filter((dataset) => dataset.status === status).length
    const totalBytes = installed.reduce((sum, dataset) => sum + (dataset.diskBytes ?? dataset.sizeBytes ?? 0), 0)
    const stalledBefore = new Date(Date.now() - 30 * 60 * 1000)
    return {
      summary: {
        installed: installed.length,
        available: count('available'),
        expected: count('expected'),
        queued: count('queued'),
        downloading: count('downloading'),
        verifying: count('verifying'),
        failed: count('failed'),
        blocked: count('blocked'),
        missing: count('missing'),
        stalled: datasets.filter((dataset) => (dataset.status === 'downloading' || dataset.status === 'verifying') && (dataset.heartbeatAt ?? dataset.updatedAt) < stalledBefore).length,
        totalBytes,
        coverage: coverage.map((entry) => ({ ...entry, label: sourceLabel(entry.source) })),
      },
      policy: await readHistoricalPolicy(db),
      catalog: await readCatalogState(db),
      datasets,
    }
  })

  app.put('/api/v1/historical/policy', async (req, reply) => {
    if (!requireAdmin(req, reply)) return
    const body = (req.body ?? {}) as Partial<HistoricalPolicy>
    if (typeof body.autoInstall !== 'boolean'
      || !Number.isFinite(Number(body.keepBtsMonths))
      || !Number.isFinite(Number(body.keepMrAirspaceQuarters))
      || (body.diskBudgetBytes !== null && !Number.isFinite(Number(body.diskBudgetBytes)))) {
      return reply.code(400).send({ error: { code: 'validation', message: 'Provide autoInstall, keepBtsMonths, keepMrAirspaceQuarters and diskBudgetBytes (or null).' } })
    }
    return { policy: await writeHistoricalPolicy(db, {
      autoInstall: body.autoInstall,
      keepBtsMonths: Number(body.keepBtsMonths),
      keepMrAirspaceQuarters: Number(body.keepMrAirspaceQuarters),
      diskBudgetBytes: body.diskBudgetBytes === null ? null : Number(body.diskBudgetBytes),
    }) }
  })

  app.post('/api/v1/historical/catalog/check', async (req, reply) => {
    if (!requireAdmin(req, reply)) return
    return { catalog: await syncCatalog(db, { force: true }) }
  })

  app.post('/api/v1/historical/datasets/:id/download', async (req, reply) => {
    if (!requireAdmin(req, reply)) return
    const id = String((req.params as Record<string, string>).id)
    const dataset = (await db.select().from(historicalDatasets).where(eq(historicalDatasets.id, id)).limit(1))[0]
    if (!dataset) return reply.code(404).send({ error: { code: 'not_found', message: 'No dataset with that id.' } })
    const claim = await claimDataset(db, id)
    if (!claim.ok) {
      const code = claim.status === 'installed' ? 200 : 409
      return reply.code(code).send({ error: { code: claim.status, message: claim.message } })
    }
    const directory = dataDir()
    try {
      await mkdir(path.join(directory, 'historical'), { recursive: true })
      const probe = path.join(directory, 'historical', '.write-test')
      await writeFile(probe, 'ok')
      await unlink(probe)
    } catch (err) {
      await db.update(historicalDatasets).set({ status: 'failed', error: `Cannot create storage directory: ${err instanceof Error ? err.message : err}`, updatedAt: new Date() }).where(eq(historicalDatasets.id, id))
      return reply.code(500).send({ error: { code: 'storage_unwritable', message: 'The dataset storage directory is not writable. Check GF_HISTORICAL_DATA_DIR and container permissions.' } })
    }
    // The worker owns the download loop. This endpoint only claims the row;
    // the worker picks it up within its next tick and resumes any .part file.
    return reply.code(202).send({ started: true, message: 'Download queued for the worker.' })
  })

  app.get('/api/v1/historical/datasets/:id/status', async (req, reply) => {
    if (!requireAdmin(req, reply)) return
    const id = String((req.params as Record<string, string>).id)
    const dataset = (await db.select().from(historicalDatasets).where(eq(historicalDatasets.id, id)).limit(1))[0]
    if (!dataset) return reply.code(404).send({ error: { code: 'not_found', message: 'No dataset with that id.' } })
    return { dataset }
  })

  app.delete('/api/v1/historical/datasets/:id', async (req, reply) => {
    if (!requireAdmin(req, reply)) return
    const id = String((req.params as Record<string, string>).id)
    const dataset = (await db.select().from(historicalDatasets).where(eq(historicalDatasets.id, id)).limit(1))[0]
    if (!dataset) return reply.code(404).send({ error: { code: 'not_found', message: 'No dataset with that id.' } })
    await removeDataset(db, id)
    return { ok: true }
  })

  app.post('/api/v1/historical/search', async (req, reply) => {
    const body = req.body as { flightNumber?: unknown; date?: unknown }
    const flightNumber = typeof body?.flightNumber === 'string' ? body.flightNumber : ''
    const date = typeof body?.date === 'string' ? body.date : ''
    if (!flightNumber || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      return reply.code(400).send({ error: { code: 'validation', message: 'Enter a flight number and a date in YYYY-MM-DD form.' } })
    }
    return searchHistorical(db, flightNumber, date)
  })

  app.post('/api/v1/historical/save', async (req, reply) => {
    const body = req.body as { flightNumber?: unknown; date?: unknown; candidate?: unknown }
    const flightNumber = typeof body?.flightNumber === 'string' ? body.flightNumber : ''
    const date = typeof body?.date === 'string' ? body.date : ''
    const candidate = (body?.candidate ?? null) as Record<string, unknown> | null
    if (!flightNumber || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !candidate) {
      return reply.code(400).send({ error: { code: 'validation', message: 'Choose one candidate from the search results.' } })
    }
    const userId = req.user!.id
    let depAirport: typeof airports.$inferSelect | null = null
    if (candidate.departureAirport) {
      depAirport = (await db.select().from(airports).where(eq(airports.icao, String(candidate.departureAirport))).limit(1))[0] ?? null
      if (!depAirport) depAirport = (await db.select().from(airports).where(eq(airports.iata, String(candidate.departureAirport).slice(0, 3))).limit(1))[0] ?? null
    }
    let arrAirport: typeof airports.$inferSelect | null = null
    if (candidate.arrivalAirport) {
      arrAirport = (await db.select().from(airports).where(eq(airports.icao, String(candidate.arrivalAirport))).limit(1))[0] ?? null
      if (!arrAirport) arrAirport = (await db.select().from(airports).where(eq(airports.iata, String(candidate.arrivalAirport).slice(0, 3))).limit(1))[0] ?? null
    }
    if (!depAirport || !arrAirport) {
      return reply.code(400).send({ error: { code: 'validation', message: 'The selected historical flight references airports that are not in the reference data yet.' } })
    }
    let airlineId: string | null = null
    if (typeof candidate.airlineIcao === 'string') {
      const code = candidate.airlineIcao.toUpperCase()
      const rows = await db.select({ id: airlines.id }).from(airlines).where(or(eq(airlines.icao, code), eq(airlines.iata, code))).limit(1)
      airlineId = rows[0]?.id ?? null
    }
    const depRaw = typeof candidate.departureTimeUtc === 'string' ? candidate.departureTimeUtc : ''
    const arrRaw = typeof candidate.arrivalTimeUtc === 'string' ? candidate.arrivalTimeUtc : ''
    if (!depRaw || !arrRaw) {
      return reply.code(409).send({ error: { code: 'candidate_incomplete', message: 'The historical observation has no complete pair of times. Enter the missing journey details manually.' } })
    }
    const depUtc = parseHistoricalUtc(depRaw)
    const arrUtc = parseHistoricalUtc(arrRaw)
    if (!depUtc || !arrUtc || arrUtc <= depUtc) {
      return reply.code(400).send({ error: { code: 'invalid_candidate_time', message: 'The historical dataset returned invalid departure or arrival times.' } })
    }
    const [manual] = await db.insert(manualFlights).values({
      userId,
      airlineId,
      flightNumber,
      departureAirportId: depAirport.id,
      arrivalAirportId: arrAirport.id,
      scheduledDeparture: depUtc,
      scheduledArrival: arrUtc,
      depDateKey: utcDateKey(depUtc),
      distanceKm: Math.round(distanceKm(depAirport, arrAirport)),
    }).returning({ id: manualFlights.id })
    const [relation] = await db.insert(userFlights).values({
      userId,
      manualFlightId: manual!.id,
      role: 'logged',
      loggedState: 'flown',
      source: 'import',
      note: `Imported from ${String(candidate.source)} ${String(candidate.datasetKey)} (historical dataset).`,
    }).returning({ id: userFlights.id })
    return { userFlightId: relation!.id, manualFlightId: manual!.id }
  })
}

function parseHistoricalUtc(value: string): Date | null {
  const normalized = value.trim().replace(' ', 'T')
  const date = new Date(/[zZ]|[+-]\d\d:\d\d$/.test(normalized) ? normalized : `${normalized}Z`)
  return Number.isFinite(date.getTime()) ? date : null
}
