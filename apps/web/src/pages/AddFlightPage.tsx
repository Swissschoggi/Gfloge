import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useNavigate, Link } from 'react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { localToUtc, toLocalIso } from '@gfloge/shared'
import type { AirlineSearchResult, AirportSearchResult, FlightRead, FlightSearchCandidate, FlightSearchResponse, HealthPayload } from '@gfloge/shared'
import { api, ApiError } from '../api/client'
import { AirportCombobox } from '../components/AirportCombobox'
import { Combobox } from '../components/Combobox'
import { formatDate, formatLocal } from '../format'
import { useDebouncedValue } from '../lib/useDebouncedValue'
// StatusBadge intentionally omitted; candidate evidence labels carry source confidence.

type Mode = 'track' | 'log'

function localDateKey(date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/** UTC instant from a search candidate as the airport-local wall clock a manual record needs. */
function candidateLocalTime(iso: string | null, tz: string | null | undefined): string | null {
  if (!iso) return null
  if (!tz) return iso.slice(0, 16)
  try {
    return toLocalIso(new Date(iso), tz)
  } catch {
    return iso.slice(0, 16)
  }
}

export function AddFlightPage() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [mode, setMode] = useState<Mode>('track')
  const [code, setCode] = useState('')
  const [departure, setDeparture] = useState<AirportSearchResult | null>(null)
  const [arrival, setArrival] = useState<AirportSearchResult | null>(null)
  const [airline, setAirline] = useState<AirlineSearchResult | null>(null)
  const [date, setDate] = useState(() => localDateKey())
  const today = localDateKey()
  const [departureTime, setDepartureTime] = useState('')
  const [registration, setRegistration] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [searched, setSearched] = useState(false)
  const [result, setResult] = useState<FlightSearchResponse | null>(null)
  const [selected, setSelected] = useState<FlightSearchCandidate | null>(null)
  const [manualOpen, setManualOpen] = useState(false)
  const [follow, setFollow] = useState(true)
  const [manualId, setManualId] = useState<string | null>(null)

  const health = useQuery({ queryKey: ['health'], queryFn: () => api.get<HealthPayload>('/api/health') })

  // Past flights are often outside schedule/historical coverage, so make the
  // manual path a first-class option instead of a collapsed afterthought.
  useEffect(() => {
    if (mode === 'log') setManualOpen(true)
  }, [mode])

  const lookup = useMutation({
    mutationFn: async () => {
      const params = new URLSearchParams()
      params.set('date', date)
      if (code) params.set('code', code)
      if (departure) params.set('departure', departure.iata ?? departure.icao ?? '')
      if (arrival) params.set('arrival', arrival.iata ?? arrival.icao ?? '')
      if (airline) params.set('airline', airline.iata ?? airline.icao ?? airline.name)
      if (departureTime) params.set('departureTime', departureTime)
      if (registration) params.set('registration', registration)
      return api.get<FlightSearchResponse & { results: FlightRead[] }>(`/api/v1/flights/lookup?${params.toString()}`)
    },
    onError: (cause) => setError(cause instanceof Error ? cause.message : 'Lookup failed'),
  })

  const createManual = useMutation({
    mutationFn: (payload: Record<string, unknown>) => api.post<{ flight: FlightRead; manualFlightId: string }>('/api/v1/manual-flights', payload),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['logbook'] })
      void queryClient.invalidateQueries({ queryKey: ['board'] })
    },
  })

  const relate = useMutation({
    mutationFn: (payload: Record<string, unknown>) => api.post<{ userFlightId: string }>('/api/v1/user-flights', payload),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['board'] })
      void queryClient.invalidateQueries({ queryKey: ['logbook'] })
      void queryClient.invalidateQueries({ queryKey: ['stats'] })
    },
  })

  const resolve = useMutation({
    mutationFn: (token: string) => api.post<{ flightId: string; manualFlightId?: string; userFlightId?: string; kind: string }>('/api/v1/flights/resolve', { token }),
  })

  function chooseMode(next: Mode) {
    setMode(next)
    // Keep the date inside the mode it belongs to instead of silently saving a
    // "tracked" flight in the past or a "logged" flight in the future.
    if (next === 'track' && date < today) setDate(today)
    if (next === 'log' && date > today) setDate(today)
  }

  async function lookupFlight(event: FormEvent) {
    event.preventDefault()
    setError(null)
    if (mode === 'track' && date < today) {
      setError('Tracking is for upcoming flights. Pick today or a later date, or switch to Log a past flight.')
      return
    }
    if (mode === 'log' && date > today) {
      setError('Logging is for flights that already happened. Pick today or an earlier date, or switch to Track upcoming.')
      return
    }
    setSearched(true)
    setSelected(null)
    try {
      const response = await lookup.mutateAsync()
      setResult(response)
      if (response.outcome === 'no_sources' || response.outcome === 'sources_unavailable') {
        setManualOpen(true)
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Lookup failed')
    }
  }

  async function saveCandidate(candidate: FlightSearchCandidate) {
    setError(null)
    try {
      if (candidate.kind === 'historical') {
        const resolved = await resolve.mutateAsync(candidate.token ?? '')
        await saveRelation(undefined, resolved.manualFlightId, mode === 'track' ? 'planned' : 'flown')
        return
      }
      if (candidate.kind === 'demo') {
        await saveRelation(candidate.flightId ?? undefined, undefined, mode === 'track' ? 'planned' : 'flown')
        return
      }
      const resolved = await resolve.mutateAsync(candidate.token ?? '')
      await saveRelation(resolved.flightId, undefined, mode === 'track' ? 'planned' : 'flown')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not save the flight')
      // A result that cannot be saved directly is still useful as a manual
      // prefill: reveal the form instead of leaving the user stuck.
      if (cause instanceof ApiError && ['candidate_expired', 'candidate_incomplete', 'candidate_source', 'reference_missing'].includes(cause.code)) {
        setSelected(null)
        openManual()
      }
    }
  }

  async function saveRelation(backendFlightId?: string, backendManualId?: string, loggingState?: 'planned' | 'flown') {
    await relate.mutateAsync({
      flightId: backendFlightId,
      manualFlightId: backendManualId,
      follow,
      logging: loggingState ? { state: loggingState, cabin: 'none' } : undefined,
    })
    setSelected(null)
    setManualId(null)
    navigate(loggingState === 'flown' ? '/logbook' : '/')
  }

  const candidates = result?.candidates ?? []
  const sources = result?.sources ?? []
  const scheduleReady = health.data?.providers.some((provider) => provider.id !== 'demo' && provider.configured && provider.capabilities.includes('schedule') && provider.status === 'ready') ?? false
  const canSearchSchedules = scheduleReady || health.data?.seed.demo === true

  function openManual() {
    setManualOpen(true)
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    window.requestAnimationFrame(() => {
      document.getElementById('manual-entry')?.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'center' })
    })
  }

  // One clear path: a selected result is saved from the card. Manual entry is
  // the fallback, so close it to avoid two competing submit buttons.
  function selectCandidate(candidate: FlightSearchCandidate) {
    setSelected(candidate)
    setManualId(null)
    setError(null)
    setManualOpen(false)
  }

  function enterManuallyInstead() {
    // Keep the selected result's prefilled values, but drop the result itself
    // so the manual form becomes the only action.
    setSelected(null)
    setError(null)
    openManual()
  }

  return (
    <div className="page add-flight-page">

      <header className="add-flight-heading">
        <div>
          <p className="eyebrow">Add to your flight record</p>
          <h1>Track or log a flight</h1>
          <p>
            {mode === 'track'
              ? 'Search schedules when a provider is available, or enter the flight yourself.'
              : 'Search stored and historical records, or enter the flight yourself if it is not there.'}
          </p>
        </div>
      </header>

      <fieldset className="add-flight-mode">
        <legend>Choose a record</legend>
        <div className="segmented">
          <span className="segmented__indicator" data-position={mode} aria-hidden="true" />
          <button type="button" className="segmented__option" aria-pressed={mode === 'track'} onClick={() => chooseMode('track')}>
            Track upcoming
          </button>
          <button type="button" className="segmented__option" aria-pressed={mode === 'log'} onClick={() => chooseMode('log')}>
            Log a past flight
          </button>
        </div>
        <p className="hint">
          {mode === 'track' ? 'For flights today or later. They appear on the Board and become logbook entries after landing.' : 'For flights that already happened. They go straight into your logbook.'}
        </p>
      </fieldset>

      {health.data && !canSearchSchedules && (
        <p className="form-note add-flight-provider-note" role="status">
          No schedule provider is configured, so a search can only find flights already stored on this instance.{' '}
          <button type="button" className="quietlink" onClick={openManual}>Enter the flight manually</button>.
        </p>
      )}

      <div className="add-flight-workspace">
        <section className="data-panel add-flight-lookup">
          <h2 className="data-panel__title">Search flights</h2>
          <form className="flight-lookup-form" onSubmit={(event) => void lookupFlight(event)}>
            <div className="field">
              <label htmlFor="code">Flight number</label>
              <input id="code" className="input" value={code} onChange={(event) => setCode(event.target.value)} placeholder="LH 371" />
            </div>
            <div className="field">
              <label htmlFor="departure">Departure airport</label>
              <AirportCombobox
                id="departure"
                label="Departure airport"
                value={departure}
                onChange={setDeparture}
              />
            </div>
            <div className="field">
              <label htmlFor="arrival">Arrival airport</label>
              <AirportCombobox
                id="arrival"
                label="Arrival airport"
                value={arrival}
                onChange={setArrival}
              />
            </div>
            <div className="field">
              <label htmlFor="airline">Airline</label>
              <AirlineCombobox
                id="airline"
                label="Airline"
                value={airline}
                onChange={setAirline}
              />
            </div>
            <div className="field">
              <label htmlFor="date">Travel date</label>
              <input
                id="date"
                className="input"
                type="date"
                required
                min={mode === 'track' ? today : undefined}
                max={mode === 'log' ? today : undefined}
                value={date}
                onChange={(event) => setDate(event.target.value)}
              />
              <p className="hint">{mode === 'track' ? 'Today or later.' : 'Today or earlier.'}</p>
            </div>
            <div className="field">
              <label htmlFor="departureTime">Approx. departure time</label>
              <input id="departureTime" className="input" type="time" value={departureTime} onChange={(event) => setDepartureTime(event.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="registration">Aircraft registration</label>
              <input id="registration" className="input" value={registration} onChange={(event) => setRegistration(event.target.value)} placeholder="D-ABCD" />
            </div>
            <button className="btn" type="submit" disabled={lookup.isPending}>
              {lookup.isPending ? 'Searching…' : 'Search flights'}
            </button>
          </form>
          <p className="form-note add-flight-manual-link">
            Can’t find it? <button type="button" className="quietlink" onClick={openManual}>Enter the flight manually</button>.
          </p>

          {searched && !lookup.isPending && result && (
            <div className="flight-search-results">
              <p className="flight-search-summary" role="status">
                {result.outcome === 'matches' && `${candidates.length} possible flight${candidates.length === 1 ? '' : 's'} found. Choose the correct one before saving.`}
                {result.outcome === 'partial' && `${candidates.length} possible flight${candidates.length === 1 ? '' : 's'} found. Some sources were unavailable, so verify the details before saving.`}
                {result.outcome === 'no_matches' && 'No matching flights were found in the searched sources.'}
                {result.outcome === 'no_sources' && 'No schedule or historical source is available. You can still enter the flight manually.'}
                {result.outcome === 'sources_unavailable' && 'All configured sources failed or were unavailable. You can still enter the flight manually.'}
              </p>
              {sources.length > 0 && (
                <details className="source-transparency">
                  <summary>Search sources and what happened</summary>
                  <ul>
                    {sources.map((source) => (
                      <li key={source.id}>
                        <strong>{source.name}</strong> · {source.status.replace('_', ' ')}
                        <span>{source.message}</span>
                        <small>{source.attribution}</small>
                      </li>
                    ))}
                  </ul>
                </details>
              )}
              {candidates.length > 0 ? (
                <ul className="candidate-list">
                  {candidates.map((candidate) => (
                    <li key={candidate.id}>
                      <button type="button" className="candidate-card" aria-pressed={selected?.id === candidate.id} onClick={() => selectCandidate(candidate)}>
                        <div className="candidate-card__top">
                          <span className="candidate-card__code">{candidate.flightCode ?? 'Flight number unavailable'}</span>
                          <span className={`candidate-card__badge candidate-card__badge--${candidate.evidence}`}>{candidate.evidence.replace('_', ' ')}</span>
                        </div>
                        <div className="candidate-card__route">
                          {candidate.departure?.iata ?? candidate.departure?.icao ?? 'Unknown'} → {candidate.arrival?.iata ?? candidate.arrival?.icao ?? 'Unknown'}
                        </div>
                        <div className="candidate-card__times">
                          <span>{candidate.departureTimeUtc ? new Date(candidate.departureTimeUtc).toLocaleString() : 'Departure time unavailable'}</span>
                          {candidate.arrivalTimeUtc && <span>Arrival {new Date(candidate.arrivalTimeUtc).toLocaleString()}</span>}
                        </div>
                        <div className="candidate-card__meta">
                          <span>{candidate.airline?.name ?? 'Airline unavailable'}</span>
                          {candidate.aircraftType && <span>{candidate.aircraftType}</span>}
                          {candidate.aircraftRegistration && <span>{candidate.aircraftRegistration}</span>}
                          <span>{candidate.source.name}</span>
                        </div>
                        {candidate.missingFields.length > 0 && (
                          <p className="candidate-card__missing">Missing: {candidate.missingFields.join(', ')}</p>
                        )}
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <div className="flight-search-empty">
                  <p className="form-note">No verified or observed flight matched. If the flight was real, it may be outside the configured providers’ coverage.</p>
                  <p className="form-note">
                    Free sources: Ryanair’s public timetable covers its own routes on upcoming dates. For older flights, install a free historical dataset in{' '}
                    <Link to="/settings?tab=historical">Settings → Historical data</Link>.
                  </p>
                  <button type="button" className="btn-outline" onClick={openManual}>Enter this flight manually</button>
                </div>
              )}
            </div>
          )}

          {error && (
            <div className="form-error" role="alert">
              {error}
            </div>
          )}
        </section>

        <aside className="add-flight-aside">
          {(selected || manualId) && (
            <section id="save-flight" className="data-panel add-flight-selection">
              <h2 className="data-panel__title">
                {manualId
                  ? mode === 'track' ? 'Save this manual record' : 'Add this manual record'
                  : mode === 'track' ? 'Save this flight' : 'Add this flight to your logbook'}
              </h2>
              {selected && (
                <p className="form-note">
                  <strong>{selected.flightCode ?? 'Flight without number'}</strong>
                  {' · '}
                  {selected.departure?.iata ?? selected.departure?.icao ?? selected.departureCode ?? '?'}
                  {' → '}
                  {selected.arrival?.iata ?? selected.arrival?.icao ?? selected.arrivalCode ?? '?'}
                  {selected.departureTimeUtc && (
                    <> · {formatDate(selected.departureTimeUtc, selected.departure?.tz ?? null)} {formatLocal(selected.departureTimeUtc, selected.departure?.tz ?? null)}</>
                  )}
                </p>
              )}
              <p className="form-note">
                {manualId
                  ? mode === 'track'
                    ? 'Your manual record is ready. Save it as a planned trip so it appears on the Board.'
                    : 'Your manual record is ready. Add it to your logbook as a flown flight.'
                  : selected?.kind === 'historical'
                    ? 'This historical observation will be saved as a flown flight, with its source noted.'
                    : selected?.kind === 'demo'
                      ? 'This is sample data. It will be saved only to your own records.'
                      : 'This search result has the route, times and aircraft details. Save it directly; no manual entry needed.'}
              </p>
              {mode === 'track' && (
                <label style={{ display: 'flex', gap: 'var(--space-2xs)', alignItems: 'center', minHeight: 44 }}>
                  <input type="checkbox" checked={follow} onChange={(event) => setFollow(event.target.checked)} />
                  Follow live on the Board (position tracking when a provider reports it)
                </label>
              )}
              <div className="actions-row">
                <button
                  className="btn"
                  type="button"
                  disabled={relate.isPending || resolve.isPending}
                  onClick={() => {
                    if (selected) void saveCandidate(selected)
                    else if (manualId) void saveRelation(undefined, manualId, mode === 'track' ? 'planned' : 'flown')
                  }}
                >
                  {relate.isPending || resolve.isPending ? 'Saving…' : mode === 'track' ? 'Save flight' : 'Add to logbook'}
                </button>
              </div>
              {selected && (
                <p className="form-note">
                  Something wrong with this result?{' '}
                  <button type="button" className="quietlink" onClick={enterManuallyInstead}>Enter it manually instead</button>.
                </p>
              )}
            </section>
          )}

          {!manualId && (
            <details
              id="manual-entry"
              className="data-panel add-flight-manual"
              open={manualOpen}
              onToggle={(event) => {
                const isOpen = event.currentTarget.open
                setManualOpen(isOpen)
                // Opening manual entry is an explicit "instead" choice; drop the
                // selected result so only one save action is on screen.
                if (isOpen && selected) setSelected(null)
              }}
            >
              <summary>Enter a flight manually instead</summary>
              <p className="form-note">Use this when search does not find the flight, or when the selected result is wrong. Saving a search result above is the normal path.</p>
              <ManualFlightForm
                initialCode={code}
                initialDeparture={departure}
                initialArrival={arrival}
                initialRegistration={registration}
                candidate={selected}
                onCreated={async (createdManualId) => {
                  setManualId(createdManualId)
                  setSelected(null)
                  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
                  window.requestAnimationFrame(() => {
                    document.getElementById('save-flight')?.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'center' })
                  })
                }}
                creating={createManual.isPending}
                submit={(payload) => createManual.mutateAsync(payload)}
              />
            </details>
          )}
        </aside>
      </div>
    </div>
  )
}

function AirlineCombobox({ id, label, value, onChange }: {
  id: string
  label: string
  value: AirlineSearchResult | null
  onChange: (value: AirlineSearchResult | null) => void
}) {
  const [query, setQuery] = useState('')
  const debounced = useDebouncedValue(query)
  const results = useQuery({
    queryKey: ['airlines', debounced],
    queryFn: () => api.get<{ results: AirlineSearchResult[] }>(`/api/v1/airlines?q=${encodeURIComponent(debounced)}`).then((response) => response.results),
    enabled: debounced.trim().length > 0,
  })
  return (
    <Combobox
      id={id}
      label={label}
      className="airline-combobox"
      value={value}
      onChange={onChange}
      options={results.data ?? []}
      query={query}
      onQueryChange={setQuery}
      getValueLabel={(airline) => `${airline.iata ?? airline.icao ?? ''} · ${airline.name}`}
      getSearchText={(airline) => [airline.iata, airline.icao, airline.name, airline.callsign, airline.country].filter(Boolean).join(' ')}
      renderOption={(airline) => (
        <>
          <span>{airline.iata ?? airline.icao ?? '—'}</span>
          <span>{airline.name}</span>
          <small>{[airline.callsign, airline.country].filter(Boolean).join(' · ')}</small>
        </>
      )}
      placeholder="IATA, ICAO or airline name"
      clearLabel="Clear airline"
    />
  )
}

function ManualFlightForm({
  initialCode,
  initialDeparture,
  initialArrival,
  initialRegistration,
  candidate,
  onCreated,
  creating,
  submit,
}: {
  initialCode: string
  initialDeparture: AirportSearchResult | null
  initialArrival: AirportSearchResult | null
  initialRegistration: string
  candidate: FlightSearchCandidate | null
  onCreated: (manualId: string) => void
  creating: boolean
  submit: (payload: Record<string, string | undefined>) => Promise<unknown>
}) {
  const [flightNumber, setFlightNumber] = useState(initialCode)
  const [depAirport, setDepAirport] = useState<AirportSearchResult | null>(initialDeparture)
  const [arrAirport, setArrAirport] = useState<AirportSearchResult | null>(initialArrival)
  const [airline, setAirline] = useState<AirlineSearchResult | null>(null)
  const [depSearch, setDepSearch] = useState('')
  const [arrSearch, setArrSearch] = useState('')
  const [depLocal, setDepLocal] = useState('')
  const [arrLocal, setArrLocal] = useState('')
  const [aircraftType, setAircraftType] = useState('')
  const [registration, setRegistration] = useState(initialRegistration)
  const [error, setError] = useState<string | null>(null)

  // Carry over whatever was typed in the search form when it changes, without
  // re-applying it after the user clears a field in this form.
  const appliedCode = useRef<string | null>(null)
  const appliedDeparture = useRef<string | null>(null)
  const appliedArrival = useRef<string | null>(null)
  const appliedRegistration = useRef<string | null>(null)
  useEffect(() => {
    if (!initialCode || appliedCode.current === initialCode) return
    appliedCode.current = initialCode
    setFlightNumber(initialCode)
  }, [initialCode])
  useEffect(() => {
    if (!initialDeparture || appliedDeparture.current === initialDeparture.id) return
    appliedDeparture.current = initialDeparture.id
    setDepAirport(initialDeparture)
  }, [initialDeparture])
  useEffect(() => {
    if (!initialArrival || appliedArrival.current === initialArrival.id) return
    appliedArrival.current = initialArrival.id
    setArrAirport(initialArrival)
  }, [initialArrival])
  useEffect(() => {
    if (!initialRegistration || appliedRegistration.current === initialRegistration) return
    appliedRegistration.current = initialRegistration
    setRegistration(initialRegistration)
  }, [initialRegistration])

  // A selected search result is a much richer source than the typed query, so
  // fill the record from it: flight code, airline, route, both local times and
  // the aircraft type. Applied once per distinct result so later edits stick.
  const appliedCandidate = useRef<string | null>(null)
  useEffect(() => {
    if (!candidate) return
    const signature = [candidate.id, candidate.departureTimeUtc, candidate.arrivalTimeUtc, candidate.aircraftType].join('|')
    if (appliedCandidate.current === signature) return
    appliedCandidate.current = signature
    if (candidate.flightCode) setFlightNumber(candidate.flightCode)
    setAirline(candidate.airline)
    if (candidate.departure) setDepAirport(candidate.departure)
    if (candidate.arrival) setArrAirport(candidate.arrival)
    setDepLocal(candidateLocalTime(candidate.departureTimeUtc, candidate.departure?.tz) ?? '')
    setArrLocal(candidateLocalTime(candidate.arrivalTimeUtc, candidate.arrival?.tz) ?? '')
    setAircraftType(candidate.aircraftType ?? '')
    if (candidate.aircraftRegistration) setRegistration(candidate.aircraftRegistration)
  }, [candidate])

  const timeIssue = localTimeIssue(depAirport, arrAirport, depLocal, arrLocal)
  const depDebounced = useDebouncedValue(depSearch)
  const arrDebounced = useDebouncedValue(arrSearch)
  const depAirports = useQuery({
    queryKey: ['airports', depDebounced],
    queryFn: () => api.get<{ results: AirportSearchResult[] }>(`/api/v1/airports?q=${encodeURIComponent(depDebounced)}`).then((response) => response.results),
    enabled: depDebounced.trim().length > 0,
  })
  const arrAirports = useQuery({
    queryKey: ['airports', arrDebounced],
    queryFn: () => api.get<{ results: AirportSearchResult[] }>(`/api/v1/airports?q=${encodeURIComponent(arrDebounced)}`).then((response) => response.results),
    enabled: arrDebounced.trim().length > 0,
  })

  async function onSubmit(event: FormEvent) {
    event.preventDefault()
    setError(null)
    const dep = depAirport
    const arr = arrAirport
    if (!dep?.iata && !dep?.icao) {
      setError('Choose a departure airport from the search results first.')
      return
    }
    if (!arr?.iata && !arr?.icao) {
      setError('Choose an arrival airport from the search results first.')
      return
    }
    if (!depLocal || !arrLocal) {
      setError('Enter both the departure and arrival date and time.')
      return
    }
    try {
      const res = (await submit({
        flightNumber: flightNumber || undefined,
        airlineIata: airline?.iata ?? undefined,
        airlineIcao: airline?.icao ?? undefined,
        departureIata: dep.iata ?? undefined,
        departureIcao: dep.icao ?? undefined,
        arrivalIata: arr.iata ?? undefined,
        arrivalIcao: arr.icao ?? undefined,
        departureLocal: depLocal.slice(0, 16),
        arrivalLocal: arrLocal.slice(0, 16),
        aircraftIcaoType: aircraftType ? aircraftType : undefined,
        aircraftRegistration: registration ? registration.toUpperCase() : undefined,
      })) as { manualFlightId: string } | undefined
      if (res?.manualFlightId) onCreated(res.manualFlightId)
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : ''
      setError(message && !/failed to fetch|networkerror|load failed/i.test(message)
        ? message
        : 'Could not reach the server. Check your connection and try again.')
    }
  }

  return (
    <form className="manual-flight-form" onSubmit={(event) => void onSubmit(event)}>
      <p className="form-note" style={{ marginBottom: 'var(--space-s)' }}>
        Times are airport local wall-clock; the server converts them using each airport's timezone.
      </p>      <div className="field">
        <label htmlFor="mf-code">Flight number (optional)</label>
        <input id="mf-code" className="input" style={{ maxWidth: 220, fontFamily: 'var(--font-mono)' }} value={flightNumber} onChange={(event) => setFlightNumber(event.target.value)} placeholder="LH 371" />
      </div>

      <AirportPicker
        id="dep"
        label="Departure airport"
        query={depSearch}
        setQuery={setDepSearch}
        selected={depAirport}
        setSelected={setDepAirport}
        options={depAirports.data ?? []}
        loading={depAirports.isFetching || depSearch !== depDebounced}
      />
      <AirportPicker
        id="arr"
        label="Arrival airport"
        query={arrSearch}
        setQuery={setArrSearch}
        selected={arrAirport}
        setSelected={setArrAirport}
        options={arrAirports.data ?? []}
        loading={arrAirports.isFetching || arrSearch !== arrDebounced}
      />

      <div className="manual-flight-fields">
        <div className="field">
          <label htmlFor="dep-time">Departure (airport local)</label>
          <input id="dep-time" className="input" type="datetime-local" required value={depLocal} onChange={(event) => setDepLocal(event.target.value)} />
          {depAirport?.tz && <small className="form-note">{depAirport.tz}</small>}
        </div>
        <div className="field">
          <label htmlFor="arr-time">Arrival (airport local)</label>
          <input id="arr-time" className="input" type="datetime-local" required value={arrLocal} onChange={(event) => setArrLocal(event.target.value)} />
          {arrAirport?.tz && <small className="form-note">{arrAirport.tz}</small>}
        </div>
        <div className="field">
          <label htmlFor="mf-type">Aircraft type (optional)</label>
          <input id="mf-type" className="input" style={{ maxWidth: 140, fontFamily: 'var(--font-mono)' }} value={aircraftType} onChange={(event) => setAircraftType(event.target.value.toUpperCase())} placeholder="A320" />
        </div>
        <div className="field">
          <label htmlFor="mf-registration">Registration (optional)</label>
          <input id="mf-registration" className="input" style={{ maxWidth: 160, fontFamily: 'var(--font-mono)' }} value={registration} onChange={(event) => setRegistration(event.target.value.toUpperCase())} placeholder="D-ABCD" />
        </div>
      </div>
      {timeIssue && <p className="form-error" role="alert">{timeIssue}</p>}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <button className="btn-outline" type="submit" disabled={creating || Boolean(timeIssue)}>
        {creating ? 'Creating…' : 'Create manual record'}
      </button>
    </form>
  )
}

function localTimeIssue(
  departure: AirportSearchResult | null,
  arrival: AirportSearchResult | null,
  departureLocal: string,
  arrivalLocal: string
): string | null {
  if (!departureLocal || !arrivalLocal || !departure || !arrival) return null
  if (!departure.tz || !arrival.tz) return 'One of these airports has no known timezone, so local times cannot be resolved. Choose another airport or install the Airports reference data.'
  try {
    const dep = localToUtc(departureLocal.slice(0, 16), departure.tz)
    const arr = localToUtc(arrivalLocal.slice(0, 16), arrival.tz)
    if (arr <= dep) return 'Arrival is before departure after timezone conversion. Check the dates: an overnight arrival may need the next day.'
  } catch {
    return 'Could not resolve the airport timezones for these times.'
  }
  return null
}

function AirportPicker({
  id,
  label,
  query,
  setQuery,
  selected,
  setSelected,
  options,
  loading = false,
}: {
  id: string
  label: string
  query: string
  setQuery: (value: string) => void
  selected: AirportSearchResult | null
  setSelected: (value: AirportSearchResult | null) => void
  options: AirportSearchResult[]
  loading?: boolean
}) {
  return (
    <fieldset className="airport-picker">
      <legend>{label}</legend>
      <Combobox
        id={`${id}-search`}
        label={label}
        value={selected}
        onChange={setSelected}
        options={options}
        query={query}
        onQueryChange={setQuery}
        getValueLabel={(airport) => `${airport.iata ?? airport.icao ?? ''} · ${airport.name}`}
        getSearchText={(airport) => [airport.iata, airport.icao, airport.name, airport.city, airport.country].filter(Boolean).join(' ')}
        renderOption={(airport) => (
          <>
            <span>{airport.iata ?? airport.icao ?? '—'}</span>
            <span>{airport.name}</span>
            <small>{[airport.city, airport.country].filter(Boolean).join(' · ')}</small>
          </>
        )}
        placeholder="City, airport name or IATA/ICAO code"
        clearLabel="Clear airport"
        loading={loading}
        emptyMessage={<>No airport matches. Install the <Link to="/settings?tab=reference">Airports reference dataset</Link>.</>}
      />
      {selected && <p className="form-note">Selected {selected.iata ?? selected.icao}.</p>}
    </fieldset>
  )
}
