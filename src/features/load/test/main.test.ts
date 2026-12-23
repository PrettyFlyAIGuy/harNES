import { describe, it, expect, vi } from 'vitest'
import type { PaneProc } from '../core'
import { LOAD_CH } from '../ipc'
import type { LoadView, ProcList } from '../mac'
import { startLoad, type LoadDeps } from '../main'
import type { MainHost } from '../../../main/host'

// The real PTY module loads node-pty; the panes here are stated.
vi.mock('../../../main/pty', () => ({ ptyPid: () => null }))

const ME = 501
const SELF = 100
/**
 * A board: harNES (100) with its renderer (101); pane a's agent (200) running
 * cargo (201) running a bench (202, 203); shell pane b (300) running npm (301);
 * someone else's job (400) under pane a's agent; Chrome (500).
 */
const TABLE = [
  '  100     1 501   5.0 Fri Dec 11 10:52:06 2026     /Applications/harNES.app/Contents/MacOS/harNES',
  '  101   100 501   3.0 Fri Dec 11 10:52:06 2026     /Applications/harNES.app/Contents/Frameworks/harNES Helper (Renderer)',
  '  200   100 501  40.0 Fri Dec 11 10:52:06 2026     /Users/me/.local/bin/claude',
  '  201   200 501 120.0 Fri Dec 11 10:52:06 2026     /Users/me/.cargo/bin/cargo',
  '  202   201 501 600.0 Fri Dec 11 10:52:06 2026     /Users/me/proj/target/release/bench',
  '  203   202 501  10.0 Fri Dec 11 10:52:06 2026     /Users/me/proj/target/release/bench-worker',
  '  300   100 501   0.5 Fri Dec 11 10:52:06 2026     /bin/zsh',
  '  301   300 501  90.0 Fri Dec 11 10:52:06 2026     /usr/local/bin/node',
  '  400   200   0 300.0 Fri Dec 11 10:52:06 2026     /usr/sbin/rootthing',
  '  500     1 501  80.0 Fri Dec 11 10:52:06 2026     /Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
]
const BORN = Date.UTC(2026, 11, 11, 10, 52, 6)
/** Each process's share of one core, as TABLE has it, turned into processor time. */
const rowsAt = (mono: number): ProcList['rows'] =>
  new Map(TABLE.map((l) => {
    const [, pid, ppid, uid, cpu, comm] = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+([\d.]+)\s.*? 2026\s+(.*)$/.exec(l)!
    return [Number(pid), { ppid: Number(ppid), uid: Number(uid), birth: BORN, command: comm!, cpuMs: (mono * Number(cpu)) / 100 }]
  }))

function harness() {
  let t = 1_000_000
  let share = 0.2
  let busy = 0
  let total = 0
  let table = TABLE
  let pressure = 1
  const list = vi.fn(async (): Promise<ProcList | null> => ({ wall: t, mono: t, rows: rowsAt(t) }))
  const take = vi.fn(async () => ({ files: { open: 8_000, max: 100_000 }, mem: { used: 20e9, total: 36e9, pressure } }))
  const top = vi.fn(async () => ['202 512M', '500 2G'])
  const comms = vi.fn(async (pids: number[]) => TABLE.filter((l) => pids.includes(Number(l.trim().split(/\s+/)[0]))).map((l) => `${l.trim().split(/\s+/)[0]} ${l.split(' 2026')[1]!.trim()}`))
  const backup = vi.fn(async () => 'Running = 1;')
  const kill = vi.fn()
  const openActivityMonitor = vi.fn()
  const panes: PaneProc[] = [
    { id: 'a', pid: 200, kind: 'agent' },
    { id: 'b', pid: 300, kind: 'shell', running: null },
  ]
  const deps: LoadDeps = {
    cpu: () => ({ busy, total }),
    cores: () => 20, now: () => t, steady: () => t, mono: () => t,
    kernel: { take }, list, latest: () => null, top, backup,
    table: async () => table,
    comms,
    args: async (pids) => pids.map((p) => `${p} /full/path/to/prog --flag value`),
    panes: () => panes,
    uid: () => ME,
    self: () => SELF,
    kill,
    openActivityMonitor,
    openBackupSettings: vi.fn(),
  }
  const push = vi.fn()
  const handlers = new Map<string, (e: unknown, ...a: unknown[]) => unknown>()
  const f = startLoad({ push } as unknown as MainHost, deps)
  f.ipc!({ handle: (ch, fn) => handlers.set(ch, fn), on: () => {} })
  // Every fake answers at once, so one turn of the event loop settles a second.
  const flush = () => new Promise<void>((r) => setImmediate(r))
  const second = async () => {
    t += 1_000
    total += 20_000
    busy += 20_000 * share
    f.tick!()
    await flush()
  }
  return {
    f, push, list, take, top, comms, backup, kill, openActivityMonitor, flush, panes,
    call: (ch: string, ...a: unknown[]) => handlers.get(ch)!(null, ...a),
    set: (s: number) => { share = s },
    setPressure: (p: number) => { pressure = p },
    setTable: (x: string[]) => { table = x },
    /** Seconds going by, a tick each; `open` keeps the panel open meanwhile. */
    run: async (n: number, open: string | null | false = false) => {
      for (let i = 0; i < n; i++) {
        if (open !== false && i % 2 === 0) await handlers.get(LOAD_CH.loadWatch)!(null, true, open, 'cpu')
        await second()
      }
    },
    view: () => f.snapshot!() as LoadView,
  }
}

