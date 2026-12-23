/**
 * The silence watchdog.
 *
 * A PTY that never speaks is the failure this exists for: node-pty forks a
 * healthy shell - it reaches its prompt and writes to the tty - and the read
 * side never registers, so nothing is ever collected. No error, no exit, a pane
 * opening onto black. These tests hold the repair to its two promises: a deaf
 * PTY is replaced exactly once, and a working one is left alone.
 *
 * node-pty is mocked because the bug is not reproducible on demand - the point
 * here is the DECISION, which is ours, not the native module's.
 */

import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'

interface FakeProc {
  pid: number
  onData: (cb: (chunk: string) => void) => void
  onExit: (cb: (e: { exitCode: number; signal?: number }) => void) => void
  kill: () => void
  write: (data: string) => void
  resize: (cols: number, rows: number) => void
  /** Test handles: push output, or end the process the way a kill would. */
  emit: (chunk: string) => void
}

const spawned: FakeProc[] = []
let nextPid = 1000

function makeProc(): FakeProc {
  let data: ((chunk: string) => void) | null = null
  let exit: ((e: { exitCode: number; signal?: number }) => void) | null = null
  const proc: FakeProc = {
    pid: nextPid++,
    onData: (cb) => { data = cb },
    onExit: (cb) => { exit = cb },
    // A real kill ends the process, and node-pty reports that as an exit.
    kill: () => exit?.({ exitCode: 0, signal: 9 }),
    write: () => {},
    resize: () => {},
    emit: (chunk) => data?.(chunk),
  }
  spawned.push(proc)
  return proc
}

vi.mock('node-pty', () => ({ spawn: () => makeProc() }))

const { spawnPty, killPty } = await import('../src/main/pty')
const { loginShellPath } = await import('../src/main/shellPath')

const OPTS = { id: 'pane-1', cwd: '/tmp', command: '/bin/zsh', args: ['-l'] }

beforeAll(async () => {
  // Warmed once with real timers: the PATH probe spawns a shell, and it is
  // cached for the life of the module. Fake timers over a real subprocess is a
  // flake waiting to happen.
  await loginShellPath()
})

beforeEach(() => {
  spawned.length = 0
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
  killPty(OPTS.id)
})

describe('a PTY that never speaks', () => {
  it('is respawned exactly once', async () => {
    await spawnPty(OPTS, () => {}, () => {})
    expect(spawned).toHaveLength(1)

    await vi.advanceTimersByTimeAsync(6_000)
    expect(spawned).toHaveLength(2)

    // The retry is held to the same standard, but the retry is the last word:
    // a pane that respawns for ever is worse than one that is honestly broken.
    await vi.advanceTimersByTimeAsync(60_000)
    expect(spawned).toHaveLength(2)
  })

  it('does not report an exit for the PTY it replaced', async () => {
    const onExit = vi.fn()
    await spawnPty(OPTS, () => {}, onExit)
    await vi.advanceTimersByTimeAsync(6_000)

    // The replaced process really did exit - the watchdog killed it. Passing
    // that on would close the pane the repair just fixed.
    expect(spawned).toHaveLength(2)
    expect(onExit).not.toHaveBeenCalled()
  })

  it('keeps the caller talking to the pane, not to the process', async () => {
    const onData = vi.fn()
    await spawnPty(OPTS, onData, () => {})
    await vi.advanceTimersByTimeAsync(6_000)

    spawned[1]!.emit('a prompt at last')
    expect(onData).toHaveBeenCalledWith(OPTS.id, 'a prompt at last', false)
  })
})

describe('a PTY that speaks', () => {
  it('is left alone', async () => {
    await spawnPty(OPTS, () => {}, () => {})
    await vi.advanceTimersByTimeAsync(500)
    spawned[0]!.emit('$ ')

    await vi.advanceTimersByTimeAsync(60_000)
    expect(spawned).toHaveLength(1)
  })

  it('still reports a real exit', async () => {
    const onExit = vi.fn()
    await spawnPty(OPTS, () => {}, onExit)
    spawned[0]!.emit('$ ')

    spawned[0]!.kill()
    expect(onExit).toHaveBeenCalledWith(OPTS.id, 0, 9)
  })
})
