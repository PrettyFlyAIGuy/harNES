/**
 * QUITTING OR EJECTING ON AN OVERLOADED MAC. At a load of 500 one
 * `ps` took over a second, and each look had 1.5 s, once. A first look that
 * missed it left every process unsignalled and the quit's record empty, so the
 * next launch could not say what the quit had stopped.
 */
import { createLifecycle } from '../src/main/lifecycle'
import { createBoard } from '../src/main/board'
import { createPrefs } from '../src/main/prefs'
import { makePane } from './helpers/pane'
import { killLater, processSnapshotSync, quitTeardown, type ProcIdentity, type QuitTeardownDeps } from '../src/main/ports'

const P = (ppid: number, birth: number): ProcIdentity => ({ ppid, birth, command: 'x', pgid: 10, tty: 'ttys010' })

function quit(answers: (look: number, ms: number) => boolean) {
  const table = new Map<number, ProcIdentity>([[10, P(1, 1_000)], [11, P(10, 2_000)]])
  let now = 0
  let looks = 0
  const only: Array<readonly number[] | undefined> = []
  const out = { only, sent: [] as string[], covered: -1, intended: -1, gone: [] as number[], warns: [] as string[], asked: [] as number[] }
  const deps: QuitTeardownDeps = {
    roots: new Map([['pane-a', 10]]),
    snapshotSync: (ms = 1_500, pids) => {
      only.push(pids)
      out.asked.push(ms)
      const ok = answers(++looks, ms)
      now += ok ? 50 : ms
      return ok ? new Map(table) : null
    },
    snapshot: async () => new Map(table),
    drain: async () => {},
    record: (_at, roots, intended) => { out.covered = roots.size; out.intended = intended.length },
    send: (pid, sig) => { out.sent.push(`${pid}:${sig}`); return table.delete(pid) },
    releaseAll: () => {},
    delivered: () => {},
    gone: (_at, gone) => { out.gone = gone.map((g) => g.pid) },
    now: () => now,
    sleep: async (ms) => { now += ms },
    warn: (msg, ctx) => { out.warns.push(`${msg}:${String(ctx['step'])}`) },
  }
  return quitTeardown(deps).then((r) => ({ ...out, ...r, took: now }))
}

it('a look at a few pids says which are gone and never comes back empty', () => {
  const some = processSnapshotSync(60_000, [1, 99_998])!
  expect([...some.keys()].sort((a, b) => a - b)).toEqual([1, process.pid].sort((a, b) => a - b))
  expect(some.get(process.pid)!.birth).toBe(processSnapshotSync(60_000)!.get(process.pid)!.birth)
}, 130_000)

describe('a quit whose looks time out', () => {
  it('looks again with longer, and still records and stops everything', async () => {
    // Every look needs more than the first 1.5 s allows.
    const r = await quit((_n, ms) => ms > 1_500)
    expect(r.covered).toBe(1)
    expect(r.intended).toBe(2)
    expect(r.sent).toEqual(['11:SIGTERM', '10:SIGHUP'])
    expect(r.gone).toEqual([10])
    expect(r.warns).toEqual([])
    // First everything, again everything; then, to signal, just the ones it knows.
    expect(r.only.slice(0, 4)).toEqual([undefined, undefined, undefined, [10, 11]])
  })
  it('never outlives its budget, and says which look failed, the first one too', async () => {
    const r = await quit(() => false)
    expect(r.sent).toEqual([])
    expect(r.warns).toEqual(expect.arrayContaining(['shutdown-look-failed:record', 'shutdown-look-failed:signal']))
    expect(r.took).toBeLessThanOrEqual(12_000)
  })
  it('a Mac that answers at once is asked once per step', async () => {
    const r = await quit(() => true)
    expect(new Set(r.asked)).toEqual(new Set([1_500]))
    expect(r.asked.length).toBeLessThanOrEqual(4)
  })
})

describe('an eject whose look fails', () => {
  const eject = async (tables: Array<Map<number, never> | null>) => {
    const killTree = vi.fn(() => [])
    const panes = new Map([['a', makePane({ id: 'a' })]])
    const processTable = vi.fn(async () => tables.shift() ?? null)
    const life = createLifecycle({
      panes, board: createBoard(), prefs: createPrefs({}), killPty: () => {}, push: () => {}, spawnPty: (async () => ({})) as never,
      ptyPid: () => 77, loginShellPath: async () => '/bin', processTable, killTree, sendExit: () => {}, settled: () => true,
    })
    await life.eject('a')
    return { killTree, processTable }
  }
  it('looks again before leaving what the pane started behind', async () => {
    const t = new Map<number, never>()
    const { killTree } = await eject([null, t])
    expect(killTree).toHaveBeenCalledWith(77, t)
  })
  it('asks once when the first look answers', async () => {
    expect((await eject([new Map<number, never>()])).processTable).toHaveBeenCalledTimes(1)
  })
})

it('the SIGKILL after an eject looks again too', async () => {
  const kill = vi.fn()
  const looks = [null, new Map([[5, P(1, 9_000)]])]
  await killLater([5], new Map([[5, P(1, 9_000)]]), { wait: async () => {}, look: async () => looks.shift() ?? null, kill })
  expect(kill).toHaveBeenCalledWith(5)
})
