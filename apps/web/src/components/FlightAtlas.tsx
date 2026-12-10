import { useEffect, useMemo, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  geoCentroid,
  geoGraticule,
  geoInterpolate,
  geoNaturalEarth1,
  geoPath,
} from 'd3-geo'
import type { FeatureCollection, Geometry, Point } from 'geojson'
import type { AirportInfo, AirportSearchResult, BoardPayload } from '@gfloge/shared'
import { api } from '../api/client'

// The atlas is always the "glowing midnight screen" from DESIGN.md — an SVG
// world map drawn from bundled Natural Earth data, not a tile layer. No
// network calls to a third party, and it reads the same in light and dark
// themes because .atlas-panel always sets its own dark surface tokens.

type BoardItem = BoardPayload['active'][number]
type CountryProperties = { name: string; continent: string; labelRank: number }
type PlaceProperties = { name: string; scaleRank: number; labelRank: number; country: string; capital: boolean }
type WorldData = {
  countries: FeatureCollection<Geometry, CountryProperties>
  places: FeatureCollection<Point, PlaceProperties>
}
type View = { scale: number; x: number; y: number }

export type AtlasAirport = {
  id: string
  code: string | null
  name: string
  city: string
  lon: number
  lat: number
}

export type AtlasRoute = {
  id: string
  code?: string | null
  from: AtlasAirport
  to: AtlasAirport
  track?: Array<{ lon: number; lat: number }>
  position?: { lon: number; lat: number }
}

const WIDTH = 1200
const HEIGHT = 700
const INITIAL_VIEW: View = { scale: 1, x: 0, y: 0 }
/** A gentle zoom for framing one airport or a short, explicit focus request. */
const FOCUS_SCALE = 6

async function readGzipJson<T>(url: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(url, { signal })
  if (!response.ok) throw new Error('The bundled map file could not be loaded.')
  if (!response.body) throw new Error('The bundled map file could not be loaded.')
  // A server or proxy that already decodes gzip (most do) hands back a plain
  // JSON body; only pipe through DecompressionStream when it hasn't.
  const alreadyDecoded = response.headers.get('content-encoding') === 'gzip'
  if (alreadyDecoded) {
    return response.json() as Promise<T>
  }
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('This browser cannot open the bundled map data.')
  }
  const body = response.body.pipeThrough(new DecompressionStream('gzip'))
  return new Response(body).json() as Promise<T>
}

async function loadWorld(signal: AbortSignal): Promise<WorldData> {
  const [countries, places] = await Promise.all([
    readGzipJson<WorldData['countries']>('/geo/ne-50m-countries.geojson.gz', signal),
    readGzipJson<WorldData['places']>('/geo/ne-50m-places.geojson.gz', signal),
  ])
  return { countries, places }
}

export function useWorldAtlas() {
  return useQuery({
    queryKey: ['world-atlas', 'natural-earth-50m'],
    queryFn: ({ signal }) => loadWorld(signal),
    staleTime: Infinity,
    gcTime: 30 * 60 * 1000,
    retry: 1,
  })
}

export function toAtlasAirport(airport: AirportInfo | (AirportSearchResult & { lat: number; lon: number })): AtlasAirport {
  const code = airport.iata ?? airport.icao
  return {
    id: `${code ?? airport.name}:${airport.lat.toFixed(4)}:${airport.lon.toFixed(4)}`,
    code,
    name: airport.name,
    city: airport.city ?? '',
    lon: airport.lon,
    lat: airport.lat,
  }
}

