import { EMPTY_LAYOUT, type PersistedLayout, type PersistedPane } from '@core/layout'
import { createBoard } from '../src/main/board'
import type { CreateOptions } from '../src/main/lifecycle'
import type { Pane } from '../src/main/panes'
import { createPrefs } from '../src/main/prefs'
import { createRestore, type RestoreDeps } from '../src/main/restore'
import { makePane } from './helpers/pane'

const saved = (id: string, slot: number, over: Partial<PersistedPane> = {}): PersistedPane =>
  ({ id, cwd: `/w/${id}`, slot, account: null, railPinned: false, archetype: null, agentId: 'claude', model: 'opus', ...over }) as PersistedPane

const layout = (panes: PersistedPane[], over: Partial<PersistedLayout> = {}): PersistedLayout => ({ ...EMPTY_LAYOUT, panes, ...over })

function harness(over: Partial<RestoreDeps> = {}) {
  const panes = new Map<string, Pane>()
  const created: Array<{ cwd: string; account: string | null; opts: CreateOptions }> = []
  const events: string[] = []
  const board = createBoard()
  const prefs = createPrefs({})
  const deps: RestoreDeps = {
    panes, board, prefs,
    slices: [],
    isResumable: () => true,
    createSession: async (cwd, account, opts) => {
      created.push({ cwd, account, opts })
      const id = (opts.paneId ?? opts.resumeId)!
      panes.set(id, makePane({ id, cwd }))
      return id
    },
    member: () => ({ grouped: false }),
    restored: () => { events.push('restored') },
    push: () => { events.push('push') },
    parked: () => 0,
    ...over,
  }
  return { restore: createRestore(deps), created, events, board, prefs, panes }
}

describe('saving waits for the restore', () => {
  it('is not settled until the board is back', async () => {
    let release: (id: string) => void = () => {}
    const pending = new Promise<string>((r) => { release = r })
    const { restore } = harness({ createSession: () => pending })
    const run = restore.run(layout([saved('a', 1)]))
    await new Promise((r) => setTimeout(r, 1))
    expect(restore.settled()).toBe(false)
    release('a')
    await run
    expect(restore.settled()).toBe(true)
  })
  it('a board with no panes settles at once', async () => {
    const { restore, created } = harness()
    await restore.run(layout([]))
    expect(restore.settled()).toBe(true)
    expect(created).toEqual([])
  })
  it('skipping settles without launching', () => {
    const { restore, created } = harness()
    expect(restore.settled()).toBe(false)
    restore.skip()
    expect(restore.settled()).toBe(true)
    expect(created).toEqual([])
  })
  it('a pane that fails to come back does not hold the board up', async () => {
    const { restore, created, events } = harness({
      createSession: async (_c, _a, opts) => { created.push(opts as never); if (opts.resumeId === 'a') throw new Error('no'); return 'b' },
    })
    await restore.run(layout([saved('a', 1), saved('b', 2)]))
    expect(created).toHaveLength(2)
    expect(restore.settled()).toBe(true)
    expect(events).toContain('push')
  })
})

describe('what comes back', () => {
  it('each pane as it was, one at a time, in seat order, with the seats closed up', async () => {
    const { restore, created } = harness()
    await restore.run(layout([
      saved('b', 7, { label: 'L', lastPromptAt: 9, effort: 'high', railPinned: true, account: 'work', archetype: 'mage' as never, agentId: 'codex', model: 'm' }),
      saved('a', 3),
    ]))
    expect(created.map((c) => c.opts.resumeId)).toEqual(['a', 'b'])
    expect(created[0]!.opts.slot).toBe(1)
    expect(created[1]).toMatchObject({ cwd: '/w/b', account: 'work', opts: {
      slot: 2, label: 'L', lastPromptAt: 9, effort: 'high', railPinned: true, archetype: 'mage', agentId: 'codex', model: 'm',
    } })
  })
  it('a pane whose conversation is gone comes back in its place, on its own id, and is not resumed', async () => {
    const { restore, created } = harness({ isResumable: (p) => p.id !== 'gone' })
    await restore.run(layout([saved('a', 1), saved('gone', 2, { label: 'L', railPinned: true, account: 'work' }), saved('c', 3)]))
    expect(created.map((c) => [c.opts.paneId ?? c.opts.resumeId, c.opts.resumeId, c.opts.slot])).toEqual([['a', 'a', 1], ['gone', null, 2], ['c', 'c', 3]])
    expect(created[1]).toMatchObject({ account: 'work', opts: { label: 'L', railPinned: true, lostChat: { id: 'gone', say: null } } })
  })
  it('missing fields come back as nothing, not undefined', async () => {
    const { restore, created } = harness()
    await restore.run(layout([saved('a', 1)]))
    expect(created[0]!.opts).toMatchObject({ label: null, lastPromptAt: null, effort: null, randomClass: null })
  })
})

