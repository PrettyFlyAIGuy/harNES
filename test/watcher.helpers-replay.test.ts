/**
 * REPLAY: helpers' starts and ends, from real cases.
 *
 * Fixtures are trimmed and scrubbed from real records: every text, tool input
 * and result is a placeholder; timestamps, stop reasons, origins, tool-use IDs
 * and entry shapes are as recorded.
 *
 * - helper-p9: a helper failed on a usage limit (enqueued), the same failure was delivered two
 *   hours later (sentAtMs = the enqueue), the coordinator woke it, it completed a DIFFERENT call
 *   while its own background work still ran (Claude Code's note
 *   says so: an interim notice, not an end), was woken by its own background job, completed
 *   again with no tool-use ID, and was woken again.
 * - teammates-p24/p9-first-parallax: a teammate cut off by a quit, mid-turn after a Bash result.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { SessionWatcher } from '../src/main/watcher'
import { QuestStore } from '../src/main/quests'
import { diskFiles, type WatcherFiles } from '../src/main/recordFile'
import { questKey } from '../src/core/quests'
import { agentKey } from '../src/core/subagents'

/** The quit that listed this helper at work: only such a teardown says the quit stopped it. */
const QUIT_PROC = { pid: 4242, birth: 1 }
const quitCovering = (name: string, attempt: string | null) => ({ covered: [{ key: questKey({ kind: 'helper', profile: null, sessionId: SESSION, nativeId: agentKey(name)! }), attempt, proc: QUIT_PROC }], processes: [QUIT_PROC] })
import { mercWord, questJournal, isStopped, mercTally } from '../src/core/subagents'
import type { Mercenary } from '../src/shared/types'

const SESSION = '5bf91399-0000-4000-8000-000000000009'
const SLUG = '-Users-owner-projects-moonstone'
const P9 = path.join(__dirname, 'fixtures', 'helper-p9')
const P24 = path.join(__dirname, 'fixtures', 'teammates-p24')
const HELPER = 'a48edcf34071e6ef1'
const KEY = '48edcf34071e6ef1'

let root: string
let sessionDir: string
let subagentsDir: string
let indexDir: string

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  root = await fsp.mkdtemp(path.join(os.tmpdir(), 'harnes-helpers-'))
  sessionDir = path.join(root, SLUG, SESSION)
  subagentsDir = path.join(sessionDir, 'subagents')
  indexDir = path.join(root, 'index', 'notices')
  await fsp.mkdir(subagentsDir, { recursive: true })
})

afterEach(async () => {
  vi.useRealTimers()
  await fsp.rm(root, { recursive: true, force: true }).catch(() => {})
})

const transcript = () => path.join(root, SLUG, `${SESSION}.jsonl`)
const lines = (file: string) => fs.readFileSync(file, 'utf8').split('\n').filter(Boolean)
/** When a row was written: its own timestamp (a delivery is written when delivered). */
const atOf = (line: string): number => Date.parse((JSON.parse(line) as { timestamp: string }).timestamp)
const lead = (n = 0) => `${JSON.stringify({ type: 'assistant', timestamp: '2026-12-07T20:54:00.000Z', message: { model: 'claude-opus-5-5', stop_reason: 'end_turn', content: [{ type: 'text', text: `lead ${n}` }], usage: { input_tokens: 1, output_tokens: 1 } } })}\n`

/** The parent and the helper's record as they stood at `t`: what was written by then. */
async function p9At(t: number, meta: Record<string, unknown> = {}): Promise<void> {
  const parent = lines(path.join(P9, 'parent-notices.jsonl')).filter((l) => atOf(l) <= t)
  await fsp.writeFile(transcript(), lead() + parent.map((l) => `${l}\n`).join(''))
  const m = JSON.parse(fs.readFileSync(path.join(P9, `agent-${HELPER}.meta.json`), 'utf8')) as Record<string, unknown>
  delete m.finished
  await fsp.writeFile(path.join(subagentsDir, `agent-${HELPER}.meta.json`), JSON.stringify({ ...m, ...meta }))
  const child = lines(path.join(P9, `agent-${HELPER}.jsonl`)).filter((l) => atOf(l) <= t)
  const file = path.join(subagentsDir, `agent-${HELPER}.jsonl`)
  await fsp.writeFile(file, child.map((l) => `${l}\n`).join(''))
  const last = child.length ? atOf(child[child.length - 1]!) : t
  await fsp.utimes(file, last / 1000, last / 1000)
}

