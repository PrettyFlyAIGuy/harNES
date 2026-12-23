import { mercWork } from '@core/subagents'
import { EMPTY_LAYOUT, type PersistedLayout } from '@core/layout'
import type { FeatureHandle, MainFeature, MainHost } from '../src/main/host'
import { startFeatures } from '../src/main/features'
import { log } from '../src/main/log'

const host = {} as MainHost
const layout = (features: Record<string, unknown>): PersistedLayout => ({ ...EMPTY_LAYOUT, features })
const feature = (key: string, handle: FeatureHandle): MainFeature => ({ key, start: () => handle })
const group = (id: string) => ({ id, label: id, memberIds: ['a'], active: false, contestedExempt: [] })

afterEach(() => vi.restoreAllMocks())

describe('with no features', () => {
  const f = startFeatures([], host)
  it('every answer is the empty one', async () => {
    expect(f.groups()).toEqual([])
    expect(f.snapshots()).toEqual({})
    expect(f.persisted()).toEqual({})
    expect(f.member(layout({}), 'a')).toEqual({ grouped: false })
    await expect(f.tick()).resolves.toBeUndefined()
    expect(() => { f.restored(layout({})); f.demo(1); f.registerIpc({} as never) }).not.toThrow()
  })
  it('a feature with no hooks is the same', () => {
    const g = startFeatures([feature('x', {})], host)
    expect(g.snapshots()).toEqual({})
    expect(g.groups()).toEqual([])
  })
})

describe('what features report', () => {
  it('is kept by key, and groups are pooled', () => {
    const f = startFeatures([
      feature('a', { snapshot: () => 1, persist: () => 2, groups: () => [group('g1')] }),
      feature('b', { snapshot: () => 3, groups: () => [group('g2')] }),
    ], host)
    expect(f.snapshots()).toEqual({ a: 1, b: 3 })
    expect(f.persisted()).toEqual({ a: 2 })
    expect(f.groups().map((g) => g.id)).toEqual(['g1', 'g2'])
  })
  it('each is handed the host', () => {
    const start = vi.fn(() => ({}))
    startFeatures([{ key: 'a', start }], host)
    // The host itself, under a `claimed` of the feature's own.
    expect(Object.getPrototypeOf(vi.mocked(start).mock.calls[0]![0 as never])).toBe(host)
  })
  it('every feature ticks, and the tick waits for them', async () => {
    let done = false
    const f = startFeatures([feature('a', { tick: async () => { await Promise.resolve(); done = true } })], host)
    await f.tick()
    expect(done).toBe(true)
  })
})

describe('a saved board', () => {
  it('each feature reads its own slice', () => {
    const restore = vi.fn()
    startFeatures([feature('a', { restore })], host).restored(layout({ a: 'mine', b: 'theirs' }))
    expect(restore).toHaveBeenCalledWith('mine')
  })
  it('each is told what was saved for it, whether or not a board comes back', () => {
    const loaded = vi.fn()
    startFeatures([feature('a', { loaded })], host).loaded(layout({ a: 'mine', b: 'theirs' }))
    expect(loaded).toHaveBeenCalledWith('mine')
  })
  it('the first feature with something to say about a pane answers', () => {
    const f = startFeatures([
      feature('a', { member: () => null }),
      feature('b', { member: (saved, id) => ({ grouped: saved === 's' && id === 'p' }) }),
      feature('c', { member: () => ({ grouped: false, caps: { guest: true } }) }),
    ], host)
    expect(f.member(layout({ b: 's' }), 'p')).toEqual({ grouped: true })
  })
})

