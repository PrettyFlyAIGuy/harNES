/** EJECT means "I'm done with this pane": what was over by then is filed with it, what went on comes back by its name (2026-12-23). */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CLOSED_GRACE_MS, closeOf, closedGroups, closedLine, closedName, stillGoing, wentOn, withCloses, type ClosedPane, type Closes } from '@core/closedPanes'
import { needsYouCount, questStanding } from '@core/questView'
import { standingLine } from '@core/questPlain'
import { newRecord, OWN_CAMP } from '@core/quests'
import { serializeLayout } from '@core/layout'
import type { Mercenary } from '@shared/types'
import { canReopen, chatOpen, createClosedPanes, reopenOptions } from '../src/main/closedPanes'
import { layoutKeptCloses } from '../src/main/layout'
import { paneRemoved } from '../src/main/paneRemoval'
import { QuestStore } from '../src/main/quests'

const AT = new Date(2026, 11, 23, 14, 28).getTime(), MIN = 60_000, NOW = AT + 60 * MIN
const PANE: ClosedPane = { label: 'P3 FERN', at: AT, about: null, reopen: true, list: [], look: null }
const closes = (o: Partial<ClosedPane> = {}, over: Partial<Closes> = {}): Closes => ({ panes: [{ ...PANE, ...o }], since: AT - 99 * MIN, run: AT - 90 * MIN, ...over })
const CLOSED = closes()
const NONE: Closes = { panes: [], since: null, run: 0 }
const row = (o: Partial<Mercenary> = {}, aliveAt: number | null = AT - MIN): Mercenary => ({ agentId: 'a1', label: 'Count', agentType: null, model: null, state: 'left', currentTool: null, tokens: 0, hasReport: false, startedAt: AT - 30 * MIN, finishedAt: null, parentKey: null, attempt: 'x', owner: { state: 'detached', label: 'P3 FERN', at: AT, aliveAt }, ...o }) as Mercenary
const asks = (m: Mercenary, kind = 'shells', closed: Closes = CLOSED) => needsYouCount(withCloses([{ kind, mercs: [m] }], closed, OWN_CAMP), NOW)

describe('which of a closed pane’s rows still ask', () => {
  it.each<[string, Mercenary, number]>([
    ['failed before the close', row({ outcome: { state: 'failed', at: AT - 5 * MIN } }), 0],
    ['stopped by the close, writing as it went', row({ outcome: { state: 'failed', at: AT + 4_000 } }, AT + 3_000), 0],
    ['ended by then, with no end on record', row({ uncertain: { state: 'outcome-unknown', since: null } }), 0],
    ['failed ten minutes after it', row({ outcome: { state: 'failed', at: AT + 10 * MIN } }, AT + 9 * MIN), 1],
    ['went quiet, but was at work after the close', row({ uncertain: { state: 'lost-contact', since: AT + 5 * MIN } }, AT + 5 * MIN), 1],
  ])('%s', (_n, m, n) => { expect(asks(m)).toBe(n) })
  it('a helper cannot outlive its pane: never, whatever its record says', () => {
    const m = row({ outcome: { state: 'failed', at: AT + 10 * MIN } }, AT + 9 * MIN)
    expect(asks(m, OWN_CAMP)).toBe(0)
  })
  it('one still running is at work, never filed', () => {
    const [l] = withCloses([{ kind: 'shells', mercs: [row({ running: true })] }], CLOSED, OWN_CAMP)
    expect(l!.mercs[0]!.owner).not.toHaveProperty('filed')
    expect(questStanding(l!.mercs[0]!, NOW)).toBe('at-work')
  })
  it('a job waiting for an answer goes on asking', () => {
    const m = withCloses([{ kind: 'hired', mercs: [row()] }], CLOSED, OWN_CAMP)[0]!.mercs[0]!
    expect(questStanding(m, NOW, true)).toBe('needs-you')
  })
  it('a pane nobody closed: its rows ask as before', () => {
    expect(asks(row({ outcome: { state: 'failed', at: AT - 5 * MIN } }), 'shells', NONE)).toBe(1)
  })
  it('the close is found by the pane’s name and its very moment: a pane of that name gone in the same minute is another', () => {
    const o = row().owner
    expect(closeOf(o, CLOSED.panes)).toBe(CLOSED.panes[0])
    expect(closeOf({ ...o!, at: AT + 4_000 }, CLOSED.panes)).toBeNull()
    expect(closeOf({ ...o!, label: 'P4 FERN' }, CLOSED.panes)).toBeNull()
    expect(closeOf({ ...o!, state: 'unknown' }, CLOSED.panes)).toBeNull()
    expect(wentOn(row({}, AT + CLOSED_GRACE_MS), AT, false)).toBe(false)
  })
})

