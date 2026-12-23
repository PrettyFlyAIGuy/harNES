import { describe, it, expect, vi } from 'vitest'
import { DEFAULT_SETTINGS, applySetting, settingSpecs, settingValue } from '@core/settings'
import { isKeepAlive, lastHumanPromptAt } from '@core/transcript'
import { ScreenSettle } from '@core/status'
import { mercWork } from '@core/subagents'
import type { Mercenary } from '@shared/types'
import {
  inboxRoute, paired,
  CACHE_TTL_MS, CHECK_MS, MAX_AWAY_MIN, MIN_CONTEXT_TOKENS, NO_PINGS, PING_RETRY_MS, PING_TEXT, WARM_AFTER_MS, WARM_MAX_PINGS,
  afterRealTurn, awayMinutes, decide, pinged, warmMode, warmNote, warmSettings,
  type WarmMemory, type WarmPane, type WarmView,
} from '../core'
import { realDeps, startWarm, type WarmDeps } from '../main'
import type { LineResult } from '../../../main/typeLine'
import { warmRenderer } from '../renderer'
import type { MainHost } from '../../../main/host'
import { log } from '../../../main/log'

// The real deps reach the PTY; these tests hand in their own, and node-pty is not built for this Node.
const pty = vi.hoisted(() => ({ wrote: [] as string[], onPaste: () => {} }))
vi.mock('../../../main/pty', () => ({ ptyPid: () => 1, writePty: (_id: string, d: string) => { pty.wrote.push(d); if (d !== '\r') pty.onPaste(); return true } }))

const MIN = 60_000
const NOW = 10_000 * MIN

/** A pane due a ping for its jobs: idle 52 minutes, at rest, a big context, one job running. */
const due = (over: Partial<WarmPane> = {}): WarmPane => ({
  agentId: 'claude', demo: false, live: true, status: 'idle', needsReason: null, asking: false, draft: false, viaInbox: false,
  lastRequestAt: NOW - 52 * MIN, fiveMinuteCache: false, promptCache: true, contextTokens: 120_000, jobs: 1, lastPromptAt: NOW - 3 * 60 * MIN,
  ...over,
})
const JOBS = { mode: 'jobs' as const, awayMin: 0 }