const SINCE = Date.parse('2026-12-07T20:00:00Z')

function open(quests?: QuestStore, index: string | null = indexDir): SessionWatcher {
  const w = new SessionWatcher(SESSION, SLUG, () => {}, root, index, quests)
  w.setAgentRun(SINCE, SINCE)
  return w
}

async function readAt(w: SessionWatcher, now: number): Promise<Mercenary> {
  vi.setSystemTime(now)
  return (await w.read()).mercs.find((m) => m.agentId === HELPER)!
}

describe('a helper: literal outcomes, by attempt, at every boundary', () => {
  const T = (s: string) => Date.parse(`2026-12-08T${s}Z`)
  const steps: Array<[string, number, string, string | null]> = [
    ['before the failure, at work since the coordinator woke it', T('02:40:00'), 'working', null],
    ['line 68012: the failure, enqueued', T('02:44:16'), 'left', 'failed'],
    ['line 68026: the same failure delivered two hours later', T('04:46:06'), 'left', 'failed'],
    ['woken by the coordinator at 05:34', T('05:34:12'), 'working', null],
    // Its notice says completed, but that it stopped with background work of its
    // own still running: not an end. At work, waiting on its own work.
    ['line 68854: completed, waiting on its own background work', T('05:58:16'), 'working', 'waiting'],
    ['woken by its own background job at 06:00', T('06:00:28'), 'working', null],
    ['line 68934: completed with no tool-use ID', T('06:01:16'), 'paid', null],
    ['woken again at 06:01:21', T('06:01:22'), 'working', null],
  ]

  it('one watcher following along says what each moment proves', async () => {
    const w = open()
    for (const [what, t, state, outcome] of steps) {
      await p9At(t)
      const m = await readAt(w, t)
      expect([what, m.state, m.outcome?.state ?? null]).toEqual([what, state, outcome])
    }
    w.dispose()
  })

  it('a watcher started fresh at each moment says the same: no order of reading changes it', async () => {
    for (const [what, t, state, outcome] of steps) {
      await p9At(t)
      const w = open(undefined, null)
      const m = await readAt(w, t)
      w.dispose()
      expect([what, m.state, m.outcome?.state ?? null]).toEqual([what, state, outcome])
    }
  })

  it('FAILED says when, by the producer: the late delivery neither moves it nor makes it new', async () => {
    const w = open()
    await p9At(T('02:44:16'))
    const first = await readAt(w, T('02:44:16'))
    expect(first.outcome).toEqual({ state: 'failed', at: T('02:44:15.503') })
    expect(mercWord(first)).toBe('FAILED')
    await p9At(T('04:46:06'))
    const again = await readAt(w, T('04:46:06'))
    expect(again.outcome).toEqual({ state: 'failed', at: T('02:44:15.503') })
    w.dispose()
  })

  it('a FAILED helper NEEDS ATTENTION until its report is seen, then leaves it (per attempt)', async () => {
    const quests = new QuestStore()
    const w = open(quests)
    await p9At(T('02:44:16'))
    const m = await readAt(w, T('02:44:16'))
    expect(isStopped(m)).toBe(true)
    expect(questJournal([{ kind: 'own', mercs: [m] }]).stalled).toHaveLength(1)
    w.markReportSeen(KEY)
    const seen = await readAt(w, T('02:44:17'))
    expect(seen.read).toBe(true)
    expect(isStopped(seen)).toBe(false)
    const j = questJournal([{ kind: 'own', mercs: [seen] }])
    expect([j.stalled.length, j.done.length, j.history.length]).toEqual([0, 0, 1])
    expect(mercTally([{ kind: 'own', mercs: [seen] }]).done).toBe(0)
    // Woken and failing again would be a new attempt: unseen again.
    await p9At(T('05:34:12'))
    expect((await readAt(w, T('05:34:12'))).read).toBe(false)
    w.dispose()
  })

  it('the interim notice: WAITING, busy, never DONE, until the next notice settles it', async () => {
    const w = open()
    await p9At(T('05:58:16'))
    const waiting = await readAt(w, T('05:58:16'))
    expect(mercWord(waiting)).toBe('WAITING')
    expect(mercTally([{ kind: 'own', mercs: [waiting] }])).toMatchObject({ out: 1, done: 0 })
    expect(questJournal([{ kind: 'own', mercs: [waiting] }]).active).toHaveLength(1)
    // Still waiting a minute on, with nothing new written: silence settles nothing.
    expect((await readAt(w, T('05:59:30'))).outcome?.state).toBe('waiting')
    // The later "finished" notice is its end.
    await p9At(T('06:01:16'))
    const done = await readAt(w, T('06:01:16'))
    expect([done.state, done.outcome ?? null]).toEqual(['paid', null])
    w.dispose()
  })

  it('CLEAR and seen name the attempt the row was drawn on: a FAILED row is not seen on sight, and a stale pick sweeps nothing', async () => {
    const quests = new QuestStore()
    const w = open(quests)
    await p9At(T('02:44:16'))
    const failed = await readAt(w, T('02:44:16'))
    expect(failed.attempt).toBeTruthy()
    // On screen long enough: a real failure stays in NEEDS ATTENTION until its result is opened.
    expect(w.markListedSeen([{ id: HELPER, attempt: failed.attempt ?? null }])).toBe(0)
    // Woken since: the pick made on the failed row is stale and sweeps nothing.
    await p9At(T('05:34:12'))
    const woken = await readAt(w, T('05:34:12'))
    expect(woken.attempt).not.toBe(failed.attempt)
    expect(w.clearPicked([{ id: HELPER, attempt: failed.attempt ?? null }])).toBe(0)
    // At work: not swept even on its own attempt.
    expect(w.clearPicked([{ id: HELPER, attempt: woken.attempt ?? null }])).toBe(0)
    // Finished again (the later notice): its own pick sweeps it.
    await p9At(T('06:01:16'))
    const done = await readAt(w, T('06:01:16'))
    expect(w.clearPicked([{ id: HELPER, attempt: done.attempt ?? null }])).toBe(1)
    expect((await w.read()).mercs.find((m) => m.agentId === HELPER)).toBeUndefined()
    w.dispose()
  })

  it('the parent is read from where it stopped: a restart picks up from the saved index', async () => {
    await p9At(T('05:58:16'))
    const first = open()
    await readAt(first, T('05:58:16'))
    first.dispose()
    const spy = vi.spyOn(fs, 'createReadStream')
    const second = open()
    expect((await readAt(second, T('05:58:17'))).outcome?.state).toBe('waiting')
    for (const call of spy.mock.calls) {
      if (String(call[0]).endsWith(`${SESSION}.jsonl`)) expect((call[1] as { start?: number }).start ?? 0).toBeGreaterThan(0)
    }
    spy.mockRestore()
    second.dispose()
  })
})

