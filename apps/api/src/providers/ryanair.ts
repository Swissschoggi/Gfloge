// Ryanair publishes a read-only public timetable at services-api.ryanair.com
// (the same no-auth service behind their public MCP server). It covers
// Ryanair's own network and upcoming dates only. Treat it as an airline
// timetable, not a worldwide schedule source.

const ENDPOINT = 'https://services-api.ryanair.com/timtbl/3/schedules'
const CACHE_TTL_MS = 6 * 60 * 60 * 1000
const MAX_CACHE_ENTRIES = 80

type RawFlight = { carrierCode: string; number: string; departureTime: string; arrivalTime: string }
type RawDay = { day: number; flights: RawFlight[] }
type CachedMonth = { expires: number; days: RawDay[] }

const monthCache = new Map<string, CachedMonth>()

export type RyanairFlight = {
  flightNumber: string
  departureIata: string
  arrivalIata: string
  /** Local wall-clock at each airport, HH:mm. */
  departureLocalTime: string
  arrivalLocalTime: string
}

export type RyanairScheduleResult =
  | { state: 'searched'; flights: RyanairFlight[]; message: string }
  | { state: 'no_results' | 'unsupported' | 'rate_limited' | 'error'; flights: []; message: string }

function todayUtc(): string {
  return new Date().toISOString().slice(0, 10)
}

function cacheMonth(key: string, days: RawDay[]): void {
  if (monthCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = monthCache.keys().next().value
    if (oldest) monthCache.delete(oldest)
  }
  monthCache.set(key, { expires: Date.now() + CACHE_TTL_MS, days })
}

export async function searchRyanairSchedules(
  input: { departure?: string | null; arrival?: string | null; date: string },
  fetcher: typeof fetch = fetch
): Promise<RyanairScheduleResult> {
  const departure = input.departure?.trim().toUpperCase()
  const arrival = input.arrival?.trim().toUpperCase()
  if (!departure || !arrival) {
    return { state: 'unsupported', flights: [], message: 'Ryanair timetable search needs both departure and arrival airports.' }
  }
  if (!/^[A-Z]{3}$/.test(departure) || !/^[A-Z]{3}$/.test(arrival)) {
    return { state: 'unsupported', flights: [], message: 'Ryanair timetable search needs IATA airport codes.' }
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date)) {
    return { state: 'unsupported', flights: [], message: 'Ryanair timetable search needs a travel date.' }
  }
  // The public timetable is forward-looking; past dates come back empty.
  if (input.date < todayUtc()) {
    return { state: 'unsupported', flights: [], message: 'Ryanair’s public timetable only covers today and future dates.' }
  }

  const [year, month, day] = input.date.split('-').map(Number) as [number, number, number]
  const cacheKey = `${departure}-${arrival}-${year}-${String(month).padStart(2, '0')}`
  const cached = monthCache.get(cacheKey)

  let days: RawDay[]
  if (cached && cached.expires > Date.now()) {
    days = cached.days
  } else {
    const url = `${ENDPOINT}/${departure}/${arrival}/years/${year}/months/${month}`
    try {
      const response = await fetcher(url, {
        signal: AbortSignal.timeout(8_000),
        headers: { accept: 'application/json' },
      })
      if (response.status === 429) {
        return { state: 'rate_limited', flights: [], message: 'Ryanair timetable rate limit reached. Try again later.' }
      }
      if (response.status === 404) {
        return { state: 'no_results', flights: [], message: 'Ryanair has no timetable for this route.' }
      }
      if (!response.ok) {
        return { state: 'error', flights: [], message: `Ryanair timetable returned HTTP ${response.status}.` }
      }
      const body = await response.json() as { days?: RawDay[] }
      days = Array.isArray(body.days) ? body.days : []
      cacheMonth(cacheKey, days)
    } catch (cause) {
      const timeout = cause instanceof Error && (cause.name === 'TimeoutError' || cause.name === 'AbortError')
      return { state: 'error', flights: [], message: timeout ? 'Ryanair timetable did not respond within 8 seconds.' : 'Ryanair timetable could not be reached.' }
    }
  }

  const dayFlights = days.find((entry) => entry.day === day)?.flights ?? []
  const flights: RyanairFlight[] = dayFlights.map((entry) => ({
    flightNumber: `${entry.carrierCode}${entry.number}`,
    departureIata: departure,
    arrivalIata: arrival,
    departureLocalTime: entry.departureTime,
    arrivalLocalTime: entry.arrivalTime,
  }))
  if (flights.length === 0) {
    return { state: 'no_results', flights: [], message: 'Ryanair’s timetable has no flights on this route and date.' }
  }
  return { state: 'searched', flights, message: `Ryanair timetable returned ${flights.length} flight${flights.length === 1 ? '' : 's'}.` }
}

/** Exposed for tests; production callers just use searchRyanairSchedules. */
export function clearRyanairCache(): void {
  monthCache.clear()
}
