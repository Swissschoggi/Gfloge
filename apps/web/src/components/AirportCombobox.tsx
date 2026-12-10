import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { AirportSearchResult } from '@gfloge/shared'
import { api } from '../api/client'
import { Combobox } from './Combobox'
import { useDebouncedValue } from '../lib/useDebouncedValue'
import { Link } from 'react-router'

/**
 * Airport picker backed by the server search. Shared by the add-flight flow and
 * the flight detail editor so both accept IATA, ICAO, city or airport name.
 */
export function AirportCombobox({
  id,
  label,
  value,
  onChange,
  placeholder = 'IATA, ICAO, city or airport name',
}: {
  id: string
  label: string
  value: AirportSearchResult | null
  onChange: (value: AirportSearchResult | null) => void
  placeholder?: string
}) {
  const [query, setQuery] = useState('')
  const debounced = useDebouncedValue(query)
  const results = useQuery({
    queryKey: ['airports', debounced],
    queryFn: () => api.get<{ results: AirportSearchResult[] }>(`/api/v1/airports?q=${encodeURIComponent(debounced)}`).then((response) => response.results),
    enabled: debounced.trim().length > 0,
  })
  return (
    <Combobox
      id={id}
      label={label}
      className="airport-combobox"
      value={value}
      onChange={onChange}
      options={results.data ?? []}
      query={query}
      onQueryChange={setQuery}
      loading={results.isFetching || query !== debounced}
      emptyMessage={<>No airport matches. Missing airports need the <Link to="/settings?tab=reference">Airports reference dataset</Link>.</>}
      getValueLabel={(airport) => `${airport.iata ?? airport.icao ?? ''} · ${airport.name}`}
      getSearchText={(airport) => [airport.iata, airport.icao, airport.name, airport.city, airport.country].filter(Boolean).join(' ')}
      renderOption={(airport) => (
        <>
          <span>{airport.iata ?? airport.icao ?? '—'}</span>
          <span>{airport.name}</span>
          <small>{[airport.city, airport.country].filter(Boolean).join(' · ')}</small>
        </>
      )}
      placeholder={placeholder}
      clearLabel="Clear airport"
    />
  )
}
