// Historical lookup: DuckDB over installed Parquet files. No separate server;
// embedded DuckDB only. Returns candidates, never auto-selects one.
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { eq, inArray, or, sql } from 'drizzle-orm'
import { historicalDatasets, airlines, airports, refAirlines, refAirports } from '@gfloge/db'
import { formatCoverage, mergeCoverage, sourceLabel } from '@gfloge/historical'
import type { Db } from '@gfloge/db'
import { toLocalIso, localToUtc } from '@gfloge/shared'

export type HistoricalCandidate = {
  datasetKey: string
  source: string
  callsign: string
  airlineIcao: string | null
  registration: string | null
  aircraftType: string | null
  aircraftTypeDetail: string | null
  departureAirport: string | null // ICAO
  arrivalAirport: string | null // ICAO
  departureIata: string | null
  arrivalIata: string | null
  departureAirportName: string | null
  arrivalAirportName: string | null
  trackOriginLat: number | null
  trackOriginLon: number | null
  trackDestinationLat: number | null
  trackDestinationLon: number | null
  departureTimeUtc: string | null
  arrivalTimeUtc: string | null
  routeValidation: string | null
  datasetKeys: string[]
  license: string
  attribution: string
  status: 'arrived' | 'cancelled' | 'diverted' | null
}

export type HistoricalSearchCriteria = {
  date: string
  callsigns?: string[]
  airlineCodes?: string[]
  departureCodes?: string[]
  arrivalCodes?: string[]
  registration?: string
  departureTime?: string
  timeWindowMinutes?: number
}

export type HistoricalSearchResult = {
  duckdbAvailable: boolean
  covered: boolean
  candidates: HistoricalCandidate[]
  note: string
}

const requireDuckdb = createRequire(import.meta.url)

function duckdbAvailable(): boolean {
  try {
    requireDuckdb('duckdb')
    return true
  } catch {
    return false
  }
}

async function installedDatasets(db: Db, date: string): Promise<Array<{ id: string; localPath: string; datasetKey: string; source: string }>> {
  const rows = await db.select().from(historicalDatasets).where(eq(historicalDatasets.status, 'installed'))
  return rows
    .filter((r) => r.localPath && r.dateStart <= date && r.dateEnd >= date)
    .map((r) => ({ id: r.id, localPath: r.localPath!, datasetKey: r.datasetKey, source: r.source }))
}

export async function searchHistorical(
  db: Db,
  flightNumber: string,
  date: string
): Promise<{ duckdbAvailable: boolean; candidates: HistoricalCandidate[]; note: string }> {
  const result = await searchHistoricalCriteria(db, { date, callsigns: await flightCallsigns(db, flightNumber) })
  return { duckdbAvailable: result.duckdbAvailable, candidates: result.candidates, note: result.note }
}

type RawCandidate = {
  datasetKey: string
  source: string
  format: 'mrairspace' | 'bts'
  row: Record<string, unknown>
  depIcao: string | null
  arrIcao: string | null
  depIata: string | null
  arrIata: string | null
}

type AirportRef = { icao: string | null; iata: string | null; name: string; tz: string | null }
type AirlineRef = { icao: string | null; iata: string | null; name: string }

export function flightNumberSuffix(code: string): string | null {
  const match = compactCode(code).match(/^[A-Z]+(\d+[A-Z]?)$/)
  return match?.[1] ?? null
}