describe('the close’s own list: what was still going', () => {
  const lost = row({ uncertain: { state: 'lost-contact', since: null } })
  it('holds what is at work or waits for an answer; never a helper, nor what has ended', () => {
    const lists = [
      { kind: OWN_CAMP, mercs: [row({ agentId: 'h', state: 'working' })] },
      { kind: 'shells', mercs: [row({ agentId: 'on', state: 'working' }), row({ agentId: 'over', outcome: { state: 'failed', at: AT } })] },
      { kind: 'jobs', mercs: [row({ agentId: 'parked' })], open: () => true },
    ]
    expect(stillGoing(lists, OWN_CAMP)).toEqual(['shells|on', 'jobs|parked'])
  })
  it('holds what nobody can say yet, a helper too: its chat is still being read', () => {
    const lists = [{ kind: OWN_CAMP, mercs: [row({ agentId: 'h' }), row({ agentId: 'h2' })] }]
    const list = stillGoing(lists, OWN_CAMP, (key) => (key.includes('"h"') ? 'reading' : 5))
    expect(list).toEqual(['own|h'])
    const seen = (asked: 'reading' | 'filed' | number) => questStanding(withCloses(lists, closes({ list }), OWN_CAMP)[0]!.mercs[0]!, NOW, false, { working: false, asked })
    expect([seen('reading'), seen(5), seen('filed')]).toEqual(['reading', 'needs-you', 'filed'])
  })
  it('an old board’s quest that is not decided yet waits for its chat, and is filed only then', () => {
    const m = withCloses([{ kind: 'shells', mercs: [row()] }], { panes: [], since: NOW, run: NOW }, OWN_CAMP)[0]!.mercs[0]!
    expect([questStanding(m, NOW, false, { working: false, asked: 'reading' }), questStanding(m, NOW, false, { working: false, asked: 5 })]).toEqual(['reading', 'filed'])
  })
  it('nothing on it is filed, whatever is known of its end', () => {
    expect(asks(lost)).toBe(0)
    expect(asks(lost, 'shells', closes({ list: ['shells|a1'] }))).toBe(1)
    expect(asks(row({ outcome: { state: 'failed', at: AT + 4_000 } }), 'shells', closes({ list: ['shells|a1'] }))).toBe(1)
  })
  it('one that waits for an answer is drawn, on the list or not', () => {
    const [l] = withCloses([{ kind: 'jobs', mercs: [row()], open: () => true }], CLOSED, OWN_CAMP)
    expect(closedGroups([l!], CLOSED.panes)[0]!.lists[0]!.mercs).toHaveLength(1)
  })
  it('gone when harNES started again: its row says so', () => {
    const at = (run: number) => standingLine(withCloses([{ kind: 'shells', mercs: [lost] }], closes({ list: ['shells|a1'] }, { run }), OWN_CAMP)[0]!.mercs[0]!, 'WENT QUIET', NOW)
    expect(at(AT + 5 * MIN)).toBe('ended while harNES was closed')
    expect(at(AT - 5 * MIN)).not.toMatch(/while harNES/)
  })
})

describe('an old board, from before harNES kept closes', () => {
  const old = (m: Mercenary) => asks({ ...m, owner: { ...m.owner!, at: AT - 200 * MIN } }, 'shells', { panes: [], since: AT, run: AT })
  it('what had ended by the first start is filed, once and for good', () => {
    expect(old(row({ outcome: { state: 'failed', at: AT - 100 * MIN } }))).toBe(0)
    expect(asks({ ...row(), owner: { state: 'detached', label: 'P3 FERN' } }, 'shells', { panes: [], since: AT, run: AT })).toBe(0)
  })
  it('what runs then, or ends later, is not', () => {
    expect(old(row({ outcome: { state: 'failed', at: AT + 30 * MIN } }))).toBe(1)
    const [l] = withCloses([{ kind: 'shells', mercs: [{ ...row({ running: true }), owner: { ...row().owner!, at: 5 } }] }], { panes: [], since: AT, run: AT }, OWN_CAMP)
    expect(l!.mercs[0]!.owner!.filed).toBeUndefined()
  })
  it('a pane that went after it, and nobody closed: its rows ask', () => {
    expect(asks(row({ outcome: { state: 'failed', at: AT - MIN } }), 'shells', { panes: [], since: AT - 10 * MIN, run: 0 })).toBe(1)
  })
})