describe('when to ping - decide', () => {
  it('pings an idle pane whose jobs still run, between fifty minutes and the hour', () => {
    expect(decide(due(), NO_PINGS, JOBS, NOW)).toEqual({ ping: 'jobs' })
    expect(decide(due({ lastRequestAt: NOW - WARM_AFTER_MS }), NO_PINGS, JOBS, NOW)).toEqual({ ping: 'jobs' })
    expect(decide(due({ lastRequestAt: NOW - WARM_AFTER_MS + 1 }), NO_PINGS, JOBS, NOW)).toEqual({ skip: null })
  })
  it('past the hour the cache is gone: nothing to save', () => {
    expect(decide(due({ lastRequestAt: NOW - CACHE_TTL_MS }), NO_PINGS, JOBS, NOW)).toEqual({ skip: 'expired' })
    expect(decide(due({ lastRequestAt: NOW - 3 * CACHE_TTL_MS }), NO_PINGS, JOBS, NOW)).toEqual({ skip: 'expired' })
  })
  it('only a live Claude Code pane with a reading', () => {
    expect(decide(due({ agentId: 'codex' }), NO_PINGS, JOBS, NOW)).toEqual({ skip: null })
    expect(decide(due({ demo: true }), NO_PINGS, JOBS, NOW)).toEqual({ skip: null })
    expect(decide(due({ live: false }), NO_PINGS, JOBS, NOW)).toEqual({ skip: null })
    expect(decide(due({ lastRequestAt: null }), NO_PINGS, JOBS, NOW)).toEqual({ skip: null })
  })
  it('needs a reason: no jobs and no walk-away timer is nothing to do; OFF turns jobs off', () => {
    expect(decide(due({ jobs: 0 }), NO_PINGS, JOBS, NOW)).toEqual({ skip: null })
    expect(decide(due(), NO_PINGS, { mode: 'off', awayMin: 0 }, NOW)).toEqual({ skip: null })
  })
  it('never while it works, needs the owner, or shows a menu or a question', () => {
    expect(decide(due({ status: 'working' }), NO_PINGS, JOBS, NOW)).toEqual({ skip: 'working' })
    expect(decide(due({ status: 'needs-you', needsReason: 'asked' }), NO_PINGS, JOBS, NOW)).toEqual({ skip: 'needs-you' })
    expect(decide(due({ status: 'needs-you', needsReason: 'failed' }), NO_PINGS, JOBS, NOW)).toEqual({ skip: 'needs-you' })
    expect(decide(due({ asking: true }), NO_PINGS, JOBS, NOW)).toEqual({ skip: 'asking' })
    // Finished and waiting to be read is at rest.
    expect(decide(due({ status: 'needs-you', needsReason: 'done' }), NO_PINGS, JOBS, NOW)).toEqual({ ping: 'jobs' })
  })
  it('never typed over a draft; through the inbox a draft does not matter', () => {
    expect(decide(due({ draft: true }), NO_PINGS, JOBS, NOW)).toEqual({ skip: 'draft' })
    expect(decide(due({ draft: true, viaInbox: true }), NO_PINGS, JOBS, NOW)).toEqual({ ping: 'jobs' })
  })
  it('leaves alone a pane whose endpoint has no prompt cache (another provider, a local model)', () => {
    expect(decide(due({ promptCache: false }), NO_PINGS, JOBS, NOW)).toEqual({ skip: 'no-cache' })
  })
  it('stands down on a five-minute cache', () => {
    expect(decide(due({ fiveMinuteCache: true }), NO_PINGS, JOBS, NOW)).toEqual({ skip: 'five-minute-cache' })
  })
  it('skips a context too small to be worth it, or unknown', () => {
    expect(decide(due({ contextTokens: MIN_CONTEXT_TOKENS - 1 }), NO_PINGS, JOBS, NOW)).toEqual({ skip: 'small-context' })
    expect(decide(due({ contextTokens: null }), NO_PINGS, JOBS, NOW)).toEqual({ skip: 'small-context' })
    expect(decide(due({ contextTokens: MIN_CONTEXT_TOKENS }), NO_PINGS, JOBS, NOW)).toEqual({ ping: 'jobs' })
  })
  it('not twice inside the retry gap, answered or not', () => {
    const just: WarmMemory = { pings: 1, jobPings: 1, lastPingAt: NOW - PING_RETRY_MS + 1 }
    expect(decide(due(), just, JOBS, NOW)).toEqual({ skip: null })
    expect(decide(due(), { ...just, lastPingAt: NOW - PING_RETRY_MS }, JOBS, NOW)).toEqual({ ping: 'jobs' })
  })
  it('caps pings for jobs in a row; the walk-away timer takes over while it lasts', () => {
    const capped: WarmMemory = { pings: WARM_MAX_PINGS, jobPings: WARM_MAX_PINGS, lastPingAt: NOW - 50 * MIN }
    expect(decide(due(), { ...capped, jobPings: WARM_MAX_PINGS - 1 }, JOBS, NOW)).toEqual({ ping: 'jobs' })
    expect(decide(due(), capped, JOBS, NOW)).toEqual({ skip: 'cap' })
    expect(decide(due({ lastPromptAt: NOW - 20 * MIN }), capped, { mode: 'jobs', awayMin: 30 }, NOW)).toEqual({ ping: 'away' })
  })
  it('AWAY: within the owner’s minutes of their last prompt, jobs or not', () => {
    const away = { mode: 'off' as const, awayMin: 90 }
    expect(decide(due({ jobs: 0, lastPromptAt: NOW - 52 * MIN }), NO_PINGS, away, NOW)).toEqual({ ping: 'away' })
    expect(decide(due({ jobs: 0, lastPromptAt: NOW - 90 * MIN }), NO_PINGS, away, NOW)).toEqual({ skip: null })
    expect(decide(due({ jobs: 0, lastPromptAt: null }), NO_PINGS, away, NOW)).toEqual({ skip: null })
    // Jobs come first when both hold: the message says why.
    expect(decide(due({ lastPromptAt: NOW - 52 * MIN }), NO_PINGS, { mode: 'jobs', awayMin: 90 }, NOW)).toEqual({ ping: 'jobs' })
  })
  it('AWAY never extends itself: a ping moves the last request, never the last prompt', () => {
    const away = { mode: 'off' as const, awayMin: 60 }
    const prompt = NOW - 52 * MIN
    // First ping at minute 52 of the owner's 60.
    const first = decide(due({ jobs: 0, lastPromptAt: prompt }), NO_PINGS, away, NOW)
    expect(first).toEqual({ ping: 'away' })
    const mem = pinged(NO_PINGS, 'away', NOW)
    // Its "ok" is the newest request now; fifty minutes on, the owner's hour is long over.
    const later = NOW + 51 * MIN
    expect(decide(due({ jobs: 0, lastPromptAt: prompt, lastRequestAt: NOW + 10_000 }), mem, away, later)).toEqual({ skip: null })
    // ...and the transcript's own clock does not count the ping as the owner's prompt either.
    const entries = [
      { type: 'user', timestamp: new Date(prompt).toISOString(), message: { content: 'run it' } },
      { type: 'user', timestamp: new Date(NOW).toISOString(), message: { content: PING_TEXT.away } },
    ]
    expect(lastHumanPromptAt(entries)).toBe(prompt)
  })
})

