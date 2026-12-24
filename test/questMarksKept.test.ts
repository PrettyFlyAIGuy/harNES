/** WHAT THE OWNER CLEARED OR OPENED STAYS SO when its record is let go and its session is read once more. */
import { expect, it } from 'vitest'
import { newRecord, questKey, type QuestRecord } from '@core/quests'
import { questStanding } from '@core/questView'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { QuestDb } from '../src/main/questDb/store'
import { QuestStore } from '../src/main/quests'

const NOW = Date.now()
const rec = (o: Partial<QuestRecord> = {}): QuestRecord => newRecord('helper', '00000000000000a1', { sessionId: 's1', paneId: 'p1', ownerProof: 'transcript', attemptId: 'uuid:1', title: 'Count ferns', state: 'failed', cause: 'notice: failed', startedAt: NOW - 60_000, endedAt: NOW - 5_000, lastObservedAt: NOW, extra: { receipt: 'unconfirmed', receiptAt: null }, ...o })
const key = questKey(rec())
const asks = (q: QuestStore) => q.detachedRows().filter((m) => questStanding(m, NOW) === 'needs-you').length
const again = (q: QuestStore, o: Partial<QuestRecord> = {}) => q.settle('s1', [rec(o)], true)

it.each([
  ['cleared under its pane, the pane then closed', (q: QuestStore): void => { q.clear(key, 'uuid:1'); q.detachPane('p1', 'P1 W') }],
  ['opened under its pane, the pane then closed', (q: QuestStore): void => { q.markSeen(key, 'uuid:1'); q.detachPane('p1', 'P1 W') }],
  ['cleared under CLOSED PANES, all of them', (q: QuestStore): void => { q.detachPane('p1', 'P1 W'); q.clearDetached() }],
  ['dismissed under CLOSED PANES, by its row', (q: QuestStore): void => { q.detachPane('p1', 'P1 W'); q.clearPicked(null, new Set(), [{ id: '00000000000000a1', attempt: 'uuid:1', session: 's1', profile: null }]) }],
])('%s: read again, twice, and after a restart, it asks for nobody', (_n, act) => {
  const q = new QuestStore()
  again(q)
  act(q)
  expect(asks(q)).toBe(0)
  again(q)
  again(q)
  expect(asks(q)).toBe(0)
  // The next run of harNES, from what was saved.
  const saved = JSON.stringify(q.data())
  const two = new QuestStore({ file: '/nowhere/quests.json', read: () => saved })
  two.detachPane('p1', 'P1 W')
  again(two)
  expect(asks(two)).toBe(0)
  // A new attempt of it is new work.
  again(two, { attemptId: 'uuid:2' })
  expect(asks(two)).toBe(1)
})
it('a mark whose helper is in the session no longer goes', () => {
  const q = new QuestStore()
  again(q)
  q.detachPane('p1', 'P1 W')
  q.clearDetached()
  q.settle('s1', [], true)
  expect([...q.all(), ...q.marks()]).toEqual([])
})

it('the database keeps the ending as it was: a mark is no quest, and changes none', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'marks-db-'))
  const db = new QuestDb({ file: path.join(dir, 'questdb', 'quests.db'), appStartedAt: NOW - 90_000 })
  try {
    const q = new QuestStore({ dropped: (r) => db.sync([r]) })
    const tell = () => { db.sync(q.all(), { whole: 'helper' }); db.flush() }
    const said = () => ({ ends: db.attempts(key).map((x) => [x.record.attemptId, x.record.state, x.record.endedAt]), events: db.history(key).length })
    again(q); tell()
    q.detachPane('p1', 'P1 W'); tell()
    q.clearDetached(); tell()
    const cleared = said()
    expect(cleared.ends).toEqual([['uuid:1', 'failed', NOW - 5_000]])
    expect(db.history(key).map((e) => e.type)).toContain('receipt.cleared')
    // The mark is told as nothing, and the session read again adds nothing.
    tell()
    again(q); tell()
    expect(said()).toEqual(cleared)
  } finally {
    db.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
