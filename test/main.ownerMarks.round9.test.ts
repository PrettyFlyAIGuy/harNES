/**
 * Round 9: the owner's CLEAR and seen marks made before the restore settles
 * are kept, and the unsettled board never replaces the saved one.
 *  - Helper marks: written to the quest store's own file at once (a crash, no
 *    final save, keeps them).
 *  - Feature marks (Codex and Claude jobs, shells; their tests cover each
 *    feature's half): the saved layout as read at launch, only the features'
 *    data replaced (publish createMarksSaver, features ownerMarks).
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EMPTY_LAYOUT, type PersistedLayout } from '@core/layout'
import { isCleared, isSeen, newRecord, questKey } from '@core/quests'
import { startFeatures } from '../src/main/features'
import type { MainFeature, MainHost } from '../src/main/host'
import { createMarksSaver } from '../src/main/publish'
import { QuestStore } from '../src/main/quests'

const S = '33333333-3333-4333-8333-333333333333'
let dir: string
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harnes-r9-marks-')) })
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))
const until = async (ok: () => boolean) => { for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 5)) }

describe('helper marks: on disk at once, without a final save (kill -9)', () => {
  const key = (id: string) => questKey({ kind: 'helper', profile: null, sessionId: S, nativeId: id })
  for (const what of ['clear', 'seen'] as const) {
    it(`${what} before the record exists: in the file well before the save interval, and applied next launch`, async () => {
      const file = path.join(dir, 'quests.json')
      const a = new QuestStore({ file })
      if (what === 'clear') a.clear(key('h1'), 'uuid:att-1')
      else a.markSeen(key('h1'), 'uuid:att-1')
      // No saveSync, no close: the process is killed. The interval is 2 s; this waits at most 1 s.
      await until(() => fs.existsSync(file))
      expect(fs.existsSync(file)).toBe(true)
      a.dispose()
      const b = new QuestStore({ file })
      b.settle(S, [newRecord('helper', 'h1', { sessionId: S, paneId: 'p', attemptId: 'uuid:att-1', ownerProof: 'launched', state: 'done', endedAt: 1 })], false)
      expect((what === 'clear' ? isCleared : isSeen)(b.get(key('h1'))!)).toBe(true)
    })
  }

  it('a mark on an existing record is on disk at once too', async () => {
    const file = path.join(dir, 'quests.json')
    const a = new QuestStore({ file })
    a.settle(S, [newRecord('helper', 'h2', { sessionId: S, paneId: 'p', attemptId: 'uuid:a', ownerProof: 'launched', state: 'done', endedAt: 1 })], false)
    a.saveSync()
    a.clear(key('h2'), 'uuid:a')
    await until(() => JSON.parse(fs.readFileSync(file, 'utf8')).records.some((r: { clearedAttempt: string | null }) => r.clearedAttempt === 'uuid:a'))
    a.dispose()
    expect(isCleared(new QuestStore({ file }).get(key('h2'))!)).toBe(true)
  })
})

describe('feature marks into the saved layout, the board untouched', () => {
  const base = (): PersistedLayout => ({
    ...EMPTY_LAYOUT,
    panes: [{ id: 'p1', cwd: '/w/p1', slot: 1, account: null, railPinned: false, archetype: null, agentId: 'claude', model: 'opus', label: null, lastPromptAt: 1, lastActivityAt: 2 } as never],
    stage: { active: 'p1', pinned: [] },
    features: { jobs: { records: ['saved'] }, gone: { keep: 'me' } },
  })

  function setup(o: { settled?: boolean; refuse?: number } = {}) {
    let settled = o.settled ?? false
    let refuse = o.refuse ?? 0
    let marks: string[] = []
    // As a real feature answers: null once the saved data already holds its marks.
    const feature: MainFeature = { key: 'jobs', start: () => ({ ownerMarks: (saved) => {
      const had = ((saved as { marks?: string[] } | undefined)?.marks ?? []).join(',')
      return marks.length && had !== marks.join(',') ? { data: { ...(saved as object), marks }, print: marks.join(',') } : null
    } }) }
    // A feature that is not installed: its saved data passes through untouched.
    const features = startFeatures([feature], {} as MainHost)
    const launch = base()
    // layout.json: what is on disk, and its stamp (bumped by every write).
    const disk = { layout: JSON.parse(JSON.stringify(launch)) as PersistedLayout | null, n: 0 }
    const writes: PersistedLayout[] = []
    let reads = 0
    const save = createMarksSaver<PersistedLayout>({
      settled: () => settled,
      read: () => { reads += 1; return disk.layout ? JSON.parse(JSON.stringify(disk.layout)) : null },
      stamp: () => (disk.layout ? String(disk.n) : null),
      marks: (saved) => features.ownerMarks(saved),
      save: (l) => {
        if (refuse > 0) { refuse -= 1; return false }
        writes.push(JSON.parse(JSON.stringify(l)))
        disk.layout = JSON.parse(JSON.stringify(l))
        disk.n += 1
        return true
      },
    })
    return { save, writes, launch, disk, reads: () => reads, mark: (m: string) => { marks = [...marks, m] }, settle: () => { settled = true } }
  }

  it('nothing marked: nothing written', () => {
    const h = setup()
    expect(h.save()).toBe(false)
    expect(h.writes).toEqual([])
  })

  it('a mark: the saved layout with only that feature\'s data changed; a removed feature\'s data passes through', () => {
    const h = setup()
    h.mark('clear:j1')
    expect(h.save()).toBe(true)
    const [w] = h.writes
    const { features: wf, ...rest } = w!
    const { features: bf, ...baseRest } = base()
    expect(rest).toEqual(baseRest)
    expect(wf).toEqual({ jobs: { records: ['saved'], marks: ['clear:j1'] }, gone: bf['gone'] })
    // The same marks again: no second write.
    expect(h.save()).toBe(false)
    h.mark('seen:j2')
    expect(h.save()).toBe(true)
    expect(h.writes).toHaveLength(2)
  })

  it('a refused save (held) is tried again at the next call', () => {
    const h = setup({ refuse: 1 })
    h.mark('clear:j1')
    expect(h.save()).toBe(false)
    expect(h.save()).toBe(true)
  })

  it('once settled: never (the whole board is saved then)', () => {
    const h = setup({ settled: true })
    h.mark('clear:j1')
    expect(h.save()).toBe(false)
    expect(h.writes).toEqual([])
  })

  it('a hook that throws changes nothing for that feature', () => {
    const features = startFeatures([{ key: 'bad', start: () => ({ ownerMarks: () => { throw new Error('boom') } }) }], {} as MainHost)
    expect(features.ownerMarks({ bad: { a: 1 } })).toEqual({ data: { bad: { a: 1 } }, print: '' })
  })
})

describe('round 10: the early mark save works on the file as it is now', () => {
  const base = (): PersistedLayout => ({
    ...EMPTY_LAYOUT,
    panes: [{ id: 'p1', cwd: '/w/p1', slot: 1, account: null, railPinned: false, archetype: null, agentId: 'claude', model: 'opus', label: null, lastPromptAt: 1, lastActivityAt: 2 } as never],
    features: { jobs: { records: ['saved'] } },
  })
  function setup() {
    let marks: string[] = []
    const features = startFeatures([{ key: 'jobs', start: () => ({ ownerMarks: (saved) => {
      const had = ((saved as { marks?: string[] } | undefined)?.marks ?? []).join(',')
      return marks.length && had !== marks.join(',') ? { data: { ...(saved as object), marks }, print: marks.join(',') } : null
    } }) }], {} as MainHost)
    const disk = { text: JSON.stringify(base()) as string | null, n: 0 }
    const save = createMarksSaver<PersistedLayout>({
      settled: () => false,
      read: () => { try { return disk.text ? JSON.parse(disk.text) : null } catch { return null } },
      stamp: () => (disk.text === null ? null : `${disk.n}:${disk.text.length}`),
      marks: (saved) => features.ownerMarks(saved),
      save: (l) => { disk.text = JSON.stringify(l); disk.n += 1; return true },
    })
    const other = (edit: (l: PersistedLayout) => void) => { const l = JSON.parse(disk.text!) as PersistedLayout; edit(l); disk.text = JSON.stringify(l); disk.n += 1 }
    return { save, disk, other, mark: (m: string) => { marks = [...marks, m] }, now: () => JSON.parse(disk.text!) as PersistedLayout }
  }

  it('another writer changed the file after launch: its change survives and the marks are in', () => {
    const h = setup()
    h.other((l) => { l.panes = [...l.panes, { ...l.panes[0]!, id: 'p2', slot: 2 }]; l.spells = [{ id: 'sp', name: 'X', text: 'y', submit: false } as never] })
    h.mark('clear:j1')
    expect(h.save()).toBe(true)
    expect(h.now().panes.map((p) => p.id)).toEqual(['p1', 'p2'])
    expect(h.now().spells).toHaveLength(1)
    expect(h.now().features['jobs']).toEqual({ records: ['saved'], marks: ['clear:j1'] })
  })

  it('the file cannot be read now: nothing written, the mark kept for a later look', () => {
    const h = setup()
    h.mark('clear:j1')
    const was = h.disk.text
    h.disk.text = '{ not json'
    h.disk.n += 1
    expect(h.save()).toBe(false)
    expect(h.disk.text).toBe('{ not json')
    h.disk.text = was
    h.disk.n += 1
    expect(h.save()).toBe(true)
    expect(h.now().features['jobs']).toMatchObject({ marks: ['clear:j1'] })
  })

  it('another writer replaced the file after the marks were written: they are written again on top of its version', () => {
    const h = setup()
    h.mark('clear:j1')
    expect(h.save()).toBe(true)
    expect(h.save()).toBe(false)
    h.other((l) => { l.features = { jobs: { records: ['saved'] } }; l.stage = { active: 'p1', pinned: ['p1'] } })
    expect(h.save()).toBe(true)
    expect(h.now().stage.pinned).toEqual(['p1'])
    expect(h.now().features['jobs']).toMatchObject({ marks: ['clear:j1'] })
  })
})
