/**
 * A TURN THAT DIED ON AN API ERROR OR A LIMIT IS FAILED, BY THE RECORD.
 * The shapes are real ones (Claude Code 2.1.282 to 2.1.353), every text replaced.
 */
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { alertText } from '@core/hud'
import { ScreenSettle, WorkHold } from '@core/status'
import { createLimitsTold, failureWords, limitKey, limitStands, newestTurn, stoppedAtLimit, type NewestTurn } from '@core/turnFailure'
import type { TranscriptEntry } from '@core/transcript'
import { createDoneBanners } from '../src/main/doneBanners'
import { evaluateStatuses, type StatusDeps } from '../src/main/status'
import { buildSessions } from '../src/main/snapshot'
import { SessionWatcher, type SessionReading } from '../src/main/watcher'
import type { Pane } from '../src/main/panes'
import { makePane } from './helpers/pane'

const T = Date.parse('2026-12-22T14:00:00Z')
const iso = (s: number) => new Date(T + s * 1000).toISOString()
const said = (s: number, over: Record<string, unknown> = {}): TranscriptEntry => ({ type: 'assistant', timestamp: iso(s), uuid: `a${s}`, isSidechain: false, message: { role: 'assistant', model: 'claude-x', stop_reason: 'end_turn', content: [{ type: 'text', text: 'said' }], usage: { input_tokens: 5 } }, ...over })
const died = (s: number, over: Record<string, unknown> = {}): TranscriptEntry => said(s, { isApiErrorMessage: true, error: 'server_error', message: { role: 'assistant', model: '<synthetic>', stop_reason: 'stop_sequence', content: [{ type: 'text', text: 'neutral' }], usage: { input_tokens: 0 } }, ...over })
const RESETS = Math.round(T / 1000) + 5400
const limited = (s: number, quota: Record<string, unknown> = {}): TranscriptEntry => died(s, { error: 'rate_limit', apiError: 'usage_limit_reached', apiErrorStatus: 429, quotaLimits: { status: 'rejected', overageStatus: 'rejected', rateLimitType: 'five_hour', resetsAt: RESETS, isUsingOverage: false, ...quota } })
const user = (s: number, content: unknown, over: Record<string, unknown> = {}): TranscriptEntry => ({ type: 'user', timestamp: iso(s), uuid: `u${s}`, isSidechain: false, message: { role: 'user', content }, ...over })
const TAIL: TranscriptEntry[] = [{ type: 'system', subtype: 'turn_duration' }, { type: 'last-prompt' }, { type: 'cost-state' }, { type: 'queue-operation' }]
const dead = (e: TranscriptEntry[]) => newestTurn(e)?.failed?.error ?? null

describe('the newest turn, by the record', () => {
  it('ends on an API error: failed, whatever bookkeeping follows', () => {
    expect(dead([user(0, 'do it'), died(1), ...TAIL])).toBe('server_error')
    expect(dead([user(0, 'do it'), limited(1), ...TAIL])).toBe('rate_limit')
  })
  it.each([
    ['Claude goes on by itself', said(9)],
    ['a new prompt', user(9, 'again')],
    ['its own continuation once the limit reset', user(9, [{ type: 'text', text: 'go on' }], { isMeta: true, origin: { kind: 'auto-continuation' } })],
    ['a notice that wakes it', user(9, '<task-notification>x</task-notification>')],
    ['a tool result, mid-turn', user(9, [{ type: 'tool_result', tool_use_id: 't', content: 'x' }])],
    ['Esc', user(9, [{ type: 'text', text: '[Request interrupted by user]' }])],
  ])('is over with %s', (_n, next) => {
    expect(newestTurn([user(0, 'do it'), died(1), next, ...TAIL])).toMatchObject({ failed: null })
  })
  it('a cancelled turn is not a failure', () => {
    expect(newestTurn([user(0, 'do it'), user(3, [{ type: 'text', text: '[Request interrupted by user]' }])])).toMatchObject({ failed: null })
  })
  it('stays through the owner\'s local commands, which start no turn', () => {
    expect(dead([limited(1), user(5, '<local-command-caveat>x', { isMeta: true }), user(5, '<command-name>/model</command-name>'), user(5, '<local-command-stdout>x'), user(6, '<bash-input>ls</bash-input>')])).toBe('rate_limit')
  })
  it('is not a helper\'s', () => {
    expect(newestTurn([said(0), died(1, { isSidechain: true })])).toMatchObject({ failed: null })
  })
  it('says nothing with no conversation in it', () => {
    expect(newestTurn([...TAIL])).toBeNull()
  })
})

