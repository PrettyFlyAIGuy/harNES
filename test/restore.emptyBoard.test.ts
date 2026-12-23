/**
 * NO PANE COMES BACK, AND A FEATURE'S SAVED WORK STILL DOES. DETACHED commands and Codex jobs live with their
 * features in the layout; the features were told of the saved board only when a
 * pane came back, and their first save then wrote empty lists over it. Said of
 * a stand-in feature here; the two real ones are pinned in their own folders.
 */
import { describe, expect, it, vi } from 'vitest'
vi.mock('node-pty', () => ({ spawn: () => { throw new Error('no pty') } }))
import { EMPTY_LAYOUT, type PersistedLayout, type PersistedPane } from '@core/layout'
import { mergeFeatureData } from '@core/slices'
import { createBoard } from '../src/main/board'
import { startFeatures } from '../src/main/features'
import type { MainHost } from '../src/main/host'
import type { Pane } from '../src/main/panes'
import { createPrefs } from '../src/main/prefs'
import { createRestore } from '../src/main/restore'

const pane = { id: 'p1', cwd: '/w', slot: 1, account: null, railPinned: false, archetype: null, agentId: 'claude', model: 'opus' } as PersistedPane

function boot(panes: PersistedPane[], resumable: boolean) {
  const live = new Map<string, Pane>()
  let kept: string[] = []
  const restores: number[] = []
  const features = startFeatures([
    { key: 'ferns', start: () => ({ restore: (d: unknown) => { restores.push(1); kept = (d as { rows: string[] }).rows }, persist: () => ({ rows: kept }) }) },
  ] as never, { panes: live, push: () => {}, settled: () => true, teardowns: () => [], on: () => () => {}, emit: () => {} } as unknown as MainHost)
  const layout: PersistedLayout = { ...EMPTY_LAYOUT, panes, features: { ferns: { rows: ['fern-1'] } } }
  features.loaded(layout)
  const push = vi.fn()
  const restore = createRestore({
    panes: live, board: createBoard(), prefs: createPrefs({}), slices: [], isResumable: () => resumable,
    createSession: async (_c, _a, o) => { const id = (o.paneId ?? o.resumeId)!; live.set(id, { id } as unknown as Pane); return id },
    member: () => ({ grouped: false }), restored: (l) => features.restored(l), push, parked: () => 0,
  })
  return { restore, layout, restores, push, saved: () => mergeFeatureData(layout.features, features.persisted())['ferns'] }
}

describe('a feature\'s saved work, whatever became of the panes', () => {
  it.each([
    ['a pane comes back', [pane], true],
    ['the last pane had been closed', [], true],
    ['the only pane\'s conversation is gone', [pane], false],
  ] as const)('%s', async (_n, panes, resumable) => {
    const b = boot([...panes], resumable)
    await b.restore.run(b.layout)
    expect(b.restores).toHaveLength(1)
    expect(b.saved()).toEqual({ rows: ['fern-1'] })
    expect(b.restore.settled()).toBe(true)
    expect(b.push).toHaveBeenCalled()
  })
  it('RESTORE PARTY is off: taken up without the panes, before the board may be saved', () => {
    const b = boot([pane], true)
    b.restore.skip(b.layout)
    expect(b.saved()).toEqual({ rows: ['fern-1'] })
    expect(b.restore.settled()).toBe(true)
  })
  it('nothing saved at all: only freed', () => {
    const b = boot([], true)
    b.restore.skip(null)
    expect(b.restores).toHaveLength(0)
    expect(b.restore.settled()).toBe(true)
  })
})
