import { describe, it, expect } from 'vitest'
import {
  agentKey,
  parseAgentFilename,
  parseMeta,
  parseMetaText,
  isTeammate,
  labelFor,
  parentRecords,
  foldParentRecords,
  emptyParentFacts,
  belongsToAttempt,
  helperVerdict,
  mercStateFrom,
  activityFromAgentEntries,
  buildMerc,
  sortMercs,
  railBand,
  questGroups,
  liveMercCount,
  runningMercCount,
  globalMercCount,
  isLive,
  BAND_CAP,
  type MercMeta,
  formatTokens, } from '@core/subagents'
import type { Mercenary } from '@shared/types'

// Filenames and payloads below are taken verbatim from real sessions on disk.

describe('agentKey', () => {
  it('keys a plain agent id off its trailing hex', () => {
    expect(agentKey('a70ccf093bf40e686')).toBe('70ccf093bf40e686')
  })

  it('keys a NAMED agent id off the same trailing hex', () => {
    expect(agentKey('anotion-vole-7ccf1ab0a93a6258')).toBe('7ccf1ab0a93a6258')
  })

  it('joins a filename to the parent transcript task-id', () => {
    // The whole point: both sides must produce the same key.
    expect(agentKey('agent-ac173709894572e30.jsonl')).toBe(agentKey('ac173709894572e30'))
  })

  it('returns null when there is no hex run to key on', () => {
    expect(agentKey('agent-')).toBeNull()
    expect(agentKey(null)).toBeNull()
    expect(agentKey('short-abc')).toBeNull()
  })
})

describe('parseAgentFilename', () => {
  it('parses an unnamed transcript', () => {
    const f = parseAgentFilename('agent-a70ccf093bf40e686.jsonl')!
    expect(f.agentId).toBe('a70ccf093bf40e686')
    expect(f.key).toBe('70ccf093bf40e686')
    expect(f.fileName).toBeNull()
    expect(f.kind).toBe('transcript')
  })

  it('parses a named meta file and recovers the name', () => {
    const f = parseAgentFilename('agent-anotion-vole-7ccf1ab0a93a6258.meta.json')!
    expect(f.fileName).toBe('notion-vole')
    expect(f.key).toBe('7ccf1ab0a93a6258')
    expect(f.kind).toBe('meta')
  })

  it('pairs the transcript and meta of one agent under the same key', () => {
    const a = parseAgentFilename('agent-asubagent-viz-4005b801e1682d4e.jsonl')!
    const b = parseAgentFilename('agent-asubagent-viz-4005b801e1682d4e.meta.json')!
    expect(a.key).toBe(b.key)
  })

  it('ignores anything else in the directory', () => {
    expect(parseAgentFilename('notes.txt')).toBeNull()
    expect(parseAgentFilename('.DS_Store')).toBeNull()
    expect(parseAgentFilename('agent-nothex.jsonl')).toBeNull()
  })
})

describe('parseMeta - all six real schema variants', () => {
  it('reads a plain Agent-tool spawn', () => {
    const m = parseMeta({
      agentType: 'general-purpose',
      description: 'Read novel ch1-11',
      toolUseId: 'toolu_01YeaNhdnxNAuw2YCD6I2t24',
      spawnDepth: 1,
    })
    expect(m.agentType).toBe('general-purpose')
    expect(m.description).toBe('Read novel ch1-11')
    expect(isTeammate(m)).toBe(false)
  })

  it('reads an in-process teammate, including its colour', () => {
    const m = parseMeta({
      agentType: 'notion-vole',
      description: 'Mine Notion for Quantum VRF',
      name: 'notion-vole',
      spawnDepth: 0,
      model: 'claude-opus-5',
      taskKind: 'in_process_teammate',
      teamName: 'session-77a20d25',
      color: 'yellow',
    })
    expect(isTeammate(m)).toBe(true)
    expect(m.color).toBe('yellow')
    expect(m.model).toBe('claude-opus-5')
  })

  it('reads a nested spawn with a parent', () => {
    const m = parseMeta({
      agentType: 'general-purpose',
      description: 'Research relocation affordability',
      toolUseId: 'toolu_018dNO',
      parentAgentId: 'a0cfe33f6e1641b91',
      spawnDepth: 2,
    })
    expect(m.parentAgentId).toBe('a0cfe33f6e1641b91')
    expect(m.spawnDepth).toBe(2)
  })

  it('reads a fork', () => {
    const m = parseMeta({
      agentType: 'fork',
      isFork: true,
      description: 'Research vendor pricing',
      name: 'vendor-pricing-research',
      toolUseId: 'toolu_011xs',
      parentAgentId: 'a0e92f49a7ff2c1',
      spawnDepth: 1,
    })
    expect(m.isFork).toBe(true)
  })

  it('never throws on a meta that is missing everything', () => {
    const m = parseMeta({})
    expect(m.agentType).toBeNull()
    expect(m.description).toBeNull()
    expect(m.isFork).toBe(false)
  })

  it('never throws on junk', () => {
    expect(() => parseMeta(null)).not.toThrow()
    expect(() => parseMeta('nonsense')).not.toThrow()
    expect(parseMetaText('{not json').agentType).toBeNull()
  })

  it('treats empty strings as absent', () => {
    expect(parseMeta({ description: '' }).description).toBeNull()
  })
})

describe('labelFor', () => {
  const bare: MercMeta = parseMeta({})

  it('prefers the description - it is the human sentence and is always present', () => {
    expect(labelFor(parseMeta({ description: 'Research the NES UI language', name: 'retro' }))).toBe(
      'Research the NES UI language',
    )
  })

  it('falls back to name, then the filename name, then the id', () => {
    expect(labelFor(parseMeta({ name: 'retro-design' }))).toBe('retro-design')
    expect(labelFor(bare, { agentId: 'a1', key: 'k', fileName: 'from-file', kind: 'meta' })).toBe('from-file')
    expect(labelFor(bare, { agentId: 'a70ccf093bf40e686', key: 'k', fileName: null, kind: 'meta' })).toBe(
      'a70ccf093bf40e686',
    )
  })

  it('never returns an empty label', () => {
    expect(labelFor(parseMeta({ description: '   ' }))).toBe('agent')
    expect(labelFor(bare)).toBe('agent')
  })
})

