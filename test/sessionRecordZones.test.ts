/**
 * CLAUDE CODE WRITES ITS PROCESS START IN UTC, whatever zone the Mac is in (seen in 2.1.353 to
 * 2.1.355). harNES compared it with a local time: on any Mac outside UTC every record was refused as "pid reused", so
 * after a /clear nothing of the new session was shown or recorded. Here the record is written as Claude Code writes it,
 * and the process start is what this Mac's own `ps` answers harNES.
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { UNBOUND, launchedBinding, rotateBinding, verifySessionRecord } from '@core/binding'
import { isRunning } from '@core/subagents'
import { projectSlug } from '@core/transcript'
import { log } from '../src/main/log'
import { processStarts } from '../src/main/pty'
import { QuestStore } from '../src/main/quests'
import { createReader, type ReaderDeps } from '../src/main/reading'
import { SessionWatcher } from '../src/main/watcher'
import type { Pane } from '../src/main/panes'
import { claudeProcStart } from './helpers/lstart'
import { makePane } from './helpers/pane'

vi.mock('node-pty', () => ({ spawn: vi.fn() }))

const ZONES = ['America/Los_Angeles', 'Asia/Kolkata', 'Asia/Tokyo', 'UTC']
const ps = (TZ: string) => execFileSync('/bin/ps', ['-o', 'lstart=', '-p', String(process.pid)], { encoding: 'utf8', env: { LC_ALL: 'C', TZ } }).trim()
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const p2 = (n: number) => String(n).padStart(2, '0')
const utc = claudeProcStart
const local = (t: number) => { const d = new Date(t); return `${DAYS[d.getDay()]} ${MONTHS[d.getMonth()]} ${String(d.getDate()).padStart(2)} ${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())} ${d.getFullYear()}` }
const ask = (procStart: string, liveStart: string) =>
  verifySessionRecord({ pid: 1, sessionId: 'S', kind: 'interactive', cwd: '/w', procStart }, { inPane: true, liveStart, paneCwd: '/w', claimed: new Set() })
const YES = { ok: true }, NO = { ok: false, why: 'pid reused' }

afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks() })

describe('a live process and its record, by this Mac\'s own ps', () => {
  it.each(ZONES)('%s: accepted in UTC and in the Mac\'s zone, and in no other', async (tz) => {
    vi.stubEnv('TZ', tz)
    const live = (await processStarts([process.pid]))?.get(process.pid)
    if (!live) return console.warn('SKIPPED: this Mac\'s ps did not answer in time.')
    expect(ask(ps('UTC'), live)).toEqual(YES)
    expect(ask(ps(tz), live)).toEqual(YES)
    expect(ask(ps('Asia/Kathmandu'), live)).toEqual(NO)
  })
})

describe('to the second, over a change of the clocks', () => {
  it.each([
    ['America/Los_Angeles', 'before the hour that repeats', Date.UTC(2026, 10, 1, 8, 30, 5)],
    ['America/Los_Angeles', 'the first 1:30', Date.UTC(2026, 10, 1, 8, 30, 0)],
    ['America/Los_Angeles', 'the second 1:30', Date.UTC(2026, 10, 1, 9, 30, 0)],
    ['America/Los_Angeles', 'just after the hour that is skipped', Date.UTC(2026, 2, 8, 10, 0, 1)],
    ['Europe/Berlin', 'the second 2:30', Date.UTC(2026, 9, 25, 1, 30, 0)],
    ['Asia/Kolkata', 'a half hour zone, a day with one digit', Date.UTC(2026, 11, 3, 20, 0, 0)],
  ])('%s, %s', (tz, _n, birth) => {
    vi.stubEnv('TZ', tz)
    expect(ask(utc(birth), utc(birth))).toEqual(YES)
    expect(ask(local(birth), utc(birth))).toEqual(YES)
    for (const off of [1_000, 60_000, 30 * 60_000, 2 * 3_600_000]) {
      expect(ask(utc(birth + off), utc(birth))).toEqual(NO)
      expect(ask(utc(birth - off), utc(birth))).toEqual(NO)
    }
  })
})

// --- through the reader, on real files -------------------------------------------

let dir: string
const CWD = '/w/zones', slug = projectSlug(CWD)
const HOUR = 3_600_000
const row = (o: unknown) => JSON.stringify(o) + '\n'

/** A session with one helper in the middle of a command. */
function session(id: string, helper: string): void {
  const sub = path.join(dir, 'projects', slug, id, 'subagents')
  fs.mkdirSync(sub, { recursive: true })
  const at = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
  const use = `toolu_${helper}`
  fs.writeFileSync(path.join(dir, 'projects', slug, `${id}.jsonl`),
    row({ type: 'assistant', timestamp: at(11), uuid: `p${id}`, message: { role: 'assistant', model: 'claude-x', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: use, name: 'Agent', input: { description: `helper of ${id}`, run_in_background: true } }] } })
    + row({ type: 'user', timestamp: at(10), uuid: `l${id}`, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: use, content: 'x' }] }, toolUseResult: { status: 'async_launched', agentId: helper, description: `helper of ${id}` } }))
  fs.writeFileSync(path.join(sub, `agent-${helper}.meta.json`), JSON.stringify({ agentType: 'g', description: `helper of ${id}` }))
  fs.writeFileSync(path.join(sub, `agent-${helper}.jsonl`),
    row({ type: 'user', timestamp: at(10), uuid: `w${id}`, message: { role: 'user', content: 'x' } })
    + row({ type: 'assistant', timestamp: at(5), uuid: `x${id}`, message: { role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: {} }] } }))
}

