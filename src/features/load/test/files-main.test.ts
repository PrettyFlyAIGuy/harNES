import { describe, it, expect, vi } from 'vitest'
import { startFiles, type FilesDeps } from '../files-main'
import { FILES_CH } from '../ipc'
import type { FilesView } from '../files'
import type { PaneProc } from '../core'
import type { MainHost } from '../../../main/host'

vi.mock('../../../main/pty', () => ({ ptyPid: () => null }))

const T1 = 'Thu Dec 10 11:00:00 2026'
const T2 = 'Thu Dec 10 11:09:00 2026'
const line = (pid: number, ppid: number, comm: string, start = T1, uid = 501) => `${pid} ${ppid} ${uid} ${start} ${comm}`

/** harNES 100 with its renderer 101; pane a's agent 200 ran zsh 210 running a headless browser 212 and its helper 213. */
const TABLE = [
  line(1, 0, '/sbin/launchd', T1, 0),
  line(100, 1, '/Applications/harNES.app/Contents/MacOS/harNES'),
  line(101, 100, '/Applications/harNES.app/Contents/Frameworks/harNES Helper (Renderer)'),
  line(200, 100, '/Users/me/.local/bin/claude'),
  line(210, 200, '/bin/zsh'),
  line(212, 210, '/x/chrome-headless-shell'),
  line(213, 212, '/x/chrome-headless-shell'),
]

function harness() {
  let now = 10_000_000
  let ahead = 0
  let table = TABLE
  let open = 8_000
  const panes: PaneProc[] = [{ id: 'a', pid: 200, kind: 'agent' }]
  const kill = vi.fn()
  const wait = vi.fn(async () => {})
  const writeLog = vi.fn()
  const lsof = vi.fn(async (pids: number[]) => pids.flatMap((p) => [`p${p}`, ...Array.from({ length: p === 212 ? 50 : 3 }, (_, i) => `f${i}`)]))
  const deps: FilesDeps = {
    now: () => now,
    steady: () => now + ahead,
    count: async () => ({ open, max: 100_000 }),
    table: async () => table,
    args: async (pids) => pids.map((p) => `${p} /bin/zsh -c eval 'npx playwright test'`),
    lsof,
    panes: () => panes,
    labelOf: (id) => (panes.some((p) => p.id === id) ? 'P8 SPOT' : null),
    uid: () => 501,
    self: () => 100,
    kill,
    wait,
    writeLog,
    clock: () => 0,
  }
  const push = vi.fn()
  const banner = vi.fn()
  const handlers = new Map<string, (e: unknown, ...a: unknown[]) => unknown>()
  const f = startFiles({ push, banner } as unknown as MainHost, deps)
  f.ipc!({ handle: (ch, fn) => handlers.set(ch, fn), on: () => {} })
  const flush = () => new Promise((r) => setTimeout(r, 0))
  return {
    f, push, banner, kill, wait, writeLog, lsof, panes, flush,
    call: (ch: string, ...a: unknown[]) => handlers.get(ch)!(null, ...a),
    setOpen: (n: number) => { open = n },
    setTable: (t: string[]) => { table = t },
    later: (ms: number) => { now += ms },
    /** The Mac's clock is set back; the steady one carries on. */
    setBack: (ms: number) => { now -= ms; ahead += ms },
    view: () => f.snapshot!() as FilesView,
    tick: async () => { f.tick!(); await h0flush() },
  }
}
const h0flush = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)) }

describe('the files tile', () => {
  it('reads the count and the panes, and logs a line', async () => {
    const h = harness()
    await h.tick()
    h.later(1_000)
    await h.tick()
    const v = h.view()
    expect(v).toMatchObject({ open: 8000, max: 100000, level: 'normal' })
    expect(v.panes['a']).toMatchObject({ procs: 4, fds: 3 + 3 + 50 + 3 })
    expect(v.self).toEqual({ procs: 2, fds: 6 })
    expect(v.rest).toBe(8000 - 59 - 6)
    expect(h.writeLog).toHaveBeenCalledTimes(1)
    expect(JSON.parse(h.writeLog.mock.calls[0]![0])).toMatchObject({ open: 8000, top: [['P8', 59, 4]] })
  })

  it('banners once at 75%, once at 90%, and again only after falling under 50%', async () => {
    const h = harness()
    const at = async (open: number) => {
      h.setOpen(open)
      h.later(60_000)
      await h.tick()
    }
    await at(8_000)
    await at(76_000)
    await at(80_000)
    expect(h.banner).toHaveBeenCalledTimes(1)
    expect(h.view().level).toBe('over')
    await at(91_000)
    await at(92_000)
    expect(h.banner).toHaveBeenCalledTimes(2)
    await at(60_000)
    await at(78_000)
    expect(h.banner).toHaveBeenCalledTimes(2)
    await at(40_000)
    await at(78_000)
    expect(h.banner).toHaveBeenCalledTimes(3)
    expect(h.banner.mock.calls[0]![0].body).toContain('P8 SPOT')
  })

  it('counts the panes faster from 50%', async () => {
    const h = harness()
    await h.tick()
    const scans = () => h.lsof.mock.calls.length
    expect(scans()).toBe(1)
    h.later(20_000)
    await h.tick()
    expect(scans()).toBe(1)
    h.setOpen(60_000)
    h.later(41_000)
    await h.tick()
    const before = scans()
    h.later(16_000)
    await h.tick()
    expect(scans()).toBe(before + 1)
  })
})

