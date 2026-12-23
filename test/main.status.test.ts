import { BlockedGate, DEFAULT_STATUS_CONFIG, OutputRhythm } from '@core/status'
import { log } from '../src/main/log'
import { awakeReadings, evaluateStatuses, type StatusDeps } from '../src/main/status'
import type { Pane } from '../src/main/panes'
import { makePane } from './helpers/pane'

const QUESTION = 'Do you want to proceed?\n ❯ 1. Yes'
const { quietMs, streakMs } = DEFAULT_STATUS_CONFIG

function deps(panes: Pane[], over: Partial<StatusDeps> = {}) {
  const alerts: string[] = []
  return { alerts, deps: { panes, isVisible: () => false, focused: () => false, alert: (p: Pane) => alerts.push(p.id), ...over } }
}

/** A pane whose screen is asking something, with the dwell already served. */
function asking(id = 'a'): Pane {
  return makePane({ id, buffer: QUESTION, gate: new BlockedGate(0), stateSince: 100, seenAt: 0 })
}

/** A shell or agent that has printed for long enough to count as working. */
function busyRhythm(at: number): OutputRhythm {
  const r = new OutputRhythm()
  r.onOutput(at - streakMs)
  r.onOutput(at)
  return r
}

describe('a pane comes to need you', () => {
  it('moves it, reports the board changed, and alerts once', () => {
    const p = asking()
    const { deps: d, alerts } = deps([p])
    expect(evaluateStatuses(d, 10_000)).toBe(true)
    expect(p.triaged).toMatchObject({ status: 'needs-you', needsReason: 'asked' })
    expect(alerts).toEqual(['a'])
    expect(evaluateStatuses(d, 10_150)).toBe(false)
    expect(alerts).toEqual(['a'])
  })

  it('does not alert when you are looking at it in a focused window', () => {
    const { deps: d, alerts } = deps([asking()], { isVisible: () => true, focused: () => true })
    evaluateStatuses(d, 10_000)
    expect(alerts).toEqual([])
  })

  it('does alert when it is on stage but the window is in the background', () => {
    const { deps: d, alerts } = deps([asking()], { isVisible: () => true, focused: () => false })
    evaluateStatuses(d, 10_000)
    expect(alerts).toEqual(['a'])
  })

  it('does alert when the window has focus but the pane is off stage', () => {
    const { deps: d, alerts } = deps([asking()], { isVisible: () => false, focused: () => true })
    evaluateStatuses(d, 10_000)
    expect(alerts).toEqual(['a'])
  })

  it('a change of reason on a pane already waiting alerts again', () => {
    const p = asking()
    const { deps: d, alerts } = deps([p])
    evaluateStatuses(d, 10_000)
    p.triaged = { status: 'needs-you', needsReason: 'failed' }
    evaluateStatuses(d, 10_150)
    expect(alerts).toEqual(['a', 'a'])
  })
})

describe('what a tick must leave alone', () => {
  it('a demo pane is stated, not observed', () => {
    const p = { ...asking(), demo: {} as never }
    const { deps: d, alerts } = deps([p])
    expect(evaluateStatuses(d, 10_000)).toBe(false)
    expect(p.triaged.status).toBe('idle')
    expect(alerts).toEqual([])
  })

  it('a quiet idle pane changes nothing', () => {
    const { deps: d } = deps([makePane({ id: 'a' })])
    expect(evaluateStatuses(d, 10_000)).toBe(false)
  })

  it('a pane moving does not stop the panes after it', () => {
    const [a, b] = [asking('a'), asking('b')]
    const { deps: d, alerts } = deps([a, b])
    evaluateStatuses(d, 10_000)
    expect(alerts).toEqual(['a', 'b'])
  })
})

