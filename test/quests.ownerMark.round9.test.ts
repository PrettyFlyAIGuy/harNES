/**
 * RESULT and CLEAR during the first read, on a
 * helper whose record does not exist yet. Each is kept at once and saved
 * against the row's whole key and the attempt it was drawn on, applies to
 * that attempt when its record arrives (after a quit too), and never to a
 * newer attempt.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { isCleared, isSeen, newRecord, questKey } from '@core/quests'
import { QuestStore, isOwnerMark } from '../src/main/quests'

const S = '33333333-3333-4333-8333-333333333333'
const P = '/profiles/work'
let dir: string
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harnes-r9-quests-')) })
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

const helper = (id: string, attempt: string, profile: string | null = null) =>
  newRecord('helper', id, { profile, sessionId: S, paneId: 'pane-a', attemptId: attempt, ownerProof: 'launched', state: 'done', endedAt: 5 })
const key = (id: string, profile: string | null = null) => questKey({ kind: 'helper', profile, sessionId: S, nativeId: id })

describe('CLEAR before the record exists', () => {
  it('kept, survives a quit, and applies to the attempt shown when its record arrives', () => {
    const file = path.join(dir, 'quests.json')
    const a = new QuestStore({ file })
    // This returned false: the click was lost.
    expect(a.clear(key('h1', P), 'uuid:att-1')).toBe(true)
    a.saveSync()
    a.close()
    const b = new QuestStore({ file })
    const shown = b.settle(S, [helper('h1', 'uuid:att-1', P)], true, P)
    expect(isCleared(b.get(key('h1', P))!)).toBe(true)
    expect(isOwnerMark(b.get(key('h1', P))!)).toBe(false)
    expect(shown.filter((r) => !isCleared(r))).toEqual([])
  })

  it('never clears a newer attempt', () => {
    const q = new QuestStore({})
    q.clear(key('h1'), 'uuid:att-1')
    q.settle(S, [helper('h1', 'uuid:att-2')], false)
    expect(isCleared(q.get(key('h1'))!)).toBe(false)
  })

  it('another session or profile with the same helper id is not touched', () => {
    const q = new QuestStore({})
    q.clear(key('h1', P), 'uuid:att-1')
    q.settle(S, [helper('h1', 'uuid:att-1')], true, null)
    expect(isCleared(q.get(key('h1'))!)).toBe(false)
  })
})

describe('RESULT before the record exists', () => {
  it('a wake before the record arrives: the newer attempt stays unread; the shown one is read', () => {
    const q = new QuestStore({})
    expect(q.markSeen(key('h1'), 'uuid:att-1')).toBe(true)
    // The wake: the first record is of the newer attempt. This bound the mark to it.
    q.settle(S, [helper('h1', 'uuid:att-2')], false)
    expect(isSeen(q.get(key('h1'))!)).toBe(false)
  })

  it('kept across a quit and applied to its attempt', () => {
    const file = path.join(dir, 'quests.json')
    const a = new QuestStore({ file })
    a.markSeen(key('h1'), 'uuid:att-1')
    a.saveSync()
    a.close()
    const b = new QuestStore({ file })
    b.settle(S, [helper('h1', 'uuid:att-1')], false)
    expect(isSeen(b.get(key('h1'))!)).toBe(true)
  })

  it('no attempt named: refused, nothing kept', () => {
    const q = new QuestStore({})
    expect(q.markSeen(key('h1'), null)).toBe(false)
    expect(q.clear(key('h1'), null)).toBe(false)
    expect(q.all()).toEqual([])
  })
})

describe('a row whose record never arrives', () => {
  it('its marks are no row anywhere, survive a partial read, and go with a whole read that does not find it', () => {
    const file = path.join(dir, 'quests.json')
    const a = new QuestStore({ file })
    a.clear(key('h1'), 'uuid:att-1')
    a.markSeen(key('h2'), 'uuid:att-9')
    a.saveSync()
    a.close()
    const b = new QuestStore({ file })
    expect(b.marks()).toHaveLength(2)
    expect(b.frozenRows('pane-a', new Set())).toEqual([])
    expect(b.detachedRows()).toEqual([])
    expect(b.ownerlessRows(new Set())).toEqual([])
    expect(b.atWork()).toEqual([])
    b.settle(S, [], false)
    expect(b.marks()).toHaveLength(2)
    expect(b.settle(S, [], true)).toEqual([])
    expect([...b.all(), ...b.marks()]).toEqual([])
  })
})