export function FlightAtlas({
  items,
  selected,
  onSelectFlight,
}: {
  items: BoardItem[]
  selected: BoardItem | null
  onSelectFlight?: (id: string | null) => void
}) {
  const { routes, airports } = useMemo(() => {
    const byId = new Map<string, AtlasAirport>()
    const routes = items.map((item) => {
      const from = toAtlasAirport(item.flight.departure)
      const to = toAtlasAirport(item.flight.arrival)
      byId.set(from.id, from)
      byId.set(to.id, to)
      return { id: item.userFlightId, code: item.flight.flightCode, from, to }
    })
    return { routes, airports: [...byId.values()] }
  }, [items])

  return (
    <AtlasSurface
      routes={routes}
      airports={airports}
      selectedRouteId={selected?.userFlightId ?? null}
      onSelectRoute={onSelectFlight}
      heading="World overview"
      countLabel={`${items.length} ${items.length === 1 ? 'route' : 'routes'}`}
      footerLabel="Airport positions from Gfloge reference data"
      description="Select a flight in the manifest to emphasize its great-circle route and origin and destination airports."
      search
    />
  )
}

export function AtlasSurface({
  routes,
  airports,
  selectedRouteId = null,
  featuredAirportId = null,
  onSelectRoute,
  heading = 'World overview',
  countLabel,
  footerLabel = 'Made with Natural Earth · public-domain geography',
  description = 'Pan and zoom the geographic map. Airport coordinates and great-circle routes are taken from the selected records.',
  initialCenter,
  initialZoom,
  search = false,
}: {
  routes: AtlasRoute[]
  airports: AtlasAirport[]
  selectedRouteId?: string | null
  featuredAirportId?: string | null
  onSelectRoute?: (id: string | null) => void
  heading?: string
  countLabel?: string
  footerLabel?: string
  description?: string
  /** [lat, lon] to frame on load, e.g. a single airport. */
  initialCenter?: [number, number]
  /** Roughly 1 (whole world) to 8 (closest). Only used alongside initialCenter. */
  initialZoom?: number
  /** Show the built-in "Search airport…" box that flies the view to a result. */
  search?: boolean
}) {
  const world = useWorldAtlas()
  const [view, setView] = useState(INITIAL_VIEW)
  const [dragging, setDragging] = useState(false)
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<AirportSearchResult[]>([])
  const svgRef = useRef<SVGSVGElement>(null)
  const dragRef = useRef<{ x: number; y: number; viewX: number; viewY: number } | null>(null)
  const didMoved = useRef(false)
  const framedFor = useRef<string | null>(null)
  const scaleRef = useRef(INITIAL_VIEW.scale)
  const zoomAtRef = useRef<(factor: number, clientX?: number, clientY?: number) => void>(() => {})

  const projection = useMemo(() => {
    if (!world.data) return null
    return geoNaturalEarth1().fitExtent([[16, 20], [WIDTH - 16, HEIGHT - 20]], world.data.countries)
  }, [world.data])
  const path = useMemo(() => (projection ? geoPath(projection) : null), [projection])
  const selectedRoute = routes.find((route) => route.id === selectedRouteId) ?? null

  const worldCountries = useMemo(() => {
    if (!world.data || !path || !projection) return null
    return world.data.countries.features.map((feature, index) => {
      const centroid = geoCentroid(feature)
      return {
        key: `${feature.properties.name}-${index}`,
        name: feature.properties.name,
        labelRank: Number(feature.properties.labelRank),
        path: path(feature) ?? undefined,
        point: projection(centroid),
      }
    })
  }, [path, projection, world.data])

  const graticulePath = useMemo(() => {
    if (!path) return null
    return path(geoGraticule().step(view.scale > 2 ? [15, 15] : [30, 30])())
  }, [path, view.scale])

  const visiblePlaces = useMemo(() => {
    if (!world.data || !projection) return []
    const maxRank = view.scale < 1.25 ? 0 : view.scale < 1.8 ? 1 : 2
    return world.data.places.features.flatMap((place) => {
      if (place.properties.scaleRank > maxRank) return []
      const coordinates = place.geometry.coordinates
      if (coordinates.length < 2) return []
      const point = projection([coordinates[0]!, coordinates[1]!])
      if (!point) return []
      const x = view.x + view.scale * point[0]
      const y = view.y + view.scale * point[1]
      if (x < -20 || x > WIDTH + 20 || y < -20 || y > HEIGHT + 20) return []
      return [{ place, x: point[0], y: point[1] }]
    })
  }, [projection, view.scale, view.x, view.y, world.data])

  const routePaths = useMemo(() => {
    if (!path) return []
    return routes.map((route) => {
      const coordinates = [[route.from.lon, route.from.lat], [route.to.lon, route.to.lat]]
      return {
        id: route.id,
        code: route.code,
        from: route.from,
        to: route.to,
        selected: route.id === selectedRouteId,
        d: path({ type: 'LineString', coordinates }) ?? undefined,
        trackD: route.track?.length && route.track.length > 1
          ? path({ type: 'LineString', coordinates: route.track.map((point) => [point.lon, point.lat]) }) ?? undefined
          : undefined,
        position: route.position ? projection?.([route.position.lon, route.position.lat]) : null,
      }
    })
  }, [path, projection, routes, selectedRouteId])

  const airportPoints = useMemo(() => {
    if (!projection) return []
    const roles = new Map<string, 'origin' | 'destination' | 'featured'>()
    if (selectedRoute) {
      roles.set(selectedRoute.from.id, 'origin')
      roles.set(selectedRoute.to.id, 'destination')
    }
    if (featuredAirportId && !roles.has(featuredAirportId)) roles.set(featuredAirportId, 'featured')
    return airports.flatMap((airport) => {
      const point = projection([airport.lon, airport.lat])
      return point ? [{ airport, role: roles.get(airport.id) ?? null, x: point[0], y: point[1] }] : []
    })
  }, [airports, featuredAirportId, projection, selectedRoute])

  function clampView(next: View): View {
    const scale = Math.min(8, Math.max(1, next.scale))
    return {
      scale,
      x: Math.min(0, Math.max(WIDTH * (1 - scale), next.x)),
      y: Math.min(0, Math.max(HEIGHT * (1 - scale), next.y)),
    }
  }

  function viewCenteredOn(lon: number, lat: number, scale: number): View | null {
    if (!projection) return null
    const point = projection([lon, lat])
    if (!point) return null
    return clampView({ scale, x: WIDTH / 2 - point[0] * scale, y: HEIGHT / 2 - point[1] * scale })
  }

  // Frame an explicit focus (an airport page, say) once per request.
  useEffect(() => {
    if (!projection || !initialCenter) return
    const key = `${initialCenter[0]},${initialCenter[1]},${initialZoom ?? ''}`
    if (framedFor.current === key) return
    const next = viewCenteredOn(initialCenter[1], initialCenter[0], initialZoom ?? FOCUS_SCALE)
    if (next) {
      framedFor.current = key
      setView(next)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projection, initialCenter?.[0], initialCenter?.[1], initialZoom])

  // With no explicit focus, auto-frame a single selected route the first time it appears.
  useEffect(() => {
    if (initialCenter || !selectedRoute || !projection) return
    const key = `route:${selectedRoute.id}`
    if (framedFor.current === key) return
    framedFor.current = key
    centerRoute()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialCenter, projection, selectedRoute?.id])

  function svgPoint(clientX: number, clientY: number): [number, number] {
    const svg = svgRef.current
    const matrix = svg?.getScreenCTM()
    if (!svg || !matrix) return [WIDTH / 2, HEIGHT / 2]
    const point = svg.createSVGPoint()
    point.x = clientX
    point.y = clientY
    const local = point.matrixTransform(matrix.inverse())
    return [local.x, local.y]
  }

  function zoomAt(factor: number, clientX?: number, clientY?: number) {
    const [px, py] = clientX !== undefined && clientY !== undefined ? svgPoint(clientX, clientY) : [WIDTH / 2, HEIGHT / 2]
    setView((current) => {
      const scale = Math.min(8, Math.max(1, current.scale * factor))
      const ratio = scale / current.scale
      return clampView({ scale, x: px - (px - current.x) * ratio, y: py - (py - current.y) * ratio })
    })
  }

  function pan(dx: number, dy: number) {
    setView((current) => clampView({ ...current, x: current.x + dx, y: current.y + dy }))
  }

  zoomAtRef.current = zoomAt
  useEffect(() => {
    scaleRef.current = view.scale
  }, [view.scale])

  // React's onWheel is registered passively at the root, so preventDefault()
  // there does not stop page scrolling. Attach a native non-passive listener
  // to the SVG once it is mounted (world data loaded).
  useEffect(() => {
    const svg = svgRef.current
    if (!svg) return
    function handleWheel(event: globalThis.WheelEvent) {
      // Normalise line/page deltas so trackpads and mice feel similar.
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? HEIGHT : 1
      const delta = Math.max(-120, Math.min(120, event.deltaY * unit))
      if (delta === 0) return
      // At either end of the range, let the page scroll instead of trapping it.
      if (delta > 0 && scaleRef.current <= 1.0001) return
      if (delta < 0 && scaleRef.current >= 7.9999) return
      event.preventDefault()
      zoomAtRef.current(Math.exp(-delta * 0.0015), event.clientX, event.clientY)
    }
    svg.addEventListener('wheel', handleWheel, { passive: false })
    return () => svg.removeEventListener('wheel', handleWheel)
  }, [world.data])

  function centerRoute() {
    if (!selectedRoute || !projection) return
    const midpoint = geoInterpolate(
      [selectedRoute.from.lon, selectedRoute.from.lat],
      [selectedRoute.to.lon, selectedRoute.to.lat],
    )(0.5)
    const next = viewCenteredOn(midpoint[0], midpoint[1], 2.25)
    if (next) setView(next)
  }

  function selectRoute(id: string) {
    onSelectRoute?.(id === selectedRouteId ? null : id)
  }

  // Airport search: debounced lookup, flies the view to the chosen result.
  useEffect(() => {
    if (!search || query.trim().length < 2) {
      setResults([])
      return
    }
    let cancelled = false
    const handle = window.setTimeout(() => {
      api
        .get<{ results: AirportSearchResult[] }>(`/api/v1/airports?q=${encodeURIComponent(query)}`)
        .then((response) => {
          if (cancelled) return
          setResults((response.results ?? []).filter((airport) => airport.lat !== null && airport.lon !== null).slice(0, 6))
        })
        .catch(() => {
          if (!cancelled) setResults([])
        })
    }, 220)
    return () => {
      cancelled = true
      window.clearTimeout(handle)
    }
  }, [search, query])

  function flyToAirport(airport: AirportSearchResult) {
    if (airport.lat === null || airport.lon === null) return
    const next = viewCenteredOn(airport.lon, airport.lat, FOCUS_SCALE)
    if (next) setView(next)
    setQuery('')
    setResults([])
  }

  return (
    <section className="atlas-panel" aria-label="Geographic flight atlas">
      <div className="atlas-panel__topline">
        <div>
          <span className="atlas-panel__kicker">{heading}</span>
          <span className="atlas-panel__scale">World map · 1:50m</span>
        </div>
        <span className="atlas-panel__route-count">{countLabel ?? `${routes.length} ${routes.length === 1 ? 'route' : 'routes'}`}</span>
      </div>

      <div className="atlas-canvas">
        {world.data && projection && path && worldCountries ? (
          <svg
            ref={svgRef}
            className="atlas-canvas__svg"
            viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
            role="img"
            aria-labelledby="atlas-title atlas-description"
            onPointerDown={(event) => {
              if (event.button !== 0) return
              const [x, y] = svgPoint(event.clientX, event.clientY)
              dragRef.current = { x, y, viewX: view.x, viewY: view.y }
              didMoved.current = false
              setDragging(true)
              event.currentTarget.setPointerCapture(event.pointerId)
            }}
            onPointerMove={(event) => {
              const start = dragRef.current
              if (!start) return
              const [x, y] = svgPoint(event.clientX, event.clientY)
              const dx = x - start.x
              const dy = y - start.y
              if (Math.abs(dx) > 2 || Math.abs(dy) > 2) didMoved.current = true
              setView((current) => clampView({ ...current, x: start.viewX + dx, y: start.viewY + dy }))
            }}
            onPointerUp={() => { dragRef.current = null; setDragging(false) }}
            onPointerCancel={() => { dragRef.current = null; setDragging(false) }}
            data-dragging={dragging ? 'true' : undefined}
          >
            <title id="atlas-title">Flight route map</title>
            <desc id="atlas-description">{description}</desc>
            <defs>
              <clipPath id="atlas-viewport"><rect width={WIDTH} height={HEIGHT} /></clipPath>
            </defs>
            <rect width={WIDTH} height={HEIGHT} className="atlas-canvas__ocean" />
            <g clipPath="url(#atlas-viewport)" transform={`translate(${view.x} ${view.y}) scale(${view.scale})`}>
              {graticulePath && <path d={graticulePath} className="atlas-graticule" />}
              {worldCountries.map((country) => country.path && (
                <path key={country.key} d={country.path} className="atlas-country" />
              ))}
              {worldCountries.map((country) => {
                const rankLimit = view.scale < 1.35 ? 2 : view.scale < 2.1 ? 4 : 6
                if (country.labelRank > rankLimit || !country.point) return null
                return (
                  <text
                    key={`label-${country.key}`}
                    x={country.point[0]}
                    y={country.point[1]}
                    className="atlas-country-label"
                    style={{ fontSize: `${10 / view.scale}px` }}
                  >
                    {country.name}
                  </text>
                )
              })}
              {visiblePlaces.map(({ place, x, y }) => (
                <g key={`place-${place.properties.name}-${place.properties.country}`} className="atlas-place-label" style={{ fontSize: `${9.5 / view.scale}px` }}>
                  <circle cx={x} cy={y} r={1.7 / view.scale} />
                  <text x={x + 4 / view.scale} y={y - 3 / view.scale}>{place.properties.name}</text>
                </g>
              ))}
              {routePaths.map((route) => route.d && (
                <g
                  key={route.id}
                  className={onSelectRoute ? 'atlas-route-group atlas-route-group--interactive' : 'atlas-route-group'}
                  role={onSelectRoute ? 'button' : undefined}
                  tabIndex={onSelectRoute ? 0 : undefined}
                  aria-label={onSelectRoute ? `${route.code ?? 'Flight'}: ${route.from.code ?? route.from.name} to ${route.to.code ?? route.to.name}` : undefined}
                  aria-pressed={onSelectRoute ? route.selected : undefined}
                  onClick={onSelectRoute ? () => { if (!didMoved.current) selectRoute(route.id) } : undefined}
                  onKeyDown={onSelectRoute ? (event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); selectRoute(route.id) } } : undefined}
                >
                  {onSelectRoute && <path d={route.d} className="atlas-route-hit" vectorEffect="non-scaling-stroke" />}
                  <path d={route.d} className={`atlas-route${route.selected ? ' atlas-route--selected' : ''}`} vectorEffect="non-scaling-stroke" />
                  {route.trackD && <path d={route.trackD} className="atlas-route--track" vectorEffect="non-scaling-stroke" />}
                  {route.position && (
                    <g className="atlas-live-position" transform={`translate(${route.position[0]} ${route.position[1]})`}>
                      <circle r={8 / view.scale} vectorEffect="non-scaling-stroke" />
                      <path d={`M${-5 / view.scale},0 H${5 / view.scale} M0,${-5 / view.scale} V${5 / view.scale}`} vectorEffect="non-scaling-stroke" />
                    </g>
                  )}
                </g>
              ))}
              {airportPoints.map(({ airport, role, x, y }) => (
                <g key={airport.id}>
                  {role === 'origin' ? (
                    <circle cx={x} cy={y} r={7 / view.scale} className="atlas-airport atlas-airport--origin" vectorEffect="non-scaling-stroke" />
                  ) : role === 'destination' ? (
                    <path d={`M${x},${y - 6 / view.scale} L${x + 6 / view.scale},${y} L${x},${y + 6 / view.scale} L${x - 6 / view.scale},${y} Z`} className="atlas-airport atlas-airport--destination" vectorEffect="non-scaling-stroke" />
                  ) : role === 'featured' ? (
                    <circle cx={x} cy={y} r={6 / view.scale} className="atlas-airport atlas-airport--featured" vectorEffect="non-scaling-stroke" />
                  ) : (
                    <circle cx={x} cy={y} r={2.8 / view.scale} className="atlas-airport atlas-airport--context" vectorEffect="non-scaling-stroke" />
                  )}
                  {(role || view.scale > 1.4) && airport.code && (
                    <text x={x + 8 / view.scale} y={y + 4 / view.scale} className="atlas-airport-label" style={{ fontSize: `${11 / view.scale}px` }}>
                      {airport.code}
                    </text>
                  )}
                </g>
              ))}
            </g>
          </svg>
        ) : world.isError ? (
          <div className="atlas-state" role="alert">
            <p>The local map data could not be loaded.</p>
            <button className="btn-outline" type="button" onClick={() => void world.refetch()}>Retry map</button>
          </div>
        ) : (
          <div className="atlas-state" aria-busy="true">
            <p>Loading local geographic data…</p>
          </div>
        )}

        {search && (
          <div className="atlas-search">
            <div className="searchfield">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
                <circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" />
              </svg>
              <input
                type="search"
                placeholder="Search airport…"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                aria-label="Search for an airport to center the map on"
              />
            </div>
            {results.length > 0 && (
              <ul className="combobox-list atlas-search__results">
                {results.map((airport) => (
                  <li key={airport.id}>
                    <button type="button" onClick={() => flyToAirport(airport)}>
                      <span>{airport.iata ?? airport.icao ?? '—'}</span>
                      <small>{airport.name}</small>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        <div className="atlas-controls" role="group" aria-label="Map controls">
          <button type="button" onClick={() => zoomAt(1.35)} aria-label="Zoom in">+</button>
          <button type="button" onClick={() => zoomAt(1 / 1.35)} aria-label="Zoom out">−</button>
          <span className="atlas-controls__rule" />
          <button type="button" onClick={() => pan(0, -80)} aria-label="Pan map north">↑</button>
          <div>
            <button type="button" onClick={() => pan(80, 0)} aria-label="Pan map west">←</button>
            <button type="button" onClick={() => setView(INITIAL_VIEW)} aria-label="Reset map view">⌂</button>
            <button type="button" onClick={() => pan(-80, 0)} aria-label="Pan map east">→</button>
          </div>
          <button type="button" onClick={() => pan(0, 80)} aria-label="Pan map south">↓</button>
          {selectedRoute && <button className="atlas-controls__center" type="button" onClick={centerRoute}>Center selected</button>}
        </div>
      </div>

      <div className="atlas-panel__footer">
        {selectedRouteId ? (
          <>
            <span><i className="atlas-legend__route" aria-hidden="true" /> Selected route</span>
            {routes.some((route) => route.track?.length) && <span><i className="atlas-legend__track" aria-hidden="true" /> Tracked path</span>}
            <span><i className="atlas-legend__origin" aria-hidden="true" /> Departure</span>
            <span><i className="atlas-legend__destination" aria-hidden="true" /> Arrival</span>
          </>
        ) : null}
        <span className="atlas-panel__source">{footerLabel}</span>
        <span className="atlas-panel__hint">Drag to pan · scroll or use controls to zoom</span>
      </div>
    </section>
  )
}