describe('the count, the note and the text', () => {
  it('a real turn since the last ping clears the count; a ping alone does not', () => {
    const mem = pinged(pinged(NO_PINGS, 'jobs', NOW), 'away', NOW + 50 * MIN)
    expect(mem).toEqual({ pings: 2, jobPings: 1, lastPingAt: NOW + 50 * MIN })
    expect(afterRealTurn(mem, NOW + 10 * MIN, null)).toBe(mem)
    expect(afterRealTurn(mem, NOW + 51 * MIN, null)).toEqual(NO_PINGS)
    expect(afterRealTurn(mem, null, NOW + 51 * MIN)).toEqual(NO_PINGS)
    expect(afterRealTurn(NO_PINGS, NOW, NOW)).toBe(NO_PINGS)
  })
  it('the card note', () => {
    expect(warmNote(undefined)).toBeNull()
    expect(warmNote(0)).toBeNull()
    expect(warmNote(1)).toBe('cache kept warm\u20031\u00a0ping')
    expect(warmNote(3)).toBe('cache kept warm\u20033\u00a0pings')
  })
  it('both messages are one line, carry the mark, and say to do nothing', () => {
    for (const text of Object.values(PING_TEXT)) {
      expect(text.includes('\n')).toBe(false)
      expect(isKeepAlive(text)).toBe(true)
      expect(text).toContain('Reply "ok" and do nothing else.')
    }
  })
})

describe('settings', () => {
  it('KEEP CACHE WARM and KEEP WARM AFTER are off by default; the second is a whole number of minutes, bounded', () => {
    expect(warmMode(DEFAULT_SETTINGS)).toBe('off')
    expect(awayMinutes(DEFAULT_SETTINGS)).toBe(0)
    let s = applySetting(DEFAULT_SETTINGS, 'warmAwayMin', 45.4, warmSettings)
    expect(awayMinutes(s)).toBe(45)
    s = applySetting(s, 'warmAwayMin', 99_999, warmSettings)
    expect(awayMinutes(s)).toBe(MAX_AWAY_MIN)
    s = applySetting(s, 'warmAwayMin', 'lots', warmSettings)
    expect(awayMinutes(s)).toBe(0)
    s = applySetting(s, 'warmCache', 'jobs', warmSettings)
    expect(warmMode(s)).toBe('jobs')
    expect(settingValue(applySetting(s, 'warmCache', 'sometimes', warmSettings), 'warmCache', warmSettings)).toBe('off')
  })
  it('both rows sit together after STAY AWAKE on BACKGROUND, and the timer row says what it does', () => {
    const keys = settingSpecs(warmSettings).map((r) => r.key)
    const at = keys.indexOf('stayAwake')
    expect(keys.slice(at, at + 3)).toEqual(['stayAwake', 'warmCache', 'warmAwayMin'])
    expect(settingSpecs(warmSettings).filter((r) => r.key.startsWith('warm')).map((r) => r.tab)).toEqual(['background', 'background'])
    const row = settingSpecs(warmSettings).find((r) => r.key === 'warmAwayMin')!
    expect(row).toMatchObject({ kind: 'number', min: 0, max: MAX_AWAY_MIN, unit: 'MIN', labels: { '0': 'OFF' } })
    expect(`${row.detail} ${row.effect}`).toMatch(/small message/)
    // Both say in plain words that they send messages to the owner's Claude and use the allowance.
    for (const r of settingSpecs(warmSettings).filter((x) => x.key.startsWith('warm'))) expect(`${r.detail} ${r.effect}`, r.key).toMatch(/message.*allowance/)
  })
})

