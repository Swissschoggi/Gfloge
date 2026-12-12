// Parser-level tests for Flighty exports. These do not need a database.
import test from 'node:test'
import assert from 'node:assert/strict'
import { detectImportFormat, parseImportFile } from '../src/routes/import.js'

const FLIGHTY_CSV = [
  'Date,Airline,Flight,From,To,Dep Terminal,Dep Gate,Arr Terminal,Arr Gate,Canceled,Diverted To,Gate Departure (Scheduled),Gate Departure (Actual),Take off (Scheduled),Take off (Actual),Landing (Scheduled),Landing (Actual),Gate Arrival (Scheduled),Gate Arrival (Actual),Aircraft Type Name,Tail Number,PNR,Seat,Seat Type,Cabin Class,Flight Reason,Notes,Flight Flighty ID,Airline Flighty ID,Departure Airport Flighty ID,Arrival Airport Flighty ID,Diverted To Airport Flighty ID,Aircraft Type Flighty ID',
  '2022-08-13,EDW,130,ZRH,HRG,2,E47,1,,false,,2022-08-13T06:10,2022-08-13T06:11,2022-08-13T06:20,2022-08-13T06:19,2022-08-13T10:30,2022-08-13T10:14,2022-08-13T10:40,2022-08-13T10:20,Airbus A320,HBIHX,,14A,WINDOW,ECONOMY,LEISURE,,flighty-1,airline-1,dep-1,arr-1,,type-1',
  '2023-01-22,SWR,16,ZRH,JFK,,,,,false,,2023-01-22T09:50,2023-01-22T09:48,,,2023-01-22T18:05,2023-01-22T17:36,2023-01-22T18:05,2023-01-22T17:36,Airbus A330-300,HBJHJ,RCFOQK,,AISLE,BUSINESS,,,,flighty-2,airline-2,dep-2,arr-2,,type-2',
].join('\n')

test('detects a Flighty export from its headers', () => {
  assert.equal(detectImportFormat(FLIGHTY_CSV), 'flighty')
})

test('Flighty parser keeps times, aircraft and normalised cabin/seat type', () => {
  const parsed = parseImportFile(FLIGHTY_CSV, 'flighty')
  assert.equal(parsed.errors.length, 0)
  assert.equal(parsed.rows.length, 2)
  const [first, second] = parsed.rows
  assert.equal(first?.flightNumber, '130')
  assert.equal(first?.airline, 'EDW')
  assert.equal(first?.departureIata, 'ZRH')
  assert.equal(first?.arrivalIata, 'HRG')
  assert.equal(first?.departureLocal, '2022-08-13T06:10')
  assert.equal(first?.arrivalLocal, '2022-08-13T10:40')
  assert.equal(first?.aircraftType, 'Airbus A320')
  assert.equal(first?.registration, 'HBIHX')
  assert.equal(first?.cabin, 'eco')
  assert.equal(second?.cabin, 'business')
})

test('generic parser also understands Flighty column names', () => {
  const parsed = parseImportFile(FLIGHTY_CSV, 'generic')
  const first = parsed.rows[0]
  assert.equal(first?.departureLocal, '2022-08-13T06:10')
  assert.equal(first?.arrivalLocal, '2022-08-13T10:40')
  assert.equal(first?.aircraftType, 'Airbus A320')
  assert.equal(first?.cabin, 'eco')
})
