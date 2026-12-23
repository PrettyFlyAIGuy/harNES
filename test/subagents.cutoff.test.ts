/**
 * Mercs cut off when their process went away (core/subagents helperVerdict),
 * and the quit warning's words for them. The replay of the real case is in
 * watcher.teammates-p24.test.ts.
 */

import { describe, it, expect } from 'vitest'
import {
  activityFromAgentEntries,
  buildMerc,
  helperVerdict,
  helpersQuitWarning,
  isHistory,
  isStopped,
  mercTally,
  mercWord,
  midTurn,
  questGroups,
  questJournal,
  stoppedText,
  type AgentFile,
  type MercMeta,
} from '../src/core/subagents'
import { agentSince } from '../src/main/reading'
import type { Mercenary } from '../src/shared/types'

const at = (iso: string) => Date.parse(iso)
const asst = (ts: string, content: unknown[], stop: string | null) => ({ type: 'assistant', timestamp: ts, message: { stop_reason: stop, content } })
const user = (ts: string, content: unknown) => ({ type: 'user', timestamp: ts, message: { content } })

describe('activity: a trailing thought', () => {
  it('is mid-answer when the newest entry is only thinking', () => {
    const a = activityFromAgentEntries([asst('2026-12-11T15:30:55Z', [{ type: 'thinking', thinking: '' }], null)])
    expect(a.trailingThinking).toBe(true)
    expect(midTurn(a)).toBe(true)
  })

  it('is not when text follows: that can be a final report whose end_turn never landed', () => {
    const a = activityFromAgentEntries([asst('2026-12-11T15:30:55Z', [{ type: 'thinking', thinking: '' }, { type: 'text', text: 'done' }], null)])
    expect(a.trailingText).toBe(true)
    expect(a.trailingThinking).toBe(false)
    expect(midTurn(a)).toBe(false)
  })

  it('is cleared by anything newer', () => {
    const a = activityFromAgentEntries([
      asst('2026-12-11T15:30:55Z', [{ type: 'thinking', thinking: '' }], null),
      asst('2026-12-11T15:30:56Z', [{ type: 'tool_use', name: 'Bash', id: 't' }], 'tool_use'),
    ])
    expect(a.trailingThinking).toBe(false)
    expect(a.currentTool).toBe('Bash')
  })
})

describe('a helper whose process went away', () => {
  // Round 12: an attempt is named by the delivery that starts it, so the record opens with its launch row.
  const tool = activityFromAgentEntries([{ ...user('2026-12-11T15:30:20Z', 'go'), uuid: 'launch-row' }, asst('2026-12-11T15:30:25Z', [{ type: 'tool_use', name: 'Bash', id: 't' }], 'tool_use')])
  const asked = activityFromAgentEntries([{ ...user('2026-12-11T15:30:25Z', '<teammate-message teammate_id="team-lead">go</teammate-message>'), uuid: 'launch-row' }])
  const rested = activityFromAgentEntries([asst('2026-12-11T15:30:25Z', [{ type: 'text', text: 'ok' }], 'end_turn')])
  const last = at('2026-12-11T15:31:01Z')
  // The quit listed this helper at work: only then is it the cause.
  // Round 4: by its exact attempt (the launch's call here), never a null wildcard.
  const quit = { at: at('2026-12-11T15:31:00Z'), appStartedAt: at('2026-12-10T21:33:45Z'), covered: [{ key: 'helper-key', attempt: 'tool:call-1' }] }
  const verdict = (activity: typeof tool, agentSince: number | null, teardowns: Array<typeof quit | { at: number; appStartedAt: number }> = [quit], teammate = true) => {
    const ev = { teammate, hasOutput: true, activity, notice: null, metaFinished: false, metaWrittenMs: null, lastWriteMs: last, agentSince, recordKey: 'helper-key', launchToolUseId: 'call-1' }
    // The covered attempt is the one this helper has (a wake's uuid wins over the call).
    const mine = helperVerdict(ev, []).attempt
    return helperVerdict(ev, teardowns.map((t) => ('covered' in t ? { ...t, covered: t.covered.map((c) => ({ ...c, attempt: mine })) } : t)))
  }

  it('is STOPPED ON QUIT mid-tool or mid-assignment when a recorded quit covers it, at the quit', () => {
    expect(verdict(tool, at('2026-12-11T15:39:02Z'))).toMatchObject({ state: 'stopped-on-quit', at: quit.at })
    expect(verdict(asked, Number.POSITIVE_INFINITY)).toMatchObject({ state: 'stopped-on-quit', at: quit.at })
  })

  it('a quit that listed no attempt, or a file stamp, is not the cause: its session ended (round 4)', () => {
    const ev = { teammate: true, hasOutput: true, activity: tool, notice: null, metaFinished: false, metaWrittenMs: null, lastWriteMs: last, agentSince: at('2026-12-11T15:39:02Z'), recordKey: 'helper-key' }
    for (const attempt of [null, 'stamp:1:2|3:4']) {
      expect(helperVerdict(ev, [{ ...quit, covered: [{ key: 'helper-key', attempt }] }]).state).toBe('session-ended')
    }
  })

  it('without a recorded quit, its session ended: harNES is never blamed by guesswork', () => {
    expect(verdict(tool, at('2026-12-11T15:40:00Z'), [])).toMatchObject({ state: 'session-ended', at: last })
    // A quit recorded by a harNES that started after the record stopped covers nothing of it.
    expect(verdict(tool, at('2026-12-11T15:40:00Z'), [{ at: at('2026-12-11T16:00:00Z'), appStartedAt: at('2026-12-11T15:35:00Z') }]).state).toBe('session-ended')
  })

  it('leaves one that wrote since the process started at work, a resting teammate IDLE, and an unknown process alone', () => {
    expect(verdict(tool, at('2026-12-11T15:30:00Z')).state).toBe('working')
    expect(verdict(rested, at('2026-12-11T15:30:00Z')).state).toBe('idle')
    expect(verdict(tool, null).state).toBe('working')
  })

  it('a resting teammate whose team went with the process ended, outcome unknown', () => {
    expect(verdict(rested, Number.POSITIVE_INFINITY).state).toBe('ended-unknown')
  })
})