describe('its card', () => {
  it('one for each pane, by its name; filed rows make none', () => {
    const later = { outcome: { state: 'failed' as const, at: AT + 10 * MIN } }
    const lists = withCloses([{ kind: 'shells', mercs: [row(later), row({ ...later, agentId: 'a2', owner: { state: 'detached', label: 'P7 POND', at: AT, aliveAt: null } }), row({ agentId: 'a3' })] }], CLOSED, OWN_CAMP)
    expect(closedGroups(lists, CLOSED.panes).map((g) => [g.name, g.closedAt, g.reopen, g.lists[0]!.mercs.length])).toEqual([['FERN', AT, true, 1], ['POND', null, false, 1]])
    expect(closedGroups([], CLOSED.panes, ['P3 FERN', 'P9 REED']).map((g) => [g.name, g.closedAt])).toEqual([['FERN', AT], ['REED', null]])
  })
  it('says when it was closed, with the date on another day, or only that it is gone', () => {
    expect(closedLine(AT, NOW)).toBe('CLOSED 2:28 PM')
    expect(closedLine(AT, NOW + 86_400_000)).toBe('CLOSED 23 DEC 2:28 PM')
    expect(closedLine(new Date(2026, 11, 3, 0, 5).getTime(), NOW)).toBe('CLOSED 3 DEC 12:05 AM')
    expect(closedLine(null, NOW)).toBe('GONE FROM THE BOARD')
    expect([closedName('P12 pine-cone'), closedName('P3 PINE CONE'), closedName(null)]).toEqual(['PINE-CONE', 'PINE CONE', 'UNNAMED PANE'])
  })
  it('a helper the close stopped says so', () => {
    expect(standingLine(row({ outcome: { state: 'stopped', at: AT, closed: true } }), 'STOPPED', NOW)).toBe('stopped when its pane was closed at 14:28')
  })
})

