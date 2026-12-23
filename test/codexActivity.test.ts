import { describe, expect, it } from 'vitest'
import { CODEX, isChildRollout, parseRollout } from '../src/agents/codex'
import { questGroups } from '../src/core/subagents'
import type { FileSystemPort } from '../src/agents/types'

const event = (payload: unknown) => JSON.stringify({ type: 'event_msg', payload })
const item = (value: unknown) => event({ type: 'item_completed', item: value })
const response = (payload: unknown) => JSON.stringify({ type: 'response_item', payload })
const activity = (kind: string, id = 'a') => ({
  type: 'SubAgentActivity', kind, agent_thread_id: id, agent_path: '/root/checks',
})
const rows = (...lines: string[]) => parseRollout(lines.join('\n')).mercs!

describe('Codex subagents on the Quest Log', () => {
  it('maps a legacy start, a modern completion and follow-up onto a single quest', () => {
    const start = event({ ...activity('started'), type: 'sub_agent_activity', model: 'fixture-model' })
    const done = item(activity('completed'))
    expect(rows(start, start)).toMatchObject([{ label: 'checks', state: 'working', model: 'fixture-model' }])
    const mercs = rows(start, done)
    expect(mercs).toMatchObject([{ state: 'paid', model: 'fixture-model', hasReport: false }])
    const group = [{ id: 'parent', slot: 1, title: 'Test', mercs }]
    expect(questGroups(group, 'parent', 'active')).toHaveLength(0)
    expect(questGroups(group, 'parent', 'all')).toHaveLength(1)
    expect(rows(start, done, item(activity('interacted')))).toMatchObject([{ state: 'working' }])
  })

  it('distinguishes a queued message from a new task for a finished agent', () => {
    const ended = item(activity('completed'))
    const send = response({ type: 'function_call', name: 'send_message', call_id: 'queue' })
    const work = response({ type: 'function_call', name: 'followup_task', call_id: 'start' })
    const queued = item({ ...activity('interacted'), id: 'queue' })
    expect(rows(ended, send, queued)[0]?.state).toBe('paid')
    expect(rows(ended, send, queued, work, item({ ...activity('interacted'), id: 'start' }))[0]?.state).toBe('working')
  })

  it('only accepts a classified notification for a known thread', () => {
    const start = item(activity('started'))
    const content = [{ type: 'input_text', text: '<subagent_notification>\n{"agent_path":"/root/checks","status":{"completed":"private"}}\n</subagent_notification>' }]
    const message = { type: 'message', role: 'user', content }
    const marked = response({ ...message, internal_chat_message_metadata_passthrough: {
      content_item_kinds: ['multi_agent.subagent_notification'],
    } })
    expect(rows(marked)).toEqual([])
    expect(rows(start, response(message))[0]?.state).toBe('working')
    expect(rows(start, marked)[0]?.state).toBe('paid')
    expect(JSON.stringify(rows(start, marked))).not.toContain('private')
  })

  it('keeps parallel tasks distinct and surfaces interruptions without a success mark', () => {
    const result = rows(item(activity('started')), item(activity('started', 'b')), item(activity('interrupted')))
    expect(result).toMatchObject([{ agentId: 'b', state: 'working' }, { agentId: 'a', state: 'left', outcome: { state: 'stopped' } }])
  })

  it('reads collaboration TurnItems and never projects private messages onto cards', () => {
    const spawn = item({ type: 'CollabAgentToolCall', tool: 'spawn_agent', prompt: 'private task',
      receiver_agents: [{ thread_id: 'child', agent_nickname: 'Scout', agent_role: 'explorer' }],
      agents_states: { child: 'running' } })
    const wait = item({ type: 'CollabAgentToolCall', tool: 'wait', agents_states: { child: { errored: 'private error' } } })
    const mercs = rows(spawn, wait)
    expect(mercs).toMatchObject([{ label: 'Scout', agentType: 'explorer', state: 'left', outcome: { state: 'failed' } }])
    expect(JSON.stringify(mercs)).not.toContain('private')
  })

  it('joins legacy calls by ID, ignores unrelated results and supports waiting', () => {
    const call = (name: string, id: string) => response({ type: 'function_call', name, call_id: id, arguments: '{}' })
    const output = (id: string, result: unknown) => response({ type: 'function_call_output', call_id: id, output: JSON.stringify(result) })
    const spawn = call('spawn_agent', '1')
    const hired = output('1', { agent_id: 'thread', nickname: 'Watcher' })
    expect(rows(spawn, output('other', { agent_id: 'wrong' }))).toEqual([])
    expect(rows(spawn, output('1', { error: 'no agent' }))).toEqual([])
    expect(rows(spawn, hired, call('wait', '2'), output('2', { status: { thread: { completed: 'reply' } } })))
      .toMatchObject([{ label: 'Watcher', state: 'paid' }])
  })

  it('tolerates a truncated write, null records, malformed statuses and pasted event text', () => {
    expect(rows('null', '[]', '{"type":', event(null), event({ type: 'sub_agent_activity', kind: 'started' }),
      item({ type: 'CollabAgentToolCall', agents_states: { id: null } }),
      response({ type: 'message', role: 'user', text: item(activity('started')) }))).toEqual([])
  })

  it('ignores a child with the same cwd, even with a truncated metadata line', () => {
    const meta = (extra: object) => JSON.stringify({ type: 'session_meta', payload: { cwd: '/work', ...extra } })
    const child = meta({ source: { subagent: { thread_spawn: {} } }, base_instructions: 'x'.repeat(20_000) })
    expect(isChildRollout(child.slice(0, 16_000))).toBe(true)
    expect(isChildRollout(meta({ parent_thread_id: 'parent' }))).toBe(true)
    expect(isChildRollout(meta({ thread_source: 'subagent' }))).toBe(true)
    const fs: FileSystemPort = {
      list: () => ['child','exec','parent'].map(name => ({ name: 'rollout-' + name + '.jsonl', isDir: false })),
      home: () => '/home', join: (...parts) => parts.join('/'), mtime: () => 100,
      head: file => file.includes('child') ? child.slice(0, 16_000) : meta({ source: file.includes('exec') ? 'exec' : 'cli' }),
    }
    const ctx = { cwd: '/work', sessionId: 'pane', configDir: null, startedAt: 50 }
    expect(CODEX.locate(ctx, fs)).toBe('/home/.codex/sessions/rollout-parent.jsonl')
  })
})