describe('parentRecords - typed notices, from whole envelopes only', () => {
  const ID = 'ac173709894572e30'
  const KEY = 'c173709894572e30'
  const T0 = Date.parse('2026-12-08T02:44:15.503Z')
  const iso = (ms: number) => new Date(ms).toISOString()
  const envelope = (status: string, tool = 'toolu_01VGDrw1lRHZWbRJZBKGcZf2') =>
    `<task-notification>\n<task-id>${ID}</task-id>\n<tool-use-id>${tool}</tool-use-id>\n<output-file>/tmp/tasks/${ID}.output</output-file>\n<status>${status}</status>\n<summary>Agent "x" ${status}</summary>\n</task-notification>`
  const enqueue = (status: string, at = T0, extra: object = {}) =>
    JSON.stringify({ type: 'queue-operation', operation: 'enqueue', timestamp: iso(at), content: envelope(status), ...extra })

  it('reads the status literally, with the call that started the attempt and the report file', () => {
    for (const status of ['completed', 'failed', 'killed', 'stopped']) {
      const [n] = parentRecords(enqueue(status)).notices
      expect(n).toMatchObject({ key: KEY, status, toolUseId: 'toolu_01VGDrw1lRHZWbRJZBKGcZf2', at: T0, outputFile: `/tmp/tasks/${ID}.output`, via: 'enqueue' })
    }
  })

  it('matches the key the filename produces', () => {
    expect(parentRecords(enqueue('completed')).notices[0]!.key).toBe(parseAgentFilename(`agent-${ID}.meta.json`)!.key)
  })

  it('takes a delivery at its producer time (sentAtMs), not when it was delivered', () => {
    const late = JSON.stringify({ type: 'user', timestamp: iso(T0 + 2 * 3600_000), sentAtMs: T0, origin: { kind: 'task-notification' }, message: { role: 'user', content: envelope('failed') } })
    const [n] = parentRecords(late).notices
    expect(n).toMatchObject({ status: 'failed', at: T0, via: 'delivery' })
    // Queued and delivered, it is one event.
    expect(n!.event).toBe(parentRecords(enqueue('failed')).notices[0]!.event)
  })

  it('ignores a queue remove, an attachment, a request blob, a status-less notice and quoted text', () => {
    expect(parentRecords(enqueue('completed', T0, { operation: 'remove' })).notices).toEqual([])
    expect(parentRecords(JSON.stringify({ type: 'attachment', attachment: { type: 'queued_command', prompt: envelope('completed') } })).notices).toEqual([])
    expect(parentRecords(JSON.stringify({ type: 'api-request-blob', message: { content: envelope('completed') } })).notices).toEqual([])
    expect(parentRecords(JSON.stringify({ type: 'queue-operation', operation: 'enqueue', content: `<task-notification><task-id>${ID}</task-id></task-notification>` })).notices).toEqual([])
    const quoted = JSON.stringify({ type: 'user', message: { role: 'user', content: `See this: ${envelope('completed')}` } })
    expect(parentRecords(quoted).notices).toEqual([])
    const inResult = JSON.stringify({ type: 'user', origin: { kind: 'task-notification' }, message: { content: `<task-notification>\n<task-id>abbbbbbbbbbbbbbbb</task-id>\n<status>completed</status>\n<result>${envelope('failed')}</result>\n</task-notification>` } })
    expect(parentRecords(inResult).notices.map((n) => n.key)).toEqual(['bbbbbbbbbbbbbbbb'])
  })

  it('reads launches and foreground results off the Agent call', () => {
    const launched = JSON.stringify({ type: 'user', timestamp: iso(T0), message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_A' }] }, toolUseResult: { status: 'async_launched', agentId: ID, description: 'Unstick it' } })
    expect(parentRecords(launched).launch).toMatchObject({ key: KEY, toolUseId: 'toolu_A', title: 'Unstick it', teammate: false })
    const team = JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_B' }] }, toolUseResult: { status: 'teammate_spawned', agentId: 'am5d-f9b84abb5e714b98', name: 'm5d' } })
    expect(parentRecords(team).launch).toMatchObject({ key: 'f9b84abb5e714b98', teammate: true, name: 'm5d' })
    const done = JSON.stringify({ type: 'user', timestamp: iso(T0), message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_C' }] }, toolUseResult: { status: 'completed', agentId: ID } })
    expect(parentRecords(done).notices[0]).toMatchObject({ status: 'completed', toolUseId: 'toolu_C', via: 'result' })
  })

  it('reads a teammate idle message only from that teammate, and a shutdown only when agreed', () => {
    const msg = (body: object, id = 'm5d') => JSON.stringify({ type: 'user', timestamp: iso(T0), message: { role: 'user', content: `Another Claude session sent a message:\n<teammate-message teammate_id="${id}" color="purple">\n${JSON.stringify(body)}\n</teammate-message>` } })
    expect(parentRecords(msg({ type: 'idle_notification', from: 'm5d', timestamp: iso(T0) })).team).toMatchObject([{ name: 'm5d', kind: 'idle', at: T0 }])
    expect(parentRecords(msg({ type: 'idle_notification', from: 'other' })).team).toEqual([])
    expect(parentRecords(msg({ type: 'shutdown_request', from: 'team-lead' }, 'team-lead')).team).toEqual([])
    expect(parentRecords(msg({ type: 'shutdown_response', approve: true })).team).toMatchObject([{ name: 'm5d', kind: 'shutdown' }])
    expect(parentRecords(msg({ type: 'shutdown_response', approve: false })).team).toEqual([])
  })

  // 2026-12-21: the late delivery is kept as that call's receipt (deliveredAt); the newest notice is unchanged.
  it('keeps the newest notice per helper by producer time; a late delivery of an older event changes only its receipt', () => {
    const f = emptyParentFacts()
    foldParentRecords(f, parentRecords(enqueue('failed', T0)))
    const resumed = JSON.stringify({ type: 'queue-operation', operation: 'enqueue', timestamp: iso(T0 + 3600_000), content: envelope('completed', 'toolu_LATER') })
    foldParentRecords(f, parentRecords(resumed))
    const lateOld = JSON.stringify({ type: 'user', timestamp: iso(T0 + 7200_000), sentAtMs: T0, origin: { kind: 'task-notification' }, message: { content: envelope('failed') } })
    expect(foldParentRecords(f, parentRecords(lateOld))).toBe(true)
    expect(f.notices[KEY]).toMatchObject({ status: 'completed', toolUseId: 'toolu_LATER' })
    expect(f.notices[KEY]!.deliveredAt).toBeUndefined()
    // The older event keeps its producer time and gains when it was delivered (the row's own time).
    expect(Object.values(f.noticesByCall![KEY]!).find((n) => n.status === 'failed')).toMatchObject({ at: T0, deliveredAt: T0 + 7200_000 })
    // Read again, nothing changes.
    expect(foldParentRecords(f, parentRecords(lateOld))).toBe(false)
  })

  it('is empty for anything else', () => {
    expect(parentRecords('just some text')).toEqual({ notices: [], launch: null, team: [] })
    expect(parentRecords('')).toEqual({ notices: [], launch: null, team: [] })
  })
})

describe('a resumed agent - which attempt a notice belongs to', () => {
  const T0 = Date.parse('2026-11-19T23:12:51.593Z')
  const iso = (ms: number) => new Date(ms).toISOString()
  const said = (at: number, content: unknown[], stop: string | null) =>
    ({ type: 'assistant', timestamp: iso(at), message: { stop_reason: stop, content } })
  const prompt = (at: number, text: string, extra: object = {}) => ({ type: 'user', uuid: `u${at}`, timestamp: iso(at), message: { role: 'user', content: text }, ...extra })
  // The handback's result names its call (round 2: the call alone is not a handback).
  const toolResult = (at: number) => ({ type: 'user', timestamp: iso(at), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_hb', content: 'ok' }] }, toolUseResult: { success: true } })
  const handback = (at: number) => said(at, [{ type: 'tool_use', id: 'toolu_hb', name: 'SubagentHandback', input: { message: 'done' } }], 'tool_use')

  it('lastWorkAt is the newest assistant entry or wake, not a tool result', () => {
    const a = activityFromAgentEntries([prompt(T0 - 60_000, 'go'), handback(T0 - 800), toolResult(T0 + 30)])
    expect(a.lastWorkAt).toBe(T0 - 800)
    expect(a.handedBack).toBe(true)
    expect(a.prompted).toBe(false)
  })

  it('a new assignment after a handback or end_turn is not the end of this run', () => {
    for (const end of [handback(T0 - 800), said(T0 - 800, [{ type: 'text', text: 'done' }], 'end_turn')]) {
      const a = activityFromAgentEntries([end, toolResult(T0 + 30), prompt(T0 + 38_000, 'more')])
      expect(a.prompted).toBe(true)
      expect(a.atRest).toBe(false)
      expect(a.handedBack).toBe(false)
      expect(a.currentTool).toBeNull()
      expect(a.lastWorkAt).toBe(T0 + 38_000)
      expect(a.wakeId).toBe(`u${T0 + 38_000}`)
    }
  })

  it('a resume as a coordinator message wakes it; an image companion or a reminder does not', () => {
    const base = [prompt(T0, 'go'), said(T0 + 1000, [{ type: 'text', text: 'ok' }], 'end_turn')]
    expect(activityFromAgentEntries([...base, prompt(T0 + 5000, 'The coordinator sent a message', { isMeta: true, origin: { kind: 'coordinator' } })]).prompted).toBe(true)
    expect(activityFromAgentEntries([...base, prompt(T0 + 5000, '[Image: original 10x10]', { isMeta: true, turnCompanion: true })]).prompted).toBe(false)
    expect(activityFromAgentEntries([...base, prompt(T0 + 5000, '<system-reminder>\nOther agents')]).prompted).toBe(false)
    expect(activityFromAgentEntries([...base, prompt(T0 + 5000, 'nudge', { isMeta: true })]).prompted).toBe(false)
  })

  it('the answer clears the assignment', () => {
    const a = activityFromAgentEntries([handback(T0 - 800), prompt(T0 + 38_000, 'more'), said(T0 + 46_000, [{ type: 'tool_use', name: 'Bash' }], 'tool_use')])
    expect(a.prompted).toBe(false)
    expect(a.currentTool).toBe('Bash')
    expect(a.lastWorkAt).toBe(T0 + 46_000)
  })

  it('a notice belongs to the attempt only when no wake or answer is newer, with no grace (K1 swallowed 2 s)', () => {
    const run = activityFromAgentEntries([prompt(T0 - 60_000, 'go'), handback(T0 - 800)])
    expect(belongsToAttempt(T0, run)).toBe(true)
    const resumed = activityFromAgentEntries([prompt(T0 - 60_000, 'go'), handback(T0 - 800), prompt(T0 + 1, 'more')])
    expect(belongsToAttempt(T0, resumed)).toBe(false)
    expect(belongsToAttempt(T0 + 1, resumed)).toBe(true)
    // A notice older than the newest answer is from before it.
    expect(belongsToAttempt(T0 - 900, run)).toBe(false)
  })

  it('a resume with no timestamp keeps no stale completion', () => {
    const a = activityFromAgentEntries([prompt(T0 - 60_000, 'go'), handback(T0 - 800), { type: 'user', uuid: 'late', message: { content: 'more' } }])
    expect(belongsToAttempt(T0, a)).toBe(false)
    // The record's only attempt, read from its top, is placed though.
    const only = activityFromAgentEntries([{ type: 'user', uuid: 'first', message: { content: 'go' } }, said(T0 - 800, [{ type: 'text', text: 'x' }], 'tool_use')])
    expect(belongsToAttempt(T0, only)).toBe(true)
  })

  it('with no work entry in the slice, the newest entry of any kind', () => {
    expect(activityFromAgentEntries([toolResult(T0 + 50_000)]).lastWorkAt).toBe(T0 + 50_000)
    expect(activityFromAgentEntries([{ type: 'assistant', message: { stop_reason: 'end_turn', content: [] } }]).lastWorkAt).toBeNull()
  })

  it('a teammate - never announced - is IDLE when it comes to rest, not DONE', () => {
    const a = activityFromAgentEntries([prompt(T0, 'task'), said(T0 + 5_000, [{ type: 'text', text: 'ok' }], 'end_turn')])
    const v = helperVerdict({ teammate: true, hasOutput: true, activity: a, notice: null, metaFinished: false, metaWrittenMs: null, lastWriteMs: T0 + 5_000, agentSince: T0 - 1 })
    expect(v.state).toBe('idle')
    expect(v.attempt).toBe(`uuid:u${T0}`)
  })
})

describe('mercStateFrom - the four lifecycle states', () => {
  const base = { hasMeta: true, hasOutput: false, announcedDone: false, atRest: false, reportSeen: false }

  it('JOINS when meta.json has appeared but nothing has been written', () => {
    expect(mercStateFrom(base)).toBe('joined')
  })

  it('WORKING once the agent transcript is producing', () => {
    expect(mercStateFrom({ ...base, hasOutput: true })).toBe('working')
  })

  it('PAID when the parent transcript announces it', () => {
    expect(mercStateFrom({ ...base, hasOutput: true, announcedDone: true })).toBe('paid')
  })

  it('STAYS DONE once the report has been read - reading is not leaving', () => {
    expect(mercStateFrom({ ...base, hasOutput: true, announcedDone: true, reportSeen: true })).toBe('paid')
  })

  it('is DONE when its meta says finished, whatever its last entry was', () => {
    expect(mercStateFrom({ ...base, hasOutput: true, metaFinished: true })).toBe('paid')
  })

  it('is DONE when it handed its answer back, though that is a tool call', () => {
    expect(mercStateFrom({ ...base, hasOutput: true, handedBack: true })).toBe('paid')
  })

  it('treats completion as outranking activity - a finished agent still has a transcript', () => {
    expect(mercStateFrom({ ...base, hasOutput: true, announcedDone: true })).toBe('paid')
  })

  // Teammates NEVER emit a task-notification: no real one did. Without the
  // at-rest path every teammate would sit in `working` for the life of the app.
  it('PAYS a teammate that came to rest, with no notification in sight', () => {
    expect(mercStateFrom({ ...base, hasOutput: true, announcedDone: false, atRest: true })).toBe('paid')
  })

  it('keeps a teammate WORKING while it is still mid-turn', () => {
    expect(mercStateFrom({ ...base, hasOutput: true, announcedDone: false, atRest: false })).toBe('working')
  })

  it('accepts either completion signal, and both together', () => {
    expect(mercStateFrom({ ...base, hasOutput: true, announcedDone: true, atRest: true })).toBe('paid')
  })

  it('is gone when there is no meta at all', () => {
    expect(mercStateFrom({ ...base, hasMeta: false })).toBe('left')
  })
})

describe('activityFromAgentEntries', () => {
  const entries = [
    { type: 'assistant', message: { usage: { input_tokens: 10, output_tokens: 20 }, content: [{ type: 'tool_use', name: 'Read' }] } },
    { type: 'user', message: { content: 'ignored' } },
    { type: 'assistant', message: { usage: { input_tokens: 5, output_tokens: 13 }, content: [{ type: 'tool_use', name: 'WebFetch' }] } },
  ]

  it('shows the NEWEST tool call, not a history', () => {
    expect(activityFromAgentEntries(entries).currentTool).toBe('WebFetch')
  })

  it('accumulates tokens across the run', () => {
    expect(activityFromAgentEntries(entries).tokens).toBe(48)
  })

  it('reports the newest stop_reason and whether the merc is at rest', () => {
    const working = activityFromAgentEntries([
      { type: 'assistant', message: { stop_reason: 'tool_use', content: [{ type: 'tool_use', name: 'Read' }] } },
    ])
    expect(working.atRest).toBe(false)
    expect(working.stopReason).toBe('tool_use')

    const done = activityFromAgentEntries([
      { type: 'assistant', message: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'report' }] } },
    ])
    expect(done.atRest).toBe(true)
  })

  it('clears the tool line once the agent stops calling tools', () => {
    const a = activityFromAgentEntries([
      { type: 'assistant', message: { stop_reason: 'tool_use', content: [{ type: 'tool_use', name: 'Read' }] } },
      { type: 'assistant', message: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'done' }] } },
    ])
    expect(a.currentTool).toBeNull()
    expect(a.atRest).toBe(true)
  })

  it('is not at rest when it has produced nothing yet', () => {
    expect(activityFromAgentEntries([]).atRest).toBe(false)
    expect(activityFromAgentEntries([{ type: 'user', message: {} }]).atRest).toBe(false)
  })

  it('copes with an agent that has only produced text', () => {
    const a = activityFromAgentEntries([{ type: 'assistant', message: { content: [{ type: 'text', text: 'hi' }] } }])
    expect(a.currentTool).toBeNull()
    expect(a.tokens).toBe(0)
  })

  it('never throws on malformed entries', () => {
    expect(() => activityFromAgentEntries([null, 'x', 42, {}] as unknown[])).not.toThrow()
    expect(activityFromAgentEntries([] as unknown[]).tokens).toBe(0)
    expect(activityFromAgentEntries(null as unknown as unknown[]).currentTool).toBeNull()
  })
})

