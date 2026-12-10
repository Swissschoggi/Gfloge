import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { convertCsvToParquet } from '../src/historical/installer.js'
import { flightNumberSuffix, queryBtsCriteria } from '../src/historical/query.js'

const requireModule = createRequire(import.meta.url)
const hasDuckdb = (() => {
  try {
    requireModule('duckdb')
    return true
  } catch {
    return false
  }
})()

test('bts: extracts the flight-number suffix from IATA and ICAO callsigns', () => {
  assert.equal(flightNumberSuffix('CX382'), '382')
  assert.equal(flightNumberSuffix('CPA382'), '382')
  assert.equal(flightNumberSuffix('BA 212'), '212')
  assert.equal(flightNumberSuffix('ABC'), null)
})

test('bts: converts a monthly CSV to Parquet and filters route/callsign/date', { skip: !hasDuckdb }, async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'gfloge-bts-'))
  const csvPath = path.join(directory, 'bts.csv')
  const parquetPath = path.join(directory, 'bts.parquet')
  try {
    await writeFile(csvPath, [
      'FlightDate,Reporting_Airline,Flight_Number_Reporting_Airline,Origin,Dest,CRSDepTime,CRSArrTime,Tail_Number,Cancelled,Diverted,Aircraft_Type',
      '2026-08-01,AA,123,JFK,LAX,0800,1100,N123AA,0,0,737',
      '2026-08-01,AA,456,JFK,BOS,0900,1000,N456AA,0,0,320',
      '2026-08-02,AA,123,JFK,LAX,0800,1100,N123AA,0,0,737',
      '2026-08-03,CPA,382,JFK,LAX,0800,1100,N382CX,0,0,777',
    ].join('\n'))

    await convertCsvToParquet(csvPath, parquetPath)

    const duckdb = requireModule('duckdb')
    const rows = await queryBtsCriteria(
      duckdb,
      parquetPath,
      { date: '2026-08-01', callsigns: ['AA123'], departureCodes: ['JFK'], arrivalCodes: ['LAX'] }
    )
    assert.equal(rows.length, 1)
    assert.equal(rows[0]?.Reporting_Airline, 'AA')
    assert.equal(rows[0]?.Dest, 'LAX')

    // IATA input (CX382) still matches an ICAO-style callsign (CPA382) when the
    // route is known: the suffix fallback is what handles this.
    const fallback = await queryBtsCriteria(
      duckdb,
      parquetPath,
      { date: '2026-08-03', callsigns: ['CX382'], departureCodes: ['JFK'], arrivalCodes: ['LAX'] }
    )
    assert.equal(fallback.length, 1)
    assert.equal(fallback[0]?.Flight_Number_Reporting_Airline, 382n)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