describe('a terminal has no triage', () => {
  it('even an error or a question on screen is not an alert', () => {
    const p = makePane({ id: 's', kind: 'shell', buffer: QUESTION, gate: new BlockedGate(0) })
    const { deps: d, alerts } = deps([p])
    expect(evaluateStatuses(d, 10_000)).toBe(false)
    expect(p.triaged.status).toBe('idle')
    expect(alerts).toEqual([])
  })

  it('reports a change when its output rhythm flips, in both directions', () => {
    const now = 10_000
    const p = makePane({ id: 's', kind: 'shell', rhythm: busyRhythm(now) })
    const { deps: d } = deps([p])
    expect(evaluateStatuses(d, now)).toBe(true)
    expect(p.wasWorking).toBe(true)
    expect(evaluateStatuses(d, now + 1)).toBe(false)
    expect(evaluateStatuses(d, now + quietMs * 10)).toBe(true)
    expect(p.wasWorking).toBe(false)
  })

  it('with an agent running in it, it is triaged like any other pane', () => {
    const p = { ...asking(), kind: 'shell' as const, running: 'claude' }
    const { deps: d, alerts } = deps([p])
    evaluateStatuses(d, 10_000)
    expect(alerts).toEqual(['a'])
  })
})

describe('being looked at', () => {
  it('stamps seen while on stage', () => {
    const p = makePane({ id: 'a', seenAt: 1 })
    evaluateStatuses(deps([p], { isVisible: () => true }).deps, 10_000)
    expect(p.seenAt).toBe(10_000)
  })
  // The pane left on the stage, nobody at the Mac.
  it('with nobody there, a reply that ends on stage needs you, until somebody looks', () => {
    const p = makePane({ id: 'a', seenAt: 50, triaged: { status: 'working', needsReason: null } })
    let looking = false
    const seen: boolean[] = []
    const d = deps([p], { isVisible: () => true, focused: () => looking, seenUpTo: () => (looking ? 8 * 3600_000 + 100 : null), transition: (t) => seen.push(t.seen) }).deps
    evaluateStatuses(d, 10_000)
    evaluateStatuses(d, 20_000)
    expect(p.triaged).toEqual({ status: 'needs-you', needsReason: 'done' })
    expect(p.seenAt).toBe(50)
    expect(seen).toEqual([false])
    evaluateStatuses(d, 8 * 3600_000)
    expect(p.triaged.needsReason).toBe('done')
    looking = true
    evaluateStatuses(d, 8 * 3600_000 + 150)
    expect(p.triaged.status).toBe('idle')
  })
  it('a reply that ends just after somebody walked off needs them too', () => {
    const p = makePane({ id: 'a', seenAt: 50, triaged: { status: 'working', needsReason: null } })
    // Last touched at 5 s; the turn ends at 20 s, well inside the minute they still count as here.
    const d = deps([p], { isVisible: () => true, focused: () => true, seenUpTo: () => 5_000 }).deps
    evaluateStatuses(d, 10_000)
    evaluateStatuses(d, 20_000)
    expect(p.triaged).toEqual({ status: 'needs-you', needsReason: 'done' })
  })
  it('and a question asked on the stage of an empty room still alerts', () => {
    const { deps: d, alerts } = deps([asking()], { isVisible: () => true, focused: () => false, seenUpTo: () => null })
    evaluateStatuses(d, 10_000)
    expect(alerts).toEqual(['a'])
  })
  it('does not while off stage', () => {
    const p = makePane({ id: 'a', seenAt: 1 })
    evaluateStatuses(deps([p]).deps, 10_000)
    expect(p.seenAt).toBe(1)
  })
  it('a turn that ends on stage is not read as finished behind your back', () => {
    const now = 10_000
    const p = makePane({ id: 'a', seenAt: 0, stateSince: 50, triaged: { status: 'working', needsReason: null } })
    evaluateStatuses(deps([p], { isVisible: () => true }).deps, now)
    expect(p.triaged.needsReason).not.toBe('done')
  })
  it('the same turn off stage is', () => {
    const p = makePane({ id: 'a', seenAt: 0, stateSince: 50, triaged: { status: 'working', needsReason: null } })
    evaluateStatuses(deps([p]).deps, 10_000)
    expect(p.triaged).toEqual({ status: 'needs-you', needsReason: 'done' })
  })
  it('a finished turn alone never notifies: it waits in the rail', () => {
    const p = makePane({ id: 'a', seenAt: 0, stateSince: 50, triaged: { status: 'working', needsReason: null } })
    const { deps: d, alerts } = deps([p])
    evaluateStatuses(d, 10_000)
    expect(alerts).toEqual([])
  })
})

