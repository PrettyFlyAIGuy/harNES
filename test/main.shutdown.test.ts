import { spawn } from 'node:child_process'
import { descendantsOf } from '@core/ports'
import { reapAfterTerm, processTable, signal, survivors, termTree } from '../src/main/ports'
import type { ProcessRow } from '@core/ports'

const row = (pid: number, ppid: number, command: string): [number, ProcessRow] => [pid, { ppid, pgid: pid, command }]
const table = (...rows: Array<[number, ProcessRow]>) => new Map(rows)

describe('who is still standing', () => {
  it('the same pid and the same command', () => {
    expect(survivors(new Map([[5, 'node x']]), table(row(5, 1, 'node x')))).toEqual([5])
  })
  it('gone is gone', () => {
    expect(survivors(new Map([[5, 'node x']]), table())).toEqual([])
  })
  it('a pid reused by somebody else is NOT killed', () => {
    expect(survivors(new Map([[5, 'node x']]), table(row(5, 1, 'somebody else')))).toEqual([])
  })
})

describe('reaping at quit', () => {
  /** A clock that only moves when slept, so nothing here really waits. */
  const clock = () => {
    let t = 0
    return { now: () => t, sleep: async (ms: number) => { t += ms } }
  }
  const signalled = new Map([[5, 'stubborn'], [6, 'polite']])

  it('nothing signalled: no process listing and no wait', async () => {
    const tableFn = vi.fn(async () => table())
    expect(await reapAfterTerm(new Map(), { table: tableFn, kill: vi.fn() })).toEqual([])
    expect(tableFn).not.toHaveBeenCalled()
  })
  it('everything gone on the first look: no wait and no kill', async () => {
    const c = clock()
    const kill = vi.fn()
    await reapAfterTerm(signalled, { table: async () => table(), kill, ...c })
    expect(c.now()).toBe(0)
    expect(kill).not.toHaveBeenCalled()
  })
  it('waits for the ones going, and kills only what stayed', async () => {
    const c = clock()
    const kill = vi.fn()
    const left = await reapAfterTerm(signalled, {
      table: async () => (c.now() < 500 ? table(row(5, 1, 'stubborn'), row(6, 1, 'polite')) : table(row(5, 1, 'stubborn'))),
      kill, ...c,
    }, 2_000)
    expect(left).toEqual([5])
    expect(kill.mock.calls).toEqual([[5]])
    expect(c.now()).toBe(2_000)
  })
  it('stops waiting as soon as they have all gone', async () => {
    const c = clock()
    const kill = vi.fn()
    await reapAfterTerm(signalled, { table: async () => (c.now() < 300 ? table(row(5, 1, 'stubborn')) : table()), kill, ...c }, 2_000)
    expect(c.now()).toBe(300)
    expect(kill).not.toHaveBeenCalled()
  })
})

describe('against real processes', () => {
  // Waits for what it is about, not for a time: on a busy Mac three processes take longer than any guess to start.
  const until = async <T>(look: () => Promise<T | null | false>): Promise<T> => {
    for (;;) {
      const got = await look()
      if (got) return got
      await new Promise((r) => setTimeout(r, 50))
    }
  }
  it('a child that ignores SIGTERM is gone afterwards, and one that obeys is left to go by itself', async () => {
    const shell = spawn('sh', ['-c', "sh -c 'trap \"\" TERM; echo deaf; sleep 300' & sleep 300 & wait"], { stdio: ['ignore', 'pipe', 'ignore'] })
    try {
      // The trap is set before it speaks.
      await new Promise((r) => shell.stdout.once('data', r))
      const signalled = await until(async () => {
        const table = await processTable()
        const kids = table ? descendantsOf(shell.pid!, table) : []
        return kids.length >= 3 && new Map(kids.map((pid) => [pid, table!.get(pid)!.command]))
      })
      termTree(shell.pid!, await until(processTable))
      shell.kill('SIGKILL')
      const killed = await reapAfterTerm(signalled, { table: () => until(processTable), kill: (pid) => void signal(pid, 'SIGKILL') }, 1_000)
      expect(killed.length).toBeGreaterThanOrEqual(1)
      await until(async () => survivors(signalled, await until(processTable)).length === 0)
    } finally {
      shell.kill('SIGKILL')
    }
  }, 120_000)
})