describe('capabilities', () => {
  it('a pane\'s own saved capabilities win', async () => {
    const { restore, created } = harness({ member: () => ({ caps: { guest: true }, grouped: false }) })
    await restore.run(layout([saved('a', 1, { caps: { readOnly: true } })]))
    expect(created[0]!.opts.caps).toEqual({ readOnly: true })
  })
  it('a board from before they existed asks the features', async () => {
    const { restore, created } = harness({ member: () => ({ caps: { readOnly: true }, grouped: true }) })
    await restore.run(layout([saved('a', 1)]))
    expect(created[0]!.opts.caps).toEqual({ readOnly: true })
  })
  it('an ordinary pane has none', async () => {
    const { restore, created } = harness()
    await restore.run(layout([saved('a', 1)]))
    expect(created[0]!.opts.caps).toBeUndefined()
  })
})

describe('on-demand restore', () => {
  const onDemand = (h: ReturnType<typeof harness>) => h.prefs.setSetting('restoreMode', 'demand')
  it('parks ordinary panes when the setting says to', async () => {
    const h = harness()
    onDemand(h)
    await h.restore.run(layout([saved('a', 1)]))
    expect(h.created[0]!.opts.standby).toBe(true)
  })
  it('a group member never parks: its partner is talking to it', async () => {
    const h = harness({ member: () => ({ grouped: true }) })
    onDemand(h)
    await h.restore.run(layout([saved('a', 1)]))
    expect(h.created[0]!.opts.standby).toBe(false)
  })
})

describe('after the panes', () => {
  it('the stage comes back, a pane whose conversation is gone with it, without one that is not on the board', async () => {
    const { restore, board } = harness({ isResumable: (p) => p.id !== 'gone' })
    await restore.run(layout([saved('a', 1), saved('b', 2), saved('gone', 3)], { stage: { active: 'b', pinned: ['a', 'gone', 'nobody'] } }))
    expect(board.stage.active).toBe('b')
    expect([...board.stage.pinned]).toEqual(['a', 'gone'])
  })
  it('a pane that failed to launch is taken off the stage too', async () => {
    const h = harness({
      createSession: async (cwd, _a, opts) => {
        if (opts.resumeId === 'b') throw new Error('no')
        h.panes.set(opts.resumeId!, makePane({ id: opts.resumeId!, cwd }))
        return opts.resumeId!
      },
    })
    await h.restore.run(layout([saved('a', 1), saved('b', 2)], { stage: { active: 'b', pinned: ['a'] } }))
    expect(h.board.stage.active).toBe('a')
  })
  it('features take up their state, then the board is settled, then pushed', async () => {
    const order: string[] = []
    const h = harness({
      restored: () => { order.push(`restored:${h.restore.settled()}`) },
      push: () => { order.push('push') },
    })
    const { restore } = h
    await restore.run(layout([saved('a', 1)]))
    expect(order).toEqual(['restored:false', 'push'])
    expect(restore.settled()).toBe(true)
  })
  it('features are given every saved pane, so nothing of one is detached', async () => {
    let seen: PersistedLayout | null = null
    const { restore } = harness({ isResumable: (p) => p.id === 'a', restored: (l) => { seen = l } })
    await restore.run(layout([saved('a', 1), saved('b', 2)]))
    expect(seen!.panes.map((p) => p.id)).toEqual(['a', 'b'])
  })
  it('settled is already true when the push goes out, or that push could not save', async () => {
    let atPush = false
    const created = harness({ push: () => { atPush = created.restore.settled() } })
    await created.restore.run(layout([saved('a', 1)]))
    expect(atPush).toBe(true)
  })
})

describe('a stale duo split heals on restore', () => {
  it('a partner saved as a stored pin is dropped before the first push, so the next save is clean', async () => {
    const pushed: Array<{ active: string | null; pinned: string[] }> = []
    const h = harness({
      groups: () => [{ id: 'g', label: 'A', memberIds: ['dev', 'qa'], active: false, contestedExempt: ['qa'], sharesStage: true }],
      push: () => { pushed.push({ ...h.board.stage }) },
    })
    await h.restore.run(layout([saved('dev', 1), saved('qa', 2), saved('web', 3)], { stage: { active: 'web', pinned: ['qa'] } }))
    expect(h.board.stage).toEqual({ active: 'web', pinned: [] })
    expect(pushed[0]).toEqual({ active: 'web', pinned: [] })
  })
  it('without a duo, a saved split stays', async () => {
    const h = harness({ groups: () => [] })
    await h.restore.run(layout([saved('a', 1), saved('b', 2)], { stage: { active: 'a', pinned: ['b'] } }))
    expect(h.board.stage).toEqual({ active: 'a', pinned: ['b'] })
  })
})