describe('quoted, removed and partial notices change nothing', () => {
  const T0 = Date.parse('2026-12-08T03:00:00Z')
  async function helperAtWork(): Promise<void> {
    await fsp.writeFile(path.join(subagentsDir, `agent-${HELPER}.meta.json`), JSON.stringify({ agentType: 'coder', description: 'x' }))
    await fsp.writeFile(path.join(subagentsDir, `agent-${HELPER}.jsonl`), [
      { type: 'user', uuid: 'u1', timestamp: new Date(T0).toISOString(), message: { role: 'user', content: '(placeholder)' } },
      { type: 'assistant', uuid: 'u2', timestamp: new Date(T0 + 1000).toISOString(), message: { model: 'm', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't', name: 'Bash', input: {} }], usage: { input_tokens: 1, output_tokens: 1 } } },
    ].map((o) => `${JSON.stringify(o)}\n`).join(''))
  }
  const envelope = `<task-notification>\n<task-id>${HELPER}</task-id>\n<status>completed</status>\n</task-notification>`

  it('a remove row, quoted text, a tool result and a half-written line leave it at work', async () => {
    await helperAtWork()
    await fsp.writeFile(transcript(), [
      lead(),
      `${JSON.stringify({ type: 'queue-operation', operation: 'remove', timestamp: new Date(T0 + 5000).toISOString(), content: envelope })}\n`,
      `${JSON.stringify({ type: 'user', timestamp: new Date(T0 + 6000).toISOString(), message: { role: 'user', content: `As you saw: ${envelope}` } })}\n`,
      `${JSON.stringify({ type: 'user', timestamp: new Date(T0 + 7000).toISOString(), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'x', content: envelope }] } })}\n`,
      JSON.stringify({ type: 'queue-operation', operation: 'enqueue', timestamp: new Date(T0 + 8000).toISOString(), content: envelope }).slice(0, -3),
    ].join(''))
    const w = open()
    expect((await readAt(w, T0 + 9000)).state).toBe('working')
    // The line finished on the next write: now it is a notice.
    fs.appendFileSync(transcript(), `>"}\n`)
    expect((await readAt(w, T0 + 10_000)).state).toBe('paid')
    w.dispose()
  })

  it('a finish buried under a 256 KiB append in one write is still found', async () => {
    await helperAtWork()
    await fsp.writeFile(transcript(), lead())
    const w = open()
    expect((await readAt(w, T0 + 2000)).state).toBe('working')
    const filler = `${JSON.stringify({ type: 'user', timestamp: new Date(T0 + 4000).toISOString(), message: { role: 'user', content: 'x'.repeat(64 * 1024) } })}\n`
    fs.appendFileSync(transcript(), `${JSON.stringify({ type: 'queue-operation', operation: 'enqueue', timestamp: new Date(T0 + 3000).toISOString(), content: envelope })}\n${filler.repeat(6)}`)
    const m = await readAt(w, T0 + 5000)
    expect(m.state).toBe('paid')
    w.dispose()
  })
})