describe('buildMerc', () => {
  const file = parseAgentFilename('agent-aretro-design-3be36b919b82d6db.meta.json')!
  const meta = parseMeta({ agentType: 'general-purpose', description: 'Research the NES UI language', model: 'claude-fable-5' })

  it('assembles a working row', () => {
    const m = buildMerc({
      file,
      meta,
      signals: { hasMeta: true, hasOutput: true, announcedDone: false, atRest: false, reportSeen: false },
      activity: { currentTool: 'WebFetch', tokens: 48_000, stopReason: 'tool_use', atRest: false, trailingText: false, handedBack: false },
    })
    expect(m.label).toBe('Research the NES UI language')
    expect(m.state).toBe('working')
    expect(m.currentTool).toBe('WebFetch')
    expect(m.hasReport).toBe(false)
  })

  it('drops the live tool line once the merc is no longer working', () => {
    const m = buildMerc({
      file,
      meta,
      signals: { hasMeta: true, hasOutput: true, announcedDone: true, atRest: false, reportSeen: false },
      activity: { currentTool: 'WebFetch', tokens: 74_000, stopReason: 'end_turn', atRest: true, trailingText: false, handedBack: false },
    })
    expect(m.state).toBe('paid')
    expect(m.currentTool).toBeNull()
    expect(m.hasReport).toBe(true)
  })
})

