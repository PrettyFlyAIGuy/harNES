/**
 * THE QUIT'S SIGNALS BY IDENTITY (round 5, finding 3): looked up again right
 * before each signal and at the reap; never to a pid whose birth moved; the
 * delivery time per signal; no `gone` while a process in the tree cannot be
 * vouched for; and the whole teardown held to a budget.
 */
import { parseProcessSnapshot, planSignals, quitTeardown, treeVerdict, type ProcIdentity, type QuitTeardownDeps } from '../src/main/ports'

// Every process here in the pane's group (10) unless a test says otherwise: a look with pgids gives containment evidence.
const P = (ppid: number, birth: number | null, command = 'x', pgid = 10, tty: string | null = 'ttys010'): ProcIdentity => ({ ppid, birth, command, pgid, tty })
const snap = (rows: Record<number, ProcIdentity>) => new Map(Object.entries(rows).map(([k, v]) => [Number(k), v]))

describe('reading the process look', () => {
  it('pid, parent, the five-field start and the command', () => {
    const m = parseProcessSnapshot(['  101     1 Thu Dec 11 17:50:01 2026     /bin/zsh -l', '  102   101 Thu Dec 11 17:50:09 2026 node dev server.js'])
    expect(m.get(101)!.ppid).toBe(1)
    expect(m.get(102)!.command).toBe('node dev server.js')
    expect(m.get(102)!.birth! - m.get(101)!.birth!).toBe(8_000)
  })
  it('a row whose start does not read keeps the process, with no birth', () => {
    expect(parseProcessSnapshot(['  7  1 ??? garbage']).get(7)).toEqual({ ppid: 1, birth: null, command: '??? garbage' })
  })
  it('the round 6 look: pgid and terminal too, `??` for none', () => {
    const m = parseProcessSnapshot(['  101     1   101 ttys004 Thu Dec 11 17:50:01 2026     /bin/zsh -l', '  102   101   102 ??       Thu Dec 11 17:50:09 2026 node dev server.js'])
    expect(m.get(101)).toMatchObject({ ppid: 1, pgid: 101, tty: 'ttys004', command: '/bin/zsh -l' })
    expect(m.get(102)).toMatchObject({ ppid: 101, pgid: 102, tty: null, command: 'node dev server.js' })
    expect(m.get(102)!.birth! - m.get(101)!.birth!).toBe(8_000)
  })
})

describe('what may be signalled', () => {
  const expected = new Map<number, number | null>([[10, 1_000], [11, 2_000], [12, 3_000]])
  it('a pid reused by another process (birth moved) is never signalled', () => {
    const plan = planSignals(10, expected, snap({ 10: P(1, 1_000), 11: P(10, 2_000), 12: P(1, 99_000) }))
    expect(plan.send.map((t) => t.pid)).toEqual([11, 10])
    expect(plan.refused).toEqual([{ pid: 12, why: 'birth changed' }])
  })
  it('a child forked since the first look is signalled while under the root now', () => {
    const plan = planSignals(10, expected, snap({ 10: P(1, 1_000), 11: P(10, 2_000), 12: P(10, 3_000), 13: P(11, 4_000) }))
    expect(plan.send.map((t) => t.pid)).toEqual([13, 12, 11, 10])
    expect(plan.send.at(-1)).toEqual({ pid: 10, birth: 1_000, root: true })
  })
  it('a root whose birth moved signals nothing under it by ancestry', () => {
    const plan = planSignals(10, expected, snap({ 10: P(1, 50_000), 20: P(10, 60_000), 11: P(1, 2_000) }))
    expect(plan.send.map((t) => t.pid)).toEqual([11])
    expect(plan.refused.map((r) => r.pid)).toEqual([10])
  })
  it('a root with no sampled birth is not signalled by its pid alone', () => {
    const plan = planSignals(10, new Map([[10, null]]), snap({ 10: P(1, 1_000) }))
    expect(plan.send).toEqual([])
  })
})