describe('what it says', () => {
  const words = (e: TranscriptEntry, now = T) => failureWords(newestTurn([e])!.failed!, now)
  it('a limit, with its reset time only when the record has one', () => {
    vi.stubEnv('TZ', 'America/New_York') // T is 9:00 AM there, a Tuesday
    expect(words(limited(1))).toBe('Usage limit used up until 10:30 AM')
    // Another day is named, also when it is less than a day away.
    expect(words(limited(1, { rateLimitType: 'seven_day', resetsAt: T / 1000 + 23 * 3600 }))).toBe('Weekly limit used up until Wed 8:00 AM')
    expect(words(limited(1), T - 12 * 3_600_000)).toBe('Usage limit used up until Tue 10:30 AM')
    expect(words(limited(1, { rateLimitType: 'seven_day', resetsAt: RESETS + 3 * 86_400 }))).toMatch(/^Weekly limit used up until (Mon|Tue|Wed|Thu|Fri|Sat|Sun) \d+:\d\d [AP]M$/)
    expect(words(limited(1, { resetsAt: undefined }))).toBe('Usage limit used up')
    expect(words(limited(1), RESETS * 1000 + 1)).toBe('Stopped at its usage limit, which has reset')
    vi.unstubAllEnvs()
  })
  it('the others, in plain words with no middle dot', () => {
    const all = [died(1), died(1, { apiError: 'connection_failed' }), died(1, { streamCutCause: 'watchdog' }), died(1, { error: 'rate_limit' }), died(1, { error: 'authentication_failed' }), died(1, { error: 'invalid_request' }), died(1, { error: 'new_kind' }), died(1, { error: undefined })].map((e) => words(e))
    expect(all).toEqual(['A server error stopped it', 'Lost the connection before it finished', 'Lost the connection before it finished', 'Too many requests at once, so it stopped', 'Sign-in failed. Run /login in it', 'Its request was refused', 'An API error stopped it', 'An API error stopped it'])
    expect(all.join('')).not.toContain('\u00b7')
  })
  it('the banner says it too', () => {
    expect(alertText({ slot: 3, title: 'app', needsReason: 'failed', why: 'A server error stopped it' }).body).toBe('A server error stopped it.')
    expect(alertText({ slot: 3, title: 'app', needsReason: 'failed' }).body).toBe('Something failed and it stopped.')
  })
})

const reading = (turn: NewestTurn | null) => ({ turn, mercs: [], contextUsed: null, contextWindow: 200_000 }) as unknown as SessionReading
const FAIL = newestTurn([limited(1)])!
const FINE = newestTurn([said(1)])!
const PID = { pid: 9, sessionId: 'a', status: 'idle', verdict: 'quiet' } as unknown as Pane['claudePid']
/** Launched before the turn, its agent up, its turn just over with nobody looking. */
const ended = (over: Partial<Pane> = {}): Pane => makePane({ id: 'a', launched: { line: '', at: T - 60_000 }, claudePid: PID, agent: { status: 'working', needsReason: null }, triaged: { status: 'working', needsReason: null }, busy: true, seenAt: 0, hold: new WorkHold(0), lastReading: reading(FINE), ...over })
function tick(p: Pane, now = 10_000, over: Partial<StatusDeps> = {}) {
  const alerts: string[] = [], seen: boolean[] = []
  evaluateStatuses({ panes: [p], isVisible: () => false, focused: () => false, alert: (x) => alerts.push(x.id), transition: (t) => seen.push(t.seen), ...over }, now)
  return { word: p.triaged.needsReason ?? p.triaged.status, alerts, seen }
}
const OLD_NEWS = '  Bash(run it)\n  bash: thing: command not found\n  permission denied\n'