describe('when the status changed (Pane.statusSince, the party list\'s WAITING)', () => {
  it('is stamped on the tick the status changes, and kept while it holds', () => {
    const p = asking()
    p.statusSince = 1
    const { deps: d } = deps([p])
    evaluateStatuses(d, 10_000)
    expect(p.statusSince).toBe(10_000)
    evaluateStatuses(d, 10_150)
    expect(p.statusSince).toBe(10_000)
  })
  it('a finished turn off stage dates its DONE from the tick it turned DONE', () => {
    const p = makePane({ id: 'a', seenAt: 0, stateSince: 50, triaged: { status: 'working', needsReason: null } })
    evaluateStatuses(deps([p]).deps, 10_000)
    expect(p.triaged.needsReason).toBe('done')
    expect(p.statusSince).toBe(10_000)
  })
  it('a quiet idle pane keeps the time it was born', () => {
    const p = makePane({ id: 'a' })
    const born = p.statusSince
    evaluateStatuses(deps([p]).deps, born + 10_000)
    expect(p.statusSince).toBe(born)
  })
})

describe('bookkeeping', () => {
  it('moves the state clock forward with the screen', () => {
    const p = makePane({ id: 'a', triaged: { status: 'working', needsReason: null } })
    evaluateStatuses(deps([p]).deps, 10_000)
    expect(p.stateSince).toBe(10_000)
  })
  it('remembers whether the dwell gate is holding', () => {
    const p = makePane({ id: 'a', buffer: QUESTION, gate: new BlockedGate(5_000) })
    evaluateStatuses(deps([p]).deps, 10_000)
    expect(p.wasBlocked).toBe(true)
    p.buffer = ''
    evaluateStatuses(deps([p]).deps, 10_150)
    expect(p.wasBlocked).toBe(false)
  })
})

describe('bytes are not work', () => {
  it('a pane repainting one unchanged screen stops reading as working', () => {
    const rhythm = new OutputRhythm()
    const p = makePane({ id: 'a', rhythm, buffer: 'the same screen' })
    const d = deps([p]).deps
    let at = 10_000
    rhythm.onOutput(at - streakMs)
    for (; at < 10_000 + quietMs * 40; at += 150) {
      rhythm.onOutput(at)
      evaluateStatuses(d, at)
    }
    expect(p.triaged.status).not.toBe('working')
  })
  it('the same bytes with the screen moving are work', () => {
    const rhythm = new OutputRhythm()
    const p = makePane({ id: 'a', rhythm })
    const d = deps([p]).deps
    let at = 10_000
    rhythm.onOutput(at - streakMs)
    for (let i = 0; at < 10_000 + quietMs * 40; at += 150, i++) {
      rhythm.onOutput(at)
      p.buffer = `line ${i}`
      evaluateStatuses(d, at)
    }
    expect(p.triaged.status).toBe('working')
  })
  it('remembers what the byte rhythm said, so only a flip is logged', () => {
    const now = 10_000
    const p = makePane({ id: 'a', rhythm: busyRhythm(now) })
    evaluateStatuses(deps([p]).deps, now)
    expect(p.wasWorking).toBe(true)
  })
})

describe('what keeps the Mac awake', () => {
  const now = 10_000
  it('leaves out demo panes', () => {
    expect(awakeReadings([makePane({ id: 'a', demo: {} as never })], now)).toEqual([])
  })
  it('an agent is its triaged status', () => {
    const p = makePane({ id: 'a', triaged: { status: 'working', needsReason: null } })
    expect(awakeReadings([p], now)[0]!.status).toBe('working')
  })
  it('a plain terminal is its output rhythm', () => {
    const p = makePane({ id: 's', kind: 'shell', rhythm: busyRhythm(now) })
    expect(awakeReadings([p], now)[0]).toEqual({ status: 'working', lastOutput: now })
    expect(awakeReadings([makePane({ id: 't', kind: 'shell' })], now)[0]).toEqual({ status: 'idle', lastOutput: null })
  })
  it('a terminal running an agent is that agent', () => {
    const p = makePane({ id: 's', kind: 'shell', running: 'claude', rhythm: busyRhythm(now) })
    expect(awakeReadings([p], now)[0]!.status).toBe('idle')
  })
})

/**
 * A BLIP NEVER NOTIFIES. A pane sat on a question got one stray change of
 * screen; with bytes flowing that read as work, the dwell gate let go of the
 * question, and when it was earned again five seconds later the alert fired a
 * second time. Seen as repeated `notify` lines
 * (reason `asked`) around WORKING blips.
 */