describe('what a merc runs on', () => {
  const file = parseAgentFilename('agent-ashells-build-a00ab9d1deef38cb.meta.json')!
  // The meta asks for an alias; the record says what answered. Shapes from a real pair on disk.
  const meta = parseMeta({ agentType: 'shells-build', description: 'Build background shells feature', model: 'opus' })
  const turn = (model: string, effort?: string) => ({
    type: 'assistant', isSidechain: true, ...(effort ? { effort, perTurnEffort: effort } : {}),
    message: { model, usage: { input_tokens: 2, output_tokens: 94 }, content: [{ type: 'text', text: 'ok' }] },
  })
  const signals = { hasMeta: true, hasOutput: true, announcedDone: false, atRest: false, reportSeen: false }

  it('takes the ANSWERED model and the effort from the newest turn, over the meta alias', () => {
    const activity = activityFromAgentEntries([turn('claude-sonnet-4-5', 'low'), { type: 'user', message: {} }, turn('claude-opus-5-5', 'medium')])
    expect(activity).toMatchObject({ model: 'claude-opus-5-5', effort: 'medium' })
    expect(buildMerc({ file, meta, signals, activity })).toMatchObject({ model: 'claude-opus-5-5', effort: 'medium' })
  })
  it('keeps whatever name the endpoint answered with', () => {
    expect(activityFromAgentEntries([turn('qwen3-coder-local', 'high')])).toMatchObject({ model: 'qwen3-coder-local', effort: 'high' })
  })
  it('a synthetic turn does not overwrite the model that last answered', () => {
    expect(activityFromAgentEntries([turn('claude-opus-5-5', 'medium'), turn('<synthetic>')]).model).toBe('claude-opus-5-5')
  })
  it('falls back to the meta only before any turn has been read', () => {
    const m = buildMerc({ file, meta, signals: { ...signals, hasOutput: false }, activity: activityFromAgentEntries([]) })
    expect(m).toMatchObject({ model: 'opus', effort: null })
    expect(buildMerc({ file, meta, signals })).toMatchObject({ model: 'opus', effort: null })
  })
})