describe('is the tree gone', () => {
  const members = new Map<number, number | null>([[10, 1_000], [11, 2_000], [12, null]])
  it('every process absent or its pid reborn: gone', () => {
    expect(treeVerdict(10, members, snap({ 11: P(1, 70_000) })).verdict).toBe('gone')
  })
  it('a member with no known birth still there: unverified, never gone', () => {
    const v = treeVerdict(10, members, snap({ 12: P(1, 5_000) }))
    expect(v).toMatchObject({ verdict: 'unverified', held: [12] })
  })
  it('the same process still there: alive', () => {
    expect(treeVerdict(10, members, snap({ 11: P(1, 2_000) })).verdict).toBe('alive')
  })
})

/** A machine: a process table that changes when signalled, and a clock that moves only when slept. */
function machine(rows: Record<number, ProcIdentity>, opts: { stubborn?: number[]; hangSnapshot?: boolean; reuse?: { pid: number; at: 'before'; row: ProcIdentity } } = {}) {
  let t = 0
  const table = snap(rows)
  const sent: Array<{ pid: number; sig: string; at: number }> = []
  const saved: Record<string, unknown> = {}
  let looks = 0
  const deps: QuitTeardownDeps = {
    roots: new Map([['pane-a', 10]]),
    snapshotSync: () => {
      looks += 1
      // The second look is the one just before the signals.
      if (looks === 2 && opts.reuse) table.set(opts.reuse.pid, opts.reuse.row)
      return new Map(table)
    },
    snapshot: async () => (opts.hangSnapshot ? new Promise(() => {}) : new Map(table)),
    drain: async () => { t += 300 },
    record: (at, rootProcs, intended) => { saved['record'] = { at, rootProcs: [...rootProcs], intended } },
    send: (pid, sig) => {
      if (!table.has(pid)) return false
      sent.push({ pid, sig, at: t })
      t += 1
      if (sig === 'SIGKILL' || !opts.stubborn?.includes(pid)) table.delete(pid)
      return true
    },
    releaseAll: () => { saved['hungUp'] = true },
    delivered: (at, list) => { saved['delivered'] = list },
    gone: (at, gone, unverified) => { saved['gone'] = gone; saved['unverified'] = unverified },
    now: () => t,
    sleep: async (ms) => { t += ms },
    warn: (msg, ctx) => { (saved['warns'] ??= [] as unknown[]) as unknown[]; (saved['warns'] as unknown[]).push({ msg, ...ctx }) },
  }
  return { deps, sent, saved, now: () => t }
}