describe('B3: what a restore can read', () => {
  const T0 = Date.parse('2026-12-10T10:00:00Z')
  const row = (o: object) => `${JSON.stringify(o)}\n`

  it('a helper whose newest answer sits behind megabytes of image results is AT WORK after a restore, not STARTING', async () => {
    const big = (n: number) => row({ type: 'user', timestamp: new Date(T0 + 2000 + n).toISOString(), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `t${n}`, content: 'x'.repeat(1_500_000) }] } })
    await fsp.writeFile(path.join(subagentsDir, `agent-${HELPER}.meta.json`), JSON.stringify({ agentType: 'coder', description: 'Shots' }))
    await fsp.writeFile(path.join(subagentsDir, `agent-${HELPER}.jsonl`), [
      row({ type: 'user', uuid: 'u1', timestamp: new Date(T0).toISOString(), message: { role: 'user', content: '(placeholder)' } }),
      row({ type: 'assistant', uuid: 'u2', timestamp: new Date(T0 + 1000).toISOString(), message: { model: 'm', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't', name: 'Read', input: {} }], usage: { input_tokens: 1, output_tokens: 1 } } }),
      big(1), big(2), big(3),
    ].join(''))
    await fsp.writeFile(transcript(), lead())
    const w = open()
    const m = await readAt(w, T0 + 10_000)
    expect([m.state, m.currentTool]).toEqual(['working', 'Read'])
    w.dispose()
    // And again from the saved reading.
    const again = open()
    expect((await readAt(again, T0 + 11_000)).state).toBe('working')
    again.dispose()
  })

  it('a helper with no meta.json still has its row, named from its file', async () => {
    await fsp.writeFile(path.join(subagentsDir, 'agent-anometa-1234567890abcdef.jsonl'), row({ type: 'assistant', timestamp: new Date(T0).toISOString(), message: { model: 'm', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't', name: 'Bash', input: {} }], usage: { input_tokens: 1, output_tokens: 1 } } }))
    await fsp.writeFile(transcript(), lead())
    vi.setSystemTime(T0 + 1000)
    const mercs = (await open().read()).mercs
    expect(mercs).toHaveLength(1)
    expect(mercs[0]!.state).toBe('working')
  })

  it('a helper the parent launched and announced, with no files at all, still has its row and its outcome', async () => {
    const launched = row({ type: 'user', timestamp: new Date(T0).toISOString(), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_L' }] }, toolUseResult: { status: 'async_launched', agentId: HELPER, description: 'Gone helper' } })
    const failed = row({ type: 'queue-operation', operation: 'enqueue', timestamp: new Date(T0 + 1000).toISOString(), content: `<task-notification>\n<task-id>${HELPER}</task-id>\n<tool-use-id>toolu_L</tool-use-id>\n<status>killed</status>\n</task-notification>` })
    await fsp.writeFile(transcript(), lead() + launched + failed)
    vi.setSystemTime(T0 + 2000)
    const m = (await open().read()).mercs.find((x) => x.agentId === HELPER)!
    expect(m.label).toBe('Gone helper')
    expect([m.state, m.outcome?.state, mercWord(m)]).toEqual(['left', 'killed', 'KILLED'])
  })
})