describe('the pane', () => {
  it('is FAILED, never DONE, and alerts once', () => {
    const p = ended({ lastReading: reading(FAIL) })
    expect(tick(p)).toMatchObject({ word: 'failed', alerts: ['a'], seen: [false] })
    expect(tick(p, 10_200)).toMatchObject({ word: 'failed', alerts: [] })
  })
  it('a good turn is DONE, and old errors on its screen fail nothing', () => {
    expect(tick(ended({ buffer: OLD_NEWS })).word).toBe('done')
  })
  it('the screen still decides with no record, and for an agent that never came up', () => {
    expect(tick(ended({ buffer: OLD_NEWS, lastReading: reading(null) })).word).toBe('failed')
    expect(tick(ended({ buffer: OLD_NEWS, lastReading: null })).word).toBe('failed')
    // Resumed: the record is there and fine, from before this launch.
    expect(tick(ended({ buffer: 'zsh: command not found: claude', claudePid: null, launched: { line: '', at: T + 60_000 } })).word).toBe('failed')
  })
  it('a status file missing for a moment does not hand it back to the screen', () => {
    const p = ended({ buffer: OLD_NEWS, launched: { line: '', at: T + 60_000 } })
    expect(tick(p).word).toBe('done')
    p.claudePid = null
    expect(tick(p, 10_200).word).toBe('done')
  })
  it('the record of a session it has left (a /clear not followed yet) decides nothing, for good or ill', () => {
    const left = (turn: NewestTurn, buffer: string) => ended({ lastReading: reading(turn), buffer, watcher: { sessionId: 'old' } as Pane['watcher'], claudePid: { ...PID!, sessionId: 'new' } })
    const p = left(FAIL, 'all well')
    expect(tick(p).word).toBe('done')
    p.claudePid = null
    expect(tick(p, 10_200).word).toBe('done')
    expect(tick(left(FINE, OLD_NEWS)).word).toBe('failed')
  })
  it('a question on its screen still outranks it', () => {
    expect(tick(ended({ lastReading: reading(FAIL), claudePid: { ...PID!, verdict: 'help' } })).word).toBe('asked')
  })
  it('a new prompt ends it at once; one that never went in brings it back', () => {
    const p = ended({ lastReading: reading(FAIL), settle: new ScreenSettle() })
    tick(p)
    p.lastPromptAt = T + 5_000
    p.settle.submitted(10_500)
    expect(tick(p, 10_600).word).not.toBe('failed')
    expect(tick(p, 30_000).word).toBe('failed')
  })
  it('a prompt refused within the second is FAILED, not DONE while the prompt is still trusted', () => {
    const p = ended({ lastReading: reading(FAIL), lastPromptAt: T + 200 })
    p.settle.submitted(9_000)
    expect(tick(p).word).toBe('failed')
  })
  it('after a restart: parked, nothing; started, FAILED again, and not told as news', () => {
    const parked = makePane({ id: 'a', launched: null, claudePid: null, lastReading: reading(FAIL) })
    expect(tick(parked).word).toBe('idle')
    const back = makePane({ id: 'a', launched: { line: '', at: T + 3_600_000 }, claudePid: PID, lastReading: reading(FAIL) })
    expect(tick(back)).toMatchObject({ word: 'failed', alerts: [], seen: [true] })
  })
  it('the card\'s last line says what happened, not what was on the screen', () => {
    const p = ended({ lastReading: reading(newestTurn([died(1)])), buffer: '● Reading the file' })
    const line = () => buildSessions({ panes: [p], parked: () => false, contestedExempt: new Set() })[0]!.peek
    expect(line()).toBe('Reading the file')
    tick(p)
    expect(line()).toBe('A server error stopped it')
    p.lastReading = reading(FINE)
    tick(p, 10_200)
    expect(line()).toBe('Reading the file')
  })
})

describe('a record read late', () => {
  const late = (over: Partial<Pane> = {}) => ended({ lastReading: reading({ at: T, failed: null }), ...over })
  it('DONE first, then FAILED by itself as soon as it is read, with its own alert', () => {
    const p = late()
    expect(tick(p)).toMatchObject({ word: 'done', alerts: [] })
    p.lastReading = reading(FAIL)
    expect(tick(p, 90_000)).toMatchObject({ word: 'failed', alerts: ['a'], seen: [false] })
  })
  it('also when somebody looked at that DONE: the look does not use up the FAILED', () => {
    const p = late()
    tick(p)
    const here = { isVisible: () => true, focused: () => true }
    expect(tick(p, 20_000, here).word).toBe('idle')
    // Still in front of them: FAILED, and no banner for what they see.
    p.lastReading = reading(FAIL)
    expect(tick(p, 30_000, here)).toMatchObject({ word: 'failed', alerts: [] })
    const q = late()
    tick(q); tick(q, 20_000, here)
    q.lastReading = reading(FAIL)
    expect(tick(q, 30_000)).toMatchObject({ word: 'failed', alerts: ['a'] })
  })
  it('a DONE banner still held when FAILED arrives is dropped', () => {
    const p = late(), shown: string[][] = []
    let fire = () => {}
    const held = createDoneBanners({ stillDone: () => p.triaged.needsReason === 'done', show: (ids) => shown.push(ids), later: (fn) => { fire = fn } })
    tick(p); held.finished('a')
    p.lastReading = reading(FAIL); tick(p, 11_000)
    fire()
    expect(shown).toEqual([])
  })
})