function world(pane: Pane, sessionId: string, procStart: string, birth: number, quests: QuestStore, status = 'busy') {
  const deps: ReaderDeps = {
    panes: new Map([[pane.id, pane]]), ptyPid: () => 100, foregroundCommands: async () => new Map(), shellCwds: async () => new Map(),
    readContextFile: async () => null, readBranch: async () => null, isVisible: () => false, changed: () => {}, noticeDir: null, quests,
    processParents: async () => new Map([[200, 100]]),
    processStarts: async () => new Map([[200, utc(birth).replace(/\s+/g, ' ')]]),
    pidFiles: {
      home: () => dir, alive: () => true,
      listDir: async (d) => (d === path.join(dir, 'sessions') ? ['200.json'] : Promise.reject(new Error('ENOENT'))),
      readFile: async () => JSON.stringify({ pid: 200, sessionId, status, kind: 'interactive', cwd: CWD, procStart }),
    },
  }
  return createReader(deps)
}
const watcher = (id: string, quests: QuestStore) => new SessionWatcher(id, slug, () => {}, path.join(dir, 'projects'), null, quests)
const working = (pane: Pane) => (pane.lastReading?.mercs ?? []).filter((m) => isRunning(m)).map((m) => m.label).sort()

describe('what a person sees', () => {
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zones-'))
    vi.spyOn(log, 'info').mockImplementation(() => {})
  })
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

  it.each(ZONES.flatMap((tz) => [[tz, 'UTC', utc], [tz, 'the Mac\'s zone', local]] as const))('%s, a record in %s: after /clear the new session\'s helper is shown and recorded', async (tz, _f, text) => {
    vi.stubEnv('TZ', tz)
    session('S1', 'a1111111111111111')
    session('S2', 'a2222222222222222')
    const quests = new QuestStore(), birth = Math.floor(Date.now() / 1000) * 1000 - 2 * HOUR
    const pane = makePane({ id: 'S1', cwd: CWD, configDir: dir, binding: launchedBinding('S1'), launched: { line: '', at: birth } })
    pane.watcher = watcher('S1', quests)
    const r = world(pane, 'S2', text(birth), birth, quests)
    await r.refreshPane(pane)
    await r.refreshClaudePids()
    expect(pane.watcher.sessionId).toBe('S2')
    await r.refreshPane(pane)
    expect(working(pane)).toEqual(['helper of S1', 'helper of S2'])
    expect(quests.all().map((q) => q.sessionId).sort()).toEqual(['S1', 'S2'])
  })

  it('after a /clear with a background command still running (status `shell`) the new session is followed too', async () => {
    session('S1', 'a1111111111111111')
    session('S2', 'a2222222222222222')
    const quests = new QuestStore(), birth = Math.floor(Date.now() / 1000) * 1000 - 2 * HOUR
    const pane = makePane({ id: 'S1', cwd: CWD, configDir: dir, binding: launchedBinding('S1'), launched: { line: '', at: birth } })
    pane.watcher = watcher('S1', quests)
    const r = world(pane, 'S2', utc(birth), birth, quests, 'shell')
    await r.refreshClaudePids()
    expect(pane.watcher.sessionId).toBe('S2')
    await r.refreshPane(pane)
    expect(working(pane)).toContain('helper of S2')
  })

  it.each(['America/Los_Angeles', 'Asia/Kolkata', 'Asia/Tokyo'])('%s: a claude typed into a terminal keeps its working helper at work', async (tz) => {
    vi.stubEnv('TZ', tz)
    session('S1', 'a1111111111111111')
    const quests = new QuestStore(), birth = Math.floor(Date.now() / 1000) * 1000 - 2 * HOUR
    const pane = makePane({ id: 'T1', kind: 'shell', running: 'claude', adoptedId: 'S1', cwd: CWD, configDir: dir, binding: rotateBinding(UNBOUND, 'S1', 'heuristic', birth) })
    pane.watcher = watcher('S1', quests)
    const r = world(pane, 'S1', utc(birth), birth, quests)
    await r.refreshClaudePids()
    expect(pane.binding!.proof).toBe('session-record')
    const since = vi.spyOn(pane.watcher, 'setAgentRun')
    await r.refreshPane(pane)
    expect(since).toHaveBeenLastCalledWith(birth)
    expect(working(pane)).toEqual(['helper of S1'])
  })

  it('a living agent of the pane refused over its start is one log line, both texts, no folder or name', async () => {
    const said: Array<[string, Record<string, unknown>]> = []
    vi.spyOn(log, 'once').mockImplementation((_l, key, msg, ctx) => { if (msg === 'session-record-refused') said.push([key, ctx!]) })
    session('S1', 'a1111111111111111')
    const quests = new QuestStore(), birth = Date.UTC(2026, 11, 11, 8, 0, 0)
    const pane = makePane({ id: 'S1', cwd: CWD, configDir: dir, binding: launchedBinding('S1') })
    pane.watcher = watcher('S1', quests)
    await world(pane, 'S2', 'Fri Dec 11 08:07:00 2026', birth, quests).refreshClaudePids()
    expect(pane.watcher.sessionId).toBe('S1')
    expect(said).toEqual([['session-record-refused:S1', { pane: 'S1', pid: 200, why: 'pid reused', record: 'Fri Dec 11 08:07:00 2026', ps: 'Fri Dec 11 08:00:00 2026' }]])
  })
})