describe('a feature cannot take the board down', () => {
  const boom = () => { throw new Error('boom') }

  it('one that fails to start is left out, and the others run', () => {
    const error = vi.spyOn(log, 'error').mockImplementation(() => {})
    const f = startFeatures([{ key: 'bad', start: boom }, feature('ok', { snapshot: () => 1 })], host)
    expect(f.snapshots()).toEqual({ ok: 1 })
    expect(error).toHaveBeenCalled()
  })
  it.each([
    ['snapshot', (f: ReturnType<typeof startFeatures>) => f.snapshots()],
    ['persist', (f: ReturnType<typeof startFeatures>) => f.persisted()],
    ['groups', (f: ReturnType<typeof startFeatures>) => f.groups()],
    ['member', (f: ReturnType<typeof startFeatures>) => f.member(layout({}), 'a')],
    ['restore', (f: ReturnType<typeof startFeatures>) => f.restored(layout({}))],
    ['loaded', (f: ReturnType<typeof startFeatures>) => f.loaded(layout({}))],
    ['demo', (f: ReturnType<typeof startFeatures>) => f.demo(1)],
    ['ipc', (f: ReturnType<typeof startFeatures>) => f.registerIpc({} as never)],
  ])('a throwing %s hook is skipped and logged', (hook, call) => {
    const once = vi.spyOn(log, 'once').mockImplementation(() => {})
    const f = startFeatures([feature('bad', { [hook]: boom })], host)
    expect(() => call(f)).not.toThrow()
    expect(once).toHaveBeenCalled()
  })
  it('a failing hook leaves the next feature\'s answer', () => {
    vi.spyOn(log, 'once').mockImplementation(() => {})
    const f = startFeatures([feature('bad', { snapshot: boom, groups: boom }), feature('ok', { snapshot: () => 1, groups: () => [group('g')] })], host)
    expect(Object.keys(f.snapshots())).toEqual(['ok'])
    expect(f.groups()).toHaveLength(1)
  })
  it('a tick that rejects does not stop the pass', async () => {
    vi.spyOn(log, 'once').mockImplementation(() => {})
    const ran = vi.fn()
    const f = startFeatures([feature('bad', { tick: async () => boom() }), feature('ok', { tick: ran })], host)
    await expect(f.tick()).resolves.toBeUndefined()
    expect(ran).toHaveBeenCalled()
  })
})

describe('one job, one row: claims', () => {
  const asker = () => {
    let got: MainHost | null = null
    return { feature: { key: 'shells', start: (h: MainHost) => { got = h; return { claims: () => true } } }, host: () => got! }
  }
  it('a feature hears another feature’s claim, never its own', () => {
    const a = asker()
    startFeatures([a.feature, feature('hired', { claims: (id) => id === 'job-1' })], host)
    expect(a.host().claimed!('job-1')).toBe(true)
    expect(a.host().claimed!('job-2')).toBe(false)
  })
  it('with the claiming feature removed, nothing is claimed', () => {
    const a = asker()
    startFeatures([a.feature], host)
    expect(a.host().claimed!('job-1')).toBe(false)
  })
  it('a claim that throws is no claim', () => {
    vi.spyOn(log, 'once').mockImplementation(() => {})
    const a = asker()
    startFeatures([a.feature, feature('hired', { claims: () => { throw new Error('x') } })], host)
    expect(a.host().claimed!('job-1')).toBe(false)
  })
})

describe('work still running for a pane: workLists', () => {
  const list = (kind: string, n: number) => ({ kind, mercs: Array.from({ length: n }, (_, i) => ({ agentId: `${kind}${i}`, state: 'working' })) as never })
  it('every feature’s lists for the pane, in order; with none, nothing', () => {
    const f = startFeatures([
      feature('hired', { workLists: (id) => (id === 'p1' ? [list('hired', 2)] : []) }),
      feature('shells', { workLists: (id) => (id === 'p1' ? [{ ...list('shells', 1), counts: false }] : []) }),
      feature('topic', {}),
    ], host)
    expect(f.workLists('p1').map((l) => l.kind)).toEqual(['hired', 'shells'])
    expect(mercWork(f.workLists('p1'))).toMatchObject({ out: 2, commands: 1, busy: 3 })
    expect(f.workLists('p2')).toEqual([])
  })
  it('a list that throws is no list', () => {
    vi.spyOn(log, 'once').mockImplementation(() => {})
    const f = startFeatures([feature('bad', { workLists: () => { throw new Error('x') } }), feature('ok', { workLists: () => [list('ok', 1)] })], host)
    expect(mercWork(f.workLists('p1')).busy).toBe(1)
  })
})