describe('what the count costs', () => {
  it('reads it once a minute while all is well, and every 15 seconds from 50%', async () => {
    const h = harness()
    await h.tick()
    h.setOpen(9_000)
    h.later(30_000)
    await h.tick()
    expect(h.view().open).toBe(8_000)
    h.setOpen(60_000)
    h.later(30_000)
    await h.tick()
    expect(h.view()).toMatchObject({ open: 60_000, level: 'warn' })
    h.setOpen(76_000)
    h.later(15_000)
    await h.tick()
    expect(h.view()).toMatchObject({ open: 76_000, level: 'over' })
    expect(h.banner).toHaveBeenCalledTimes(1)
  })
})

describe('a clock set back', () => {
  it('the count goes on, and its warning still comes', async () => {
    const h = harness()
    await h.tick()
    // The first line is written once there is a count to write.
    h.later(1_000)
    await h.tick()
    expect(h.writeLog).toHaveBeenCalledTimes(1)
    h.setBack(2 * 3_600_000)
    h.setOpen(80_000)
    h.later(61_000)
    await h.tick()
    expect(h.view().level).toBe('over')
    expect(h.banner).toHaveBeenCalledTimes(1)
    expect(h.writeLog).toHaveBeenCalledTimes(2)
  })
})

describe('leftovers and END ALL', () => {
  async function orphaned() {
    const h = harness()
    await h.tick()
    // The pane closes; the browser is reparented to launchd.
    h.panes.length = 0
    h.setTable([TABLE[0]!, TABLE[1]!, TABLE[2]!, line(212, 1, '/x/chrome-headless-shell'), TABLE[6]!])
    h.later(60_000)
    await h.tick()
    return h
  }

  it('lists them for the closed pane', async () => {
    const h = await orphaned()
    expect(h.view().leftovers).toMatchObject([{ paneId: 'a', paneLabel: 'P8 SPOT', paneOpen: false, count: 2, reasons: ['pane-closed'] }])
  })

  it('ends only verified PIDs: SIGTERM, then SIGKILL to what still runs', async () => {
    const h = await orphaned()
    const r = await h.call(FILES_CH.filesEnd, 'a')
    expect(r).toEqual({ ok: true, ended: 2 })
    expect(h.kill.mock.calls.filter((c) => c[1] === 'SIGTERM').map((c) => c[0]).sort()).toEqual([212, 213])
    expect(h.wait).toHaveBeenCalled()
    // Both still there after the grace, same start times: SIGKILL.
    expect(h.kill.mock.calls.filter((c) => c[1] === 'SIGKILL').map((c) => c[0]).sort()).toEqual([212, 213])
  })

  it('never signals a PID that now belongs to another process', async () => {
    const h = await orphaned()
    // 212 exited and its PID was reused by something started later.
    h.setTable([TABLE[0]!, TABLE[1]!, TABLE[2]!, line(212, 1, '/x/chrome-headless-shell', T2), TABLE[6]!])
    await h.call(FILES_CH.filesEnd, 'a')
    expect(h.kill.mock.calls.map((c) => c[0])).not.toContain(212)
    expect(h.kill.mock.calls.map((c) => c[0])).toContain(213)
  })

  it('KEEP dismisses them, and they stay dismissed', async () => {
    const h = await orphaned()
    await h.call(FILES_CH.filesKeep, 'a')
    expect(h.view().leftovers).toEqual([])
    h.later(60_000)
    await h.tick()
    expect(h.view().leftovers).toEqual([])
    expect((h.f.persist!() as { kept: string[] }).kept).toHaveLength(2)
  })

  it('never ends anything on its own', async () => {
    const h = await orphaned()
    for (let i = 0; i < 10; i++) {
      h.later(60_000)
      await h.tick()
    }
    expect(h.kill).not.toHaveBeenCalled()
  })
})
