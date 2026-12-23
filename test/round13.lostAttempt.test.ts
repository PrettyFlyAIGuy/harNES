/**
 * A helper with no delivery
 * read that goes missing before a whole read becomes LOST CONTACT with no
 * attempt; nothing invents one (`lost:`, `quit:`). Only a delivery row names a
 * helper's attempt (`uuid:`, and the `tool:` alias rounds 10 and 11 saved):
 * nothing else is ever saved or read back as one. Its CLEAR is a token beside it.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { isCleared, isHelperAttempt, newRecord, questKey, recordMerc, settleUnobserved } from '@core/quests'
import { QuestStore } from '../src/main/quests'

const S = 'sess-13'
const live = (attemptId: string | null) => newRecord('helper', 'h1', { sessionId: S, paneId: 'p1', ownerProof: 'launched', state: 'working', attemptId, lastObservedAt: 1 })
const key = questKey(live(null))

describe('LOST CONTACT invents no attempt', () => {
  it('the transition keeps it null; one known is kept', () => {
    // The reproduction: `attemptId: lost:1`.
    expect(settleUnobserved(live(null), [])).toMatchObject({ state: 'lost-contact', attemptId: null })
    expect(settleUnobserved(live('uuid:w1'), [])).toMatchObject({ state: 'lost-contact', attemptId: 'uuid:w1' })
  })

  it('in the store: saved with none, drawn with none (no CLEAR or RESULT by attempt), swept by a token, the token not its name', () => {
    const q = new QuestStore()
    q.settle(S, [live(null)], true)
    q.settle(S, [], true)
    expect(q.get(key)).toMatchObject({ state: 'lost-contact', attemptId: null })
    expect(recordMerc(q.get(key)!).attempt).toBeNull()
    // The sweep of rows only the record holds (SessionWatcher.clearFinished, the pick-less CLEAR).
    expect(q.clear(key, null)).toBe(true)
    expect(q.get(key)).toMatchObject({ attemptId: null, clearedAttempt: expect.stringMatching(/^cleared:/) })
    expect(isCleared(q.get(key)!)).toBe(true)
    expect(q.clear(key, null)).toBe(false)
  })
})

describe('only a delivery names a helper attempt', () => {
  it('isHelperAttempt', () => {
    for (const a of ['uuid:w1', 'tool:toolu_1']) expect(isHelperAttempt(a)).toBe(true)
    for (const a of ['lost:1', 'quit:5', 'stamp:1:2|3:4', 'cleared:9', 'seen', 'w1', '', null]) expect(isHelperAttempt(a)).toBe(false)
  })

  it('no other name is written, or read back from disk', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harnes-r13-'))
    try {
      const file = path.join(dir, 'quests.json')
      const a = new QuestStore({ file })
      a.settle(S, [live('lost:1')], true)
      expect(a.get(key)!.attemptId).toBeNull()
      a.settle(S, [live('uuid:w1')], true)
      a.saveSync()
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
      for (const r of raw.records) if (r.nativeId === 'h1') r.attemptId = 'quit:7'
      fs.writeFileSync(file, JSON.stringify(raw))
      const b = new QuestStore({ file })
      expect(b.get(key)!.attemptId).toBeNull()
      a.dispose()
      b.dispose()
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