// --- rail assembly ------------------------------------------------------

function merc(label: string, state: Mercenary['state']): Mercenary {
  return { agentId: label, label, agentType: null, model: null, state, currentTool: null, tokens: 0, hasReport: false }
}

describe('sortMercs', () => {
  it('puts live work first and ghosts last', () => {
    const sorted = sortMercs([merc('d', 'left'), merc('c', 'paid'), merc('a', 'working'), merc('b', 'joined')])
    expect(sorted.map((m) => m.label)).toEqual(['a', 'b', 'c', 'd'])
  })

  it('does not mutate its input', () => {
    const input = [merc('x', 'left'), merc('y', 'working')]
    sortMercs(input)
    expect(input[0]!.label).toBe('x')
  })
})

describe('railBand - the scale guard', () => {
  const many = ['a', 'b', 'c', 'd', 'e', 'f'].map((l) => merc(l, 'working'))

  it('shows nothing at all for an unfocused session', () => {
    const band = railBand(many, { focused: false })
    expect(band.rows).toHaveLength(0)
    expect(band.overflow).toBe(0)
  })

  it('caps the focused band and reports the overflow', () => {
    const band = railBand(many, { focused: true })
    expect(band.rows).toHaveLength(BAND_CAP)
    expect(band.overflow).toBe(2)
  })

  it('has no overflow when everything fits', () => {
    const band = railBand(many.slice(0, 2), { focused: true })
    expect(band.rows).toHaveLength(2)
    expect(band.overflow).toBe(0)
  })

  it('handles a session with no mercs', () => {
    expect(railBand([], { focused: true })).toEqual({ rows: [], overflow: 0, done: 0, doneTokens: 0, open: true })
  })
})

/**
 * The band shows what is HAPPENING; what has finished is a footnote.
 *
 * The case that forced it: a session that had hired sixty subagents and
 * finished fifty-eight of them spent its whole band on history, and the two
 * that were running were somewhere below the fold.
 */
describe('railBand - running rows, finished summarised', () => {
  const merc = (id: string, state: Mercenary['state'], tokens = 1000): Mercenary => ({
    agentId: id,
    label: id,
    agentType: null,
    model: null,
    state,
    currentTool: null,
    tokens,
    hasReport: false,
  })

  it('gives every runner a row and collapses the finished ones', () => {
    const mercs = [
      merc('a', 'working'),
      merc('b', 'joined'),
      ...Array.from({ length: 12 }, (_, i) => merc(`old${i}`, 'paid', 2000)),
    ]
    const band = railBand(mercs, { focused: true, cap: 4 })
    expect(band.rows.map((m) => m.agentId)).toEqual(['a', 'b'])
    expect(band.overflow).toBe(0)
    expect(band.done).toBe(12)
    expect(band.doneTokens).toBe(24_000)
  })

  it('caps the RUNNERS, not the history', () => {
    const mercs = Array.from({ length: 9 }, (_, i) => merc(`r${i}`, 'working'))
    const band = railBand(mercs, { focused: true, cap: 4 })
    expect(band.rows).toHaveLength(4)
    expect(band.overflow).toBe(5)
    expect(band.done).toBe(0)
  })

  it('leaves a gone merc (record deleted) out of the done line', () => {
    const band = railBand([merc('gone', 'left'), merc('paid', 'paid')], { focused: true })
    expect(band.rows).toEqual([])
    expect(band.done).toBe(1)
  })

  it('in full, lists every RUNNING one and still folds the finished ones', () => {
    const mercs = [merc('a', 'working'), merc('b', 'paid'), ...Array.from({ length: 6 }, (_, i) => merc(`r${i}`, 'working'))]
    const band = railBand(mercs, { focused: true, expanded: true, cap: 4 })
    expect(band.rows).toHaveLength(7)
    expect(band.rows.every((m) => m.state === 'working')).toBe(true)
    expect(band.overflow).toBe(0)
    expect(band.done).toBe(1)
  })

  it('says nothing at all in NONE, whatever has run', () => {
    const band = railBand([merc('a', 'working'), merc('b', 'paid')], { focused: true, mode: 'none' })
    expect(band).toEqual({ rows: [], overflow: 0, done: 0, doneTokens: 0, open: false })
  })
})

describe('formatTokens', () => {
  it('is the K the quest card already prints', () => {
    expect(formatTokens(24_000)).toBe('24K TOK')
    expect(formatTokens(1500)).toBe('2K TOK')
    expect(formatTokens(800)).toBe('800 TOK')
  })

  it('goes to M, because a summary of fifty subagents reaches seven figures', () => {
    // "1400K" is not a number anybody reads as a quantity.
    expect(formatTokens(1_400_000)).toBe('1.4M TOK')
    expect(formatTokens(12_000_000)).toBe('12M TOK')
  })

  it('says zero rather than nonsense', () => {
    expect(formatTokens(0)).toBe('0 TOK')
    expect(formatTokens(Number.NaN)).toBe('0 TOK')
    expect(formatTokens(-5)).toBe('0 TOK')
  })
})

describe('counting', () => {
  it('a departed merc no longer occupies a slot', () => {
    expect(isLive(merc('x', 'left'))).toBe(false)
    expect(isLive(merc('x', 'paid'))).toBe(true)
  })

  it('counts live mercs for the per-session chip', () => {
    expect(liveMercCount([merc('a', 'working'), merc('b', 'paid'), merc('c', 'left')])).toBe(2)
    expect(runningMercCount([merc('a', 'working'), merc('b', 'joined'), merc('c', 'paid'), merc('d', 'left')])).toBe(2)
    expect(runningMercCount([merc('a', 'paid'), merc('b', 'paid')])).toBe(0)
  })

  it('MERCS counts the RUNNING ones across EVERY session, not just the focused one', () => {
    const sessions = [
      { mercs: [merc('a', 'working'), merc('b', 'joined')] },
      { mercs: [merc('c', 'paid')] },
      { mercs: [merc('d', 'left')] },
      { mercs: [] },
    ]
    expect(globalMercCount(sessions)).toBe(2)
  })

  it('is zero, not a crash, with no sessions', () => {
    expect(globalMercCount([])).toBe(0)
    expect(globalMercCount(null as never)).toBe(0)
    expect(globalMercCount([{ mercs: undefined as never }])).toBe(0)
  })
})

