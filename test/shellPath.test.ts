/**
 * PATH from the user's shell. A slow or endless .zshrc used to hold every launch
 * (an interactive zsh ignores SIGTERM) and then leave a PATH without it for the
 * whole run. These run real shells: small scripts standing in for one.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { endShellProbes, loginShellPath, onLateShellPath, resetShellPathCache, shellPathPending, type PathLimits } from '../src/main/shellPath'

const LIMITS: PathLimits = { headStartMs: 60, limitMs: 400, lateMs: 3_000 }
let dir = ''
const shell = (body: string) => {
  const f = path.join(dir, 'sh')
  fs.writeFileSync(f, `#!/bin/sh\nexport PATH\n${body}\n`, { mode: 0o755 })
  vi.stubEnv('SHELL', f)
}
/**
 * THE LIMITS ARE ON A CLOCK OF OURS. A Mac that is busy, as a shared CI one is, can take longer to start a shell than any
 * limit here, so no test may race one: each waits for what the shell did, and moves the clock itself.
 */
const nap = setTimeout
const until = async (what: () => boolean): Promise<void> => { while (!what()) await new Promise((r) => nap(r, 20)) }
const there = (f: string): boolean => fs.existsSync(path.join(dir, f))
const touch = (f: string): void => fs.writeFileSync(path.join(dir, f), '')
const pids = (): number[] => { try { return fs.readFileSync(path.join(dir, 'pids'), 'utf8').trim().split('\n').map(Number) } catch { return [] } }
/** Gone, the politeness before SIGKILL included, which is on the same clock. */
const allGone = async (): Promise<void> => {
  await until(() => pids().length >= 2)
  await until(() => { vi.advanceTimersByTime(100); return !pids().some(alive) })
}
const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harnes-shpath-'))
  vi.stubEnv('PATH', '/usr/bin:/bin')
  vi.stubEnv('HOME', path.join(dir, 'home'))
  resetShellPathCache()
})
afterEach(() => {
  resetShellPathCache()
  vi.useRealTimers()
  vi.unstubAllEnvs()
  fs.rmSync(dir, { recursive: true, force: true })
})

// The minute is only for a test that hangs: nothing here is measured against it.
describe('the login shell\'s PATH', { timeout: 60_000 }, () => {
  it('is the interactive shell\'s, asked once', async () => {
    shell(`echo x >> ${dir}/asked; echo motd; PATH=/from/zshrc:$PATH; [ "$1" = -ilc ] || PATH=/login; eval "$2"`)
    expect((await loginShellPath(LIMITS)).split(':')[0]).toBe('/from/zshrc')
    await loginShellPath(LIMITS)
    expect(fs.readFileSync(path.join(dir, 'asked'), 'utf8')).toBe('x\n')
    expect(shellPathPending()).toBe(false)
  })
  it('gives up at the limit, answers with the login shell\'s, and takes the slow answer when it comes', async () => {
    // The interactive shell answers when `go` is there. The login one answers at once and stays; harNES ends it when it has the answer.
    shell(`if [ "$1" = -ilc ]; then trap '' TERM; echo x >> ${dir}/asked; until [ -e ${dir}/go ]; do sleep 0.05; done; PATH=/slow:$PATH; eval "$2"
else trap 'touch ${dir}/heard; exit' TERM HUP; PATH=/login:$PATH; eval "$2"; while :; do sleep 0.05; done; fi`)
    const late = vi.fn()
    onLateShellPath(late)
    let first = ''
    const asked = loginShellPath(LIMITS).then((v) => { first = v })
    vi.advanceTimersByTime(LIMITS.headStartMs)
    await until(() => there('heard'))
    vi.advanceTimersByTime(LIMITS.limitMs - LIMITS.headStartMs - 1)
    await new Promise((r) => nap(r, 20))
    expect(first).toBe('')
    vi.advanceTimersByTime(1)
    await asked
    expect(first.split(':')[0]).toBe('/login')
    expect(shellPathPending()).toBe(true)
    // Nobody waits a second time for the same shell: this answers with the clock standing still, and starts none.
    expect(await loginShellPath(LIMITS)).toBe(first)
    expect(late).not.toHaveBeenCalled()
    touch('go')
    await until(() => late.mock.calls.length > 0)
    expect(fs.readFileSync(path.join(dir, 'asked'), 'utf8')).toBe('x\n')
    expect((await loginShellPath(LIMITS)).split(':')[0]).toBe('/slow')
    expect(shellPathPending()).toBe(false)
  })
  it('a shell that never finishes is killed, with what it started, and asked again next time', async () => {
    shell(`trap '' TERM; echo $$ >> ${dir}/pids; sleep 600 & echo $! >> ${dir}/pids; wait; sleep 600`)
    const asked = loginShellPath(LIMITS)
    vi.advanceTimersByTime(LIMITS.headStartMs)
    // Both shells, and what each started.
    await until(() => pids().length >= 4)
    vi.advanceTimersByTime(LIMITS.limitMs)
    expect((await asked).startsWith('/usr/bin:/bin')).toBe(true)
    expect(pids().some(alive)).toBe(true)
    vi.advanceTimersByTime(LIMITS.lateMs)
    await allGone()
    shell('PATH=/fixed:$PATH; eval "$2"')
    expect((await loginShellPath(LIMITS)).split(':')[0]).toBe('/fixed')
  })
  // Several were found on one Mac, hours old.
  const zsh = (rc: string) => {
    const home = path.join(dir, 'home')
    fs.mkdirSync(home, { recursive: true })
    fs.writeFileSync(path.join(home, '.zshrc'), `sleep 300 & echo $! >> ${dir}/pids; echo $$ >> ${dir}/pids\n${rc}\n`)
    vi.stubEnv('SHELL', '/bin/zsh')
    vi.stubEnv('ZDOTDIR', home)
  }
  it('a real zsh whose .zshrc never ends is gone after the second limit, with everything it started', async () => {
    zsh('while true; do sleep 0.2; done')
    const asked = loginShellPath(LIMITS)
    await until(() => pids().length >= 2)
    vi.advanceTimersByTime(LIMITS.limitMs)
    await asked
    vi.advanceTimersByTime(LIMITS.lateMs)
    await allGone()
  })
  it('and once it has answered, what its .zshrc left running goes too', async () => {
    zsh('export PATH=/from/zshrc:$PATH')
    expect((await loginShellPath(LIMITS)).split(':')[0]).toBe('/from/zshrc')
    await allGone()
  })
  it('and at a quit, at once', async () => {
    zsh('while true; do sleep 0.2; done')
    const asked = loginShellPath(LIMITS)
    await until(() => pids().length >= 2)
    endShellProbes()
    await allGone()
    await asked
  })
  it('a shell that refuses the flags falls back at once, and is not remembered', async () => {
    shell('exit 1')
    expect((await loginShellPath(LIMITS)).startsWith('/usr/bin:/bin')).toBe(true)
    shell('PATH=/fixed:$PATH; eval "$2"')
    expect((await loginShellPath(LIMITS)).split(':')[0]).toBe('/fixed')
  })
  it('the usual install folders come last, when they are there', async () => {
    fs.mkdirSync(path.join(dir, 'home/.local/bin'), { recursive: true })
    shell('PATH=/only; eval "$2"')
    const got = (await loginShellPath(LIMITS)).split(':')
    expect(got[0]).toBe('/only')
    expect(got).toContain(path.join(dir, 'home/.local/bin'))
    expect(got).not.toContain(path.join(dir, 'home/.claude/local'))
  })
})