/** A board with one Claude pane, and fakes for the clock, the delivery and the settings. */
function harness(opts: {
  pane?: Record<string, unknown>
  reading?: Record<string, unknown>
  runningFor?: number
  settings?: Record<string, unknown>
  inbox?: boolean
  postOk?: boolean
  typeSays?: LineResult
} = {}) {
  let now = NOW
  const settle = new ScreenSettle()
  const caused = vi.spyOn(settle, 'caused')
  const pane = {
    id: 'a', kind: 'agent', agentId: 'claude', cwd: '/p/app', running: null, adoptedId: null, buffer: 'idle\n❯ ',
    watcher: { transcriptPath: '/t/a.jsonl' }, agent: { status: 'idle', needsReason: null },
    draftAt: null, lastPromptAt: NOW - 3 * 60 * MIN, settle,
    lastReading: {
      lastRequestAt: NOW - 52 * MIN, fiveMinuteCache: false, promptCache: true, contextUsed: 150_000, lastWakeAt: NOW - 60 * MIN,
      mercs: [{ agentId: 'm1', state: 'working' }],
      ...opts.reading,
    },
    ...opts.pane,
  }
  const panes = new Map<string, unknown>([['a', pane]])
  const typed: string[] = []
  const posted: string[] = []
  const deps: WarmDeps = {
    now: () => now,
    live: () => true,
    hasInbox: () => opts.inbox === true,
    post: vi.fn(async (_p, text) => { posted.push(text); return opts.postOk !== false }),
    type: vi.fn(async (_pane, text, begins) => { begins(); const r = opts.typeSays ?? { sent: true as const }; if (r.sent || r.left) typed.push(text); return r }),
  }
  const push = vi.fn()
  const settings = { ...DEFAULT_SETTINGS, features: { warmCache: 'jobs', ...opts.settings } } as never
  // The host's one count: the pane's own mercs, plus what other features list (`runningFor`).
  const work = () => {
    const w = mercWork([{ kind: 'own', mercs: (pane.lastReading as unknown as { mercs: Mercenary[] }).mercs }])
    const n = opts.runningFor ?? 0
    return { ...w, out: w.out + n, busy: w.busy + n }
  }
  const host = { panes, push, settings: () => settings, work } as unknown as MainHost
  const f = startWarm(host, deps)
  const flush = async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0)) }
  return {
    f, pane, typed, posted, push, caused, deps,
    tick: async (advance = CHECK_MS) => { f.tick!(); await flush(); now += advance },
    at: (t: number) => { now = t },
    now: () => now,
    view: () => f.snapshot!() as WarmView | null,
  }
}

