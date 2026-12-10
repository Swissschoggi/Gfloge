export type CoverageRow = { source: string; dateStart: string; dateEnd: string }
export type CoverageRange = { start: string; end: string }
export type SourceCoverage = { source: string; ranges: CoverageRange[] }

function nextDay(date: string): string {
  const value = new Date(`${date}T00:00:00.000Z`)
  value.setUTCDate(value.getUTCDate() + 1)
  return value.toISOString().slice(0, 10)
}

function sourceLabel(source: string): string {
  return source === 'bts' ? 'US DOT BTS' : source === 'mrairspace' ? 'MrAirspace' : source
}

/** Merge installed dataset ranges into contiguous coverage windows per source. */
export function mergeCoverage(rows: CoverageRow[]): SourceCoverage[] {
  const bySource = new Map<string, CoverageRow[]>()
  for (const row of rows) {
    const list = bySource.get(row.source) ?? []
    list.push(row)
    bySource.set(row.source, list)
  }
  return [...bySource.entries()]
    .sort(([a], [b]) => sourceLabel(a).localeCompare(sourceLabel(b)))
    .map(([source, list]) => {
      const sorted = [...list].sort((a, b) => a.dateStart.localeCompare(b.dateStart) || a.dateEnd.localeCompare(b.dateEnd))
      const ranges: CoverageRange[] = []
      for (const row of sorted) {
        const current = ranges[ranges.length - 1]
        if (current && row.dateStart <= nextDay(current.end)) {
          if (row.dateEnd > current.end) current.end = row.dateEnd
        } else {
          ranges.push({ start: row.dateStart, end: row.dateEnd })
        }
      }
      return { source, ranges }
    })
}

export function formatCoverage(ranges: CoverageRange[]): string {
  return ranges.map((range) => (range.start === range.end ? range.start : `${range.start} to ${range.end}`)).join(', ')
}

export { sourceLabel }