describe('the MAC tile', () => {
  it('starts one process a minute and no more, whatever the state', async () => {
    const h = harness()
    h.set(1)
    await h.run(360)
    expect(h.view().state.word).toBe('over')
    expect(h.take.mock.calls.length).toBeLessThanOrEqual(6)
    for (const f of [h.list, h.top, h.comms, h.backup]) expect(f).not.toHaveBeenCalled()
  })

  it('goes OK, BUSY, OVERLOADED and back, telling the window only when the word moves', async () => {
    const h = harness()
    await h.run(60)
    expect(h.view().state.word).toBe('ok')
    const quiet = h.push.mock.calls.length
    await h.run(60)
    expect(h.push.mock.calls.length).toBe(quiet)
    h.set(1)
    await h.run(110)
    expect(h.view().state.word).toBe('busy')
    await h.run(210)
    expect(h.view().state.word).toBe('over')
    expect(h.view().overSince).not.toBeNull()
    expect(h.push.mock.calls.length).toBe(quiet + 2)
    h.set(0.1)
    await h.run(180)
    expect(h.view()).toMatchObject({ state: { word: 'ok' }, overSince: null })
  })

  it('says LOW MEMORY when macOS does, twice in a row', async () => {
    const h = harness()
    await h.run(5)
    h.setPressure(2)
    await h.run(60)
    expect(h.view().state.word).toBe('ok')
    await h.run(60)
    expect(h.view().state).toEqual({ word: 'memory', tone: 'warn' })
  })

  it('states its own reading on the demo board', () => {
    const h = harness()
    const was = process.env['HARNES_DEMO_MAC']
    process.env['HARNES_DEMO_MAC'] = 'over'
    h.f.demo!(0)
    if (was === undefined) delete process.env['HARNES_DEMO_MAC']
    else process.env['HARNES_DEMO_MAC'] = was
    h.f.tick!()
    expect(h.view().state.word).toBe('over')
    expect(h.take).not.toHaveBeenCalled()
  })
})

describe('the panel', () => {
  it('samples processes only while it is open, and stops when it goes quiet', async () => {
    const h = harness()
    await h.run(20)
    expect(h.list).not.toHaveBeenCalled()
    await h.run(12, null)
    const v = h.view().panel!
    expect(v.rows[0]).toMatchObject({ key: 'pane:a' })
    expect(h.list.mock.calls.length).toBeLessThanOrEqual(7)
    expect(h.top).toHaveBeenCalledTimes(1)
    await h.run(8)
    const n = h.list.mock.calls.length
    await h.run(30)
    expect(h.list.mock.calls.length).toBe(n)
    expect(h.view().panel).toBeNull()
  })

  it('adds up to the gauge, and counts memory once top has answered', async () => {
    const h = harness()
    h.set(0.8)
    await h.run(30, null)
    const p = h.view().panel!
    expect(p.rows.reduce((n, r) => n + r.cpu, 0)).toBe(Math.round(p.share * 100))
    // Pane a has 40 + 120 + 600 + 10 + 300 percent of a core, so 53.5% of the twenty; the shares are cut to add up to 80.
    expect(p.rows[0]!.cpu).toBeGreaterThanOrEqual(53)
    expect(p.rows[0]!.cpu).toBeLessThanOrEqual(54)
    expect(p.rows[0]!.mem).toBe(512 * 1024 ** 2)
  })

  it('reads real names for the opened row alone, once each, and only then offers STOP', async () => {
    const h = harness()
    await h.run(12, null)
    expect(h.comms).not.toHaveBeenCalled()
    await h.run(12, 'pane:a')
    expect(h.comms).toHaveBeenCalledTimes(1)
    const top = h.view().panel!.rows.find((r) => r.key === 'pane:a')!.top
    expect(top.find((p) => p.pid === 202)).toMatchObject({ name: 'bench', command: 'prog --flag value', stoppable: true })
    expect(top.find((p) => p.pid === 400)).toMatchObject({ stoppable: false })
    expect(top.find((p) => p.pid === 200)).toMatchObject({ role: 'agent', stoppable: false })
  })

  it('keeps what it has when the process list does not answer', async () => {
    const h = harness()
    await h.run(12, null)
    h.list.mockResolvedValue(null)
    await h.run(6, null)
    expect(h.view().panel!.rows.length).toBeGreaterThan(1)
  })
})