describe('the feature in main', () => {
  it('types one keep-alive, says it is a keep-alive first, and shows it on the card', async () => {
    const info = vi.spyOn(log, 'info').mockImplementation(() => {})
    const h = harness()
    await h.tick()
    expect(h.typed).toEqual([PING_TEXT.jobs])
    expect(h.caused).toHaveBeenCalledWith('keepalive', NOW)
    expect(h.view()).toEqual({ a: 1 })
    expect(info).toHaveBeenCalledWith('warm-ping', expect.objectContaining({ pane: 'a', reason: 'jobs', via: 'pty', idleMin: 52, contextTokens: 150_000, n: 1 }))
    // Never the owner's prompt: nothing moved their clock.
    expect(h.pane.lastPromptAt).toBe(NOW - 3 * 60 * MIN)
    // Not again on the next look, nor until the retry gap is over.
    await h.tick()
    expect(h.typed).toHaveLength(1)
    const ui = warmRenderer.useFeature({ snap: { features: { warm: h.view() } } } as never)
    expect(ui.cardNote!('a')).toBe('cache kept warm\u20031\u00a0ping')
    expect(ui.cardNote!('b')).toBeNull()
    info.mockRestore()
  })
  it('counts the pane’s own subagents and the jobs other features know of', async () => {
    vi.spyOn(log, 'info').mockImplementation(() => {})
    const noJobs = harness({ reading: { mercs: [] } })
    await noJobs.tick()
    expect(noJobs.typed).toEqual([])
    const hired = harness({ reading: { mercs: [{ agentId: 'm1', state: 'paid' }] }, runningFor: 2 })
    await hired.tick()
    expect(hired.typed).toEqual([PING_TEXT.jobs])
    vi.restoreAllMocks()
  })
  it('looks only every CHECK_MS', async () => {
    vi.spyOn(log, 'info').mockImplementation(() => {})
    const h = harness({ reading: { lastRequestAt: NOW - 49 * MIN - 50_000 } })
    await h.tick(0) // 49m50s: not yet
    h.at(NOW + 20_000)
    await h.tick(0) // due now, but looked at 20s ago: no look at all
    expect(h.typed).toEqual([])
    h.at(NOW + CHECK_MS)
    await h.tick(0)
    expect(h.typed).toEqual([PING_TEXT.jobs])
    vi.restoreAllMocks()
  })
  it('a draft in the box: no keystroke, one log line for the spell', async () => {
    const info = vi.spyOn(log, 'info').mockImplementation(() => {})
    const h = harness({ pane: { draftAt: NOW - 5 * MIN } })
    await h.tick()
    await h.tick()
    expect(h.typed).toEqual([])
    expect(info.mock.calls.filter(([m]) => m === 'warm-skip')).toEqual([['warm-skip', expect.objectContaining({ pane: 'a', why: 'draft' })]])
    info.mockRestore()
  })
  it('through the inbox when the pane takes posted messages; typed only if that fails and the box is empty', async () => {
    vi.spyOn(log, 'info').mockImplementation(() => {})
    const h = harness({ inbox: true, pane: { draftAt: NOW - MIN } })
    await h.tick()
    expect(h.posted).toEqual([PING_TEXT.jobs])
    expect(h.typed).toEqual([])
    const failed = harness({ inbox: true, postOk: false, pane: { draftAt: NOW - MIN } })
    await failed.tick()
    expect(failed.typed).toEqual([])
    expect(failed.view()).toEqual({})
    const fallback = harness({ inbox: true, postOk: false })
    await fallback.tick()
    expect(fallback.typed).toEqual([PING_TEXT.jobs])
    vi.restoreAllMocks()
  })
  it('stands down on a five-minute cache, and says so once', async () => {
    const warn = vi.spyOn(log, 'warn').mockImplementation(() => {})
    const h = harness({ reading: { fiveMinuteCache: true } })
    await h.tick()
    await h.tick()
    expect(h.typed).toEqual([])
    expect(warn.mock.calls.filter(([m]) => m === 'warm-stand-down')).toEqual([['warm-stand-down', expect.objectContaining({ why: 'five-minute-cache' })]])
    warn.mockRestore()
  })
  it('stops after the cap with no real turn between, and starts again after one', async () => {
    vi.spyOn(log, 'info').mockImplementation(() => {})
    const warn = vi.spyOn(log, 'warn').mockImplementation(() => {})
    const h = harness()
    for (let i = 0; i < WARM_MAX_PINGS + 2; i++) {
      await h.tick(0)
      // The "ok" comes back: the newest request moves; fifty-two minutes later it is due again.
      ;(h.pane.lastReading as Record<string, unknown>).lastRequestAt = h.now() + 1_000
      h.at(h.now() + 52 * MIN)
    }
    expect(h.typed).toHaveLength(WARM_MAX_PINGS)
    expect(warn).toHaveBeenCalledWith('warm-stand-down', expect.objectContaining({ why: 'cap', n: WARM_MAX_PINGS }))
    expect(h.view()).toEqual({ a: WARM_MAX_PINGS })
    // A job's notice wakes the agent: a real turn. The count clears and pings resume.
    ;(h.pane.lastReading as Record<string, unknown>).lastWakeAt = h.now() - 51 * MIN
    await h.tick(0)
    expect(h.typed).toHaveLength(WARM_MAX_PINGS + 1)
    expect(h.view()).toEqual({ a: 1 })
    vi.restoreAllMocks()
  })
  it('nothing on the demo board, nothing for a parked pane', async () => {
    const h = harness()
    h.f.demo!(0)
    await h.tick()
    expect(h.typed).toEqual([])
    expect(h.view()).toBeNull()
    const parked = harness()
    parked.deps.live = () => false
    await parked.tick()
    expect(parked.typed).toEqual([])
  })
  it('the walk-away timer, from CONFIG', async () => {
    vi.spyOn(log, 'info').mockImplementation(() => {})
    const h = harness({ reading: { mercs: [] }, pane: { lastPromptAt: NOW - 55 * MIN }, settings: { warmAwayMin: 120 } })
    await h.tick()
    expect(h.typed).toEqual([PING_TEXT.away])
    const off = harness({ settings: { warmCache: 'off' } })
    await off.tick()
    expect(off.typed).toEqual([])
    vi.restoreAllMocks()
  })
})