describe('railBand - expanding past the cap', () => {
  const many = Array.from({ length: 7 }, (_, i) => ({
    agentId: `a${i}`, label: `task ${i}`, agentType: null, model: null,
    state: 'working' as const, currentTool: null, tokens: 0, hasReport: false,
  }))

  it('still caps by default - the rail must not grow unasked', () => {
    const band = railBand(many, { focused: true })
    expect(band.rows).toHaveLength(BAND_CAP)
    expect(band.overflow).toBe(3)
  })

  it('shows every mercenary once asked, with nothing withheld', () => {
    const band = railBand(many, { focused: true, expanded: true })
    expect(band.rows).toHaveLength(7)
    expect(band.overflow).toBe(0)
  })

  it('NONE closes the focused band too', () => {
    // The reported bug. The focus rule sat BELOW the column control, so a rail
    // set to NONE still unrolled the session you were looking at - a switch that
    // visibly fails at the one thing it says, which is worse than no switch.
    expect(railBand(many, { focused: true, mode: 'none' }).rows).toEqual([])
    expect(railBand(many, { focused: true, mode: 'none', expanded: true }).rows).toEqual([])
  })

  it('ALL opens every session, focused or not - but still caps each band', () => {
    // ALL is about WHICH SESSIONS, not how many rows. It used to mean both, and
    // five sessions with sixty-three subagents between them drew a rail eleven
    // screens deep with no way to reach the second project.
    const cap = 4
    expect(railBand(many, { focused: false, mode: 'all', cap }).rows).toHaveLength(cap)
    expect(railBand(many, { focused: true, mode: 'all', cap }).rows).toHaveLength(cap)
    expect(railBand(many, { focused: false, mode: 'all', cap }).overflow).toBe(many.length - cap)
  })

  it('a card asked for in full beats whatever the column is set to', () => {
    // The one gesture that names a single session has to win, in every mode.
    for (const mode of ['all', 'active'] as const) {
      for (const focused of [true, false]) {
        const band = railBand(many, { focused, mode, expanded: true })
        expect(band.rows).toHaveLength(many.length)
        expect(band.overflow).toBe(0)
      }
    }
  })

  it('ACTIVE is the default, and is the old behaviour exactly', () => {
    expect(railBand(many, { focused: false })).toEqual(railBand(many, { focused: false, mode: 'active' }))
    expect(railBand(many, { focused: true })).toEqual(railBand(many, { focused: true, mode: 'active' }))
    expect(railBand(many, { focused: false, mode: 'active' }).rows).toEqual([])
    expect(railBand(many, { focused: true, mode: 'active' }).overflow).toBeGreaterThan(0)
  })

  it('an unfocused session opens too when it is expanded', () => {
    // REVERSED, deliberately. Expansion used to lift only the cap, so EXPAND ALL
    // could not do the one thing its name promises - the ten sessions you are
    // not looking at stayed shut, and "show me everything" meant "show me
    // everything about the session I am already reading".
    //
    // Both guards exist to stop a busy board pushing the party off screen, never
    // to withhold rows from a reader who asked, and this is that reader asking.
    expect(railBand(many, { focused: false, expanded: true }).rows).toHaveLength(many.length)
  })

  it('still shows nothing for an unfocused session that was NOT expanded', () => {
    // The default is unchanged: the band is focus-scoped until someone says
    // otherwise, which is what keeps a twelve-pane rail readable.
    expect(railBand(many, { focused: false }).rows).toEqual([])
  })

  it('keeps the same order expanded as collapsed', () => {
    const capped = railBand(many, { focused: true })
    const full = railBand(many, { focused: true, expanded: true })
    expect(full.rows.slice(0, BAND_CAP).map((m) => m.agentId))
      .toEqual(capped.rows.map((m) => m.agentId))
  })
})

describe('questGroups - what the quest log lists', () => {
  const sess = (id: string, slot: number, title: string, states: Mercenary['state'][]) => ({
    id, slot, title,
    mercs: states.map((st, i) => merc(`${id}-${i}`, st)),
  })
  const board = [
    sess('a', 1, 'harNES', ['working', 'paid', 'joined']),
    sess('b', 2, 'fern', []),
    sess('c', 3, 'atlas', ['working', 'working']),
    sess('d', 4, 'minnows', ['paid', 'left']),
  ]

  it('follows the console on stage, in both modes', () => {
    expect(questGroups(board, 'c', 'active').map((x) => x.sessionId)).toEqual(['c'])
    expect(questGroups(board, 'a', 'all').map((x) => x.sessionId)).toEqual(['a'])
    expect(questGroups(board, 'a', 'all')[0]!.mercs.length).toBe(3)
  })

  it('lists nothing for a selected console with no quests, not the board', () => {
    expect(questGroups(board, 'b', 'all')).toEqual([])
    expect(questGroups(board, 'd', 'active')).toEqual([])
  })

  it('lists the whole board when the selection is not on it', () => {
    expect(questGroups(board, 'gone', 'all').map((x) => x.sessionId)).toEqual(['a', 'c', 'd'])
  })

  it('ACTIVE drops a quest the moment it reports back', () => {
    const g = questGroups(board, null, 'active')
    expect(g.flatMap((x) => x.mercs).every((m) => m.state === 'working' || m.state === 'joined')).toBe(true)
    // A session whose quests have all finished has nothing running to show.
    expect(g.some((x) => x.sessionId === 'd')).toBe(false)
  })

  it('ALL lists every quest, finished ones included, in party order', () => {
    const g = questGroups(board, null, 'all')
    expect(g.map((x) => x.sessionId)).toEqual(['a', 'c', 'd'])
    expect(g.map((x) => x.mercs.length)).toEqual([3, 2, 2])
  })

  it('drops sessions with no quests rather than showing an empty heading', () => {
    // A heading over nothing is a row of type reporting the absence of
    // information, and eleven of them would bury the sessions that have some.
    expect(questGroups(board, null, 'all').some((g) => g.sessionId === 'b')).toBe(false)
    expect(questGroups(board, null, 'active').some((g) => g.sessionId === 'b')).toBe(false)
  })

  it('marks which group is on stage, in both modes', () => {
    for (const mode of ['all', 'active'] as const) {
      const g = questGroups(board, 'c', mode)
      expect(g.find((x) => x.sessionId === 'c')!.active).toBe(true)
      expect(g.some((x) => !x.active)).toBe(false)
    }
  })

  it('ACTIVE with nothing on stage still lists the running quests', () => {
    expect(questGroups(board, null, 'active').map((x) => x.sessionId)).toEqual(['a', 'c'])
  })
})

