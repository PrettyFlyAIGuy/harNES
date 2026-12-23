/**
 * The shells feature's saved state as quest records:
 * every saved shape imports, round trips, and imports again unchanged.
 */
import { describe, it, expect } from 'vitest'
import { legacyShellRecords, recordsToShells, savedShellRecords } from '../core'

describe('DOUBLE MIGRATION of the saved shells', () => {
  it('shells: {cleared, seen, running}, and a bare cleared array, round trip through records', () => {
    const state = {
      cleared: ['b1', 'b2'],
      seen: ['b3'],
      running: { p1: { file: '/t/s.jsonl', shells: [{ id: 'b4', toolUseId: 'tu', description: 'serve', command: 'npx serve', startedAt: 5, outputFile: '/o/b4.output' }] } },
    }
    const records = legacyShellRecords(state)
    expect(recordsToShells(records)).toEqual(state)
    expect(legacyShellRecords(recordsToShells(records))).toEqual(records)
    expect(records.find((r) => r.nativeId === 'b4')).toMatchObject({ state: 'working', paneId: 'p1', title: 'serve', ownerProof: 'legacy' })
    expect(recordsToShells(legacyShellRecords(['x', 'y'])).cleared).toEqual(['x', 'y'])
    // Records saved under the feature's key are read first.
    expect(savedShellRecords({ ...state, cleared: [], records: JSON.parse(JSON.stringify(records)) })).toEqual(records)
  })

})