describe('a stopped merc on the board', () => {
  const file: AgentFile = { agentId: 'am5d-f9b84abb5e714b98', key: 'f9b84abb5e714b98', fileName: 'm5d', kind: 'meta' }
  const meta = { description: 'Build M5-D Assembly line mock', name: 'm5d', taskKind: 'in_process_teammate' } as MercMeta
  const stopped = { at: at('2026-12-11T15:31:01Z'), by: 'harNES' as const }
  const m = buildMerc({ file, meta, signals: { hasMeta: true, hasOutput: true, announcedDone: false, atRest: false, reportSeen: false, stopped } })
  const working: Mercenary = { ...m, agentId: 'aw-1111111111111111', state: 'working', stopped: undefined, finishedAt: null }
  const done: Mercenary = { ...m, agentId: 'ad-2222222222222222', state: 'paid', stopped: undefined }

  it('is left, STOPPED, with a report and its stop time', () => {
    expect(m.state).toBe('left')
    expect(m.stopped).toEqual(stopped)
    expect(m.hasReport).toBe(true)
    expect(m.finishedAt).toBe(stopped.at)
    expect(mercWord(m)).toBe('STOPPED')
  })

  it('finished signals outrank it', () => {
    const paid = buildMerc({ file, meta, signals: { hasMeta: true, hasOutput: true, announcedDone: false, atRest: true, reportSeen: false, stopped } })
    expect(paid.state).toBe('paid')
    expect(paid.stopped).toBeUndefined()
  })

  it('leaves NEEDS ATTENTION once seen, as a stopped shell does: HISTORY, never DONE', () => {
    const seen = { ...m, read: true }
    expect(isStopped(seen)).toBe(false)
    expect(isHistory(seen)).toBe(true)
    const j = questJournal([{ kind: 'own', mercs: [seen] }])
    expect([j.stalled.length, j.history.length, j.done.length]).toEqual([0, 1, 0])
    expect(mercTally([{ kind: 'own', mercs: [seen] }]).done).toBe(0)
  })

  it('is NEEDS ATTENTION: neither AT WORK nor DONE, and counted in neither', () => {
    const j = questJournal([{ kind: 'own', mercs: [working, m, done] }])
    expect(j.active.map((e) => e.merc.agentId)).toEqual([working.agentId])
    expect(j.stalled.map((e) => e.merc.agentId)).toEqual([m.agentId])
    expect(j.done.map((e) => e.merc.agentId)).toEqual([done.agentId])
    const t = mercTally([{ kind: 'own', mercs: [working, m, done] }])
    expect([t.out, t.done]).toEqual([1, 1])
  })

  it('stays in the log set to AT WORK, as a camp stalled row does', () => {
    const g = questGroups([{ id: 'p', slot: 24, title: 'emberlymoonlight', mercs: [m, done] }], 'p', 'active')
    expect(g[0]!.mercs.map((x) => x.agentId)).toEqual([m.agentId])
  })

  it('says what stopped it, in the shells\u2019 words', () => {
    expect(stoppedText(stopped)).toMatch(/^stopped when harNES quit at \d\d:\d\d$/)
    expect(stoppedText({ at: stopped.at, by: 'session' })).toMatch(/^its session ended after \d\d:\d\d$/)
  })
})

describe('helpersQuitWarning', () => {
  it('names the count and the panes, and never takes an unread pane for none', () => {
    expect(helpersQuitWarning(0, [])).toBeNull()
    expect(helpersQuitWarning(1, ['P3'])).toBe('1 helper is still working (P3). Quitting stops it.')
    expect(helpersQuitWarning(2, ['P24'])).toBe('2 helpers are still working (P24). Quitting stops them.')
    expect(helpersQuitWarning(0, [], ['P5'])).toBe('Helpers in P5 are not confirmed yet and may still be working.')
    expect(helpersQuitWarning(1, ['P3'], ['P5', 'P6'])).toBe('1 helper is still working (P3). Quitting stops it. Helpers in P5, P6 are not confirmed yet and may still be working.')
  })
})

describe('agentSince', () => {
  it('is the launch, +Infinity with no process, null when harNES did not start the agent', () => {
    expect(agentSince({ launched: { line: '', at: 5 }, adoptedId: null, kind: 'agent' } as never, true)).toBe(5)
    expect(agentSince({ launched: undefined, adoptedId: null, kind: 'agent' } as never, false)).toBe(Number.POSITIVE_INFINITY)
    expect(agentSince({ launched: null, adoptedId: null, kind: 'agent' } as never, true)).toBeNull()
    // Once a terminal somebody typed claude in, now on standby: it runs nothing either.
    expect(agentSince({ launched: undefined, adoptedId: 'abc', kind: 'agent' } as never, false)).toBe(Number.POSITIVE_INFINITY)
    expect(agentSince({ launched: undefined, adoptedId: 'abc', kind: 'shell' } as never, true)).toBeNull()
  })
})
