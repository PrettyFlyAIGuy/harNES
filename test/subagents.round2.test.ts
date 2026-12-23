/**
 * ROUND 2 OF THE QUEST ACCURACY WORK, helpers.
 *
 *  - A handback is the CALL JOINED TO ITS SUCCESSFUL RESULT: one line is the SubagentHandback
 *    call, the next its `success: true` result. The lines below keep their
 *    shapes and times; every id is invented and every text a placeholder.
 *  - A notice closes only the attempt it belongs to: an older FAILED naming
 *    another call can never close a newer launch.
 *  - A teammate's idle message counts only from a row that is nothing but
 *    envelopes; a teammate's `stop_sequence` is not IDLE.
 *  - STOPPED ON QUIT needs a teardown that listed this attempt as at work.
 *  - Every section's number is the rows drawn under it; idle teammates have
 *    their own section (fixture idle-team-p24).
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import {
  activityFromAgentEntries,
  emptyParentFacts,
  foldParentRecords,
  helperVerdict,
  journalCounts,
  mercTally,
  noticeBelongs,
  parentRecords,
  questJournal,
  teamEventsIn,
  type HelperEvidence,
  type HelperNotice,
  type MercList,
} from '../src/core/subagents'
import { questKey } from '../src/core/quests'
import type { Mercenary } from '../src/shared/types'

const HANDBACK_CALL = {
  type: 'assistant', timestamp: '2026-12-01T16:00:40.313Z', uuid: '14cbcec2-402d-4912-a109-9d40b6993a4a',
  message: { role: 'assistant', model: 'claude-opus-5-5', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'toolu_01yNoBnYlB8ibJozy4XGCUED', name: 'SubagentHandback', input: { message: '[text:1500]' } }] },
}
const HANDBACK_OK = {
  type: 'user', timestamp: '2026-12-01T16:00:40.465Z', uuid: '76872230-3670-473a-934c-8e0976822b14',
  message: { role: 'user', content: [{ tool_use_id: 'toolu_01yNoBnYlB8ibJozy4XGCUED', type: 'tool_result', content: [{ type: 'text', text: '[text:61]' }] }] },
  toolUseResult: { success: true, message: '[text:30]' },
}
const PROMPT = { type: 'user', timestamp: '2026-12-01T15:58:00.000Z', uuid: 'p-1', message: { role: 'user', content: '[text:400]' } }

const evidence = (over: Partial<HelperEvidence>): HelperEvidence => ({
  teammate: false, hasOutput: true, activity: null, notice: null, metaFinished: false, metaWrittenMs: null,
  lastWriteMs: null, agentSince: null, ...over,
})

describe('a handback is its successful result, not the call', () => {
  it('is at work at the call, and DONE at its result', () => {
    const atCall = activityFromAgentEntries([PROMPT, HANDBACK_CALL])
    expect(atCall.handedBack).toBe(false)
    expect(helperVerdict(evidence({ activity: atCall })).state).toBe('working')
    const atResult = activityFromAgentEntries([PROMPT, HANDBACK_CALL, HANDBACK_OK])
    expect(atResult.handedBack).toBe(true)
    expect(helperVerdict(evidence({ activity: atResult })).state).toBe('done')
  })

  it('a handback whose result is an error is not DONE', () => {
    const failed = { ...HANDBACK_OK, message: { role: 'user', content: [{ ...HANDBACK_OK.message.content[0], is_error: true }] }, toolUseResult: { success: false } }
    const a = activityFromAgentEntries([PROMPT, HANDBACK_CALL, failed])
    expect(a.handedBack).toBe(false)
    expect(helperVerdict(evidence({ activity: a })).state).not.toBe('done')
  })

  it('a result for another call does not count for the handback', () => {
    const other = { ...HANDBACK_OK, message: { role: 'user', content: [{ ...HANDBACK_OK.message.content[0], tool_use_id: 'toolu_other' }] } }
    expect(activityFromAgentEntries([PROMPT, HANDBACK_CALL, other]).handedBack).toBe(false)
  })
})

describe('a notice closes only its own attempt', () => {
  const failedOld: HelperNotice = { key: 'a1', toolUseId: 'toolu_old', status: 'failed', at: 1_000, event: 'e-old', outputFile: null, via: 'enqueue' }
  const newLaunch = { toolUseId: 'toolu_new', at: 2_000 }

  it('an older FAILED naming another call cannot close a newer launch, with or without a record', () => {
    expect(noticeBelongs(failedOld, null, newLaunch)).toBe(false)
    const a = activityFromAgentEntries([{ ...PROMPT, timestamp: new Date(500).toISOString() }])
    expect(noticeBelongs(failedOld, a, newLaunch)).toBe(false)
    const v = helperVerdict(evidence({ notice: failedOld, launchToolUseId: 'toolu_new', launchAt: 2_000, activity: null, hasOutput: false }))
    expect(v.state).toBe('starting')
  })

  it('with no record of its own, a notice belongs only to the launch it names, or one after it', () => {
    expect(noticeBelongs({ ...failedOld, toolUseId: 'toolu_new', at: 3_000 }, null, newLaunch)).toBe(true)
    expect(noticeBelongs({ ...failedOld, toolUseId: null, at: 1_500 }, null, newLaunch)).toBe(false)
    expect(noticeBelongs({ ...failedOld, toolUseId: null, at: 2_500 }, null, newLaunch)).toBe(true)
    // No launch read at all: the notice is the only word there is.
    expect(noticeBelongs(failedOld, null, null)).toBe(true)
  })

  it('the parent keeps a helper\'s newest launch', () => {
    const facts = emptyParentFacts()
    const launch = (tool: string, at: string) => JSON.stringify({
      type: 'user', timestamp: at, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: tool, content: '[text:10]' }] },
      toolUseResult: { status: 'async_launched', agentId: 'a1b2c3d4e5f60718', description: '[text:12]' },
    })
    foldParentRecords(facts, parentRecords(launch('toolu_old', '2026-12-11T10:00:00Z')))
    foldParentRecords(facts, parentRecords(launch('toolu_new', '2026-12-11T11:00:00Z')))
    expect(facts.launches['a1b2c3d4e5f60718']?.toolUseId).toBe('toolu_new')
  })
})

describe('a teammate\'s idle is its own delivered word', () => {
  const FIXTURE = path.join(__dirname, 'fixtures', 'idle-team-p24')
  const idleRow = fs.readFileSync(path.join(FIXTURE, 'parent.jsonl'), 'utf8').split('\n').find((l) => l.includes('idle_notification'))!

  it('a delivered row of nothing but envelopes is an idle message', () => {
    expect(parentRecords(idleRow).team.map((t) => [t.name, t.kind])).toEqual([['s2b', 'idle']])
  })

  it('an envelope inside the owner\'s own prose is quoted text, not a delivery', () => {
    const content = (JSON.parse(idleRow) as { message: { content: string } }).message.content
    expect(teamEventsIn(`look at this: ${content}`, null)).toEqual([])
    expect(teamEventsIn(`${content}\nand then this happened`, null)).toEqual([])
    expect(teamEventsIn(content, null)).toHaveLength(1)
  })

  it('Claude Code\'s peer shape (its header, the envelope, its note) is a delivery; the owner\'s words around it are not', () => {
    const content = (JSON.parse(idleRow) as { message: { content: string } }).message.content
    const peer = `Another Claude session sent a message:\n${content}\n\nThis came from another Claude session [text:400]`
    expect(teamEventsIn(peer, null)).toHaveLength(1)
    expect(teamEventsIn(`please read: Another Claude session sent a message:\n${content}`, null)).toEqual([])
    expect(teamEventsIn(`Another Claude session sent a message:\n${content}\nI think we should stop`, null)).toEqual([])
  })

  it('a teammate resting on stop_sequence is not IDLE; on end_turn it is', () => {
    const turn = (stop: string) => activityFromAgentEntries([PROMPT, {
      type: 'assistant', timestamp: '2026-12-01T16:00:00Z', uuid: 'x',
      message: { role: 'assistant', stop_reason: stop, content: [{ type: 'text', text: '[text:10]' }] },
    }])
    expect(helperVerdict(evidence({ teammate: true, activity: turn('stop_sequence') })).state).not.toBe('idle')
    expect(helperVerdict(evidence({ teammate: true, activity: turn('end_turn') })).state).toBe('idle')
  })
})

describe('STOPPED ON QUIT needs a teardown that found this attempt at work', () => {
  const mid = activityFromAgentEntries([PROMPT, {
    type: 'assistant', timestamp: '2026-12-11T15:30:00Z', uuid: 'y',
    message: { role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: {} }] },
  }])
  const key = questKey({ kind: 'helper', profile: null, sessionId: 's-1', nativeId: 'a1' })
  const at = Date.parse('2026-12-11T15:31:00Z')
  const base = evidence({ activity: mid, lastWriteMs: at - 60_000, agentSince: Infinity, recordKey: key, launchToolUseId: 'toolu_1' })

  it('a teardown that lists nothing covers nothing: its session ended', () => {
    expect(helperVerdict(base, [{ at, appStartedAt: at - 3_600_000 }]).state).toBe('session-ended')
  })

  it('a teardown that listed this key and attempt stopped it', () => {
    const proc = { pid: 5, birth: 1 }
    const t = { at, appStartedAt: at - 3_600_000, covered: [{ key, attempt: 'uuid:p-1', proc }], processes: [proc], gone: [proc] }
    expect(helperVerdict(base, [t]).state).toBe('stopped-on-quit')
    // CHANGED ON PURPOSE: its pane's process signalled, the quit out of time before its look: the quit stopped it
    // (core/quests teardownStopped). Found alive after, or never signalled (a quit cut short): its session ended.
    expect(helperVerdict(base, [{ ...t, gone: [] }]).state).toBe('stopped-on-quit')
    expect(helperVerdict(base, [{ ...t, gone: [], unverified: [{ pid: 5, root: 5 }] }]).state).toBe('session-ended')
    const { processes: _sent, gone: _gone, ...cut } = t
    expect(helperVerdict(base, [cut]).state).toBe('session-ended')
  })

  it('a teardown that listed another helper, or another session\'s helper with this id, did not', () => {
    const other = questKey({ kind: 'helper', profile: null, sessionId: 's-2', nativeId: 'a1' })
    const t = { at, appStartedAt: at - 3_600_000, covered: [{ key: other, attempt: 'uuid:p-1' }] }
    expect(helperVerdict(base, [t]).state).toBe('session-ended')
  })

  it('hours of silence before the quit do not make the quit its cause', () => {
    const quiet = { ...base, lastWriteMs: at - 5 * 3_600_000 }
    expect(helperVerdict(quiet, [{ at, appStartedAt: at - 10 * 3_600_000 }]).state).toBe('session-ended')
  })
})

// --- counts are rows -----------------------------------------------------------

const m = (id: string, state: Mercenary['state'], over: Partial<Mercenary> = {}): Mercenary => ({
  agentId: id, label: id, agentType: null, model: null, state, currentTool: null, tokens: 10, hasReport: true,
  finishedAt: state === 'paid' || state === 'left' ? 1_000 : null, startedAt: 0, parentKey: null, ...over,
})
const idle = (id: string) => m(id, 'working', { outcome: { state: 'idle', at: 1_000 } })

describe('every count is the rows in its section', () => {
  it('three idle builders and a serving shell. IDLE 3, AT WORK 1, OUT 1', () => {
    const lists: MercList[] = [
      { kind: 'own', name: 'CLAUDE', mercs: [idle('as1b-e72a69fe73f67218'), idle('as2b-20c701abc2f22b70'), idle('as3b-58807395792502dc')] },
      { kind: 'shells', name: 'SHELLS', counts: false, mercs: [m('baqdn6411', 'working')], holds: () => false },
    ]
    const t = mercTally(lists)
    const j = questJournal(lists)
    expect(j.idle.map((e) => e.merc.agentId)).toHaveLength(3)
    expect(j.active.map((e) => e.merc.agentId)).toEqual(['baqdn6411'])
    // 2026-12-21: the quest log's AT WORK is every live row, resting ones too (IDLE is their word, not a section).
    expect([t.atWork, t.idle, t.done]).toEqual([4, 3, 0])
    // Busy mercs (the card and the HUD): none. Idle teammates are not out.
    expect(t.out).toBe(0)
  })

  it('a re-tasked teammate is back under AT WORK at once', () => {
    const j = questJournal([{ kind: 'own', mercs: [m('as1b-e72a69fe73f67218', 'working'), idle('as2b-20c701abc2f22b70')] }])
    expect(j.active.map((e) => e.merc.agentId)).toEqual(['as1b-e72a69fe73f67218'])
    expect(j.idle.map((e) => e.merc.agentId)).toEqual(['as2b-20c701abc2f22b70'])
  })

  it('a mixed board: each section number equals its rows, folded helpers and commands included', () => {
    const lists: MercList[] = [
      {
        kind: 'own', name: 'CLAUDE', mercs: [
          m('a000000000000001', 'working'),
          idle('a000000000000002'),
          m('a000000000000003', 'left', { outcome: { state: 'failed', at: 1_000 } }),
          m('a000000000000004', 'paid'),
          m('a000000000000005', 'paid', { parentKey: 'a000000000000004' }),
          m('a000000000000006', 'paid', { outcome: { state: 'ended-unknown', at: 1_000 }, parentKey: 'a000000000000004' }),
          m('a000000000000007', 'left', { uncertain: { state: 'outcome-unknown', since: null } }),
        ],
      },
      { kind: 'shells', name: 'SHELLS', counts: false, mercs: [m('shellrun', 'working'), m('shelldone', 'paid')] },
      { kind: 'hired', name: 'CODEX', mercs: [m('codex-1', 'working')] },
    ]
    const j = questJournal(lists)
    const c = journalCounts(j)
    const rows = (part: keyof typeof j) => j[part].reduce((n, e) => n + 1 + e.children.length, 0)
    expect(c).toEqual({ atWork: rows('active'), idle: rows('idle'), attention: rows('stalled'), done: rows('done'), history: rows('history') })
    expect(c).toEqual({ atWork: 3, idle: 1, attention: 1, done: 4, history: 1 })
    const t = mercTally(lists)
    // 2026-12-21: AT WORK is the always-active log's: every live row on its own (the idle one too), so the journal's AT WORK plus IDLE.
    expect([t.atWork, t.done]).toEqual([c.atWork + c.idle, c.done])
    expect(t.doneBy.reduce((n, b) => n + b.n, 0)).toBe(t.done)
  })
})