export async function searchHistoricalCriteria(db: Db, criteria: HistoricalSearchCriteria): Promise<HistoricalSearchResult> {
  if (!duckdbAvailable()) {
    return { duckdbAvailable: false, covered: false, candidates: [], note: 'DuckDB binding is not installed on this host, so installed Parquet datasets cannot be queried.' }
  }
  // Dynamic require is intentional here: duckdb is an optional native binding.
  const duckdb = requireDuckdb('duckdb')
  const datasets = await installedDatasets(db, criteria.date)
  if (datasets.length === 0) {
    const installed = await db
      .select({ source: historicalDatasets.source, dateStart: historicalDatasets.dateStart, dateEnd: historicalDatasets.dateEnd })
      .from(historicalDatasets)
      .where(eq(historicalDatasets.status, 'installed'))
    const coverage = mergeCoverage(installed)
    const note = coverage.length
      ? `No installed historical dataset covers ${criteria.date}. Installed coverage: ${coverage.map((entry) => `${sourceLabel(entry.source)} ${formatCoverage(entry.ranges)}`).join('; ')}. This is not a negative flight search.`
      : 'No historical datasets are installed. This is not a negative flight search; install a dataset in Settings or enter the flight manually.'
    return { duckdbAvailable: true, covered: false, candidates: [], note }
  }

  const start = new Date(`${criteria.date}T00:00:00.000Z`)
  start.setUTCDate(start.getUTCDate() - 1)
  const end = new Date(`${criteria.date}T00:00:00.000Z`)
  end.setUTCDate(end.getUTCDate() + 2)
  const windowStart = start.toISOString().slice(0, 10)
  const windowEnd = end.toISOString().slice(0, 10)
  const rawCandidates: RawCandidate[] = []
  for (const dataset of datasets) {
    if (!existsSync(dataset.localPath)) continue
    if (dataset.source === 'bts') {
      const rows = await queryBtsCriteria(duckdb, dataset.localPath, criteria)
      for (const row of rows) {
        rawCandidates.push({
          datasetKey: dataset.datasetKey,
          source: dataset.source,
          format: 'bts',
          row,
          depIcao: null,
          arrIcao: null,
          depIata: cleanValue(row.Origin)?.toUpperCase() ?? null,
          arrIata: cleanValue(row.Dest)?.toUpperCase() ?? null,
        })
      }
      continue
    }
    const rows = await queryParquetCriteria(duckdb, dataset.localPath, criteria, windowStart, windowEnd)
    for (const row of rows) {
      const routeParts = String(row.Route_Validation_Based_on_Callsign ?? '').split(/[-/]/)
      const depIcao = extractAirport(String(row.Track_Origin_ApplicableAirports ?? '')) ?? extractAirport(routeParts[0] ?? '')
      const arrIcao = extractAirport(String(row.Track_Destination_ApplicableAirports ?? '')) ?? extractAirport(routeParts[1] ?? '')
      rawCandidates.push({ datasetKey: dataset.datasetKey, source: dataset.source, format: 'mrairspace', row, depIcao, arrIcao, depIata: null, arrIata: null })
    }
  }

  const airportCodes = [...new Set(rawCandidates.flatMap((item) => [item.depIcao, item.arrIcao, item.depIata, item.arrIata]).filter((value): value is string => !!value))]
  const airlineCodes = [...new Set(rawCandidates.map(({ row }) => (cleanValue(row.Airline) ?? cleanValue(row.Reporting_Airline))?.toUpperCase()).filter((value): value is string => !!value))]
  const [referenceAirports, legacyAirports, referenceAirlines, legacyAirlines] = await Promise.all([
    airportCodes.length ? db.select().from(refAirports).where(or(inArray(refAirports.icao, airportCodes), inArray(refAirports.iata, airportCodes))) : Promise.resolve([]),
    airportCodes.length ? db.select().from(airports).where(or(inArray(airports.icao, airportCodes), inArray(airports.iata, airportCodes))) : Promise.resolve([]),
    airlineCodes.length ? db.select().from(refAirlines).where(or(inArray(refAirlines.icao, airlineCodes), inArray(refAirlines.iata, airlineCodes))) : Promise.resolve([]),
    airlineCodes.length ? db.select().from(airlines).where(or(inArray(airlines.icao, airlineCodes), inArray(airlines.iata, airlineCodes))) : Promise.resolve([]),
  ])
  const airportByIcao = new Map<string, AirportRef>()
  const airportByIata = new Map<string, AirportRef>()
  for (const airport of [...referenceAirports, ...legacyAirports]) {
    const ref: AirportRef = { icao: airport.icao, iata: airport.iata, name: airport.name, tz: airport.tz }
    if (ref.icao) airportByIcao.set(ref.icao.toUpperCase(), ref)
    if (ref.iata) airportByIata.set(ref.iata.toUpperCase(), ref)
  }
  const airlineByIcao = new Map<string, AirlineRef>()
  const airlineByIata = new Map<string, AirlineRef>()
  for (const airline of [...referenceAirlines, ...legacyAirlines]) {
    const ref: AirlineRef = { icao: airline.icao, iata: airline.iata, name: airline.name }
    if (ref.icao) airlineByIcao.set(ref.icao.toUpperCase(), ref)
    if (ref.iata) airlineByIata.set(ref.iata.toUpperCase(), ref)
  }

  const deduped = new Map<string, HistoricalCandidate>()
  for (const item of rawCandidates) {
    const row = item.row
    let candidate: HistoricalCandidate
    let depIcao = item.depIcao
    let arrIcao = item.arrIcao

    if (item.format === 'bts') {
      const reporting = cleanValue(row.Reporting_Airline)?.toUpperCase() ?? ''
      const number = cleanValue(row.Flight_Number_Reporting_Airline) ?? ''
      const callsign = `${reporting}${number}`.trim()
      if (!callsign || !matchesCallsign(callsign, criteria)) continue
      const origin = item.depIata
      const destination = item.arrIata
      const depAirport = origin ? airportByIata.get(origin) : null
      const arrAirport = destination ? airportByIata.get(destination) : null
      depIcao = depAirport?.icao ?? null
      arrIcao = arrAirport?.icao ?? null
      if (criteria.departureCodes?.length && !criteria.departureCodes.some((code) => [origin, depIcao, depAirport?.iata].some((value) => value?.toUpperCase() === code.toUpperCase()))) continue
      if (criteria.arrivalCodes?.length && !criteria.arrivalCodes.some((code) => [destination, arrIcao, arrAirport?.iata].some((value) => value?.toUpperCase() === code.toUpperCase()))) continue
      const airline = reporting ? airlineByIata.get(reporting) ?? airlineByIcao.get(reporting) ?? null : null
      if (criteria.airlineCodes?.length && !criteria.airlineCodes.some((code) => [reporting, airline?.iata, airline?.icao].some((value) => value?.toUpperCase() === code.toUpperCase()))) continue
      const registration = cleanValue(row.Tail_Number)?.toUpperCase().replace(/[\s-]+/g, '') ?? null
      if (criteria.registration && registration !== criteria.registration.toUpperCase().replace(/[\s-]+/g, '')) continue
      const flightDate = dateKey(row.FlightDate) ?? criteria.date
      const depClock = btsClock(cleanValue(row.CRSDepTime))
      const arrClock = btsClock(cleanValue(row.CRSArrTime))
      const depInstant = depAirport?.tz && depClock ? localToUtc(`${flightDate}T${depClock}`, depAirport.tz) : null
      const arrivalDate = depClock && arrClock && arrClock <= depClock ? nextDate(flightDate) : flightDate
      const arrInstant = arrAirport?.tz && arrClock ? localToUtc(`${arrivalDate}T${arrClock}`, arrAirport.tz) : null
      if (criteria.departureTime && depAirport?.tz && !withinLocalTime(depInstant, criteria.departureTime, criteria.timeWindowMinutes ?? 90, depAirport.tz)) continue
      const cancelled = numericFlag(row.Cancelled)
      const diverted = numericFlag(row.Diverted)
      candidate = {
        datasetKey: item.datasetKey,
        datasetKeys: [item.datasetKey],
        source: item.source,
        callsign,
        airlineIcao: airline?.icao ?? (reporting || null),
        registration,
        aircraftType: cleanValue(row.Aircraft_Type),
        aircraftTypeDetail: null,
        departureAirport: depIcao ?? origin,
        arrivalAirport: arrIcao ?? destination,
        departureIata: origin,
        arrivalIata: destination,
        departureAirportName: depAirport?.name ?? null,
        arrivalAirportName: arrAirport?.name ?? null,
        trackOriginLat: null,
        trackOriginLon: null,
        trackDestinationLat: null,
        trackDestinationLon: null,
        departureTimeUtc: depInstant?.toISOString() ?? null,
        arrivalTimeUtc: arrInstant?.toISOString() ?? null,
        routeValidation: origin && destination ? `${origin}-${destination}` : null,
        license: 'Public domain (US government work)',
        attribution: 'U.S. DOT Bureau of Transportation Statistics · Reporting Carrier On-Time Performance',
        status: cancelled ? 'cancelled' : diverted ? 'diverted' : arrInstant ? 'arrived' : null,
      }
    } else {
      const departureTimeUtc = cleanValue(row.Track_Origin_DateTime_UTC)
      const arrivalTimeUtc = cleanValue(row.Track_Destination_DateTime_UTC)
      const depAirport = depIcao ? airportByIcao.get(depIcao) : null
      const arrAirport = arrIcao ? airportByIcao.get(arrIcao) : null
      if (criteria.departureCodes?.length && !criteria.departureCodes.some((code) => [depIcao, depAirport?.iata].some((value) => value?.toUpperCase() === code.toUpperCase()))) continue
      if (criteria.arrivalCodes?.length && !criteria.arrivalCodes.some((code) => [arrIcao, arrAirport?.iata].some((value) => value?.toUpperCase() === code.toUpperCase()))) continue
      const airlineIcao = cleanValue(row.Airline)?.toUpperCase() ?? null
      if (criteria.airlineCodes?.length && !criteria.airlineCodes.some((code) => code.toUpperCase() === airlineIcao || code.toUpperCase() === airlineByIcao.get(airlineIcao ?? '')?.iata?.toUpperCase())) continue
      const registration = cleanValue(row.Reg)?.toUpperCase().replace(/[\s-]+/g, '') ?? null
      if (criteria.registration && registration !== criteria.registration.toUpperCase().replace(/[\s-]+/g, '')) continue
      const departureInstant = parseHistoricalUtc(departureTimeUtc)
      const timezone = depAirport?.tz ?? 'UTC'
      if (criteria.departureTime && depAirport?.tz && !withinLocalTime(departureInstant, criteria.departureTime, criteria.timeWindowMinutes ?? 90, timezone)) continue
      const callsign = cleanValue(row.Callsign) ?? ''
      if (!matchesCallsign(callsign, criteria)) continue
      candidate = {
        datasetKey: item.datasetKey,
        datasetKeys: [item.datasetKey],
        source: item.source,
        callsign,
        airlineIcao,
        registration,
        aircraftType: cleanValue(row.AC_Type),
        aircraftTypeDetail: cleanValue(row.AC_Type_Detailed),
        departureAirport: depIcao,
        arrivalAirport: arrIcao,
        departureIata: depAirport?.iata ?? null,
        arrivalIata: arrAirport?.iata ?? null,
        departureAirportName: depAirport?.name ?? null,
        arrivalAirportName: arrAirport?.name ?? null,
        trackOriginLat: toNumber(row.Track_Origin_Lat),
        trackOriginLon: toNumber(row.Track_Origin_Lon),
        trackDestinationLat: toNumber(row.Track_Destination_Lat),
        trackDestinationLon: toNumber(row.Track_Destination_Lon),
        departureTimeUtc,
        arrivalTimeUtc,
        routeValidation: cleanValue(row.Route_Validation_Based_on_Callsign),
        license: 'ODbL',
        attribution: 'MrAirspace / adsblol initiative',
        status: arrivalTimeUtc ? 'arrived' : null,
      }
    }

    const key = [compactCode(candidate.callsign), depIcao ?? '', arrIcao ?? '', candidate.departureTimeUtc ?? '', candidate.registration ?? ''].join('|')
    const existing = deduped.get(key)
    if (existing) {
      if (!existing.datasetKeys.includes(item.datasetKey)) existing.datasetKeys.push(item.datasetKey)
      continue
    }
    deduped.set(key, candidate)
  }
  const candidates = [...deduped.values()].sort((a, b) => (a.departureTimeUtc ?? '').localeCompare(b.departureTimeUtc ?? '')).slice(0, 200)
  const datasetLabels = datasets.map((dataset) => (dataset.source === 'bts' ? `US DOT ${dataset.datasetKey}` : `ADS-B ${dataset.datasetKey}`))
  return {
    duckdbAvailable: true,
    covered: true,
    candidates,
    note: candidates.length === 0
      ? `Searched ${datasetLabels.join(', ')}. No matching observation.`
      : `${candidates.length} historical observation${candidates.length === 1 ? '' : 's'} found in ${datasetLabels.join(', ')}. Review each candidate; these are not confirmed future schedules.`,
  }
}

