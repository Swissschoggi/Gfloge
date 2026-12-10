import test from 'node:test'
import assert from 'node:assert/strict'
import { formatCoverage, mergeCoverage } from '@gfloge/historical'

test('coverage: merges contiguous and adjacent ranges per source', () => {
  const coverage = mergeCoverage([
    { source: 'bts', dateStart: '2026-01-01', dateEnd: '2026-01-31' },
    { source: 'bts', dateStart: '2026-02-01', dateEnd: '2026-02-28' },
    { source: 'bts', dateStart: '2026-04-01', dateEnd: '2026-04-30' },
    { source: 'mrairspace', dateStart: '2026-01-01', dateEnd: '2026-03-31' },
    { source: 'mrairspace', dateStart: '2026-04-01', dateEnd: '2026-06-30' },
  ])
  assert.deepEqual(coverage, [
    { source: 'mrairspace', ranges: [{ start: '2026-01-01', end: '2026-06-30' }] },
    { source: 'bts', ranges: [{ start: '2026-01-01', end: '2026-02-28' }, { start: '2026-04-01', end: '2026-04-30' }] },
  ])
  assert.equal(formatCoverage(coverage[0]!.ranges), '2026-01-01 to 2026-06-30')
})