describe('main', () => {
  let dir: string
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'closed-')) })
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))
  const pane = { id: 's1', cwd: '/w/fern', account: null, slot: 3, railPinned: true, label: 'seeds', agentId: 'claude', model: 'opus', caps: {}, archetype: null, resumeId: 's2' } as never

  const closing = (over: object = {}) => ({ id: 's1', label: 'P3 FERN', about: 'Sort the seeds', list: ['shells|a', 'jobs|b'], look: null, pane, reopen: true, ...over })
  const file = () => path.join(dir, 'closed-panes.json')
  const reads = (at = NOW) => createClosedPanes({ file: file(), now: () => at })

  it('writes the close and its list down at once; what the eject did stop leaves the list', () => {
    const a = reads(AT)
    const at = a.add(closing())
    expect(at).toBe(AT)
    expect(fs.statSync(file()).mode & 0o077).toBe(0)
    expect(reads().view().panes).toEqual([{ label: 'P3 FERN', at: AT, about: 'Sort the seeds', reopen: true, list: ['shells|a', 'jobs|b'], look: null }])
    a.stopped(at, 'P3 FERN', new Set(['shells|a']))
    expect(reads().view().panes[0]!.list).toEqual(['jobs|b'])
    expect(reads().closedAt('s1')).toBe(AT)
    expect(reads().closedAt('other')).toBeUndefined()
  })
  it('two panes of one name in one instant are two closes', () => {
    const a = reads(AT)
    expect([a.add(closing()), a.add(closing({ id: 's9' }))]).toEqual([AT, AT + 1])
  })
  it('the first start is kept as the day closes began', () => {
    expect(reads(AT).view().since).toBe(AT)
    expect(reads(NOW).view()).toMatchObject({ since: AT, run: NOW })
  })
  it('a damaged file is set aside, and neither this start nor the next takes itself for the first', () => {
    reads(AT).add(closing())
    fs.writeFileSync(file(), '')
    expect(reads(NOW).view()).toEqual({ panes: [], since: null, run: NOW })
    expect(fs.readFileSync(`${file()}.damaged`, 'utf8')).toBe('')
    expect(reads(NOW + MIN).view()).toEqual({ panes: [], since: null, run: NOW + MIN })
  })
  it('a file that is missing on a board that has kept closes was lost: nothing is filed for it', () => {
    expect(createClosedPanes({ file: file(), now: () => NOW, kept: () => true }).view().since).toBeNull()
    expect(reads(NOW + MIN).view().since).toBeNull()
    const layout = path.join(dir, 'layout.json')
    expect(layoutKeptCloses(layout)).toBe(false)
    fs.writeFileSync(layout, '{"version":1}'); expect(layoutKeptCloses(layout)).toBe(false)
    fs.writeFileSync(layout, JSON.stringify(serializeLayout({ panes: [], stage: { active: null, pinned: [] } } as never))); expect(layoutKeptCloses(layout)).toBe(true)
    fs.writeFileSync(layout, '{"ver'); expect(layoutKeptCloses(layout)).toBe(true)
  })
  it('a close whose rows are still kept is never dropped, however many follow', () => {
    let now = AT
    const a = createClosedPanes({ file: null, now: () => now })
    for (let i = 0; i < 80; i++) { now += 10; a.add(closing({ label: `P${i} FERN` }), (l) => l === 'P2 FERN') }
    const left = a.view().panes.map((c) => c.label)
    expect(left).toHaveLength(61)
    expect(left[0]).toBe('P2 FERN')
  })
  it('REOPEN: a proven Claude chat, open nowhere else, once', () => {
    expect([canReopen(pane, () => true), canReopen(pane, () => 'unknown'), canReopen({ ...(pane as object), agentId: 'codex' } as never, () => true), canReopen({ ...(pane as object), resumeId: null } as never, () => true), canReopen(null, () => true)]).toEqual([true, false, false, false, false])
    fs.writeFileSync(path.join(dir, '71.json'), '{"sessionId":"s2"}')
    expect(chatOpen('s2', null, new Set(), dir, () => true)).toBe(true)
    expect(chatOpen('s2', null, new Set(), dir, () => false)).toBe(false)
    expect(chatOpen('s3', null, new Set(), dir, () => true)).toBe(false)
    expect(chatOpen('s3', null, new Set(['s3']), dir, () => false)).toBe(true)
    expect(reopenOptions(pane)).toMatchObject({ resumeId: 's2', paneId: 's1', label: 'seeds', agentId: 'claude', model: 'opus', railPinned: true })
    const a = reads(AT); a.add(closing())
    expect(a.paneOf('P3 FERN', AT)).toMatchObject({ id: 's1' })
    a.reopened('P3 FERN', AT)
    expect(reads().paneOf('P3 FERN', AT)).toBeNull()
    expect(reads().view().panes[0]!.reopen).toBe(false)
  })
  it('only the owner’s EJECT is a close, and it is written down before anything is detached', () => {
    const said: string[] = []
    const deps = { quests: { detachPane: () => { said.push('detached'); return 0 } }, events: { emit: (_n: string, e: { at?: number; over?: (k: string, id: string) => void }) => { said.push(`told ${e.at ?? 'now'}`); e.over?.('shells', 'a') } } as never,
      closed: (l: string) => { said.push(l); return { at: 7, over: (k: string, id: string) => void said.push(`${k} ${id} stopped`), done: () => void said.push('done') } } }
    const gone = { id: 'p', slot: 3, cwd: '/w/fern', label: null }
    paneRemoved(gone, deps, 'itself')
    expect(said.splice(0)).toEqual(['detached', 'told now'])
    paneRemoved(gone, deps, 'owner', [1])
    expect(said).toEqual(['P3 FERN', 'detached', 'told 7', 'shells a stopped', 'done'])
  })
  it('a helper that failed uncollected before the eject, through the real store: asked before, filed after', () => {
    let now = AT - 5 * MIN
    const store = new QuestStore({ file: null, now: () => now })
    store.settle('s1', [newRecord('helper', '00000000000000a1', { sessionId: 's1', profile: null, paneId: 'p', generation: 0, ownerProof: 'launched', state: 'failed', cause: 'usage limit', startedAt: AT - 9 * MIN, endedAt: now, lastObservedAt: now, attemptId: 'uuid:1', title: 'Count' })], true)
    const closed = createClosedPanes({ file: null, now: () => now })
    now = AT
    paneRemoved({ id: 'p', slot: 3, cwd: '/w/fern', label: null }, { quests: store, events: { emit: () => {} } as never, closed: (l) => ({ at: closed.add(closing({ label: l, list: [] })), over: () => {}, done: () => {} }) }, 'owner')
    now = NOW
    const lists = [{ kind: OWN_CAMP, mercs: store.detachedRows() }]
    expect(needsYouCount(withCloses(lists, NONE, OWN_CAMP), now)).toBe(1)
    expect(needsYouCount(withCloses(lists, closed.view(), OWN_CAMP), now)).toBe(0)
    store.dispose()
  })
})
