/**
 * REPLAY: a team of builders.
 *
 * Four in-process teammates (`taskKind: in_process_teammate`, one team), spawned with the Agent
 * tool and a `name`. Each finished
 * a mock (an `end_turn`, then idle), and hours later the lead sent
 * each new work with SendMessage: the message lands in the teammate's own
 * record as a plain-text user entry, `<teammate-message teammate_id="team-lead">`,
 * and it works again in the same file. Then harNES quit; the session's
 * process died and took the four with it mid-turn: two in a Bash call (its
 * result written as `Exit code 137`), two mid-thought (a thinking block, no
 * stop reason). Nothing in any record says they stopped.
 *
 * The fixture is the four real records, trimmed (test/fixtures/teammates-p24):
 * only the user and assistant entries around each assignment, each `end_turn`
 * and the end, with every text, tool input and tool result replaced by a
 * placeholder. Timestamps, stop reasons and entry shapes are as recorded.
 *
 * What they show: an
 * `end_turn` is IDLE for a teammate, not DONE; harNES is blamed for a stop only
 * when a recorded quit covers it; and no clock ever ends one.
 * m5d-sleep.jsonl is a real Bash call whose result came back seven hours later, after the
 * machine slept; the old silence clock said DONE after half an hour.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { SessionWatcher } from '../src/main/watcher'
import { helperQuitReasons } from '../src/main/status'
import { QuestStore } from '../src/main/quests'
import { questKey } from '../src/core/quests'
import { agentKey, mercWork, questJournal, stoppedText, mercWord, isRunning } from '../src/core/subagents'
import type { Mercenary } from '../src/shared/types'

const SESSION = '3c1e08e3-fa37-456f-98b8-ed2589a4991f'
const SLUG = '-Users-owner-projects-fern-emberlymoonlight'
const FIXTURE = path.join(__dirname, 'fixtures', 'teammates-p24')
const AGENTS = ['am5c-5685dc5ea2171e18', 'am5d-f9b84abb5e714b98', 'am2b-e89658621523952b', 'am2e-f189c9515f534a41']
const M5C = AGENTS[0]!

/** When the lead's process started (an earlier harNES launched it). */
const LEAD_LAUNCHED = Date.parse('2026-12-10T21:34:00Z')
/** The harNES that quit started then; the one after the restore at 15:38:58. */
const OLD_APP = Date.parse('2026-12-10T21:33:45Z')
const NEW_APP = Date.parse('2026-12-11T15:38:58Z')
const QUIT = Date.parse('2026-12-11T15:31:01.196Z')

let root: string
let subagentsDir: string

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  root = await fsp.mkdtemp(path.join(os.tmpdir(), 'harnes-p24-'))
  subagentsDir = path.join(root, SLUG, SESSION, 'subagents')
  await fsp.mkdir(subagentsDir, { recursive: true })
})

afterEach(async () => {
  vi.useRealTimers()
  await fsp.rm(root, { recursive: true, force: true }).catch(() => {})
})

const entries = (agent: string): Array<{ line: string; at: number }> =>
  fs
    .readFileSync(path.join(FIXTURE, `agent-${agent}.jsonl`), 'utf8')
    .split('\n')
    .filter(Boolean)
    // EVERY ROW CLAUDE CODE WRITES HAS A UUID; the scrub dropped them. Put a stable
    // one back, so a wake names its attempt (uuid:) as it did on the real board.
    .map((line, i) => {
      const row = JSON.parse(line) as { timestamp: string; uuid?: string }
      return { line: row.uuid ? line : JSON.stringify({ ...row, uuid: `${agent}-${i}` }), at: Date.parse(row.timestamp) }
    })

/** Each record as it stood at `t`: its entries up to then, and its last write then. */
async function recordsAt(t: number, agents: readonly string[] = AGENTS): Promise<void> {
  for (const a of agents) {
    await fsp.copyFile(path.join(FIXTURE, `agent-${a}.meta.json`), path.join(subagentsDir, `agent-${a}.meta.json`))
    const upTo = entries(a).filter((e) => e.at <= t)
    const file = path.join(subagentsDir, `agent-${a}.jsonl`)
    await fsp.writeFile(file, upTo.map((e) => `${e.line}\n`).join(''))
    const last = upTo.length ? upTo[upTo.length - 1]!.at : t
    await fsp.utimes(file, last / 1000, last / 1000)
  }
}