describe('a blip on a pane that is asking', () => {
  it('neither retracts the question nor notifies again', () => {
    const rhythm = new OutputRhythm()
    const p = makePane({ id: 'a', rhythm, buffer: QUESTION, gate: new BlockedGate() })
    const { deps: d, alerts } = deps([p])
    const statuses: string[] = []
    for (let at = 0; at <= 30_000; at += 150) {
      rhythm.onOutput(at) // the bytes never stop, as on the measured board
      if (at === 15_000) p.buffer = QUESTION + '\n  3. No, and tell Claude what to do differently'
      evaluateStatuses(d, at)
      if (statuses.at(-1) !== p.triaged.status) statuses.push(p.triaged.status)
    }
    expect(statuses).toEqual(['idle', 'needs-you'])
    expect(alerts).toEqual(['a'])
  })

  it('logs why the change was set aside, once', () => {
    const rhythm = new OutputRhythm()
    const p = makePane({ id: 'b', rhythm, buffer: 'idle screen' })
    const d = deps([p]).deps
    // Settled first: a pane's first few seconds on screen are unsettled by
    // definition, which is its own (correctly ignored) spell.
    for (let at = 0; at < 6_000; at += 150) { rhythm.onOutput(at); evaluateStatuses(d, at) }
    const info = vi.spyOn(log, 'info').mockImplementation(() => {})
    for (let at = 6_000; at <= 12_000; at += 150) {
      rhythm.onOutput(at)
      if (at === 6_000) p.buffer = 'idle screen, nudged'
      evaluateStatuses(d, at)
    }
    const ignored = info.mock.calls.filter((c) => c[0] === 'pane-motion-ignored')
    expect(ignored).toEqual([['pane-motion-ignored', { pane: 'b', cause: 'brief', status: 'idle' }]])
    expect(info.mock.calls.filter((c) => c[0] === 'pane-status')).toEqual([])
    info.mockRestore()
  })

  it('says which rule let a real turn in', () => {
    const info = vi.spyOn(log, 'info').mockImplementation(() => {})
    const rhythm = new OutputRhythm()
    const p = makePane({ id: 'c', rhythm, buffer: 'idle' })
    const d = deps([p]).deps
    for (let at = 0; at <= 12_000; at += 150) {
      rhythm.onOutput(at)
      if (at === 6_000) p.settle.submitted(at)
      if (at > 6_000) p.buffer = `spinner ${at}`
      evaluateStatuses(d, at)
    }
    const into = info.mock.calls.find((c) => c[0] === 'pane-status' && (c[1] as { to: string }).to === 'working')
    expect(into?.[1]).toMatchObject({ pane: 'c', from: 'idle', to: 'working', cause: 'prompt' })
    info.mockRestore()
  })
})

describe('a keep-alive turn', () => {
  it('off stage, never WORKING, never DONE, never an alert, and the log says why', () => {
    const infos: Array<[string, unknown]> = []
    vi.spyOn(log, 'info').mockImplementation((msg: string, ctx?: unknown) => { infos.push([msg, ctx]) })
    const p = makePane({ id: 'a', buffer: 'idle\n❯ ', seenAt: 0 })
    const { deps: d, alerts } = deps([p])
    let t = 10_000
    evaluateStatuses(d, t)
    p.settle.caused('keepalive', t)
    // A few seconds of spinner and output, then quiet, then well past every hold.
    for (let i = 0; i < 60; i++) {
      t += 150
      p.rhythm.onOutput(t)
      p.buffer = `idle\n> harNES keep-alive\n${'✻✶✳✢'[i % 4]} Cogitating… (${Math.floor(i / 7)}s)\n❯ `
      evaluateStatuses(d, t)
      expect(p.triaged.status).toBe('idle')
    }
    p.buffer = 'idle\n> harNES keep-alive\n⏺ ok\n❯ '
    for (let i = 0; i < 100; i++) {
      t += 150
      evaluateStatuses(d, t)
    }
    expect(p.triaged).toEqual({ status: 'idle', needsReason: null })
    expect(p.stateSince).toBeNull()
    expect(alerts).toEqual([])
    expect(infos.some(([msg, ctx]) => msg === 'pane-motion-ignored' && (ctx as { cause: string }).cause === 'keepalive')).toBe(true)
    vi.restoreAllMocks()
  })
})

