/**
 * THE QUIT LETS GO OF EVERY PTY WITHOUT A SIGNAL OF ITS OWN.
 * node-pty's kill() and destroy() send SIGHUP to a pid number; the quit's
 * teardown has already signalled each root that still matched its launch.
 */
import { vi } from 'vitest'

const killed: number[] = []
const closed: number[] = []
let nextPid = 4000
vi.mock('node-pty', () => ({
  spawn: () => {
    const pid = nextPid++
    return {
      pid,
      onData: () => {},
      onExit: () => {},
      kill: () => { killed.push(pid) },
      destroy: () => { killed.push(pid) },
      write: () => {},
      resize: () => {},
      _socket: { destroy: () => { closed.push(pid) } },
    }
  },
}))

const { spawnPty, releaseAll, ptyPid, ptyIdentity } = await import('../src/main/pty')

it('releases every pty: read side closed, no kill, no destroy, the panes no longer have a process', async () => {
  const before = Date.now()
  await spawnPty({ id: 'p1', cwd: '/tmp', command: '/bin/echo', args: [] }, () => {}, () => {})
  await spawnPty({ id: 'p2', cwd: '/tmp', command: '/bin/echo', args: [] }, () => {}, () => {})
  const who = ptyIdentity('p1')!
  expect(who.spawnedAt).toBeGreaterThanOrEqual(before)
  expect(who.spawnedAt).toBeLessThanOrEqual(Date.now())
  releaseAll()
  expect(killed).toEqual([])
  expect(closed).toHaveLength(2)
  expect(ptyPid('p1')).toBeNull()
  expect(ptyIdentity('p2')).toBeNull()
})