/** The board's records, with the quit the old harNES recorded as it went. */
async function boardWithQuit(): Promise<QuestStore> {
  // THE EXACT ATTEMPTS, as the quitting harNES had them at work (round 4: no null or stamp wildcard).
  const attempts = new Map((await readAt(QUIT, LEAD_LAUNCHED, OLD_APP)).map((m) => [m.agentId, m.attempt ?? null]))
  const q = new QuestStore()
  // The quitting harNES listed the four at work with its pane's process, signalled it, and found it gone.
  const proc = { pid: 4242, birth: OLD_APP }
  q.noteTeardown(QUIT, OLD_APP, {
    covered: AGENTS.map((a) => ({ key: questKey({ kind: 'helper', profile: null, sessionId: SESSION, nativeId: agentKey(a)! }), attempt: attempts.get(a) ?? null, proc })),
    processes: [proc],
  })
  q.noteTeardownGone(QUIT, [proc])
  return q
}

async function readAt(now: number, since: number | null, app: number, quests?: QuestStore): Promise<Mercenary[]> {
  vi.setSystemTime(now)
  const w = new SessionWatcher(SESSION, SLUG, () => {}, root, null, quests)
  w.setAgentRun(since, app)
  const r = await w.read()
  w.dispose()
  return r.mercs
}

const byKey = (mercs: Mercenary[], agent: string) => mercs.find((m) => m.agentId === agent)!

const idleNow = (m: Mercenary) => m.state === 'working' && m.outcome?.state === 'idle'

describe('replay: a builder sent new work after finishing', () => {
  it('is IDLE between jobs (not DONE), and AT WORK again from the message that re-tasks it', async () => {
    // M5-C rested at 08:24:05Z and sat idle until 15:06:18Z.
    const idle = Date.parse('2026-12-11T15:06:00Z')
    await recordsAt(idle, [M5C])
    const m = byKey(await readAt(idle, LEAD_LAUNCHED, OLD_APP), M5C)
    expect(idleNow(m)).toBe(true)
    expect(mercWord(m)).toBe('IDLE')
    expect(isRunning(m)).toBe(false)
    // The lead's SendMessage "Assign R2 to m5c" lands at 15:06:18.929Z.
    const tasked = Date.parse('2026-12-11T15:06:19Z')
    await recordsAt(tasked, [M5C])
    const w = byKey(await readAt(tasked, LEAD_LAUNCHED, OLD_APP), M5C)
    expect(w.state).toBe('working')
    expect(w.outcome ?? null).toBeNull()
  })

  it('goes IDLE at its end_turn and straight back to work on the queued message 21ms later', async () => {
    const ended = Date.parse('2026-12-11T15:27:28.950Z')
    await recordsAt(ended, [M5C])
    expect(idleNow(byKey(await readAt(ended, LEAD_LAUNCHED, OLD_APP), M5C))).toBe(true)
    const queued = Date.parse('2026-12-11T15:27:29Z')
    await recordsAt(queued, [M5C])
    const m = byKey(await readAt(queued, LEAD_LAUNCHED, OLD_APP), M5C)
    expect([m.state, m.outcome ?? null]).toEqual(['working', null])
  })

  it('has all four at work just before the quit, and the quit warning names the pane by slot', async () => {
    const before = Date.parse('2026-12-11T15:30:58Z')
    await recordsAt(before)
    const mercs = await readAt(before, LEAD_LAUNCHED, OLD_APP)
    expect(mercs.map((m) => m.state)).toEqual(['working', 'working', 'working', 'working'])
    expect(mercs.every((m) => !m.outcome)).toBe(true)
    expect(mercWork([{ kind: 'own', mercs }]).out).toBe(4)
    const pane = { id: 'pane-24', slot: 24, lastReading: { mercs } } as never
    expect(helperQuitReasons([pane])).toEqual(['4 helpers are still working (P24). Quitting stops them.'])
  })

  it('a pane whose helpers are not read yet is never counted as none', async () => {
    const pane = { id: 'pane-5', slot: 5, lastReading: null, watcher: { helperCoverage: () => 'cold' } } as never
    expect(helperQuitReasons([pane])).toEqual(['Helpers in P5 are not confirmed yet and may still be working.'])
    const missed = { id: 'pane-6', slot: 6, lastReading: { mercs: [] }, watcher: { helperCoverage: () => 'complete' } } as never
    expect(helperQuitReasons([missed], new Set())).toEqual(['Helpers in P6 are not confirmed yet and may still be working.'])
    expect(helperQuitReasons([missed], new Set(['pane-6']))).toEqual([])
  })

  it('a helper drawn from its saved record (held, "last checked") is not counted as still working: its pane may still be working (round 7 final gate)', () => {
    // The quest scene's P5 (READING HISTORY): one held row that says working, as
    // the records last had it. The quit said "1 helper is still working (P5).
    // Quitting stops it." beside "not read yet": a claim no look made.
    const held = { agentId: 'q-held', label: 'held', agentType: null, model: null, state: 'working', currentTool: null, tokens: 0, hasReport: false, checkedAt: Date.parse('2026-12-11T21:45:00Z') } as Mercenary
    const live = { ...held, agentId: 'q-live', checkedAt: undefined } as Mercenary
    const reading = { id: 'pane-5', slot: 5, lastReading: { mercs: [held] }, watcher: { helperCoverage: () => 'partial' } } as never
    expect(helperQuitReasons([reading])).toEqual(['Helpers in P5 are not confirmed yet and may still be working.'])
    // Held with no watcher to name it unread (a parked pane): still said as may be working, never as stopping.
    const parked = { id: 'pane-10', slot: 10, lastReading: { mercs: [held] }, watcher: null } as never
    expect(helperQuitReasons([parked])).toEqual(['Helpers in P10 are not confirmed yet and may still be working.'])
    const both = { id: 'pane-7', slot: 7, lastReading: { mercs: [held, live] }, watcher: { helperCoverage: () => 'complete' } } as never
    expect(helperQuitReasons([both])).toEqual(['1 helper is still working (P7). Quitting stops it. Helpers in P7 are not confirmed yet and may still be working.'])
  })
})

