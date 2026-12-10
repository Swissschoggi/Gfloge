// adsbdb aircraft/airframe adapter.
// Key-less and free to use. Docs: https://github.com/mrjackwills/adsbdb
// Aircraft data is credited to PlaneBase by the upstream project.
//
// Licensing: lookups are cached for operational use only. Do not publish bulk
// aircraft datasets or merge this data into another public database.

const API = 'https://api.adsbdb.com/v0'

export type AdsbdbAirframe = {
  registration: string | null
  hexIcao: string | null
  icaoType: string | null
  typeName: string | null
  manufacturer: string | null
  owner: string | null
  ownerCountry: string | null
}

export type AdsbdbAircraftResult = {
  state: 'found' | 'not_found' | 'error' | 'rate_limited' | 'timeout'
  aircraft: AdsbdbAirframe | null
  message: string
}

type AdsbdbResponse = {
  response?:
    | string
    | {
        aircraft?: {
          type?: string | null
          icao_type?: string | null
          manufacturer?: string | null
          mode_s?: string | null
          registration?: string | null
          registered_owner?: string | null
          registered_owner_country_name?: string | null
          registered_owner_country_iso?: string | null
        }
      }
}

function clean(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed ? trimmed : null
}

/** Fetch one airframe by registration, Mode-S hex or N-number. */
export async function lookupAdsbdbAircraft(
  lookup: string,
  fetcher: typeof fetch = fetch
): Promise<AdsbdbAircraftResult> {
  const cleaned = lookup.trim().toUpperCase()
  if (!cleaned) return { state: 'error', aircraft: null, message: 'Enter a registration or Mode-S hex code.' }
  const url = `${API}/aircraft/${encodeURIComponent(cleaned)}`
  try {
    const response = await fetcher(url, {
      signal: AbortSignal.timeout(8_000),
      headers: { accept: 'application/json', 'user-agent': 'Gfloge self-hosted flight tracker' },
    })
    if (response.status === 404) return { state: 'not_found', aircraft: null, message: 'adsbdb has no aircraft for that code.' }
    if (response.status === 429) return { state: 'rate_limited', aircraft: null, message: 'adsbdb rate limit reached.' }
    if (!response.ok) return { state: 'error', aircraft: null, message: `adsbdb returned HTTP ${response.status}.` }
    const body = (await response.json()) as AdsbdbResponse
    const raw = typeof body.response === 'object' && body.response ? body.response.aircraft : undefined
    if (!raw) return { state: 'not_found', aircraft: null, message: 'adsbdb has no aircraft for that code.' }
    const aircraft: AdsbdbAirframe = {
      registration: clean(raw.registration),
      hexIcao: clean(raw.mode_s)?.toUpperCase() ?? null,
      icaoType: clean(raw.icao_type)?.toUpperCase() ?? null,
      typeName: clean(raw.type),
      manufacturer: clean(raw.manufacturer),
      owner: clean(raw.registered_owner),
      ownerCountry: clean(raw.registered_owner_country_name) ?? clean(raw.registered_owner_country_iso),
    }
    if (!aircraft.registration && !aircraft.icaoType && !aircraft.typeName) {
      return { state: 'not_found', aircraft: null, message: 'adsbdb returned no useful aircraft details.' }
    }
    return { state: 'found', aircraft, message: 'Aircraft details retrieved from adsbdb.' }
  } catch (cause) {
    const timeout = cause instanceof Error && (cause.name === 'TimeoutError' || cause.name === 'AbortError')
    return {
      state: timeout ? 'timeout' : 'error',
      aircraft: null,
      message: timeout ? 'adsbdb did not respond within 8 seconds.' : 'adsbdb could not be reached.',
    }
  }
}

/** Admin connection test. A 404 still proves the provider is reachable. */
export async function testAdsbdbConnection(
  fetcher: typeof fetch = fetch
): Promise<{ ok: boolean; status: string; message: string }> {
  const result = await lookupAdsbdbAircraft('HB-JNA', fetcher)
  if (result.state === 'found' || result.state === 'not_found') {
    return { ok: true, status: 'ready', message: 'adsbdb is reachable and needs no credentials.' }
  }
  if (result.state === 'rate_limited') return { ok: false, status: 'rate_limited', message: result.message }
  if (result.state === 'timeout') return { ok: false, status: 'timeout', message: result.message }
  return { ok: false, status: 'provider_error', message: result.message }
}
