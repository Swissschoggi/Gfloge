import type { ReactNode } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import type { YearReviewPayload } from '@gfloge/shared'
import { api } from '../api/client'
import { formatDistance, formatDuration } from '../format'
import { exportYearReviewCardPng } from '../lib/exportImage'

const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

export function StatsYearPage() {
  const { year = String(new Date().getFullYear()) } = useParams()
  const navigate = useNavigate()
  const review = useQuery({
    queryKey: ['year-review', year],
    queryFn: () => api.get<YearReviewPayload>(`/api/v1/stats/${encodeURIComponent(year)}`),
  })

  if (review.isPending) {
    return (
      <div className="page year-review-page" aria-busy="true">
        <div className="skeleton skeleton--title" />
        <div className="skeleton skeleton--card" />
        <div className="skeleton skeleton--card" />
      </div>
    )
  }
  if (review.isError) {
    return (
      <div className="page year-review-page">
        <header className="year-review-head"><div><p className="eyebrow">Year in review</p><h1>{year}</h1></div></header>
        <div className="year-story" role="alert">
          <p className="year-story__eyebrow">Unavailable</p>
          <h2 className="year-story__title">Could not load this year.</h2>
          <p className="year-story__detail">{review.error instanceof Error ? review.error.message : 'Check your connection and try again.'}</p>
          <button type="button" className="btn" onClick={() => void review.refetch()}>Try again</button>
        </div>
      </div>
    )
  }

  const data = review.data
  const maxMonth = Math.max(1, ...data.months)
  const earthLoops = data.earthLoops.toFixed(1)

  return (
    <div className="page year-review-page">
      <header className="year-review-head">
        <div>
          <p className="eyebrow">Year in review</p>
          <h1>{year}</h1>
          <p>Only flown logbook entries count. Planned trips and followed flights stay out of this story.</p>
        </div>
        <div className="year-review-actions">
          <label htmlFor="year-review-select" className="sr-only">Year</label>
          <select
            id="year-review-select"
            className="select select--compact"
            value={year}
            onChange={(event) => navigate(`/stats/${event.target.value}`)}
          >
            {data.availableYears.map((option) => <option key={option} value={option}>{option}</option>)}
          </select>
          <Link to="/stats" className="btn-outline">All-time stats</Link>
        </div>
      </header>

      {data.flights === 0 ? (
        <section className="year-story year-story--empty">
          <p className="year-story__eyebrow">A blank page</p>
          <h2 className="year-story__title">No flown flights in {year} yet.</h2>
          <p className="year-story__detail">Log a past flight from the logbook, or add one from a booking or boarding pass. The story starts with the first completed flight.</p>
          <div className="actions-row">
            <Link className="btn" to="/add">Log a flight</Link>
            <Link className="btn-outline year-story__secondary" to="/logbook">Open logbook</Link>
          </div>
        </section>
      ) : (
        <div className="year-review-stack">
          <StoryCard
            year={year}
            eyebrow="The year in numbers"
            value={String(data.flights)}
            title={data.flights === 1 ? 'flight flown' : 'flights flown'}
            detail={`${formatDistance(data.distanceKm)} · ${formatDuration(data.minutes)} in the air · ${earthLoops}× around the Earth`}
          />

          {data.longestFlight && (
            <StoryCard
              year={year}
              eyebrow="Longest flight"
              value={formatDistance(data.longestFlight.distanceKm)}
              title={data.longestFlight.route}
              detail={`${data.longestFlight.flightCode || 'Flight'} · ${data.longestFlight.date} · ${formatDuration(data.longestFlight.minutes)}`}
            />
          )}

          {data.shortestFlight && (
            <StoryCard
              year={year}
              eyebrow="Shortest flight"
              value={formatDistance(data.shortestFlight.distanceKm)}
              title={data.shortestFlight.route}
              detail={`${data.shortestFlight.flightCode || 'Flight'} · ${data.shortestFlight.date} · ${formatDuration(data.shortestFlight.minutes)}`}
            />
          )}

          {data.topRoute && (
            <StoryCard
              year={year}
              eyebrow="Most flown route"
              value={`${data.topRoute.flights}×`}
              title={data.topRoute.route}
              detail={`Flown ${data.topRoute.flights} time${data.topRoute.flights === 1 ? '' : 's'} this year.`}
            />
          )}

          {data.topAirline && (
            <StoryCard
              year={year}
              eyebrow="Top airline"
              value={String(data.topAirline.flights)}
              title={data.topAirline.name}
              detail={`${data.topAirline.flights} flight${data.topAirline.flights === 1 ? '' : 's'}${data.topAirline.code ? ` · ${data.topAirline.code}` : ''}`}
            />
          )}

          {data.busiestMonth && (
            <StoryCard
              year={year}
              eyebrow="Busiest month"
              value={data.busiestMonth.label}
              title={`${data.busiestMonth.flights} flight${data.busiestMonth.flights === 1 ? '' : 's'}`}
              detail="Flights by month"
            >
              <div className="year-months" role="img" aria-label={`Flights by month: ${data.months.map((count, index) => `${MONTHS_SHORT[index]} ${count}`).join(', ')}`}>
                {data.months.map((count, index) => (
                  <span className="year-months__col" key={MONTHS_SHORT[index]}>
                    <span className="year-months__bar" style={{ height: `${Math.max(2, Math.round((count / maxMonth) * 100))}%` }} />
                    <small className="year-months__label">{MONTHS_SHORT[index]}</small>
                  </span>
                ))}
              </div>
            </StoryCard>
          )}

          <StoryCard
            year={year}
            eyebrow="Places"
            value={String(data.countriesVisited)}
            title={data.countriesVisited === 1 ? 'country visited' : 'countries visited'}
            detail={data.countries.length ? data.countries.join(' · ') : 'Country details were not recorded.'}
          >
            {data.newAirports.length > 0 && (
              <>
                <p className="year-story__subhead">{data.newAirports.length} new airport{data.newAirports.length === 1 ? '' : 's'} this year</p>
                <ul className="year-story__chips" aria-label="New airports this year">
                  {data.newAirports.slice(0, 12).map((airport) => (
                    <li className="year-story__chip" key={airport.code}>{airport.code} · {airport.name}</li>
                  ))}
                  {data.newAirports.length > 12 && <li className="year-story__chip">+{data.newAirports.length - 12} more</li>}
                </ul>
              </>
            )}
          </StoryCard>

          {data.topAircraftType && (
            <StoryCard
              year={year}
              eyebrow="Top aircraft"
              value={String(data.topAircraftType.flights)}
              title={data.topAircraftType.label}
              detail={`${data.topAircraftType.icaoType ? `${data.topAircraftType.icaoType} · ` : ''}${data.topAircraftType.flights} flight${data.topAircraftType.flights === 1 ? '' : 's'}`}
            />
          )}
        </div>
      )}
    </div>
  )
}

function StoryCard({
  year,
  eyebrow,
  value,
  title,
  detail,
  children,
}: {
  year: string
  eyebrow: string
  value: string
  title: string
  detail: string
  children?: ReactNode
}) {
  return (
    <section className="year-story">
      <div className="year-story__head">
        <p className="year-story__eyebrow">{eyebrow}</p>
        <button
          type="button"
          className="year-story__save"
          onClick={() => exportYearReviewCardPng({ year, eyebrow, title, value, detail })}
        >
          Save image
        </button>
      </div>
      <p className="year-story__value">{value}</p>
      <h2 className="year-story__title">{title}</h2>
      <p className="year-story__detail">{detail}</p>
      {children}
    </section>
  )
}