describe('replay: m5d in a Bash call while the machine slept', () => {
  const sleep = () => fs.readFileSync(path.join(FIXTURE, 'm5d-sleep.jsonl'), 'utf8').split('\n').filter(Boolean)
  async function m5dAt(t: number): Promise<void> {
    const a = AGENTS[1]!
    await fsp.copyFile(path.join(FIXTURE, `agent-${a}.meta.json`), path.join(subagentsDir, `agent-${a}.meta.json`))
    const upTo = sleep().filter((l) => Date.parse((JSON.parse(l) as { timestamp: string }).timestamp) <= t)
    const file = path.join(subagentsDir, `agent-${a}.jsonl`)
    await fsp.writeFile(file, upTo.map((l) => `${l}\n`).join(''))
    const last = Date.parse((JSON.parse(upTo[upTo.length - 1]!) as { timestamp: string }).timestamp)
    await fsp.utimes(file, last / 1000, last / 1000)
  }

  it('is AT WORK in its Bash call at 08:33:23Z, when the old clock called it DONE, and for hours after', async () => {
    await m5dAt(Date.parse('2026-12-11T08:03:24Z'))
    for (const now of ['2026-12-11T08:33:23Z', '2026-12-11T12:00:00Z', '2026-12-11T15:05:59Z']) {
      const m = (await readAt(Date.parse(now), LEAD_LAUNCHED, OLD_APP))[0]!
      expect([m.state, m.currentTool, m.outcome ?? null]).toEqual(['working', 'Bash', null])
    }
  })

  it('is still at work when the result lands at 15:06:00Z', async () => {
    await m5dAt(Date.parse('2026-12-11T15:06:01Z'))
    expect((await readAt(Date.parse('2026-12-11T15:06:01Z'), LEAD_LAUNCHED, OLD_APP))[0]!.state).toBe('working')
  })
})