describe('silence is not an end (helperVerdict)', () => {
  const trailing = { type: 'assistant', timestamp: '2026-12-01T00:00:00Z', message: { stop_reason: null, content: [{ type: 'text', text: 'Report written.' }] } }
  const toolCall = { type: 'assistant', timestamp: '2026-12-01T00:00:00Z', message: { stop_reason: 'tool_use', content: [{ type: 'tool_use', name: 'Read' }] } }
  const at = Date.parse('2026-12-01T00:00:00Z')
  const v = (entries: unknown[], extra: Partial<Parameters<typeof helperVerdict>[0]> = {}) =>
    helperVerdict({ teammate: false, hasOutput: true, activity: activityFromAgentEntries(entries), notice: null, metaFinished: false, metaWrittenMs: null, lastWriteMs: at, agentSince: at - 1, ...extra })

  it('flags a transcript whose newest entry is text with no stop_reason', () => {
    expect(activityFromAgentEntries([toolCall, { type: 'user', message: {} }, trailing]).trailingText).toBe(true)
    expect(activityFromAgentEntries([trailing]).atRest).toBe(false)
  })

  it('does not flag one that ended in a tool call, a rest, or a fresh assignment', () => {
    expect(activityFromAgentEntries([trailing, toolCall]).trailingText).toBe(false)
    expect(activityFromAgentEntries([trailing, { type: 'user', message: {} }]).trailingText).toBe(false)
    const rested = { type: 'assistant', message: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'done' }] } }
    expect(activityFromAgentEntries([rested]).trailingText).toBe(false)
  })

  it('a trailing text, a tool call or an unanswered prompt stays WORKING under a live process, however long', () => {
    expect(v([trailing]).state).toBe('working')
    expect(v([toolCall]).state).toBe('working')
    expect(v([{ type: 'user', timestamp: '2026-12-01T00:00:00Z', message: { content: 'go' } }]).state).toBe('working')
  })

  it('with the process gone and no recorded quit: its session ended, at no invented time', () => {
    const r = v([toolCall], { agentSince: at + 3600_000 })
    expect(r.state).toBe('session-ended')
    expect(r.at).toBe(at)
  })

  it('with a recorded quit covering it: stopped on quit, at the quit', () => {
    const r = v([toolCall], { agentSince: Number.POSITIVE_INFINITY })
    expect(r.state).toBe('session-ended')
    // Covered: the teardown listed this helper's record at work.
    const q = helperVerdict({ teammate: false, hasOutput: true, activity: activityFromAgentEntries([toolCall]), notice: null, metaFinished: false, metaWrittenMs: null, lastWriteMs: at, agentSince: Number.POSITIVE_INFINITY, recordKey: 'k', launchToolUseId: 'call-k' }, [{ at: at + 2000, appStartedAt: at - 3600_000, covered: [{ key: 'k', attempt: 'tool:call-k' }] }])
    expect(q).toMatchObject({ state: 'stopped-on-quit', at: at + 2000 })
    // A teardown that did not list it does not cover it, however close in time.
    const unlisted = helperVerdict({ teammate: false, hasOutput: true, activity: activityFromAgentEntries([toolCall]), notice: null, metaFinished: false, metaWrittenMs: null, lastWriteMs: at, agentSince: Number.POSITIVE_INFINITY, recordKey: 'k' }, [{ at: at + 2000, appStartedAt: at - 3600_000 }])
    expect(unlisted.state).toBe('session-ended')
    // A quit by a harNES that started after the record stopped does not cover it.
    const later = helperVerdict({ teammate: false, hasOutput: true, activity: activityFromAgentEntries([toolCall]), notice: null, metaFinished: false, metaWrittenMs: null, lastWriteMs: at, agentSince: Number.POSITIVE_INFINITY }, [{ at: at + 9000, appStartedAt: at + 5000 }])
    expect(later.state).toBe('session-ended')
  })

  it('a trailing text whose process is gone ended, outcome unknown', () => {
    expect(v([trailing], { agentSince: at + 1 }).state).toBe('ended-unknown')
  })

  it('with the process unknown, nothing is decided by it', () => {
    expect(v([toolCall], { agentSince: null }).state).toBe('working')
  })
})

import { finalMessage, questTree, mercWord, parseMeta as parseMeta2, activityFromAgentEntries as activity2, sortMercs as sort2 } from '@core/subagents'
import type { Mercenary as M2 } from '@shared/types'

const asst = (content: unknown[], stop: string | null = 'end_turn') => ({ type: 'assistant', message: { stop_reason: stop, content } })

describe('finalMessage - what a merc said when it finished', () => {
  it('takes the handback message over any text', () => {
    expect(
      finalMessage([
        asst([{ type: 'text', text: 'Working on it.' }], 'tool_use'),
        asst([{ type: 'tool_use', name: 'SubagentHandback', input: { message: ' All four pages edited. ' } }], 'tool_use'),
      ]),
    ).toBe('All four pages edited.')
  })
  it('falls back to the last text it wrote', () => {
    expect(finalMessage([asst([{ type: 'text', text: 'first' }]), asst([{ type: 'text', text: 'last' }])])).toBe('last')
  })
  it('is null when there is neither, and never throws', () => {
    expect(finalMessage([asst([{ type: 'tool_use', name: 'Bash', input: {} }], 'tool_use')])).toBeNull()
    expect(finalMessage(null as never)).toBeNull()
    expect(finalMessage([null, 3, { type: 'user' }])).toBeNull()
  })
})