describe('teammates: IDLE from the team, never DONE from silence', () => {
  const T0 = Date.parse('2026-12-10T10:00:00Z')
  const row = (o: object) => `${JSON.stringify(o)}\n`
  const TM = 'abuilder-0123456789abcdef'
  const assign = (at: number, uuid: string) => row({ type: 'user', uuid, timestamp: new Date(at).toISOString(), message: { role: 'user', content: '<teammate-message teammate_id="team-lead">(placeholder)</teammate-message>' } })
  const tool = (at: number) => row({ type: 'assistant', uuid: `a${at}`, timestamp: new Date(at).toISOString(), message: { model: 'm', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't', name: 'SendMessage', input: {} }], usage: { input_tokens: 1, output_tokens: 1 } } })
  const idle = (at: number) => row({ type: 'user', timestamp: new Date(at).toISOString(), message: { role: 'user', content: `Another Claude session sent a message:\n<teammate-message teammate_id="builder" color="blue">\n${JSON.stringify({ type: 'idle_notification', from: 'builder', timestamp: new Date(at).toISOString() })}\n</teammate-message>` } })

  beforeEach(async () => {
    await fsp.writeFile(path.join(subagentsDir, `agent-${TM}.meta.json`), JSON.stringify({ agentType: 'builder', name: 'builder', description: 'Build it', taskKind: 'in_process_teammate', teamName: 'session-x' }))
  })

  it('an authenticated idle message makes it IDLE; a quoted one or a shutdown request does not; new work reopens it', async () => {
    const file = path.join(subagentsDir, `agent-${TM}.jsonl`)
    await fsp.writeFile(file, assign(T0, 'w1') + tool(T0 + 1000))
    const quotedIdle = row({ type: 'user', timestamp: new Date(T0 + 2000).toISOString(), message: { role: 'user', content: `Earlier the builder said {"type":"idle_notification","from":"builder"}` } })
    const shutdownAsked = row({ type: 'user', timestamp: new Date(T0 + 2500).toISOString(), message: { role: 'user', content: `Another Claude session sent a message:\n<teammate-message teammate_id="team-lead">\n${JSON.stringify({ type: 'shutdown_request', from: 'team-lead' })}\n</teammate-message>` } })
    await fsp.writeFile(transcript(), lead() + quotedIdle + shutdownAsked)
    const w = open()
    expect((await readAt0(w, T0 + 3000)).outcome ?? null).toBeNull()
    fs.appendFileSync(transcript(), idle(T0 + 4000))
    const m = await readAt0(w, T0 + 5000)
    expect([m.state, m.outcome?.state]).toEqual(['working', 'idle'])
    fs.appendFileSync(file, assign(T0 + 6000, 'w2'))
    const back = await readAt0(w, T0 + 7000)
    expect([back.state, back.outcome ?? null]).toEqual(['working', null])
    w.dispose()
  })

  async function readAt0(w: SessionWatcher, now: number): Promise<Mercenary> {
    vi.setSystemTime(now)
    return (await w.read()).mercs.find((m) => m.agentId === TM)!
  }

  it('a turn cut off at max_tokens is TURN LIMIT', async () => {
    await fsp.writeFile(path.join(subagentsDir, `agent-${TM}.jsonl`), assign(T0, 'w1') + row({ type: 'assistant', timestamp: new Date(T0 + 1000).toISOString(), message: { model: 'm', stop_reason: 'max_tokens', content: [{ type: 'text', text: '(placeholder)' }], usage: { input_tokens: 1, output_tokens: 1 } } }))
    await fsp.writeFile(transcript(), lead())
    const m = await readAt0(open(), T0 + 2000)
    expect(mercWord(m)).toBe('TURN LIMIT')
  })
})