describe('the live Codex reader', () => {
  it('keeps a completed task after close and restarts its clock on follow-up', () => {
    const reader = CODEX.reader!()
    const add = (kind: string, sec: number) => reader.feed(JSON.stringify({
      type: 'event_msg', timestamp: new Date(sec * 1000).toISOString(),
      payload: { type: 'item_completed', item: activity(kind) },
    }))
    add('started', 1)
    add('completed', 2)
    reader.feed(event({type:'collab_close_end', receiver_thread_id:'a'}))
    expect(reader.reading().mercs).toMatchObject([{ state: 'paid', startedAt: 1000, finishedAt: 2000 }])
    add('interacted', 3)
    expect(reader.reading().mercs).toMatchObject([{ state: 'working', startedAt: 3000, finishedAt: null }])
  })
  it('matches tool calls across reads without retaining the task or claiming a report', () => {
    const reader = CODEX.reader!()
    reader.feed(response({ type: 'function_call', name: 'spawn_agent', call_id: 'abc',
      arguments: JSON.stringify({ task_name: 'review', message: 'private instructions' }) }))
    expect(reader.reading().mercs).toEqual([])
    reader.feed(response({ type: 'function_call_output', call_id: 'abc', output: '{"agent_id":"child"}' }))
    expect(reader.reading().mercs).toMatchObject([{ label: 'review', state: 'working', hasReport: false, statusOnly: true }])
    expect(JSON.stringify(reader.reading())).not.toContain('private instructions')
  })
})

describe('path-only Codex subagents', () => {
  const call = response({ type: 'function_call', name: 'spawn_agent', call_id: 'spawn' })
  const output = response({ type: 'function_call_output', call_id: 'spawn', output: '{"agent_id":"/root/review"}' })
  const complete = item({ ...activity('completed'), agent_path: '/root/review' })
  it('joins a path-only spawn to a later thread ID: one quest, under the id it was first recorded by', () => {
    expect(rows(call, output)).toMatchObject([{ label: 'review', state: 'working' }])
    expect(rows(call, output, complete)).toMatchObject([{ agentId: '/root/review', label: 'review', state: 'paid' }])
    expect(rows(call, complete, output)).toMatchObject([{ agentId: 'a', label: 'review', state: 'paid' }])
  })
  it('accepts a completion for a known path, ignoring unknown path references', () => {
    const waiting = event({ type: 'collab_waiting_end', statuses: {
      '/root/review': { completed: 'private' }, '/root/other': 'running',
    } })
    expect(rows(call, output, waiting)).toMatchObject([{ label: 'review', state: 'paid' }])
  })
})
