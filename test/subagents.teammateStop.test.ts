/**
 * A TEAMMATE STOPPED IN THE MIDDLE OF A REPLY writes that reply's last line after
 * the stop (0.9 to 35 s on real records). The stop still counts, unless a new
 * delivery started a new run (core/subagents stopStands). Shapes as Claude Code writes them: the
 * lead's row has toolUseResult { message, task_id, task_type: 'in_process_teammate',
 * command: <the description it was spawned with> }; no notice follows; the
 * teammate's own record ends on a refused tool call. All text is invented.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { SessionWatcher } from '../src/main/watcher'
import { emptyParentFacts, foldParentRecords, isParentFacts, isRunning, parentRecords } from '../src/core/subagents'
import { questStanding } from '../src/core/questView'

const SESSION = '11111111-2222-4333-8444-555555555555'
const SLUG = '-Users-owner-demo'
const AGENT = 'builder-0123456789abcdef'
const T = Date.parse('2026-12-21T20:00:00Z')
const iso = (t: number) => new Date(t).toISOString()
let root: string

beforeEach(async () => { vi.useFakeTimers({ toFake: ['Date'] }); root = await fsp.mkdtemp(path.join(os.tmpdir(), 'teammate-stop-')) })
afterEach(async () => { vi.useRealTimers(); await fsp.rm(root, { recursive: true, force: true }) })

async function board(after: Array<Record<string, unknown> & { s: number }>) {
  const dir = path.join(root, SLUG, SESSION, 'subagents')
  await fsp.mkdir(dir, { recursive: true })
  const row = (o: object) => `${JSON.stringify({ sessionId: SESSION, ...o })}\n`
  const stopAt = T + 600_000
  await fsp.writeFile(path.join(root, SLUG, `${SESSION}.jsonl`), [
    row({ type: 'assistant', uuid: 'p1', timestamp: iso(T), message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_spawn', name: 'Agent', input: { description: 'Build the page', name: 'builder' } }] } }),
    row({ type: 'user', uuid: 'p2', timestamp: iso(T + 500), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_spawn', content: 'Spawned successfully.' }] }, toolUseResult: { status: 'teammate_spawned', agentId: AGENT, agent_id: AGENT, name: 'builder', team_name: 'session-1' } }),
    row({ type: 'assistant', uuid: 'p3', timestamp: iso(stopAt - 500), message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_stop', name: 'TaskStop', input: { task_id: 'tabc12345' } }] } }),
    row({ type: 'user', uuid: 'p4', timestamp: iso(stopAt), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_stop', content: '{"message":"Successfully stopped task: tabc12345 (Build the page)","task_id":"tabc12345","task_type":"in_process_teammate","command":"Build the page"}' }] }, toolUseResult: { message: 'Successfully stopped task: tabc12345 (Build the page)', task_id: 'tabc12345', task_type: 'in_process_teammate', command: 'Build the page' } }),
  ].join(''))
  await fsp.writeFile(path.join(dir, `agent-${AGENT}.meta.json`), JSON.stringify({ agentType: 'general-purpose', description: 'Build the page', name: 'builder', taskKind: 'in_process_teammate', teamName: 'session-1' }))
  const file = path.join(dir, `agent-${AGENT}.jsonl`)
  await fsp.writeFile(file, [
    row({ type: 'user', uuid: 'a1', timestamp: iso(T + 1000), message: { role: 'user', content: 'Do the work.' } }),
    row({ type: 'assistant', uuid: 'a2', timestamp: iso(stopAt - 60_000), message: { id: 'm1', role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'toolu_x', name: 'Bash', input: {} }] } }),
    row({ type: 'user', uuid: 'a3', timestamp: iso(stopAt - 30_000), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_x', content: 'x' }] } }),
    ...after.map(({ s: sec, ...o }, i) => row({ uuid: `z${i}`, timestamp: iso(stopAt + sec * 1000), ...o })),
  ].join(''))
  await fsp.utimes(file, stopAt / 1000, stopAt / 1000)
  const now = stopAt + 90 * 60_000
  vi.setSystemTime(now)
  const w = new SessionWatcher(SESSION, SLUG, () => {}, root, null)
  w.setAgentRun(T - 60_000, T - 120_000)
  const m = (await w.read()).mercs.find((x) => x.agentId === AGENT)!
  w.dispose()
  return { m, standing: questStanding(m, now) }
}

const tail = (s: number) => ({ s, type: 'assistant', message: { id: 'm2', role: 'assistant', stop_reason: null, content: [{ type: 'text', text: 'x' }] } })
const delivery = (s: number) => ({ s, type: 'user', message: { role: 'user', content: '<teammate-message teammate_id="team-lead">x</teammate-message>' } })

describe('a teammate stopped with TaskStop in the middle of a reply', () => {
  it.each([0.4, 0.9, 33.2, 34.6])('its last line %s s after the stop: STOPPED, not AT WORK', async (s) => {
    const { m, standing } = await board([tail(s)])
    expect(isRunning(m)).toBe(false)
    expect(m.outcome?.state).toBe('stopped')
    expect(standing).toBe('filed')
  })
  it('one that works on past a minute is AT WORK, whatever time its message carries', async () => {
    expect(isRunning((await board([tail(0.9), delivery(-60), tail(20), tail(110)])).m)).toBe(true)
  })
  it('a new message after the stop is a new run: AT WORK', async () => {
    expect(isRunning((await board([delivery(4), tail(9)])).m)).toBe(true)
    expect(isRunning((await board([tail(0.9), delivery(4), tail(9)])).m)).toBe(true)
  })
})

describe('which teammate a TaskStop means', () => {
  const at = (s: number) => iso(T + s * 1000)
  const call = (id: string, name: string, input: object, s: number) => JSON.stringify({ type: 'assistant', uuid: id, timestamp: at(s), message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } })
  const spawned = (id: string, name: string, s: number) => JSON.stringify({ type: 'user', uuid: `r${id}`, timestamp: at(s), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'x' }] }, toolUseResult: { status: 'teammate_spawned', agentId: `${name}-0123456789abcde${id.slice(-1)}`, name } })
  const stopped = (id: string, s: number) => JSON.stringify({ type: 'user', uuid: `r${id}`, timestamp: at(s), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'x' }] }, toolUseResult: { message: 'Successfully stopped task: tinner001 (Review the page)', task_id: 'tinner001', task_type: 'in_process_teammate', command: 'Review the page' } })
  const mate = (id: string, name: string, s: number, description = 'Review the page') => [call(id, 'Agent', { description, name }, s), spawned(id, name, s + 1)]
  /** Who reads as stopped, by launch id. */
  const who = (...lines: string[]) => {
    const facts = emptyParentFacts()
    for (const l of lines) foldParentRecords(facts, parentRecords(l))
    // Kept between runs as plain data.
    expect(isParentFacts(JSON.parse(JSON.stringify(facts)))).toBe(true)
    return Object.values(facts.launches).filter((l) => facts.teamByLaunch?.[l.key]?.shutdown).map((l) => `${l.name}/${l.toolUseId}`)
  }
  const two = [...mate('c1', 'lena', 0), ...mate('c2', 'mara', 10)]

  it('the one its call names, older or newer, though both share a description', () => {
    expect(who(...two, call('s1', 'TaskStop', { task_id: 'lena' }, 60), stopped('s1', 61))).toEqual(['lena/c1'])
    expect(who(...two, call('s1', 'TaskStop', { task_id: 'mara' }, 60), stopped('s1', 61))).toEqual(['mara/c2'])
    expect(who(...two, call('s1', 'TaskStop', { task_id: 'lena@session-1' }, 60), stopped('s1', 61))).toEqual(['lena/c1'])
    expect(who(...two, call('s1', 'TaskStop', { task_id: 'lena-0123456789abcde1' }, 60), stopped('s1', 61))).toEqual(['lena/c1'])
  })
  it('two stops at once, answered in the other order', () => {
    expect(who(...two, call('s1', 'TaskStop', { task_id: 'lena' }, 60), call('s2', 'TaskStop', { task_id: 'nobody' }, 60), stopped('s2', 61), stopped('s1', 62))).toEqual(['lena/c1'])
  })
  it('the same name launched again: the newest before the stop', () => {
    expect(who(...mate('c1', 'lena', 0), ...mate('c2', 'lena', 10), call('s1', 'TaskStop', { task_id: 'lena' }, 60), stopped('s1', 61), ...mate('c3', 'lena', 90))).toEqual(['lena/c2'])
  })
  it('a name with no launch on record is nobody, never whoever fits the description', () => {
    expect(who(...two, call('s1', 'TaskStop', { task_id: 'rosa' }, 60), stopped('s1', 61))).toEqual([])
    expect(who(...mate('c1', 'lena', 0), call('s1', 'TaskStop', { task_id: 'rosa' }, 60), stopped('s1', 61))).toEqual([])
  })
  it('no name to go by: the description when only one teammate has it, else nobody', () => {
    const inner = call('s1', 'TaskStop', { task_id: 'tinner001' }, 60)
    for (const said of [[], [inner]]) {
      expect(who(...mate('c1', 'lena', 0), ...mate('c2', 'mara', 10, 'Something else'), ...said, stopped('s1', 61))).toEqual(['lena/c1'])
      expect(who(...two, ...said, stopped('s1', 61))).toEqual([])
    }
  })
})