/**
 * THE PANE'S WORD COUNTS THE WORK ITS TURN STARTED (2026-11-23, core/cardStatus
 * paneStatus). Two real incidents, reconstructed at the shape of their records
 * (an older harNES); times are offsets, not the real clock.
 */
describe('a turn that ended while its work runs', () => {
  /** A board whose work counts are set by the test, with every DONE and alert recorded. */
  function board(p: Pane) {
    let w = { out: 0, commands: 0, byKind: {} as Record<string, number> }
    let visible = false
    const dones: number[] = []
    const alerts: string[] = []
    const d: StatusDeps = {
      panes: [p],
      isVisible: () => visible,
      focused: () => true,
      alert: (x) => alerts.push(x.id),
      transition: ({ pane }) => { if (pane.triaged.needsReason === 'done') dones.push(now) },
      work: () => ({ ...w, busy: w.out + w.commands }),
    }
    let now = 1_000
    return {
      dones, alerts,
      set: (next: Partial<typeof w>) => { w = { ...w, ...next } },
      look: (on: boolean) => { visible = on },
      /** Tick every 150ms up to `until`, collecting the words seen. */
      run: (until: number) => {
        const words: string[] = []
        for (; now <= until; now += 150) {
          evaluateStatuses(d, now)
          const word = p.triaged.status === 'needs-you' ? (p.triaged.needsReason ?? 'needs-you') : p.triaged.status
          if (words.at(-1) !== word) words.push(word)
        }
        return words
      },
    }
  }
  const quiet = () => vi.spyOn(log, 'info').mockImplementation(() => {})

  it('GLOWWORMS: teammates still working, a visit, a leave, the last one exits: WORKING throughout, then exactly one DONE', () => {
    const info = quiet()
    // The parent's end_turn (A3483): its screen goes quiet with two teammates (A2827/A2829) running.
    const p = makePane({ id: '49624348', seenAt: 0, triaged: { status: 'working', needsReason: null } })
    const b = board(p)
    b.set({ out: 2, byKind: { own: 2 } })
    expect(b.run(60_000)).toEqual(['working'])
    expect(p.agent.status).not.toBe('working')
    // The click at 21:19:35 - looking at it while they work - and leaving again.
    b.look(true)
    expect(b.run(65_000)).toEqual(['working'])
    b.look(false)
    expect(b.run(70_000)).toEqual(['working'])
    // One teammate exits, then the other.
    b.set({ out: 1, byKind: { own: 1 } })
    expect(b.run(90_000)).toEqual(['working'])
    b.set({ out: 0, byKind: {} })
    expect(b.run(120_000)).toEqual(['working', 'done'])
    expect(b.dones).toHaveLength(1)
    // The visit while they worked did not use the DONE up; it comes after the last exit, not before.
    expect(b.dones[0]!).toBeGreaterThan(90_000)
    // Looking at it reads it.
    b.look(true)
    expect(b.run(121_000)).toEqual(['idle'])
    expect(b.dones).toHaveLength(1)
    // The log says what was still running at every move.
    const moves = info.mock.calls.filter((c) => c[0] === 'pane-status').map((c) => c[1] as { to: string; agent: string; work: { busy: number } })
    // It never left WORKING until the end: one move to DONE, with the agent's own word and nothing left running.
    expect(moves[0]).toMatchObject({ to: 'needs-you', work: { busy: 0 } })
    expect(moves[0]!.agent).not.toBe('working')
    expect(info.mock.calls.some((c) => c[0] === 'pane-work' && (c[1] as { byKind: Record<string, number> }).byKind.own === 2)).toBe(true)
    info.mockRestore()
  })

  it('the same timeline on stage ends IDLE with no DONE', () => {
    quiet()
    const p = makePane({ id: 'a', seenAt: 0, triaged: { status: 'working', needsReason: null } })
    const b = board(p)
    b.look(true)
    b.set({ out: 2 })
    b.run(30_000)
    b.set({ out: 0 })
    expect(b.run(60_000)).toEqual(['working', 'idle'])
    expect(b.dones).toEqual([])
    vi.restoreAllMocks()
  })

  it('FERN-WEBSITE: a background shell running codex exec; WORKING through the click; one DONE when the job and shell finish', () => {
    quiet()
    // Q13300/13301: the Bash call went to the background. Q13305: end_turn three seconds later.
    const p = makePane({ id: '0eada953', seenAt: 0, triaged: { status: 'working', needsReason: null } })
    const b = board(p)
    b.set({ commands: 1, byKind: { shells: 1 } })
    expect(b.run(5_000)).toEqual(['working'])
    // The hired scan proves the job (its launch in this transcript) and claims the shell: one workload, the job.
    b.set({ out: 1, commands: 0, byKind: { hired: 1 } })
    expect(b.run(50_000)).toEqual(['working'])
    // L570: the click. Still WORKING (it read IDLE before).
    b.look(true)
    expect(b.run(52_000)).toEqual(['working'])
    b.look(false)
    // C58 task_complete: the job ends; the wrapper is a shell again for a moment, then its notice (Q13318).
    b.set({ out: 0, commands: 1, byKind: { shells: 1 } })
    expect(b.run(60_000)).toEqual(['working'])
    b.set({ commands: 0, byKind: {} })
    expect(b.run(80_000)).toEqual(['working', 'done'])
    expect(b.dones).toHaveLength(1)
    vi.restoreAllMocks()
  })

  it('a dev server (counted by its shell list as serving, so no work) does not hold WORKING; a plain long shell does', () => {
    quiet()
    const server = makePane({ id: 's', seenAt: 0, triaged: { status: 'working', needsReason: null } })
    const sb = board(server)
    sb.set({ commands: 0 }) // the shells list says it serves a port: mercWork leaves it out (see shells tests)
    expect(sb.run(10_000)).toEqual(['done'])
    const long = makePane({ id: 'l', seenAt: 0, triaged: { status: 'working', needsReason: null } })
    const lb = board(long)
    lb.set({ commands: 1 })
    expect(lb.run(60_000)).toEqual(['working'])
    vi.restoreAllMocks()
  })

  it('HELP and FAILED outrank running work, and the work count stays on the pane', () => {
    quiet()
    const p = asking()
    const b = board(p)
    b.set({ out: 3 })
    b.run(10_000)
    expect(p.triaged).toEqual({ status: 'needs-you', needsReason: 'asked' })
    expect(p.work.out).toBe(3)
    expect(b.alerts).toEqual(['a'])
    const f = makePane({ id: 'f', buffer: 'fatal: not a git repository', seenAt: 0 })
    const fb = board(f)
    fb.set({ commands: 1 })
    fb.run(10_000)
    expect(f.triaged).toEqual({ status: 'needs-you', needsReason: 'failed' })
    expect(f.work.commands).toBe(1)
    vi.restoreAllMocks()
  })
})

