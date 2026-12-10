import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link, useSearchParams } from 'react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { CABIN_CLASSES, type Cabin, type FlightRead, type StatsPayload, type UserFlightItem } from '@gfloge/shared'
import { api } from '../api/client'
import { formatDistance, formatDuration, formatLocal } from '../format'
import { RouteSchematic } from '../components/RouteSchematic'

export function LogbookPage() {
  const [params, setParams] = useSearchParams()
  const q = params.get('q') ?? ''
  const year = params.get('year') ?? ''
  const [search, setSearch] = useState(q)
  const [view, setView] = useState<'cards' | 'table'>(() => (localStorage.getItem('gfloge-logbook-view') as 'cards' | 'table') ?? 'cards')
  const [showMoreStats, setShowMoreStats] = useState(false)
  const [pendingDelete, setPendingDelete] = useState<UserFlightItem | null>(null)
  const deleteDialog = useRef<HTMLDialogElement>(null)
  const [pendingEdit, setPendingEdit] = useState<UserFlightItem | null>(null)
  const editDialog = useRef<HTMLDialogElement>(null)
  const [selecting, setSelecting] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [bulkCabin, setBulkCabin] = useState<Cabin | ''>('')
  const [bulkTripId, setBulkTripId] = useState('')
  const bulkDeleteDialog = useRef<HTMLDialogElement>(null)
  useEffect(() => { localStorage.setItem('gfloge-logbook-view', view) }, [view])
  // A filter change can hide selected rows; never act on an invisible selection.
  useEffect(() => { setSelected(new Set()) }, [q, year])
  const queryClient = useQueryClient()
  // Keep the search input controlled by local state; syncing from the URL on
  // every keystroke resets the cursor and limits typing to one character.
  const logbook = useQuery({
    queryKey: ['logbook', q, year],
    queryFn: () => api.get<{ flown: UserFlightItem[]; planned: UserFlightItem[]; manual: UserFlightItem[]; years: string[] }>(
      `/api/v1/logbook?q=${encodeURIComponent(q)}&year=${encodeURIComponent(year)}`
    ),
  })
  const stats = useQuery({ queryKey: ['stats'], queryFn: () => api.get<StatsPayload>('/api/v1/stats') })

  const remove = useMutation({
    mutationFn: (id: string) => api.delete(`/api/v1/user-flights/${id}`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['logbook'] })
      void queryClient.invalidateQueries({ queryKey: ['stats'] })
      void queryClient.invalidateQueries({ queryKey: ['board'] })
    },
  })

  const update = useMutation({
    mutationFn: ({ id, payload }: { id: string; payload: Record<string, unknown> }) => api.patch(`/api/v1/user-flights/${id}`, payload),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['logbook'] })
      void queryClient.invalidateQueries({ queryKey: ['stats'] })
      void queryClient.invalidateQueries({ queryKey: ['board'] })
      editDialog.current?.close()
    },
  })

  const trips = useQuery({
    queryKey: ['trips'],
    queryFn: () => api.get<{ trips: Array<{ id: string; name: string }> }>('/api/v1/trips'),
    enabled: selecting,
  })

  const bulk = useMutation({
    mutationFn: (payload: Record<string, unknown>) => api.post<{ updated?: number; deleted?: number }>('/api/v1/user-flights/bulk', payload),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['logbook'] })
      void queryClient.invalidateQueries({ queryKey: ['stats'] })
      void queryClient.invalidateQueries({ queryKey: ['board'] })
      bulkDeleteDialog.current?.close()
      setSelecting(false)
      setSelected(new Set())
      setBulkCabin('')
      setBulkTripId('')
    },
  })

  function requestDelete(item: UserFlightItem) {
    remove.reset()
    setPendingDelete(item)
    deleteDialog.current?.showModal()
  }

  function requestEdit(item: UserFlightItem) {
    update.reset()
    setPendingEdit(item)
    editDialog.current?.showModal()
  }

  function toggleSelected(id: string) {
    setSelected((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function toggleGroup(items: UserFlightItem[]) {
    setSelected((current) => {
      const next = new Set(current)
      const allSelected = items.every((item) => next.has(item.id))
      for (const item of items) {
        if (allSelected) next.delete(item.id)
        else next.add(item.id)
      }
      return next
    })
  }

  function toggleSelecting() {
    if (selecting) {
      setSelected(new Set())
      setBulkCabin('')
      setBulkTripId('')
      setSelecting(false)
      return
    }
    setView('table')
    setSelecting(true)
  }

  if (logbook.isPending) {
    return (
      <div className="page">
        <div className="data-panel">
          <p className="form-note">Loading logbook…</p>
        </div>
      </div>
    )
  }

  if (logbook.isError) {
    return (
      <div className="page">
        <h1>Logbook</h1>
        <div role="alert" className="form-error">
          Could not load the logbook. Check your connection and try again.
        </div>
        <button className="btn" type="button" style={{ marginTop: 'var(--space-s)' }} onClick={() => void logbook.refetch()}>
          Retry
        </button>
      </div>
    )
  }

  const data = logbook.data
  const empty = data.flown.length === 0 && data.planned.length === 0 && data.manual.length === 0

  return (
    <div className="page logbook-page">
      <header className="pagehead logbook-masthead">
        <div>
          <p className="eyebrow">Logbook</p>
          <h1 className="pagehead__title">Flight log</h1>
          <p className="pagehead__sub">A permanent record of the journeys you have taken and the ones ahead.</p>
        </div>
        <div className="pagehead__actions">
          <Link to="/import" className="btn-outline">Import CSV</Link>
          <a className="btn-outline" href="/api/v1/export/logbook.csv" download>
            Export CSV
          </a>
          <button
            type="button"
            className="btn-outline"
            onClick={() => {
              // Print output is a table; switch views first so the sheet is
              // complete even when the reader is using cards on screen.
              setView('table')
              requestAnimationFrame(() => requestAnimationFrame(() => window.print()))
            }}
          >
            Print / PDF
          </button>
          <Link to="/trips" className="btn-outline">Trips</Link>
          <Link to="/add" className="btn">
            Log or track a flight
          </Link>
        </div>
      </header>

      {stats.data && <StatRow stats={stats.data} expanded={showMoreStats} onToggle={() => setShowMoreStats((v) => !v)} />}
      {data && data.flown.length > 0 && <YearInReview items={data.flown} year={data.years[0] ?? String(new Date().getFullYear())} />}

      <div className="toolbar logbook-toolbar">
        <div className="view-toggle" role="group" aria-label="View">
          <button type="button" className={view === 'cards' ? 'btn' : 'btn-ghost'} onClick={() => setView('cards')}>Cards</button>
          <button type="button" className={view === 'table' ? 'btn' : 'btn-ghost'} onClick={() => setView('table')}>Table</button>
        </div>
        <div className="searchfield">
          <svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
            <circle cx="11" cy="11" r="6.5" />
            <path d="M16 16l4.5 4.5" />
          </svg>
          <label htmlFor="lb-q" className="sr-only">Search</label>
          <input id="lb-q" type="search" value={search} onChange={(e) => { setSearch(e.target.value); setParams((current) => { if (e.target.value) current.set('q', e.target.value); else current.delete('q'); return current }, { replace: true }) }} placeholder="Search flight, airline, city or seat" />
        </div>
        <label htmlFor="lb-year" className="sr-only">Year</label>
        <select id="lb-year" className="select select--compact" value={year} onChange={(e) => setParams((current) => { if (e.target.value) current.set('year', e.target.value); else current.delete('year'); return current }, { replace: true })}>
          <option value="">All years</option>
          {data.years.map((y) => (
            <option key={y} value={y}>
              {y}
            </option>
          ))}
        </select>
        <button type="button" className="btn-outline" aria-pressed={selecting} onClick={toggleSelecting} disabled={empty}>
          {selecting ? 'Done' : 'Select'}
        </button>
        {(q !== '' || year !== '') && (
          <button type="button" className="btn-ghost" onClick={() => { setSearch(''); setParams({}, { replace: true }) }}>
            Clear filters
          </button>
        )}
      </div>

      {selecting && (
        <section className="bulk-bar" aria-label="Bulk actions">
          <p className="bulk-bar__count" role="status">
            {selected.size === 0 ? 'Select flights to edit' : `${selected.size} selected`}
          </p>
          <div className="bulk-bar__actions">
            <label htmlFor="bulk-cabin" className="sr-only">Cabin</label>
            <select id="bulk-cabin" className="select select--compact" value={bulkCabin} onChange={(event) => setBulkCabin(event.target.value as Cabin | '')}>
              <option value="">Set cabin…</option>
              {CABIN_CLASSES.map((value) => (
                <option key={value} value={value}>{CABIN_LABELS[value]}</option>
              ))}
            </select>
            <button
              type="button"
              className="btn-outline"
              disabled={selected.size === 0 || bulkCabin === '' || bulk.isPending}
              onClick={() => bulk.mutate({ ids: [...selected], cabin: bulkCabin })}
            >
              Apply cabin
            </button>
            <label htmlFor="bulk-trip" className="sr-only">Trip</label>
            <select id="bulk-trip" className="select select--compact" value={bulkTripId} onChange={(event) => setBulkTripId(event.target.value)}>
              <option value="">Move to trip…</option>
              {(trips.data?.trips ?? []).map((trip) => (
                <option key={trip.id} value={trip.id}>{trip.name}</option>
              ))}
              <option value="__none">Remove from trip</option>
            </select>
            <button
              type="button"
              className="btn-outline"
              disabled={selected.size === 0 || bulkTripId === '' || bulk.isPending}
              onClick={() => bulk.mutate({ ids: [...selected], tripId: bulkTripId === '__none' ? null : bulkTripId })}
            >
              Move
            </button>
            <button
              type="button"
              className="btn-outline btn-outline--danger"
              disabled={selected.size === 0 || bulk.isPending}
              onClick={() => bulkDeleteDialog.current?.showModal()}
            >
              Delete
            </button>
          </div>
          {bulk.isError && <p role="alert" className="form-error">Bulk change failed: {(bulk.error as Error).message}</p>}
        </section>
      )}

      {empty ? (
        <>
          <RouteSchematic variant="route" />
          <p className="page__meta logbook-empty">
            {q || year ? 'No flights match the filters.' : 'Your logbook is empty. Log a flight, or follow one and let it flow in automatically after landing.'}
          </p>
          {!(q || year) && (
            <div className="actions-row">
              <Link className="btn" to="/add">Log or track a flight</Link>
            </div>
          )}
        </>
      ) : view === 'table' ? (
        <>
          {data.planned.length > 0 && <Group title="Planned" count={data.planned.length} items={data.planned} onEdit={requestEdit} onDelete={requestDelete} deleting={remove.isPending} selecting={selecting} selected={selected} onToggle={toggleSelected} onToggleAll={toggleGroup} planned />}
          {data.flown.length > 0 && <Group title="Flown" count={data.flown.length} items={data.flown} onEdit={requestEdit} onDelete={requestDelete} deleting={remove.isPending} selecting={selecting} selected={selected} onToggle={toggleSelected} onToggleAll={toggleGroup} />}
          {data.manual.length > 0 && <Group title="Self-entered" count={data.manual.length} items={data.manual} onEdit={requestEdit} onDelete={requestDelete} deleting={remove.isPending} selecting={selecting} selected={selected} onToggle={toggleSelected} onToggleAll={toggleGroup} />}
        </>
      ) : (
        <div className="logbook-cards">
          {[...data.planned, ...data.flown, ...data.manual]
            .sort((a, b) => b.flight.scheduledDeparture.localeCompare(a.flight.scheduledDeparture))
            .map((it) => (
              <article key={it.id} className="logbook-card">
                <Link to={`/flight/${it.flight.id}`} className="logbook-card__link">
                  <span className="sr-only">Open {it.flight.flightCode}</span>
                </Link>
                <span className="logbook-card__date">{flightDate(it.flight)}</span>
                <span className="logbook-card__code">{it.flight.flightCode}</span>
                <span className="logbook-card__route">{it.flight.departure.iata ?? it.flight.departure.icao} → {it.flight.arrival.iata ?? it.flight.arrival.icao}</span>
                <span className="logbook-card__meta">{it.flight.airline?.name ?? ''} · {it.flight.aircraft?.icaoType ?? ''}</span>
                <button type="button" className="logbook-card__edit" onClick={() => requestEdit(it)} aria-label={`Edit ${it.flight.flightCode}`}>
                  Edit
                </button>
              </article>
            ))}
        </div>
      )}

      {remove.isError && <p className="form-error" role="alert">Could not remove the flight. It is still in your logbook; select Remove again to retry.</p>}
      <dialog ref={bulkDeleteDialog} className="confirm-dialog" aria-labelledby="bulk-delete-title">
        <h2 id="bulk-delete-title">Remove {selected.size} flights from your logbook?</h2>
        <p>This removes your seat, cabin, rating and note for each one. The shared flight records remain.</p>
        <div className="actions-row">
          <button type="button" className="btn-outline" onClick={() => bulkDeleteDialog.current?.close()}>Keep them</button>
          <button type="button" className="btn-danger" disabled={bulk.isPending} onClick={() => bulk.mutate({ ids: [...selected], delete: true })}>
            {bulk.isPending ? 'Removing…' : `Remove ${selected.size} flights`}
          </button>
        </div>
      </dialog>
      <dialog ref={editDialog} className="confirm-dialog log-edit-dialog" aria-labelledby="edit-flight-title" onClose={() => setPendingEdit(null)}>
        <h2 id="edit-flight-title">Edit {pendingEdit?.flight.flightCode ?? 'flight'}</h2>
        {pendingEdit && (
          <LogEntryForm
            key={pendingEdit.id}
            item={pendingEdit}
            saving={update.isPending}
            error={update.isError ? (update.error as Error).message : null}
            onSave={(payload) => update.mutate({ id: pendingEdit.id, payload })}
            onCancel={() => editDialog.current?.close()}
          />
        )}
      </dialog>
      <dialog ref={deleteDialog} className="confirm-dialog" aria-labelledby="delete-flight-title" onClose={() => setPendingDelete(null)}>
        <h2 id="delete-flight-title">Remove {pendingDelete?.flight.flightCode ?? 'this flight'} from your logbook?</h2>
        <p>This removes your personal seat, cabin, rating and note. The shared flight record remains available.</p>
        <div className="actions-row">
          <button type="button" className="btn-outline" onClick={() => deleteDialog.current?.close()}>Keep record</button>
          <button type="button" className="btn-danger" disabled={remove.isPending || !pendingDelete} onClick={() => {
            if (!pendingDelete) return
            remove.mutate(pendingDelete.id)
            deleteDialog.current?.close()
          }}>{remove.isPending ? 'Removing…' : 'Remove from logbook'}</button>
        </div>
      </dialog>
    </div>
  )
}

function StatRow({ stats, expanded, onToggle }: { stats: StatsPayload; expanded: boolean; onToggle: () => void }) {
  return (
    <div className="statstrip">
      <StatBlock value={String(stats.flights)} label="Flights flown" />
      <StatBlock value={formatDistance(stats.distanceKm)} label="Distance" />
      <StatBlock value={formatDuration(stats.minutes)} label="Time in the air" />
      <StatBlock value={String(stats.uniqueAirports)} label="Airports" />
      {expanded && (
        <>
          <StatBlock value={String(stats.uniqueAirlines)} label="Airlines" />
          <StatBlock value={String(stats.uniqueAircraftTypes)} label="Aircraft types" />
          <StatBlock value={String(stats.countriesVisited)} label="Countries" />
        </>
      )}
      <button type="button" className="btn-ghost" onClick={onToggle}>{expanded ? 'Less' : 'More'}</button>
    </div>
  )
}

function StatBlock({ value, label }: { value: string; label: string }) {
  return (
    <div className="stattile">
      <span className="stattile__value">{value}</span>
      <span className="stattile__label">{label}</span>
    </div>
  )
}

function Group({
  title,
  count,
  items,
  planned,
  onEdit,
  onDelete,
  deleting,
  selecting,
  selected,
  onToggle,
  onToggleAll,
}: {
  title: string
  count: number
  items: UserFlightItem[]
  planned?: boolean
  onEdit: (item: UserFlightItem) => void
  onDelete: (item: UserFlightItem) => void
  deleting: boolean
  selecting: boolean
  selected: Set<string>
  onToggle: (id: string) => void
  onToggleAll: (items: UserFlightItem[]) => void
}) {
  const allSelected = items.length > 0 && items.every((item) => selected.has(item.id))
  return (
    <section className="board-group" aria-label={title}>
      <h2 className="board-group__title">{title} <span className="board-group__count">{count}</span></h2>
      <div className="logtable-wrap">
        <table className="logtable">
          <thead>
            <tr>
              {selecting && (
                <th scope="col" className="logtable__select">
                  <input
                    type="checkbox"
                    checked={allSelected}
                    onChange={() => onToggleAll(items)}
                    aria-label={`Select all ${title.toLowerCase()} flights`}
                  />
                </th>
              )}
              <th scope="col">Date</th>
              <th scope="col">Flight</th>
              <th scope="col">Route</th>
              <th scope="col">Dep – Arr</th>
              <th scope="col">Aircraft</th>
              <th scope="col">Cabin</th>
              <th scope="col">Seat</th>
              <th scope="col">Rating</th>
              <th scope="col">Note</th>
              <th scope="col">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {items.map((it) => (
              <tr key={it.id} className={selected.has(it.id) ? 'logtable__row--selected' : undefined}>
                {selecting && (
                  <td className="logtable__select">
                    <input
                      type="checkbox"
                      checked={selected.has(it.id)}
                      onChange={() => onToggle(it.id)}
                      aria-label={`Select ${it.flight.flightCode}`}
                    />
                  </td>
                )}
                <td className="mono" data-label="Date">{flightDate(it.flight)}</td>
                <td data-label="Flight" className="logtable__flight">
                  <Link to={`/flight/${it.flight.id}`} className="logtable__code">
                    {it.flight.flightCode}
                  </Link>
                  {planned && <span className="relation-chip">planned</span>}
                </td>
                <td className="mono" data-label="Route">
                  {it.flight.departure.iata} <span className="logtable__arrow">→</span> {it.flight.arrival.iata}
                </td>
                <td className="mono logtable__times" data-label="Dep · Arr">
                  {formatLocal(it.flight.scheduledDeparture, it.flight.departure.tz)} – {formatLocal(it.flight.scheduledArrival, it.flight.arrival.tz)}
                </td>
                <td data-label="Aircraft">
                  <span className="logtable__aircraft">{it.flight.aircraft?.registration ?? '—'}</span>
                  {it.flight.aircraft?.icaoType ? <span className="logtable__type">{it.flight.aircraft.icaoType}</span> : null}
                </td>
                <td data-label="Cabin">{it.cabin === 'none' ? <span className="muted">—</span> : <span className="tag">{it.cabin}</span>}</td>
                <td className="mono" data-label="Seat">{it.seat ?? <span className="muted">—</span>}</td>
                <td data-label="Rating">
                  {it.rating ? (
                    <span className="stars" role="img" aria-label={`${it.rating} out of 5`}>
                      {'★'.repeat(it.rating)}
                      <span className="stars__off">{'★'.repeat(5 - it.rating)}</span>
                    </span>
                  ) : (
                    <span className="muted">—</span>
                  )}
                </td>
                <td className="logtable__note" data-label="Note">{it.note ?? ''}</td>
                <td className="logtable__actions">
                  {!selecting && (
                    <>
                      <button type="button" className="btn-quiet" onClick={() => onEdit(it)} aria-label={`Edit ${it.flight.flightCode}`}>
                        Edit
                      </button>
                      <button type="button" className="btn-quiet-danger" disabled={deleting} onClick={() => onDelete(it)} aria-label={`Remove ${it.flight.flightCode} from your logbook`}>
                        Remove
                      </button>
                    </>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  )
}

function flightDate(f: FlightRead): string {
  const iso = f.actualDeparture ?? f.scheduledDeparture
  return new Date(iso).toISOString().slice(0, 10)
}

const CABIN_LABELS: Record<Cabin, string> = {
  none: 'Not recorded',
  eco: 'Economy',
  premium: 'Premium economy',
  business: 'Business',
  first: 'First',
}

function YearInReview({ items, year }: { items: UserFlightItem[]; year: string }) {
  items = items.filter((item) => item.flight.scheduledDeparture.startsWith(`${year}-`))
  const total = items.length
  const distance = items.reduce((s, it) => s + (it.flight.distanceKm ?? 0), 0)
  const earthCircumference = 40075
  const timesAround = (distance / earthCircumference).toFixed(1)
  const durations = items.map((it) => {
    const d = (new Date(it.flight.actualArrival ?? it.flight.scheduledArrival).getTime() - new Date(it.flight.actualDeparture ?? it.flight.scheduledDeparture).getTime()) / 60000
    return { item: it, minutes: d }
  }).filter((x) => x.minutes > 0)
  const longest = durations.length ? durations.reduce((a, b) => (b.minutes > a.minutes ? b : a)) : null
  const shortest = durations.length ? durations.reduce((a, b) => (b.minutes < a.minutes ? b : a)) : null
  const routeCounts = new Map<string, number>()
  items.forEach((it) => {
    const r = `${it.flight.departure.iata ?? it.flight.departure.icao}→${it.flight.arrival.iata ?? it.flight.arrival.icao}`
    routeCounts.set(r, (routeCounts.get(r) ?? 0) + 1)
  })
  const topRoute = [...routeCounts.entries()].sort((a, b) => b[1] - a[1])[0]
  const typeCounts = new Map<string, number>()
  items.forEach((it) => {
    const t = it.flight.aircraft?.icaoType ?? 'unknown'
    typeCounts.set(t, (typeCounts.get(t) ?? 0) + 1)
  })
  const topType = [...typeCounts.entries()].sort((a, b) => b[1] - a[1])[0]
  return (
    <section className="data-panel" aria-label="Year in review">
      <div className="stats-section-heading">
        <h2 className="data-panel__title" style={{ margin: 0 }}>Year in review</h2>
        <Link className="quietlink" to={`/stats/${year}`}>Open {year} review</Link>
      </div>
      <p className="form-note">{total} flights · {formatDistance(distance)} · {timesAround}× around the Earth</p>
      {longest && <p className="form-note">Longest: {longest.item.flight.flightCode} {longest.item.flight.departure.iata}→{longest.item.flight.arrival.iata} ({formatDuration(longest.minutes)})</p>}
      {shortest && <p className="form-note">Shortest: {shortest.item.flight.flightCode} {shortest.item.flight.departure.iata}→{shortest.item.flight.arrival.iata} ({formatDuration(shortest.minutes)})</p>}
      {topRoute && <p className="form-note">Top route: {topRoute[0]} ({topRoute[1]}×)</p>}
      {topType && <p className="form-note">Top aircraft: {topType[0]} ({topType[1]}×)</p>}
    </section>
  )
}

function LogEntryForm({
  item,
  saving,
  error,
  onSave,
  onCancel,
}: {
  item: UserFlightItem
  saving: boolean
  error: string | null
  onSave: (payload: Record<string, unknown>) => void
  onCancel: () => void
}) {
  const [seat, setSeat] = useState(item.seat ?? '')
  const [cabin, setCabin] = useState<Cabin>(item.cabin)
  const [rating, setRating] = useState(item.rating ?? 0)
  const [note, setNote] = useState(item.note ?? '')

  function submit(event: FormEvent) {
    event.preventDefault()
    onSave({
      seat: seat.trim() || null,
      cabin,
      rating: rating > 0 ? rating : null,
      note: note.trim() || null,
    })
  }

  return (
    <form className="settings-stack" onSubmit={submit}>
      <p className="form-note">{item.flight.departure.iata ?? item.flight.departure.icao} → {item.flight.arrival.iata ?? item.flight.arrival.icao} · {flightDate(item.flight)}</p>
      <div className="field">
        <label htmlFor="edit-seat">Seat</label>
        <input id="edit-seat" className="input" maxLength={8} value={seat} onChange={(event) => setSeat(event.target.value)} placeholder="e.g. 12A" />
      </div>
      <div className="field">
        <label htmlFor="edit-cabin">Cabin</label>
        <select id="edit-cabin" className="select" value={cabin} onChange={(event) => setCabin(event.target.value as Cabin)}>
          {CABIN_CLASSES.map((value) => (
            <option key={value} value={value}>{CABIN_LABELS[value]}</option>
          ))}
        </select>
      </div>
      <div className="field">
        <label htmlFor="edit-rating">Rating</label>
        <select id="edit-rating" className="select" value={rating} onChange={(event) => setRating(Number(event.target.value))}>
          <option value={0}>Not rated</option>
          {[1, 2, 3, 4, 5].map((value) => (
            <option key={value} value={value}>{value} out of 5</option>
          ))}
        </select>
      </div>
      <div className="field">
        <label htmlFor="edit-note">Note</label>
        <textarea id="edit-note" className="textarea" maxLength={4000} value={note} onChange={(event) => setNote(event.target.value)} />
      </div>
      {error && <p className="form-error" role="alert">Could not save: {error}</p>}
      <div className="actions-row" style={{ marginTop: 0 }}>
        <button className="btn-outline" type="button" onClick={onCancel}>Cancel</button>
        <button className="btn" type="submit" disabled={saving}>{saving ? 'Saving…' : 'Save changes'}</button>
      </div>
    </form>
  )
}