describe('the quit teardown', () => {
  it('signals by identity, records each delivery time, and finds the tree gone', async () => {
    const m = machine({ 10: P(1, 1_000), 11: P(10, 2_000), 12: P(11, 3_000) })
    const r = await quitTeardown(m.deps)
    expect(m.sent.map((s) => [s.pid, s.sig])).toEqual([[12, 'SIGTERM'], [11, 'SIGTERM'], [10, 'SIGHUP']])
    expect(m.saved['delivered']).toEqual([{ pid: 12, birth: 3_000, at: 301 }, { pid: 11, birth: 2_000, at: 302 }, { pid: 10, birth: 1_000, at: 303 }])
    expect(m.saved['gone']).toEqual([{ pid: 10, birth: 1_000 }])
    expect(r.timedOut).toBe(false)
  })
  it('a pid reused between the record and the signal is not signalled', async () => {
    const m = machine({ 10: P(1, 1_000), 11: P(10, 2_000) }, { reuse: { pid: 11, at: 'before', row: P(1, 9_000, 'somebody else') } })
    await quitTeardown(m.deps)
    expect(m.sent.map((s) => s.pid)).toEqual([10])
    expect((m.saved['warns'] as Array<{ msg: string; pid: number }>).some((w) => w.msg === 'shutdown-signal-refused' && w.pid === 11)).toBe(true)
  })
  it('a stubborn child is killed at the reap only while its birth still matches', async () => {
    const m = machine({ 10: P(1, 1_000), 11: P(10, 2_000) }, { stubborn: [11] })
    await quitTeardown(m.deps)
    expect(m.sent.filter((s) => s.sig === 'SIGKILL').map((s) => s.pid)).toEqual([11])
    expect(m.saved['gone']).toEqual([{ pid: 10, birth: 1_000 }])
  })
  it('a child with no readable birth that stays: the tree is unverified, never gone', async () => {
    const m = machine({ 10: P(1, 1_000), 11: P(10, null) }, { stubborn: [11] })
    await quitTeardown(m.deps)
    // Never SIGKILLed: with no birth it cannot be told from a reused pid.
    expect(m.sent.filter((s) => s.sig === 'SIGKILL')).toEqual([])
    expect(m.saved['gone']).toEqual([])
    expect(m.saved['unverified']).toEqual([{ pid: 11, root: 10 }])
  })
  it('reports a drain timeout and finishes within the budget when neither the drain nor a grace poll answers', async () => {
    vi.useFakeTimers()
    try {
      const m = machine({ 10: P(1, 1_000), 11: P(10, 2_000) }, { stubborn: [11], hangSnapshot: true })
      m.deps.drain = () => new Promise(() => {})
      m.deps.now = () => Date.now()
      m.deps.sleep = (ms) => new Promise((r) => setTimeout(r, ms))
      const start = Date.now()
      let finished = 0
      const done = quitTeardown(m.deps, 3_000).then((r) => { finished = Date.now(); return r })
      await vi.advanceTimersByTimeAsync(10_000)
      const r = await done
      expect(r.timedOut).toBe(true)
      expect(finished - start).toBeLessThan(3_000)
      expect(m.saved['hungUp']).toBe(true)
      // The reap's async look never answered; the blocking look taken right before the kill did, and decides.
      expect(m.sent.filter((s) => s.sig === 'SIGKILL').map((s) => s.pid)).toEqual([11])
    } finally {
      vi.useRealTimers()
    }
  })
  it('reports exhaustion of the whole budget after a successful drain', async () => {
    const m = machine({ 10: P(1, 1_000), 11: P(10, 2_000) })
    let elapsed = 0
    m.deps.now = () => elapsed
    const delivered = m.deps.delivered
    m.deps.delivered = (at, list) => {
      delivered(at, list)
      elapsed = 3_000
    }
    const r = await quitTeardown(m.deps, 3_000)
    expect(r.timedOut).toBe(true)
    expect(m.saved['warns']).toContainEqual({ msg: 'shutdown-look-failed', step: 'gone' })
  })
  it('a reap look that misses its window under load still kills the stubborn child (smoke, load 57: 4 left alive)', async () => {
    // The async look answers only after the grace is spent, as `ps` did under load:
    // the old reap ended with no look and killed nothing.
    vi.useFakeTimers()
    try {
      const m = machine({ 10: P(1, 1_000), 11: P(10, 2_000) }, { stubborn: [11] })
      const table = m.deps.snapshotSync
      m.deps.snapshot = () => new Promise((r) => setTimeout(() => r(table()), 5_000))
      m.deps.now = () => Date.now()
      m.deps.sleep = (ms) => new Promise((r) => setTimeout(r, ms))
      const done = quitTeardown(m.deps)
      await vi.advanceTimersByTimeAsync(20_000)
      expect((await done).timedOut).toBe(false)
      expect(m.sent.filter((s) => s.sig === 'SIGKILL').map((s) => s.pid)).toEqual([11])
      expect(m.saved['gone']).toEqual([{ pid: 10, birth: 1_000 }])
    } finally {
      vi.useRealTimers()
    }
  })
  it('no look at the reap at all (async and blocking both fail): nothing is killed on a guess', async () => {
    vi.useFakeTimers()
    try {
      const m = machine({ 10: P(1, 1_000), 11: P(10, 2_000) }, { stubborn: [11], hangSnapshot: true })
      const sync = m.deps.snapshotSync
      let looks = 0
      // The record's and the signals' looks answer; every look after the signals fails.
      m.deps.snapshotSync = () => (++looks <= 2 ? sync() : null)
      m.deps.now = () => Date.now()
      m.deps.sleep = (ms) => new Promise((r) => setTimeout(r, ms))
      const done = quitTeardown(m.deps)
      await vi.advanceTimersByTimeAsync(20_000)
      await done
      expect(m.sent.filter((s) => s.sig === 'SIGKILL')).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('the quit teardown, round 6: identity from launch, no unchecked hang-up, every delivery, containment', () => {
  it('a root whose birth is not at its launch is not signalled at all, nor anything under it; its pty is only let go', async () => {
    const m = machine({ 10: P(1, 50_000), 11: P(10, 51_000) })
    m.deps.launched = new Map([['pane-a', 1_000]])
    await quitTeardown(m.deps)
    expect(m.sent).toEqual([])
    expect(m.saved['hungUp']).toBe(true)
    expect((m.saved['warns'] as Array<{ msg: string }>).some((w) => w.msg === 'shutdown-root-not-ours')).toBe(true)
  })
  it('a root born at its launch is hung up by the checked signal, once', async () => {
    const m = machine({ 10: P(1, 1_000), 11: P(10, 2_000) })
    m.deps.launched = new Map([['pane-a', 1_400]])
    await quitTeardown(m.deps)
    expect(m.sent.map((s) => [s.pid, s.sig])).toEqual([[11, 'SIGTERM'], [10, 'SIGHUP']])
  })
  it('a root planSignals refused (its pid reborn between the looks) gets no signal of any kind', async () => {
    const m = machine({ 10: P(1, 1_000) }, { reuse: { pid: 10, at: 'before', row: P(1, 9_000, 'somebody else') } })
    await quitTeardown(m.deps)
    expect(m.sent).toEqual([])
    // Released, not killed: releaseAll sends nothing (main/pty).
    expect(m.saved['hungUp']).toBe(true)
  })
  it('the reap\'s SIGKILLs are recorded with the other deliveries', async () => {
    const m = machine({ 10: P(1, 1_000), 11: P(10, 2_000) }, { stubborn: [11] })
    await quitTeardown(m.deps)
    const kill = m.sent.find((s) => s.sig === 'SIGKILL')!
    const list = m.saved['delivered'] as Array<{ pid: number; birth: number; at: number }>
    expect(list.filter((d) => d.pid === 11)).toHaveLength(2)
    expect(list.at(-1)).toEqual({ pid: 11, birth: 2_000, at: kill.at + 1 })
  })
  it('a child forked and reparented between looks, still in the pane\'s group: the tree is not gone', async () => {
    const m = machine({ 10: P(1, 1_000), 11: P(10, 2_000) })
    // After the signals, a grandchild nobody sampled is left, reparented to launchd, in the pane's group.
    const sync = m.deps.snapshotSync
    let looks = 0
    m.deps.snapshotSync = () => {
      const t = sync()!
      if (++looks >= 3) t.set(99, P(1, 5_000, 'orphan', 10, 'ttys010'))
      return t
    }
    m.deps.snapshot = async () => { const t = sync()!; t.set(99, P(1, 5_000, 'orphan', 10, 'ttys010')); return t }
    const r = await quitTeardown(m.deps)
    expect(m.saved['gone']).toEqual([])
    expect(r.verdicts[0]).toMatchObject({ verdict: 'alive', held: [99] })
  })
  it('a look with no process groups gives no containment evidence: unverified, never gone', async () => {
    const bare = (ppid: number, birth: number): ProcIdentity => ({ ppid, birth, command: 'x' })
    const m = machine({ 10: bare(1, 1_000), 11: bare(10, 2_000) })
    const r = await quitTeardown(m.deps)
    expect(m.saved['gone']).toEqual([])
    expect(r.verdicts[0]!.verdict).toBe('unverified')
  })
})
