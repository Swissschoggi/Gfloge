// Pure Year in Review computation. The API passes flown logbook flights; this
// module owns the totals, records, rankings and new-airport logic so it can be
// tested without a database.

export type YearReviewFlight = {
  flightCode: string
  departure: { id: string; iata: string | null; icao: string | null; name: string; city: string; country: string }
  arrival: { id: string; iata: string | null; icao: string | null; name: string; city: string; country: string }
  scheduledDeparture: string
  actualDeparture: string | null
  scheduledArrival: string
  actualArrival: string | null
  distanceKm: number | null
  airline: { name: string; iata: string | null; icao: string | null } | null
  aircraft: { registration: string | null; icaoType: string | null; typeName: string | null; manufacturer?: string | null } | null
}

export type YearReviewRecord = {
  route: string
  flightCode: string
  distanceKm: number
  minutes: number
  date: string
}

export type YearReview = {
  year: string
  flights: number
  distanceKm: number
  minutes: number
  earthLoops: number
  airportsVisited: number
  countriesVisited: number
  countries: string[]
  newAirports: Array<{ code: string; name: string }>
  longestFlight: YearReviewRecord | null
  shortestFlight: YearReviewRecord | null
  topRoute: { route: string; flights: number } | null
  topAirline: { name: string; code: string | null; flights: number } | null
  topAircraftType: { label: string; icaoType: string | null; flights: number } | null
  busiestMonth: { month: number; label: string; flights: number } | null
  months: number[]
}

export type YearReviewPayload = YearReview & { availableYears: string[] }

const EARTH_CIRCUMFERENCE_KM = 40075
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

function code(airport: YearReviewFlight['departure']): string {
  return airport.iata ?? airport.icao ?? airport.id
}

export function flightYear(flight: Pick<YearReviewFlight, 'scheduledDeparture'>): string {
  return flight.scheduledDeparture.slice(0, 4)
}

function routeLabel(flight: YearReviewFlight): string {
  return `${code(flight.departure)} → ${code(flight.arrival)}`
}

function minutesFor(flight: YearReviewFlight): number {
  const departure = new Date(flight.actualDeparture ?? flight.scheduledDeparture).getTime()
  const arrival = new Date(flight.actualArrival ?? flight.scheduledArrival).getTime()
  if (!Number.isFinite(departure) || !Number.isFinite(arrival)) return 0
  return Math.max(0, Math.round((arrival - departure) / 60_000))
}

function recordFor(flight: YearReviewFlight, minutes: number): YearReviewRecord {
  return {
    route: routeLabel(flight),
    flightCode: flight.flightCode,
    distanceKm: Math.round(flight.distanceKm ?? 0),
    minutes,
    date: flight.scheduledDeparture.slice(0, 10),
  }
}

function rank<T extends { flights: number }>(map: Map<string, T>): T[] {
  return [...map.values()].sort((a, b) => b.flights - a.flights)
}

export function computeYearReview(flights: YearReviewFlight[], year: string): YearReview {
  const inYear = flights.filter((flight) => flightYear(flight) === year)
  const priorAirports = new Set<string>()
  for (const flight of flights) {
    if (flightYear(flight) >= year) continue
    priorAirports.add(code(flight.departure))
    priorAirports.add(code(flight.arrival))
  }

  const airportsSet = new Map<string, string>()
  const newAirportsSet = new Map<string, string>()
  const countries = new Set<string>()
  const routeCounts = new Map<string, { route: string; flights: number }>()
  const airlineCounts = new Map<string, { name: string; code: string | null; flights: number }>()
  const typeCounts = new Map<string, { label: string; icaoType: string | null; flights: number }>()
  const months = Array.from({ length: 12 }, () => 0)
  let distanceKm = 0
  let minutes = 0
  let longest: YearReviewRecord | null = null
  let shortest: YearReviewRecord | null = null

  for (const flight of inYear) {
    const minutesOnFlight = minutesFor(flight)
    const km = Math.max(0, Math.round(flight.distanceKm ?? 0))
    distanceKm += km
    minutes += minutesOnFlight
    const month = Number(flight.scheduledDeparture.slice(5, 7)) - 1
    if (month >= 0 && month < 12) months[month] = (months[month] ?? 0) + 1

    for (const airport of [flight.departure, flight.arrival]) {
      const airportCode = code(airport)
      airportsSet.set(airportCode, airport.name)
      if (!priorAirports.has(airportCode)) newAirportsSet.set(airportCode, airport.name)
      if (airport.country) countries.add(airport.country)
    }

    const route = routeLabel(flight)
    const routeRow = routeCounts.get(route) ?? { route, flights: 0 }
    routeRow.flights += 1
    routeCounts.set(route, routeRow)

    if (flight.airline?.name) {
      const airlineCode = flight.airline.iata ?? flight.airline.icao ?? null
      const key = airlineCode ?? flight.airline.name
      const row = airlineCounts.get(key) ?? { name: flight.airline.name, code: airlineCode, flights: 0 }
      row.flights += 1
      airlineCounts.set(key, row)
    }

    const typeKey = flight.aircraft?.icaoType ?? flight.aircraft?.typeName
    if (typeKey) {
      const row = typeCounts.get(typeKey) ?? {
        label: flight.aircraft?.typeName ?? typeKey,
        icaoType: flight.aircraft?.icaoType ?? null,
        flights: 0,
      }
      row.flights += 1
      typeCounts.set(typeKey, row)
    }

    if (flight.distanceKm !== null && flight.distanceKm > 0) {
      const record = recordFor(flight, minutesOnFlight)
      if (!longest || record.distanceKm > longest.distanceKm) longest = record
      if (!shortest || record.distanceKm < shortest.distanceKm) shortest = record
    }
  }

  const busiest = months.reduce((best, count, index) => (count > months[best]! ? index : best), 0)
  const busiestMonth = months[busiest]! > 0 ? { month: busiest, label: MONTHS[busiest]!, flights: months[busiest]! } : null
  const topRoute = rank(routeCounts)[0] ?? null
  const topAirline = rank(airlineCounts)[0] ?? null
  const topAircraftType = rank(typeCounts)[0] ?? null

  return {
    year,
    flights: inYear.length,
    distanceKm,
    minutes,
    earthLoops: distanceKm / EARTH_CIRCUMFERENCE_KM,
    airportsVisited: airportsSet.size,
    countriesVisited: countries.size,
    countries: [...countries].sort(),
    newAirports: [...newAirportsSet.entries()]
      .map(([airportCode, name]) => ({ code: airportCode, name }))
      .sort((a, b) => a.code.localeCompare(b.code)),
    longestFlight: longest,
    shortestFlight: shortest,
    topRoute,
    topAirline,
    topAircraftType,
    busiestMonth,
    months,
  }
}

export { EARTH_CIRCUMFERENCE_KM, MONTHS }