describe('SUMMON at a limit', () => {
  it('START counts as a prompt there and hides the FAILED; the limit still holds the message', () => {
    const p = ended({ lastReading: reading(FAIL) })
    vi.useFakeTimers({ now: T + 5_000, toFake: ['Date'] })
    try {
      tick(p)
      p.lastPromptAt = Date.now(); p.settle.submitted(10_100)
      tick(p, 10_300)
      expect(p.failure).toBeNull()
      expect(stoppedAtLimit(p, Date.now())).toBe(true)
      expect(stoppedAtLimit(p, RESETS * 1000)).toBe(false)
      p.lastReading = reading(FINE)
      expect(stoppedAtLimit(p, Date.now())).toBe(false)
    } finally { vi.useRealTimers() }
  })
})

describe('many at once', () => {
  it('one limit on one account is told once; another account, kind or reset is its own', () => {
    const f = FAIL.failed
    const told = createLimitsTold()
    expect(told(limitKey(null, f), false)).toBe(false) // seen on screen: not told yet
    expect(told(limitKey(null, f), true)).toBe(false)
    for (let i = 0; i < 11; i++) expect(told(limitKey(null, f), true)).toBe(true)
    expect(told(limitKey('/other', f), true)).toBe(false)
    expect(told(limitKey(null, { ...f!, limit: { type: 'seven_day', resetsAt: f!.limit!.resetsAt } }), true)).toBe(false)
    expect(told(limitKey(null, newestTurn([died(1)])!.failed), true)).toBe(false)
    expect(told(limitKey(null, newestTurn([died(1)])!.failed), true)).toBe(false)
  })
  it('a limit stands until its reset, and only when the record says when', () => {
    expect(limitStands(FAIL.failed, T)).toBe(true)
    expect(limitStands(FAIL.failed, RESETS * 1000)).toBe(false)
    expect(limitStands(newestTurn([limited(1, { resetsAt: null })])!.failed, T)).toBe(false)
  })
})

describe('read from a file', () => {
  it('its zero tokens are not the conversation\'s: the last answer\'s figure stays, also on a first read', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'turn-failure-'))
    try {
      await fs.mkdir(path.join(root, 'slug'), { recursive: true })
      const file = path.join(root, 'slug', 's2.jsonl')
      const answer = said(0, { message: { role: 'assistant', model: 'claude-x', stop_reason: 'end_turn', content: [], usage: { input_tokens: 40_000 } } })
      await fs.writeFile(file, [answer, user(1, 'more'), limited(2)].map((x) => JSON.stringify(x)).join('\n') + '\n')
      const w = new SessionWatcher('s2', 'slug', () => {}, root)
      expect((await w.read()).contextUsed).toBe(40_000)
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })
  it('the reading carries it, and drops it when the agent goes on', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'turn-failure-'))
    try {
      await fs.mkdir(path.join(root, 'slug'), { recursive: true })
      const file = path.join(root, 'slug', 's1.jsonl')
      const put = (e: TranscriptEntry[]) => fs.writeFile(file, e.map((x) => JSON.stringify(x)).join('\n') + '\n')
      await put([user(0, 'do it'), limited(1), ...TAIL])
      const w = new SessionWatcher('s1', 'slug', () => {}, root)
      expect((await w.read()).turn?.failed?.limit?.resetsAt).toBe(RESETS * 1000)
      await put([user(0, 'do it'), limited(1), ...TAIL, user(20, 'again'), said(25)])
      expect((await w.read()).turn?.failed).toBeNull()
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })
})