function addCallsignSql(expression: string, criteria: HistoricalSearchCriteria, where: string[], params: unknown[]): void {
  const callsigns = [...new Set((criteria.callsigns ?? []).map(compactCode).filter(Boolean))]
  if (!callsigns.length) return
  const suffixes = [...new Set(callsigns.map(flightNumberSuffix).filter((value): value is string => !!value))]
  const routeKnown = Boolean(criteria.departureCodes?.length || criteria.arrivalCodes?.length)
  if (routeKnown && suffixes.length) {
    where.push(`(${expression} IN (${callsigns.map(() => '?').join(',')}) OR ${suffixes.map(() => `${expression} LIKE ?`).join(' OR ')})`)
    params.push(...callsigns, ...suffixes.map((suffix) => `%${suffix}`))
    return
  }
  where.push(`${expression} IN (${callsigns.map(() => '?').join(',')})`)
  params.push(...callsigns)
}

function matchesCallsign(callsign: string, criteria: HistoricalSearchCriteria): boolean {
  if (!criteria.callsigns?.length) return true
  const compact = compactCode(callsign)
  if (criteria.callsigns.includes(compact)) return true
  // IATA/ICAO prefixes differ (CX382 vs CPA382). When a route is supplied the
  // flight-number suffix is specific enough to offer the observation as a candidate.
  if (!criteria.departureCodes?.length && !criteria.arrivalCodes?.length) return false
  return criteria.callsigns.some((code) => {
    const suffix = flightNumberSuffix(code)
    return Boolean(suffix && compact.endsWith(suffix))
  })
}