describe('a teammate cut off by the quit (K3)', () => {
  const QUIT = Date.parse('2026-12-11T15:31:01.196Z')
  const OLD_APP = Date.parse('2026-12-10T21:33:45Z')
  const NAME = 'afirst-parallax-7473986b3879862b'
  beforeEach(async () => {
    await fsp.copyFile(path.join(P24, 'p9-first-parallax.meta.json'), path.join(subagentsDir, `agent-${NAME}.meta.json`))
    const file = path.join(subagentsDir, `agent-${NAME}.jsonl`)
    await fsp.copyFile(path.join(P24, 'p9-first-parallax.jsonl'), file)
    const last = Date.parse('2026-12-11T15:30:55.796Z')
    await fsp.utimes(file, last / 1000, last / 1000)
    await fsp.writeFile(transcript(), lead())
  })
  const read = async (now: number, since: number | null, quests?: QuestStore) => {
    vi.setSystemTime(now)
    const w = new SessionWatcher(SESSION, SLUG, () => {}, root, null, quests)
    w.setAgentRun(since)
    const m = (await w.read()).mercs[0]!
    w.dispose()
    return m
  }

  it('at boot on standby: STOPPED by the recorded quit, never DONE, and still so half an hour later', async () => {
    const q = new QuestStore()
    q.noteTeardown(QUIT, OLD_APP, quitCovering(NAME, (await read(QUIT + 1, Number.POSITIVE_INFINITY)).attempt ?? null))
    q.noteTeardownGone(QUIT, [QUIT_PROC])
    const boot = Date.parse('2026-12-11T15:39:01Z')
    for (const now of [boot, boot + 3 * 60_000, boot + 31 * 60_000]) {
      const m = await read(now, Number.POSITIVE_INFINITY, q)
      expect([m.state, m.stopped?.by, m.stopped?.at]).toEqual(['left', 'harNES', QUIT])
    }
  })

  it('listed long enough while its pane is followed, a quit-stopped helper moves from NEEDS ATTENTION to HISTORY', async () => {
    const q = new QuestStore()
    q.noteTeardown(QUIT, OLD_APP, quitCovering(NAME, (await read(QUIT + 1, Number.POSITIVE_INFINITY)).attempt ?? null))
    q.noteTeardownGone(QUIT, [QUIT_PROC])
    const boot = Date.parse('2026-12-11T15:39:01Z')
    vi.setSystemTime(boot)
    const w = new SessionWatcher(SESSION, SLUG, () => {}, root, null, q)
    w.setAgentRun(Number.POSITIVE_INFINITY)
    const m = (await w.read()).mercs[0]!
    expect(isStopped(m)).toBe(true)
    // A pick on another attempt marks nothing.
    expect(w.markListedSeen([{ id: m.agentId, attempt: 'uuid:not-this-one' }])).toBe(0)
    expect(w.markListedSeen([{ id: m.agentId, attempt: m.attempt ?? null }])).toBe(1)
    const after = (await w.read()).mercs[0]!
    expect([after.read, isStopped(after)]).toEqual([true, false])
    const j = questJournal([{ kind: 'own', mercs: [after] }])
    expect([j.stalled.length, j.history.length]).toEqual([0, 1])
    w.dispose()
  })

  it('with no quit on record its session ended; with the process unknown it is at work', async () => {
    const boot = Date.parse('2026-12-11T15:39:01Z')
    expect((await read(boot, Number.POSITIVE_INFINITY)).stopped?.by).toBe('session')
    expect((await read(boot + 31 * 60_000, null)).state).toBe('working')
  })
})

/**
 * THE FILE SEAM: a watcher given a view that stops every file at the
 * size it had at a moment reads the session as it stood then, whatever was
 * written since. The accuracy check's `--manifest` replays read helpers so.
 */