describe('the completion signals', () => {
  it('reads Claude Code’s own finished flag', () => {
    expect(parseMeta2({ finished: true }).finished).toBe(true)
    expect(parseMeta2({}).finished).toBe(false)
  })
  it('sees a handback as handing back once its call has a successful result, never the call alone', () => {
    const call = asst([{ type: 'tool_use', id: 'toolu_h', name: 'SubagentHandback', input: {} }], 'tool_use')
    expect(activity2([call]).handedBack).toBe(false)
    expect(activity2([call, { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_h', content: 'ok' }] }, toolUseResult: { success: true } }]).handedBack).toBe(true)
    expect(activity2([asst([{ type: 'tool_use', name: 'Bash', input: {} }], 'tool_use')]).handedBack).toBe(false)
  })
})

const q = (id: string, state: M2['state'], over: Partial<M2> = {}): M2 => ({
  agentId: `a${id}`, label: id, agentType: null, model: null, state, currentTool: null, tokens: 0, hasReport: state === 'paid', ...over,
})

describe('mercWord - one set of words', () => {
  it('names each state the same way everywhere', () => {
    expect(['joined', 'working', 'paid', 'left'].map((s) => mercWord({ state: s as M2['state'] }))).toEqual(['STARTING', 'WORKING', '✓ DONE', 'GONE'])
  })
})

describe('sortMercs - finished newest first', () => {
  it('keeps running ones in arrival order and puts the newest finished first', () => {
    const out = sort2([q('1', 'paid', { finishedAt: 10 }), q('2', 'working'), q('3', 'paid', { finishedAt: 30 }), q('4', 'working')])
    expect(out.map((m) => m.label)).toEqual(['2', '4', '3', '1'])
  })
})

describe('questTree - hired by a merc, listed under it', () => {
  it('folds children under their parent and grandchildren under the top ancestor', () => {
    const tree = questTree([
      q('0000000000000001', 'working'),
      q('0000000000000002', 'paid', { parentKey: '0000000000000001' }),
      q('0000000000000003', 'paid', { parentKey: '0000000000000002' }),
      q('0000000000000004', 'paid'),
    ])
    expect(tree.map((n) => n.merc.label)).toEqual(['0000000000000001', '0000000000000004'])
    expect(tree[0]!.children.map((m) => m.label)).toEqual(['0000000000000002', '0000000000000003'])
  })
  it('keeps a merc whose parent is not listed at the top, and survives a loop', () => {
    const tree = questTree([
      q('000000000000000a', 'paid', { parentKey: 'ffffffffffffffff' }),
      q('000000000000000b', 'paid', { parentKey: '000000000000000c' }),
      q('000000000000000c', 'paid', { parentKey: '000000000000000b' }),
    ])
    expect(tree.map((n) => n.merc.label).sort()).toEqual(['000000000000000a', '000000000000000b', '000000000000000c'])
  })
})

import { questJournal, helpersWord, firstRequest, ASKED_MAX } from '@core/subagents'

describe('questJournal - one journal per pane, by what asks something of you', () => {
  const own = [
    q('0000000000000001', 'paid', { finishedAt: 100 }),
    q('0000000000000002', 'working'),
    q('0000000000000003', 'paid', { finishedAt: 300 }),
  ]
  const camp = [
    q('00000000000000c1', 'working'),
    q('00000000000000c2', 'left', { finishedAt: 250 }),
    q('00000000000000c3', 'paid', { finishedAt: 200 }),
  ]
  const journal = questJournal([
    { kind: 'own', mercs: own },
    { kind: 'hired', mercs: camp, stalled: (m) => m.state === 'left' },
  ])

  it('lists running quests of every kind together, ahead of everything', () => {
    expect(journal.active.map((e) => [e.kind, e.merc.label])).toEqual([
      ['own', '0000000000000002'],
      ['hired', '00000000000000c1'],
    ])
  })
  it('keeps what stalled apart from what finished', () => {
    expect(journal.stalled.map((e) => e.merc.label)).toEqual(['00000000000000c2'])
  })
  it('orders the finished ones newest first across kinds', () => {
    expect(journal.done.map((e) => e.merc.label)).toEqual(['0000000000000003', '00000000000000c3', '0000000000000001'])
  })
  it('a finished quest with a helper still running is active, with its helpers', () => {
    const j = questJournal([
      { kind: 'own', mercs: [q('000000000000000a', 'paid', { finishedAt: 5 }), q('000000000000000b', 'working', { parentKey: '000000000000000a' })] },
    ])
    expect(j.done).toEqual([])
    expect(j.active.map((e) => [e.merc.label, e.children.length])).toEqual([['000000000000000a', 1]])
  })
  it('a pane with no stalled rule has nothing stalled: GONE is history', () => {
    expect(questJournal([{ kind: 'own', mercs: [q('000000000000000d', 'left')] }]).done).toHaveLength(1)
  })
})

describe('helpersWord - the fold under a quest that hired', () => {
  it('counts them, and says how many are still working', () => {
    expect(helpersWord([q('1', 'paid')])).toBe('1 HELPER')
    expect(helpersWord([q('1', 'paid'), q('2', 'left')])).toBe('2 HELPERS')
    expect(helpersWord([q('1', 'paid'), q('2', 'working'), q('3', 'joined'), q('4', 'paid')])).toBe('4 HELPERS\u20032\u00a0WORKING')
  })
})

describe('firstRequest - what a merc was asked', () => {
  it('is the first thing said to it, as text or as blocks', () => {
    expect(firstRequest([{ type: 'user', message: { content: '  Fetch the ranking.  ' } }, { type: 'user', message: { content: 'later' } }])).toBe('Fetch the ranking.')
    expect(firstRequest([asst([{ type: 'text', text: 'hi' }]), { type: 'user', message: { content: [{ type: 'text', text: 'Read A' }, { type: 'text', text: 'then B' }] } }])).toBe('Read A\nthen B')
  })
  it('skips entries with nothing said, and is capped', () => {
    expect(firstRequest([{ type: 'user', message: { content: [{ type: 'tool_result', content: 'x' }] } }])).toBeNull()
    expect(firstRequest([{ type: 'user', message: { content: 'x'.repeat(ASKED_MAX + 50) } }])).toHaveLength(ASKED_MAX)
    expect(firstRequest('nope' as never)).toBeNull()
  })
})

import { journalOfKind } from '@core/subagents'

describe('journalOfKind - the legend shows one kind at a time', () => {
  const journal = questJournal([
    { kind: 'own', mercs: [q('0000000000000001', 'working'), q('0000000000000002', 'paid', { finishedAt: 1 })] },
    { kind: 'hired', mercs: [q('00000000000000c1', 'working'), q('00000000000000c2', 'left', { finishedAt: 2 })], stalled: (m) => m.state === 'left' },
    { kind: 'shells', mercs: [q('00000000000000d1', 'working'), q('00000000000000d2', 'left', { finishedAt: 3 })], stalled: () => true },
  ])
  const counted = (k: string) => k !== 'shells'
  const kinds = (j: typeof journal) => ({
    active: j.active.map((e) => e.kind),
    stalled: j.stalled.map((e) => e.kind),
    done: j.done.map((e) => e.kind),
  })

  it('with no kind chosen, everything', () => {
    expect(journalOfKind(journal, null, counted)).toBe(journal)
  })
  it('one kind, and the commands, which are never filtered out', () => {
    expect(kinds(journalOfKind(journal, 'hired', counted))).toEqual({ active: ['hired', 'shells'], stalled: ['shells', 'hired'], done: [] })
    expect(kinds(journalOfKind(journal, 'own', counted))).toEqual({ active: ['own', 'shells'], stalled: ['shells'], done: ['own'] })
  })
  it('a shell that stopped is under the middle part, never under DONE', () => {
    expect(journal.done.map((e) => e.kind)).not.toContain('shells')
  })
})