function dateKey(value: unknown): string | null {
  if (value instanceof Date) return value.toISOString().slice(0, 10)
  const text = cleanValue(value)
  return text ? text.slice(0, 10) : null
}

function btsClock(value: string | null): string | null {  if (!value) return null
  const digits = value.replace(/\D/g, '').padStart(4, '0').slice(-4)
  const hour = Number(digits.slice(0, 2))
  const minute = Number(digits.slice(2))
  if (!Number.isFinite(hour) || !Number.isFinite(minute) || hour > 23 || minute > 59) return null
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`
}

function nextDate(date: string): string {
  const value = new Date(`${date}T00:00:00.000Z`)
  value.setUTCDate(value.getUTCDate() + 1)
  return value.toISOString().slice(0, 10)
}

function numericFlag(value: unknown): boolean {
  if (value === true) return true
  const number = Number(value)
  return Number.isFinite(number) && number === 1
}

export async function queryBtsCriteria(duckdb: unknown, filePath: string, criteria: HistoricalSearchCriteria): Promise<Array<Record<string, unknown>>> {
  return new Promise((resolve, reject) => {
    type DuckDb = { connect(): DuckCon; close(cb: (err: Error | null) => void): void }
    type DuckCon = { all: (sql: string, ...args: unknown[]) => void }
    const connection = new (duckdb as { Database: new (path: string) => DuckDb }).Database(':memory:')
    const con = connection.connect()
    const where = [
      'TRY_CAST("FlightDate" AS DATE) = CAST(? AS DATE)',
    ]
    const params: unknown[] = [filePath, criteria.date]
    addCallsignSql(
      `regexp_replace(upper(concat(coalesce("Reporting_Airline", ''), coalesce("Flight_Number_Reporting_Airline", ''))), '[^A-Z0-9]', '', 'g')`,
      criteria,
      where,
      params
    )
    const addCodeFilter = (column: string, values: string[] | undefined) => {
      const codes = [...new Set((values ?? []).map((value) => value.trim().toUpperCase()).filter(Boolean))]
      if (!codes.length) return
      where.push(`upper("${column}") IN (${codes.map(() => '?').join(',')})`)
      params.push(...codes)
    }
    addCodeFilter('Origin', criteria.departureCodes)
    addCodeFilter('Dest', criteria.arrivalCodes)
    addCodeFilter('Reporting_Airline', criteria.airlineCodes)
    if (criteria.registration) {
      where.push(`regexp_replace(upper(coalesce("Tail_Number", '')), '[^A-Z0-9]', '', 'g') = ?`)
      params.push(criteria.registration.toUpperCase().replace(/[\s-]+/g, ''))
    }
    const sqlText = `SELECT * FROM read_parquet(?) WHERE ${where.join(' AND ')} LIMIT 3000`
    con.all(sqlText, ...params, (error: Error | null, rows: Array<Record<string, unknown>>) => {
      connection.close((closeError) => { if (closeError) console.error('duckdb close error', closeError) })
      if (error) reject(error)
      else resolve(rows ?? [])
    })
  })
}

function compactCode(value: string): string {
  return value.toUpperCase().replace(/[\s-]+/g, '')
}

function parseHistoricalUtc(value: string | null): Date | null {
  if (!value) return null
  const normalized = value.trim().replace(' ', 'T')
  const date = new Date(/[zZ]|[+-]\d\d:\d\d$/.test(normalized) ? normalized : `${normalized}Z`)
  return Number.isFinite(date.getTime()) ? date : null
}

function withinLocalTime(instant: Date | null, time: string, windowMinutes: number, timezone: string): boolean {
  if (!instant) return false
  const local = toLocalIso(instant, timezone).slice(11, 16)
  const [hour, minute] = local.split(':').map(Number)
  const [targetHour, targetMinute] = time.split(':').map(Number)
  const difference = Math.abs(hour! * 60 + minute! - (targetHour! * 60 + targetMinute!))
  return Math.min(difference, 1440 - difference) <= windowMinutes
}

async function flightCallsigns(db: Db, flightNumber: string): Promise<string[]> {
  const raw = compactCode(flightNumber)
  const candidates = new Set<string>([raw])
  const aliases = new Set<string>()
  for (const prefixLength of [2, 3]) {
    if (raw.length <= prefixLength) continue
    const prefix = raw.slice(0, prefixLength)
    const [reference, legacy] = await Promise.all([
      db.select({ iata: refAirlines.iata, icao: refAirlines.icao }).from(refAirlines).where(or(eq(sql`upper(${refAirlines.iata})`, prefix), eq(sql`upper(${refAirlines.icao})`, prefix))),
      db.select({ iata: airlines.iata, icao: airlines.icao }).from(airlines).where(or(eq(sql`upper(${airlines.iata})`, prefix), eq(sql`upper(${airlines.icao})`, prefix))),
    ])
    for (const airline of [...reference, ...legacy]) {
      for (const alias of [airline.iata, airline.icao]) if (alias) aliases.add(alias.toUpperCase())
    }
  }
  for (const prefix of aliases) {
    if (!raw.startsWith(prefix)) continue
    const number = raw.slice(prefix.length)
    const rows = await db.select({ icao: refAirlines.icao, iata: refAirlines.iata }).from(refAirlines)
      .where(or(eq(sql`upper(${refAirlines.iata})`, prefix), eq(sql`upper(${refAirlines.icao})`, prefix)))
    const legacyRows = await db.select({ icao: airlines.icao, iata: airlines.iata }).from(airlines)
      .where(or(eq(sql`upper(${airlines.iata})`, prefix), eq(sql`upper(${airlines.icao})`, prefix)))
    for (const airline of [...rows, ...legacyRows]) {
      for (const alias of [airline.iata, airline.icao]) {
        if (alias) candidates.add(compactCode(`${alias}${number}`))
      }
    }
  }
  return [...candidates]
}

async function queryParquetCriteria(duckdb: unknown, filePath: string, criteria: HistoricalSearchCriteria, startDate: string, endDate: string): Promise<Array<Record<string, unknown>>> {
  return new Promise((resolve, reject) => {
    type DuckDb = { connect(): DuckCon; close(cb: (err: Error | null) => void): void }
    type DuckCon = { all: (sql: string, ...args: unknown[]) => void }
    const connection = new (duckdb as { Database: new (path: string) => DuckDb }).Database(':memory:')
    const con = connection.connect()
    const where = [
      'TRY_CAST("Track_Origin_DateTime_UTC" AS TIMESTAMP) >= CAST(? AS TIMESTAMP)',
      'TRY_CAST("Track_Origin_DateTime_UTC" AS TIMESTAMP) < CAST(? AS TIMESTAMP)',
    ]
    const params: unknown[] = [filePath, `${startDate} 00:00:00`, `${endDate} 00:00:00`]
    const addCodes = (column: string, values: string[] | undefined) => {
      const normalized = [...new Set((values ?? []).map(compactCode).filter(Boolean))]
      if (!normalized.length) return
      where.push(`regexp_replace(upper(trim("${column}")), '[^A-Z0-9]', '', 'g') IN (${normalized.map(() => '?').join(',')})`)
      params.push(...normalized)
    }
    addCallsignSql(`regexp_replace(upper(trim("Callsign")), '[^A-Z0-9]', '', 'g')`, criteria, where, params)
    addCodes('Airline', criteria.airlineCodes)
    addCodes('Reg', criteria.registration ? [criteria.registration] : undefined)
    const addAirportFilter = (primary: string, values: string[] | undefined) => {
      const codes = [...new Set((values ?? []).map(compactCode).filter(Boolean))]
      if (!codes.length) return
      const alternatives = codes.flatMap(() => [
        `contains(upper(coalesce("${primary}", '')), ?)` ,
        `contains(upper(coalesce("Route_Validation_Based_on_Callsign", '')), ?)` ,
      ])
      where.push(`(${alternatives.join(' OR ')})`)
      for (const code of codes) params.push(code, code)
    }
    addAirportFilter('Track_Origin_ApplicableAirports', criteria.departureCodes)
    addAirportFilter('Track_Destination_ApplicableAirports', criteria.arrivalCodes)
    const sqlText = `SELECT * FROM read_parquet(?) WHERE ${where.join(' AND ')} LIMIT 2000`
    con.all(sqlText, ...params, (error: Error | null, rows: Array<Record<string, unknown>>) => {
      connection.close((closeError) => { if (closeError) console.error('duckdb close error', closeError) })
      if (error) reject(error)
      else resolve(rows ?? [])
    })
  })
}

function extractAirport(value: string): string | null {
  const m = value.match(/[A-Z]{3,4}/)
  return m ? m[0] : null
}

function cleanValue(value: unknown): string | null {
  if (value === null || value === undefined) return null
  const s = String(value).trim()
  if (s === '' || s === '-' || s.toLowerCase() === 'nan' || s.toLowerCase() === 'null') return null
  return s
}

function toNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}