describe('STOP', () => {
  it('sends SIGTERM to the process and what it started, leaves first, and nothing else', async () => {
    const h = harness()
    const res = await h.call(LOAD_CH.loadStop, 201, 'cargo', BORN)
    expect(res).toEqual({ ok: true })
    expect(h.kill.mock.calls).toEqual([[203, 'SIGTERM'], [202, 'SIGTERM'], [201, 'SIGTERM']])
  })

  it('never stops a pane agent, a shell, harNES, something not from a pane, or not yours', async () => {
    const h = harness()
    expect(await h.call(LOAD_CH.loadStop, 200, 'claude', BORN)).toMatchObject({ ok: false })
    expect(await h.call(LOAD_CH.loadStop, 300, 'zsh', BORN)).toMatchObject({ ok: false })
    expect(await h.call(LOAD_CH.loadStop, 100, 'harNES', BORN)).toMatchObject({ ok: false })
    expect(await h.call(LOAD_CH.loadStop, 101, 'harNES Helper (Renderer)', BORN)).toMatchObject({ ok: false })
    expect(await h.call(LOAD_CH.loadStop, 500, 'Google Chrome', BORN)).toMatchObject({ ok: false })
    expect(await h.call(LOAD_CH.loadStop, 400, 'rootthing', BORN)).toMatchObject({ ok: false, why: 'Not yours to stop.' })
    expect(h.kill).not.toHaveBeenCalled()
  })

  it('checks again before it stops: a pid now running something else is left alone', async () => {
    const h = harness()
    expect(await h.call(LOAD_CH.loadStop, 202, 'something-else', BORN)).toMatchObject({ ok: false, why: 'It has already stopped.' })
    expect(await h.call(LOAD_CH.loadStop, 999, 'bench', BORN)).toMatchObject({ ok: false })
    expect(await h.call(LOAD_CH.loadStop, '202', 'bench', BORN)).toMatchObject({ ok: false })
    expect(h.kill).not.toHaveBeenCalled()
  })

  it('the same pid and name started at another time is another process: left alone', async () => {
    const h = harness()
    expect(await h.call(LOAD_CH.loadStop, 202, 'bench', BORN + 60_000)).toMatchObject({ ok: false, why: 'It has already stopped.' })
    expect(await h.call(LOAD_CH.loadStop, 202, 'bench')).toMatchObject({ ok: false })
    expect(h.kill).not.toHaveBeenCalled()
    expect(await h.call(LOAD_CH.loadStop, 202, 'bench', BORN)).toEqual({ ok: true })
  })

  it('a pane running an agent in its shell: the agent is not stoppable, what it starts is', async () => {
    const h = harness()
    h.panes[1] = { id: 'b', pid: 300, kind: 'shell', running: 'claude' }
    expect(await h.call(LOAD_CH.loadStop, 301, 'node', BORN)).toMatchObject({ ok: false })
    h.setTable([...TABLE, '  302   301 501  50.0 Fri Dec 11 10:52:06 2026 /usr/bin/python3'])
    expect(await h.call(LOAD_CH.loadStop, 302, 'python3', BORN)).toEqual({ ok: true })
    expect(h.kill.mock.calls).toEqual([[302, 'SIGTERM']])
  })

  it('opens Activity Monitor', async () => {
    const h = harness()
    await h.call(LOAD_CH.loadActivityMonitor)
    expect(h.openActivityMonitor).toHaveBeenCalledTimes(1)
  })
})
