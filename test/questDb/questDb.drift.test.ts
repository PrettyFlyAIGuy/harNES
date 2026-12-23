import { afterEach, describe, expect, it } from 'vitest'
import { questKey, type QuestRecord } from '@core/quests'
import { findDrift, stillThere } from '../../src/main/questDb/drift'
import { cleanUp, ended, open, rec, T0, tempHome } from './helpers'

afterEach(cleanUp)

const a = rec('helper', 'a')
const b = ended(rec('shell', 'b'), 'failed', T0)
const c = ended(rec('hired', 'c'), 'done', T0)

/** The files as given, against a database that was told `told`. */
function check(files: QuestRecord[], told: QuestRecord[]) {
  const db = open(tempHome())
  db.sync(told)
  db.flush()
  const got = findDrift(files, new Map((['helper', 'shell', 'hired'] as const).flatMap((k) => db.standing(k)).map((x) => [x.attempt.questKey, x])), T0 + 60_000)
  db.close()
  return got
}

describe('the files against the database', () => {
  it('agree when the database heard what the files hold, heartbeats and finished work aside', () => {
    const got = check([{ ...a, lastObservedAt: T0 + 9, extra: { aliveAt: T0 + 9 } }, b], [a, b, c])
    expect(got).toEqual({ drift: [], count: { files: 2, explained: 2, open: 1, matched: 1, onlyInDatabase: 1 } })
  })

  it('never give two dates for one end: with none written down, the last sign of life has to be the same', () => {
    const lost = ended(rec('hired', 'l', { extra: { aliveAt: T0 } }), 'lost-contact', T0, { endedAt: null })
    const later = { ...lost, extra: { aliveAt: T0 + 600_000 } }
    expect(check([later], [lost]).drift).toMatchObject([{ what: 'differs', fields: ['end date'] }])
    // Told of the later one, the database follows.
    expect(check([later], [lost, later]).drift).toEqual([])
  })

  it('take what is left of a helper in the file, the owner’s marks, for marks: they have to be here, the rest was let go', () => {
    const mark = { ...rec('helper', 'a'), attemptId: null, paneId: null, title: null, startedAt: null, ownerProof: 'legacy' as const, ownerLabel: null, state: 'ended-unknown' as const, evidence: [], extra: { ownerMark: true }, seenAttempt: a.attemptId }
    const done = ended(a, 'done', T0)
    expect(check([mark], [{ ...done, seenAttempt: a.attemptId }]).drift).toEqual([])
    expect(check([mark], [done]).drift).toMatchObject([{ what: 'differs', fields: ['seenAttempt'] }])
  })

  it.each<[string, QuestRecord[], QuestRecord[], string, string[]]>([
    ['a record the database never heard of', [a, b], [a], 'missing', []],
    ['a newer attempt it missed', [{ ...a, attemptId: 'uuid:a-2' }], [a], 'attempt', []],
    ['an end it missed', [{ ...a, state: 'done', endedAt: T0 }], [a], 'differs', ['state', 'endedAt']],
    ['a title it missed', [{ ...a, title: 'renamed' }], [a], 'differs', ['title']],
    ['a cause that is gone', [{ ...a, cause: null }], [{ ...a, cause: 'lost' }], 'differs', ['cause']],
    ["the owner's click", [{ ...b, seenAttempt: 'b' }], [b], 'differs', ['seenAttempt']],
    ['a delivery it missed', [{ ...b, extra: { receipt: 'delivered' } }], [b], 'differs', ['receipt']],
    ['one left working that the board has let go', [], [a], 'left-behind', ['working']],
    ['one left without an outcome', [], [{ ...a, state: 'lost-contact' }], 'left-behind', ['lost-contact']],
  ])('disagree on %s', (_name, files, told, what, fields) => {
    const { drift } = check(files, told)
    expect(drift).toEqual([{ key: questKey((files[0] && what !== 'missing' ? files[0] : what === 'missing' ? files[1] : told[0])!), what, fields }])
  })

  it('do not disagree over a shell whose outcome is still unknown a day later, which the files let go', () => {
    const lost = { ...rec('shell', 's'), state: 'outcome-unknown' as const }
    expect(check([], [lost]).drift).toHaveLength(1)
    expect(check([], [{ ...lost, lastObservedAt: T0 - 25 * 3_600_000 }]).drift).toEqual([])
  })

  it('do not disagree over a quest the owner cleared, or a delivery only the database knows of', () => {
    expect(check([], [{ ...a, clearedAttempt: a.attemptId }]).drift).toEqual([])
    expect(check([b], [{ ...b, extra: { receipt: 'delivered', receiptAt: T0 } }]).drift).toEqual([])
  })

  it('are given one more look: only what was wrong both times, in the same way, is drift', () => {
    const one = { key: 'k1', what: 'missing' as const, fields: [] }
    expect(stillThere([one, { ...one, key: 'k2' }], [one, { ...one, key: 'k3' }])).toEqual([one])
  })
})
