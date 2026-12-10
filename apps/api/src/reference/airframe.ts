// Airframe enrichment via adsbdb. Key-less, cached in provider_cache, and
// persisted into the shared aircraft/aircraft_types tables so flight reads and
// stats can use it without another network call.

import { and, eq, isNull, sql } from 'drizzle-orm'
import { aircraft, aircraftTypes, flights, manualFlights, providerCache } from '@gfloge/db'
import type { Db } from '@gfloge/db'
import { lookupAdsbdbAircraft, type AdsbdbAirframe } from '../providers/adsbdb.js'

const FOUND_TTL_SECONDS = 30 * 24 * 60 * 60
const NOT_FOUND_TTL_SECONDS = 24 * 60 * 60

type CachedAirframe = { found: true; aircraft: AdsbdbAirframe } | { found: false }

/**
 * Look up an airframe and persist what adsbdb knows. Network and provider
 * failures are non-fatal: callers keep the registration they already have.
 */
export async function enrichAircraft(
  db: Db,
  rawLookup: string,
  fetcher: typeof fetch = fetch
): Promise<AdsbdbAirframe | null> {
  const lookup = rawLookup.trim().toUpperCase()
  if (!lookup) return null

  const key = `adsbdb:aircraft:${lookup}`
  const cached = await readCache(db, key)
  if (cached) return cached.found ? cached.aircraft : null

  const result = await lookupAdsbdbAircraft(lookup, fetcher)
  if (result.state === 'found' && result.aircraft) {
    await writeCache(db, key, { found: true, aircraft: result.aircraft }, FOUND_TTL_SECONDS)
    await persistAirframe(db, result.aircraft)
    return result.aircraft
  }
  if (result.state === 'not_found') {
    await writeCache(db, key, { found: false }, NOT_FOUND_TTL_SECONDS)
  }
  return null
}

async function readCache(db: Db, key: string): Promise<CachedAirframe | null> {
  const row = (await db.select().from(providerCache).where(eq(providerCache.key, key)).limit(1))[0]
  if (!row) return null
  const ageSeconds = (Date.now() - row.fetchedAt.getTime()) / 1000
  if (ageSeconds > row.ttlSeconds) return null
  return row.payload as CachedAirframe
}

async function writeCache(db: Db, key: string, payload: CachedAirframe, ttlSeconds: number): Promise<void> {
  await db
    .insert(providerCache)
    .values({ key, payload, ttlSeconds, fetchedAt: new Date() })
    .onConflictDoUpdate({
      target: providerCache.key,
      set: { payload, ttlSeconds, fetchedAt: new Date(), hits: 0 },
    })
}

async function persistAirframe(db: Db, airframe: AdsbdbAirframe): Promise<void> {
  const registration = airframe.registration?.trim().toUpperCase() ?? null
  let typeRow = airframe.icaoType
    ? (await db.select().from(aircraftTypes).where(eq(aircraftTypes.icaoType, airframe.icaoType)).limit(1))[0]
    : airframe.typeName
      ? (await db.select().from(aircraftTypes).where(eq(aircraftTypes.name, airframe.typeName)).limit(1))[0]
      : undefined

  if (!typeRow && (airframe.icaoType || airframe.typeName)) {
    const inserted = await db
      .insert(aircraftTypes)
      .values({
        icaoType: airframe.icaoType,
        iataType: null,
        manufacturer: airframe.manufacturer ?? '',
        name: airframe.typeName ?? airframe.icaoType ?? 'Unknown aircraft type',
        family: null,
        source: 'adsbdb',
      })
      .returning()
    typeRow = inserted[0]
  }

  if (!registration) return
  await db
    .insert(aircraft)
    .values({
      registration,
      hexIcao: airframe.hexIcao,
      aircraftTypeId: typeRow?.id ?? null,
      registeredOwner: airframe.owner,
      registeredOwnerCountry: airframe.ownerCountry,
      source: 'adsbdb',
      fetchedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: aircraft.registration,
      set: {
        hexIcao: airframe.hexIcao,
        aircraftTypeId: typeRow?.id ?? null,
        registeredOwner: airframe.owner,
        registeredOwnerCountry: airframe.ownerCountry,
        source: 'adsbdb',
        fetchedAt: new Date(),
      },
    })

  if (!typeRow) return
  await db
    .update(flights)
    .set({ aircraftTypeId: typeRow.id })
    .where(and(sql`upper(${flights.aircraftRegistration}) = ${registration}`, isNull(flights.aircraftTypeId)))
  await db
    .update(manualFlights)
    .set({ aircraftTypeId: typeRow.id, updatedAt: new Date() })
    .where(and(sql`upper(${manualFlights.aircraftRegistration}) = ${registration}`, isNull(manualFlights.aircraftTypeId)))
}