describe('a DONE is a completion only for a success seen live', () => {
  function run(successAt: number | null) {
    vi.spyOn(log, 'info').mockImplementation(() => {})
    // Its own turn was already over: only the work it started was running.
    const p = makePane({ id: 'w', seenAt: 0, triaged: { status: 'working', needsReason: null }, agent: { status: 'idle', needsReason: null } })
    let w = { out: 1, commands: 0, busy: 1, byKind: { own: 1 } as Record<string, number> }
    let won = 0
    const said: Array<{ status: string; reason: string | null; success: boolean }> = []
    const d: StatusDeps = {
      panes: [p], isVisible: () => false, focused: () => true, alert: () => {},
      transition: ({ pane, success }) => said.push({ status: pane.triaged.status, reason: pane.triaged.needsReason, success }),
      work: () => w,
      successes: () => { const k = won; won = 0; return k },
    }
    for (let now = 1_000; now <= 60_000; now += 150) {
      if (now === 30_100) {
        w = { out: 0, commands: 0, busy: 0, byKind: {} }
        if (successAt !== null) won = 1
      }
      evaluateStatuses(d, now)
    }
    vi.restoreAllMocks()
    return said.filter((x) => x.reason === 'done')
  }
  it('the work ended by being lost or stopped: DONE, but no completion', () => {
    expect(run(null)).toEqual([{ status: 'needs-you', reason: 'done', success: false }])
  })
  it('a row seen at work and then DONE: a completion', () => {
    expect(run(30_100)).toEqual([{ status: 'needs-you', reason: 'done', success: true }])
  })
})