describe('SessionWatcher through a size-capped file seam', () => {
  const T = (s: string) => Date.parse(`2026-12-08T${s}Z`)
  type Cap = { size: number; mtimeMs: number }
  /** A view over the disk that ends each listed file at its cap: what the accuracy check's FileView does. */
  function capped(caps: Map<string, Cap>): WatcherFiles {
    const cap = (file: string, size: number) => Math.min(caps.get(file)?.size ?? size, size)
    return {
      stat: async (file) => {
        const st = await diskFiles.stat(file)
        if (!st) return null
        const c = caps.get(file)
        return c ? { ...st, size: Math.min(c.size, st.size), mtimeMs: c.mtimeMs } : st
      },
      readRange: async (file, start, end) => {
        const st = await diskFiles.stat(file)
        if (!st) return null
        const size = cap(file, st.size)
        const r = await diskFiles.readRange(file, start, Math.min(end, size))
        return r && { bytes: r.bytes, stat: { ...r.stat, size } }
      },
      linesFrom: async (file, start, visit) => {
        const st = await diskFiles.stat(file)
        if (!st) throw Object.assign(new Error('not there'), { code: 'ENOENT' })
        const size = cap(file, st.size)
        const bytes = (await diskFiles.readRange(file, start, size))!.bytes
        const lastNl = bytes.lastIndexOf(0x0a)
        if (lastNl >= 0) for (const l of bytes.subarray(0, lastNl).toString('utf8').split('\n')) visit(l)
        return { end: start + lastNl + 1, rest: Buffer.alloc(0), id: { dev: st.dev, ino: st.ino }, size }
      },
      readdir: (dir) => diskFiles.readdir(dir),
      readText: async (file) => (await diskFiles.readText(file)).slice(0, caps.get(file)?.size ?? Infinity),
      exists: (file) => diskFiles.exists(file),
    }
  }
  const files = () => [transcript(), path.join(subagentsDir, `agent-${HELPER}.jsonl`), path.join(subagentsDir, `agent-${HELPER}.meta.json`)]
  const capsAt = async (t: number): Promise<Map<string, Cap>> => {
    await p9At(t)
    const out = new Map<string, Cap>()
    for (const f of files()) {
      const st = fs.statSync(f)
      out.set(f, { size: st.size, mtimeMs: st.mtimeMs })
    }
    return out
  }

  it('each moment read from the files as they are now, capped, says what the files then said', async () => {
    const moments: Array<[number, string, string | null]> = [
      [T('02:40:00'), 'working', null],
      [T('02:44:16'), 'left', 'failed'],
      [T('05:34:12'), 'working', null],
      [T('06:01:16'), 'paid', null],
    ]
    const caps = new Map<number, Map<string, Cap>>()
    for (const [t] of moments) caps.set(t, await capsAt(t))
    // Everything written: the files are now far past every moment.
    await p9At(T('23:59:59'))
    for (const [t, state, outcome] of moments) {
      for (const index of [null, path.join(root, `index-${t}`, 'notices')]) {
        const w = new SessionWatcher(SESSION, SLUG, () => {}, root, index, undefined, capped(caps.get(t)!))
        w.setAgentRun(SINCE, SINCE)
        vi.setSystemTime(t)
        const m = (await w.read()).mercs.find((x) => x.agentId === HELPER)!
        w.dispose()
        expect([new Date(t).toISOString(), index !== null, m.state, m.outcome?.state ?? null]).toEqual([new Date(t).toISOString(), index !== null, state, outcome])
      }
    }
  })

  it('a checkpoint saved through the seam is bound to the capped bytes: a later read with the whole file goes on from there', async () => {
    const c = await capsAt(T('02:44:16'))
    await p9At(T('06:01:16'))
    const index = path.join(root, 'index-cp', 'notices')
    const w1 = new SessionWatcher(SESSION, SLUG, () => {}, root, index, undefined, capped(c))
    w1.setAgentRun(SINCE, SINCE)
    vi.setSystemTime(T('02:44:16'))
    expect((await w1.read()).mercs.find((x) => x.agentId === HELPER)!.outcome?.state).toBe('failed')
    w1.dispose()
    // The disk, whole: the saved cursor's print still matches (same bytes before it), and the rest is read on.
    const w2 = new SessionWatcher(SESSION, SLUG, () => {}, root, index)
    w2.setAgentRun(SINCE, SINCE)
    vi.setSystemTime(T('06:01:16'))
    expect((await w2.read()).mercs.find((x) => x.agentId === HELPER)!.state).toBe('paid')
    w2.dispose()
  })
})
