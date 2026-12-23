/**
 * The hired feature's saved sweeps as quest records:
 * every saved shape imports, round trips, and imports again unchanged.
 */
import { describe, it, expect } from 'vitest'
import { legacyHiredRecords, recordsToHiredSweeps, savedHiredRecords } from '../core'

describe('DOUBLE MIGRATION of the saved sweeps', () => {
  it('hired: {id: size} round trips; a size is the attempt it hides', () => {
    const saved = { 'job-1': 639, 'job-2': -1 }
    const records = legacyHiredRecords(saved)
    expect(Object.fromEntries(recordsToHiredSweeps(records))).toEqual(saved)
    expect(legacyHiredRecords(Object.fromEntries(recordsToHiredSweeps(records)))).toEqual(records)
    expect(records.map((r) => r.clearedAttempt)).toEqual(['size:639', 'swept'])
    expect(Object.fromEntries(recordsToHiredSweeps(savedHiredRecords({ records: JSON.parse(JSON.stringify(records)) })))).toEqual(saved)
  })
})