describe('replay: builders cut off by the quit', () => {
  it('lists all four as STOPPED by the recorded quit after the restore, at the quit, not at work and not DONE', async () => {
    const restored = Date.parse('2026-12-11T15:39:01Z')
    await recordsAt(restored)
    // The pane is back on standby: no agent process runs in it.
    const mercs = await readAt(restored, Number.POSITIVE_INFINITY, NEW_APP, await boardWithQuit())
    for (const m of mercs) {
      expect(m.state).toBe('left')
      expect(m.stopped).toEqual({ at: QUIT, by: 'harNES' })
      expect(mercWord(m)).toBe('STOPPED')
      expect(m.hasReport).toBe(true)
    }
    expect(stoppedText(byKey(mercs, AGENTS[1]!).stopped!)).toMatch(/^stopped when harNES quit at \d\d:\d\d$/)
    expect(mercWork([{ kind: 'own', mercs }]).out).toBe(0)
    const j = questJournal([{ kind: 'own', mercs }])
    expect([j.active.length, j.stalled.length, j.done.length]).toEqual([0, 4, 0])
    // The quit warning has nothing more to say about them.
    expect(helperQuitReasons([{ id: SESSION, slot: 24, lastReading: { mercs } } as never])).toEqual([])
  })

  it('without a recorded quit, harNES is not blamed: their session ended, at their last write', async () => {
    await recordsAt(Date.parse('2026-12-11T15:39:01Z'))
    const mercs = await readAt(Date.parse('2026-12-11T15:39:01Z'), Number.POSITIVE_INFINITY, NEW_APP)
    for (const m of mercs) {
      expect(m.state).toBe('left')
      expect(m.stopped?.by).toBe('session')
      expect(m.stopped!.at).toBeLessThanOrEqual(QUIT)
    }
    expect(stoppedText(byKey(mercs, AGENTS[1]!).stopped!)).toMatch(/^its session ended after \d\d:\d\d$/)
  })

  it('stays STOPPED once the pane is woken and long after: no clock calls it DONE', async () => {
    await recordsAt(Date.parse('2026-12-11T15:39:01Z'))
    const woke = Date.parse('2026-12-11T15:39:02.960Z')
    const later = Date.parse('2026-12-11T17:00:00Z')
    for (const m of await readAt(later, woke, NEW_APP, await boardWithQuit())) expect([m.state, m.stopped?.by]).toEqual(['left', 'harNES'])
  })

  it('without knowing the agent process, nothing ends them: AT WORK, never DONE', async () => {
    await recordsAt(Date.parse('2026-12-11T15:39:01Z'))
    const later = Date.parse('2026-12-11T17:00:00Z')
    for (const m of await readAt(later, null, NEW_APP, await boardWithQuit())) {
      expect(m.state).toBe('working')
      expect(m.stopped).toBeUndefined()
    }
  })

  it('says the session ended, not harNES, for a cut-off no recorded quit covers', async () => {
    await recordsAt(Date.parse('2026-12-11T15:39:01Z'), [AGENTS[1]!])
    // This harNES had started before the record stopped; the pane's agent was restarted after.
    const mercs = await readAt(Date.parse('2026-12-11T15:45:00Z'), Date.parse('2026-12-11T15:40:00Z'), OLD_APP)
    expect(mercs[0]!.stopped?.by).toBe('session')
    expect(stoppedText(mercs[0]!.stopped!)).toMatch(/^its session ended after \d\d:\d\d$/)
  })

  it('is at work again when the lead resumes it after the restore', async () => {
    await recordsAt(Date.parse('2026-12-11T15:39:01Z'), [M5C])
    const file = path.join(subagentsDir, `agent-${M5C}.jsonl`)
    const resumedAt = Date.parse('2026-12-11T15:45:00Z')
    await fsp.appendFile(
      file,
      `${JSON.stringify({ type: 'user', timestamp: new Date(resumedAt).toISOString(), message: { role: 'user', content: '<teammate-message teammate_id="team-lead" summary="Resume S3">(brief trimmed)</teammate-message>' } })}\n`,
    )
    await fsp.utimes(file, resumedAt / 1000, resumedAt / 1000)
    const mercs = await readAt(resumedAt + 1000, Date.parse('2026-12-11T15:39:02.960Z'), NEW_APP, await boardWithQuit())
    expect(mercs[0]!.state).toBe('working')
    expect(mercs[0]!.stopped).toBeUndefined()
  })
})
