/**
 * CLAUDE CODE'S DAEMON IS LEFT ALONE: closing a pane, and quitting, stopped the daemon a pane's agent had
 * started, and with it every background job of that login, other panes' too. The trees here are real processes: node under
 * other names, as `ps` shows Claude Code's.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { isClaudeDaemon } from '@core/ports'
import { snapshotRowsIn } from '../src/main/liveness'
import { claudeDaemons, killTree, planSignals, processSnapshot, processSnapshotSync, processTable, quitTeardown, signal, type ProcIdentity } from '../src/main/ports'

const BY = '--spawned-by {"label":"claude","cwd":"/Users/me","pid":4826}'
describe('its command line', () => {
  it.each([
    `/Users/me/.local/bin/claude daemon run --origin transient ${BY}`,
    `claude daemon run --origin transient ${BY}`,
    'claude daemon run',
    `/Users/me and you/.local/bin/claude daemon run --origin transient ${BY}`,
    `/Users/me/.local/share/claude/versions/2.1.356 daemon run --origin transient ${BY}`,
    `/Users/me/.local/share/claude/versions/bundles/2.1.356@ba0a.b131/claude.app/Contents/MacOS/claude daemon run ${BY}`,
    `node /opt/homebrew/bin/claude daemon run ${BY}`,
    `/opt/homebrew/bin/node --max-old-space-size=8192 /opt/homebrew/lib/node_modules/@anthropic-ai/claude-code/cli.js daemon run ${BY}`,
    `/Users/me/.local/bin/claude-work daemon run --origin transient ${BY}`,
  ])('is it: %s', (c) => expect(isClaudeDaemon(c)).toBe(true))
  it.each([
    'foo daemon run', '/usr/local/bin/foo daemon run --origin transient', 'node foo.js daemon run', 'daemon run', 'claude', 'claude --bg', 'claude daemon status', 'claude daemon runner',
    'claude -p daemon run', 'claude explain daemon run', 'notclaude daemon run', '/x/claude/foo daemon run',
    `/bin/zsh -c source /x/s.sh && eval 'claude daemon run ${BY}'`, `/bin/zsh -c claude daemon run ${BY}`,
    'grep claude daemon run', '/bin/echo /x/claude daemon run', `/usr/bin/grep -r claude daemon run ${BY}`, '/opt/codex/bin/codex app-server --listen unix://', 'codex app-server daemon run',
  ])('is not: %s', (c) => expect(isClaudeDaemon(c)).toBe(false))
})

describe('which of the pids', () => {
  const T = 1_000_000, D = `claude daemon run ${BY}`
  const known = (command: string, wall = T + 60_000) => ({ wall, rows: new Map([[7, { birth: T, command }]]) })
  const never = () => { throw new Error('asked') }
  const says = (birth: number, command: string) => () => new Map<number, ProcIdentity>([[7, { ppid: 1, birth, command }]])
  it('by the list on hand, without another look', () => {
    expect(claudeDaemons([{ pid: 7, birth: T }], known(D), never)).toEqual({ daemons: [7], unsure: [] })
    expect(claudeDaemons([{ pid: 7, birth: T }], known('foo daemon run'), never)).toEqual({ daemons: [], unsure: [] })
  })
  it('a pid used again since that list is asked about, and goes by what it is now', () => {
    expect(claudeDaemons([{ pid: 7, birth: T + 90_000 }], known(D), says(T + 90_000, 'node server.js')).daemons).toEqual([])
    expect(claudeDaemons([{ pid: 7, birth: T }], null, says(T + 90_000, D)).daemons).toEqual([])
  })
  it('one listed in its first seconds is asked about: it was still becoming its program', () =>
    expect(claudeDaemons([{ pid: 7, birth: T }], known('claude', T + 1_000), says(T, D)).daemons).toEqual([7]))
  it('no answer: unsure', () => expect(claudeDaemons([{ pid: 7, birth: T }], null, () => null)).toEqual({ daemons: [], unsure: [7] }))
})

// --- real processes ----------------------------------------------------------------------------------------------------------

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'daemon-'))
const all = new Set<number>()
const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }
const wait = async (ok: () => boolean, ms = 15_000) => { for (const end = Date.now() + ms; !ok() && Date.now() < end;) await new Promise((r) => setTimeout(r, 25)); return ok() }

beforeAll(() => {
  fs.mkdirSync(path.join(dir, 'bin'))
  for (const n of ['claude', 'foo']) fs.symlinkSync(process.execPath, path.join(dir, 'bin', n))
  // Each process starts what its plan says under it, and notes its pid. `daemon run` resolves to daemon.js here.
  const body = `
const { spawn } = require('node:child_process'), fs = require('node:fs'), path = require('node:path')
const plan = JSON.parse(process.env.PLAN)
if (plan.stubborn) { process.on('SIGTERM', () => {}); process.on('SIGHUP', () => {}) }
fs.writeFileSync(path.join(process.env.OUT, plan.name + '.tmp'), String(process.pid)); fs.renameSync(path.join(process.env.OUT, plan.name + '.tmp'), path.join(process.env.OUT, plan.name))
for (const k of plan.kids || []) spawn(k.exe ? path.join(${JSON.stringify(dir)}, 'bin', k.exe) : process.execPath, k.args || ['child.js'], { cwd: ${JSON.stringify(dir)}, detached: k.own !== false, stdio: 'ignore', env: { ...process.env, PLAN: JSON.stringify(k) } }).unref()
setInterval(() => {}, 1000)
setTimeout(() => process.exit(), 90000)
`
  for (const f of ['child.js', 'daemon.js']) fs.writeFileSync(path.join(dir, f), body)
})
afterEach(() => { for (const p of all) if (alive(p)) process.kill(p, 'SIGKILL'); all.clear() })
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

interface Plan { name: string; exe?: string; args?: string[]; own?: boolean; stubborn?: boolean; kids?: Plan[] }
const DAEMON: Plan = { name: 'daemon', exe: 'claude', args: ['daemon', 'run', '--origin', 'transient', '--spawned-by', '{"label":"claude","cwd":"/w","pid":1}'], kids: [{ name: 'host', kids: [{ name: 'job', kids: [{ name: 'jobServer' }] }] }] }
const FOO: Plan = { name: 'foo', exe: 'foo', args: ['daemon', 'run', '--origin', 'transient'], kids: [{ name: 'fooKid' }] }
const LIVE = ['daemon', 'host', 'job', 'jobServer']
const names = (p: Plan): string[] => [p.name, ...(p.kids ?? []).flatMap(names)]
let n = 0
async function tree(plan: Plan): Promise<{ root: ChildProcess; pid: Record<string, number>; left: () => string[] }> {
  const out = path.join(dir, `run${++n}`)
  fs.mkdirSync(out)
  const root = spawn(process.execPath, ['child.js'], { cwd: dir, detached: true, stdio: 'ignore', env: { ...process.env, PLAN: JSON.stringify(plan), OUT: out } })
  const want = names(plan)
  expect(await wait(() => want.every((x) => fs.existsSync(path.join(out, x))))).toBe(true)
  const pid = Object.fromEntries(want.map((x) => [x, Number(fs.readFileSync(path.join(out, x), 'utf8'))]))
  for (const p of Object.values(pid)) all.add(p)
  return { root, pid, left: () => want.filter((x) => alive(pid[x]!)).sort() }
}
const AGENT: Plan = { name: 'agent', kids: [{ name: 'shell', kids: [{ name: 'server', own: false }] }, FOO, DAEMON] }
const DEEP: Plan = { name: 'agent', kids: [{ name: 'shell', kids: [{ name: 'inner', own: false, kids: [DAEMON, { name: 'innerServer' }] }] }, FOO] }

describe.each([['the agent its child', AGENT], ['deep under it', DEEP]])('a real tree, the daemon %s', (_n, plan) => {
  it('its pane is closed: the daemon, its host, its job and the command the job started live; all else goes', async () => {
    const t = await tree(plan)
    const sent = killTree(t.pid['agent']!, (await processTable())!)
    expect(sent.filter((p) => LIVE.some((x) => t.pid[x] === p))).toEqual([])
    signal(t.pid['agent']!, 'SIGHUP')
    expect(await wait(() => t.left().length === LIVE.length)).toBe(true)
    // Past the later SIGKILL too.
    await new Promise((r) => setTimeout(r, 2_600))
    expect(t.left()).toEqual([...LIVE].sort())
  })
  it.each([['known from the shared list', true], ['not on any list yet', false]])('harNES quits, the daemon %s: the same, and the pane counts as gone', async (_w, listed) => {
    const t = await tree(plan)
    const rows = listed ? new Map([...processSnapshotSync(5_000, undefined, 'pid=,ppid=,pgid=,tty=,lstart=,command=')!].map(([pid, r]) => [pid, { birth: r.birth, command: r.command }])) : null
    const q = await quit(t.pid['agent']!, rows ? { wall: Date.now() + 60_000, rows } : null)
    expect(t.left()).toEqual([...LIVE].sort())
    expect(q.verdicts.map((v) => v.verdict)).toEqual(['gone'])
    for (const list of [q.intended, q.delivered]) expect(list.filter((p) => LIVE.some((x) => t.pid[x] === p))).toEqual([])
    expect(q.asked).toBe(listed ? 0 : 1)
  })
})

it('an agent that ignores SIGTERM: killed after the grace, and its daemon still is not', async () => {
  const t = await tree({ ...AGENT, stubborn: true })
  const q = await quit(t.pid['agent']!, null)
  expect(await wait(() => !alive(t.pid['agent']!))).toBe(true)
  expect(t.left()).toEqual([...LIVE].sort())
  expect(q.sigkill).toEqual([t.pid['agent']])
})

async function quit(root: number, known: Parameters<typeof claudeDaemons>[1]) {
  const intended: number[] = [], sigkill: number[] = []
  let delivered: number[] = [], asked = 0
  const r = await quitTeardown({
    roots: new Map([['p1', root]]), snapshotSync: (ms, only) => processSnapshotSync(Math.max(ms ?? 0, 5_000), only), snapshot: () => processSnapshot(5_000),
    daemons: (a) => claudeDaemons(a, known, (pids) => { asked++; return processSnapshotSync(5_000, pids, 'pid=,ppid=,pgid=,tty=,lstart=,command=') }),
    drain: async () => {}, record: (_at, _roots, list) => { intended.push(...list.map((p) => p.pid)) },
    send: (pid, sig) => { if (sig === 'SIGKILL') sigkill.push(pid); return signal(pid, sig) },
    releaseAll: () => {}, delivered: (_at, list) => { delivered = list.map((p) => p.pid) }, gone: () => {},
    now: () => Date.now(), elapsed: () => performance.now(), sleep: (ms) => new Promise((res) => setTimeout(res, ms)), warn: () => {},
  }, 60_000)
  return { ...r, intended, delivered, sigkill, asked }
}

describe('the plan of a quit', () => {
  const P = (ppid: number, birth: number): ProcIdentity => ({ ppid, birth, command: '' })
  it('a pid of the pane used again by a process under the daemon is not signalled', () => {
    const now = new Map([[10, P(1, 1_000)], [20, P(10, 2_000)], [11, P(20, 90_000)]])
    const plan = planSignals(10, new Map([[10, 1_000], [11, 3_000]]), now, (pid) => pid === 20 || pid === 11)
    expect(plan.send.map((p) => p.pid)).toEqual([10])
  })
  it('the shared list reads a daemon as this does', () => {
    const rows = snapshotRowsIn([`  5598  4826  5598   501   0:01.10 Tue Dec 22 08:00:01 2026     /Users/me/.local/bin/claude daemon run --origin transient ${BY}`])
    expect(isClaudeDaemon(rows.get(5598)!.command)).toBe(true)
  })
})
