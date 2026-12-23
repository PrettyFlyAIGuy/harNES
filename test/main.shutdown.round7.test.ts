/**
 * THE KILL'S OWN LOOK DECIDES, EVEN WHEN IT FAILS. A failed blocking
 * look right before SIGKILL used to leave the older successful look in place,
 * and the kill was planned from it: a pid reused since could be killed.
 */
import { quitTeardown, type ProcIdentity, type QuitTeardownDeps } from '../src/main/ports'

const P = (ppid: number, birth: number | null): ProcIdentity => ({ ppid, birth, command: 'x', pgid: 10, tty: 'ttys010' })

it('the async reap look succeeds, the blocking look before the kill fails: no SIGKILL is sent', async () => {
  vi.useFakeTimers()
  try {
    const table = new Map<number, ProcIdentity>([[10, P(1, 1_000)], [11, P(10, 2_000)]])
    const sent: Array<{ pid: number; sig: string }> = []
    const warns: string[] = []
    let looks = 0
    const deps: QuitTeardownDeps = {
      roots: new Map([['pane-a', 10]]),
      // The record's and the signals' looks answer; the kill's look and the last one fail.
      snapshotSync: () => (++looks <= 2 ? new Map(table) : null),
      // The reap's async looks all answer, and show the stubborn child standing.
      snapshot: async () => new Map(table),
      drain: async () => {},
      record: () => {},
      send: (pid, sig) => {
        if (!table.has(pid)) return false
        sent.push({ pid, sig })
        if (pid !== 11) table.delete(pid)
        return true
      },
      releaseAll: () => {},
      delivered: () => {},
      gone: () => {},
      now: () => Date.now(),
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      warn: (msg, ctx) => { warns.push(`${msg}:${String((ctx as { step?: string } | undefined)?.step)}`) },
    }
    const done = quitTeardown(deps)
    await vi.advanceTimersByTimeAsync(20_000)
    await done
    expect(sent.filter((s) => s.sig === 'SIGKILL')).toEqual([])
    expect(warns).toContain('shutdown-look-failed:kill')
  } finally {
    vi.useRealTimers()
  }
})
