/**
 * Eject and stop-port send their delayed
 * SIGKILL only to a pid that still holds the process first targeted, by birth.
 */
import type { ProcessRow } from '@core/ports'
import { killLater, killPort, killTree, type ProcIdentity } from '../src/main/ports'

const SHELL = 100
const table = new Map<number, ProcessRow>([
  [SHELL, { ppid: 1, pgid: SHELL, command: 'zsh' }],
  [201, { ppid: SHELL, pgid: SHELL, command: 'node server' }],
  [202, { ppid: 201, pgid: SHELL, command: 'node worker' }],
])
const look = (births: Record<number, number | null>): Map<number, ProcIdentity> =>
  new Map(Object.entries(births).map(([pid, birth]) => [Number(pid), { ppid: 1, birth, command: 'x' }]))

let sent: Array<[number, string]> = []
beforeEach(() => {
  sent = []
  vi.spyOn(process, 'kill').mockImplementation(((pid: number, sig?: string | number) => {
    sent.push([pid, String(sig)])
    return true
  }) as typeof process.kill)
})
afterEach(() => vi.restoreAllMocks())

describe('killLater', () => {
  const wait = async () => {}
  it('kills a pid still born when it was targeted', async () => {
    const killed: number[] = []
    const out = await killLater([201], look({ 201: 5_000 }), { wait, look: async () => look({ 201: 5_400 }), kill: (p) => killed.push(p) })
    expect(out).toEqual([201])
    expect(killed).toEqual([201])
  })

  it('skips a reused pid, one whose birth was unknown either time, and one with no look now', async () => {
    const killed: number[] = []
    const kill = (p: number) => killed.push(p)
    expect(await killLater([201], look({ 201: 5_000 }), { wait, look: async () => look({ 201: 9_000 }), kill })).toEqual([])
    expect(await killLater([201], look({ 201: null }), { wait, look: async () => look({ 201: 5_000 }), kill })).toEqual([])
    expect(await killLater([201], null, { wait, look: async () => look({ 201: 5_000 }), kill })).toEqual([])
    expect(await killLater([201], look({ 201: 5_000 }), { wait, look: async () => look({ 201: null }), kill })).toEqual([])
    expect(await killLater([201], look({ 201: 5_000 }), { wait, look: async () => null, kill })).toEqual([])
    expect(killed).toEqual([])
  })
})

describe('eject (killTree) and stop-port (killPort)', () => {
  it('killTree: SIGTERM to the tree; the later SIGKILL skips the pid reused meanwhile', async () => {
    const killed: number[] = []
    let done!: () => void
    const finished = new Promise<void>((r) => { done = r })
    const pids = killTree(SHELL, table, {
      look: () => look({ 201: 5_000, 202: 6_000 }),
      later: { wait: async () => {}, look: async () => { setTimeout(done, 0); return look({ 201: 5_000, 202: 8_000 }) }, kill: (p) => killed.push(p) },
    })
    expect(pids.sort()).toEqual([201, 202])
    expect(sent.filter(([, s]) => s === 'SIGTERM').map(([p]) => p).sort()).toEqual([201, 202])
    await finished
    await new Promise((r) => setTimeout(r, 0))
    expect(killed).toEqual([201])
    expect(sent.some(([, s]) => s === 'SIGKILL')).toBe(false)
  })

  it('killPort: the later SIGKILL goes only to a pid with the birth it had when stopped', async () => {
    const killed: number[] = []
    let done!: () => void
    const finished = new Promise<void>((r) => { done = r })
    const n = await killPort(SHELL, [201, 202], {
      table: async () => table,
      look: async () => look({ 201: 5_000, 202: 6_000 }),
      later: { wait: async () => {}, look: async () => { setTimeout(done, 0); return look({ 201: 7_000, 202: 6_000 }) }, kill: (p) => killed.push(p) },
    })
    expect(n).toBe(2)
    await finished
    await new Promise((r) => setTimeout(r, 0))
    expect(killed).toEqual([202])
  })

  it('killPort: the shell and a pid outside the tree are never signalled', async () => {
    const n = await killPort(SHELL, [SHELL, 999], { table: async () => table, look: async () => look({}), later: { wait: async () => {}, look: async () => null } })
    expect(n).toBe(0)
    expect(sent).toEqual([])
  })
})