describe('the inbox route needs a pair now (C1)', () => {
  it('a pane launched to take posted messages, whose pair is gone, is typed to', () => {
    expect(inboxRoute({ acceptInbound: true, guest: true } as never, true, false)).toBe(false)
    expect(inboxRoute({ acceptInbound: true }, true, true)).toBe(true)
    expect(inboxRoute({ acceptInbound: true }, false, true)).toBe(false)
    expect(inboxRoute(undefined, true, true)).toBe(false)
  })
  it('a pair is a group sharing the stage; a rail-only group is not one', () => {
    expect(paired([{ memberIds: ['p1', 'p2'], sharesStage: true }], 'p1')).toBe(true)
    expect(paired([{ memberIds: ['p1', 'p2'] }], 'p1')).toBe(false)
    expect(paired([], 'p1')).toBe(false)
  })
})

describe('a keep-alive that was not sent', () => {
  it('is no ping: not counted, logged, and tried again at the usual distance when its line is in the box', async () => {
    const warn = vi.spyOn(log, 'warn').mockImplementation(() => {})
    const h = harness({ typeSays: { sent: false, why: 'asking', left: true } })
    await h.tick()
    expect(h.typed).toHaveLength(1)
    expect(h.view()).toEqual({})
    expect(warn).toHaveBeenCalledWith('warm-not-sent', expect.objectContaining({ pane: 'a', why: 'asking' }))
    await h.tick()
    expect(h.typed).toHaveLength(1)
    h.at(NOW + PING_RETRY_MS)
    await h.tick()
    expect(h.typed).toHaveLength(2)
    vi.restoreAllMocks()
  })
  it('with nothing typed it is tried at the next look', async () => {
    vi.spyOn(log, 'info').mockImplementation(() => {})
    const h = harness({ typeSays: { sent: false, why: 'unseen', left: false } })
    await h.tick()
    await h.tick()
    expect(h.deps.type).toHaveBeenCalledTimes(2)
    expect(h.view()).toEqual({})
    vi.restoreAllMocks()
  })
  it('the real way in reads the pane again before Return: its screen, its keys, and whether main’s picture is whole', async () => {
    const RULE = '─'.repeat(30)
    const box = (t: string) => `${RULE}\n❯ ${t}\n${RULE}\n`
    const send = async (meanwhile: (p: Record<string, unknown>, h: { current: boolean }) => void) => {
      const p: Record<string, unknown> = { id: 'a', agentId: 'claude', buffer: box(''), draftAt: null, ownerInputs: 0, lastPromptAt: 1, agent: { status: 'idle', needsReason: null } }
      const h = { current: true }
      pty.wrote.length = 0
      pty.onPaste = () => { p['buffer'] = box(PING_TEXT.jobs); meanwhile(p, h) }
      const deps = realDeps({ panes: new Map([['a', p]]), groups: () => [], screenCurrent: () => h.current, screenLive: () => true } as never)
      vi.useFakeTimers()
      const done = deps.type(p as never, PING_TEXT.jobs, () => {})
      await vi.advanceTimersByTimeAsync(5_000)
      vi.useRealTimers()
      const r = await done
      return { r, returned: pty.wrote.includes('\r') }
    }
    expect(await send(() => {})).toEqual({ r: { sent: true }, returned: true })
    expect((await send((p) => { p['ownerInputs'] = 1 })).returned).toBe(false)
    expect((await send((p) => { p['buffer'] = ' Do you want to proceed?\n ❯ 1. Yes\n   2. No\n' })).returned).toBe(false)
    expect((await send((_p, h) => { h.current = false })).returned).toBe(false)
  })
})
