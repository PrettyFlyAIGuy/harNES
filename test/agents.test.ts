/**
 * The agent layer.
 *
 * The Codex fixtures are shaped from real rollout files, not invented: the
 * nesting of token_count.info.total_token_usage.total_tokens is exactly the sort
 * of thing that is easy to get plausibly wrong and impossible to notice, because
 * a wrong path silently yields "no context" rather than an error.
 */

import { describe, expect, it } from 'vitest'
import { ADAPTERS, DEFAULT_AGENT_ID, getAdapter, agentIds, type FileSystemPort } from '../src/agents'
import { parseRollout, rolloutCwd } from '../src/agents/codex'
import { CLAUDE } from '../src/agents/claude'

const meta = (cwd: string, win: number) =>
  JSON.stringify({ type: 'session_meta', payload: { cwd, context_window: win, model_provider: 'openai' } })
const started = (win?: number) =>
  JSON.stringify({ type: 'event_msg', payload: { type: 'task_started', ...(win ? { model_context_window: win } : {}) } })
const complete = () => JSON.stringify({ type: 'event_msg', payload: { type: 'task_complete' } })
const tokens = (n: number) =>
  JSON.stringify({ type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { total_tokens: n } } } })

describe('the agent registry', () => {
  it('falls back to the flagship rather than throwing on an unknown id', () => {
    // A layout can name an agent a fork removed. Opening to a broken board is a
    // worse answer than opening to the default one.
    expect(getAdapter('nope').id).toBe(DEFAULT_AGENT_ID)
    expect(getAdapter(null).id).toBe(DEFAULT_AGENT_ID)
    expect(getAdapter('codex').id).toBe('codex')
  })

  it('gives every adapter a distinct id, since layouts persist it', () => {
    expect(new Set(agentIds()).size).toBe(ADAPTERS.length)
  })

  it('states whether each agent hires, so the quest log can say the right thing', () => {
    expect(getAdapter('claude').hiresSubagents).toBe(true)
    expect(getAdapter('codex').hiresSubagents).toBe(true)
  })
})

describe('claude launch flags', () => {
  it('names a new session and resumes an old one, never both', () => {
    const fresh = CLAUDE.launch({ sessionId: 'abc', resume: false, model: null })
    expect(fresh.args).toEqual(['--session-id', 'abc'])
    const back = CLAUDE.launch({ sessionId: 'abc', resume: true, model: null })
    expect(back.args).toEqual(['--resume', 'abc'])
  })

  it('adds no model flag when none was chosen', () => {
    // AUTO means "whatever the CLI decides". Writing today's default into
    // harNES would freeze our idea of a value that is not ours to own.
    expect(CLAUDE.launch({ sessionId: 'a', resume: false, model: null }).args)
      .not.toContain('--model')
  })
})

describe('codex rollout parsing', () => {
  it('reads context from the token_count event, not from the message text', () => {
    const r = parseRollout([meta('/p', 121_600), started(), tokens(24_075)].join('\n'))
    expect(r.contextUsed).toBe(24_075)
    expect(r.contextWindow).toBe(121_600)
    expect(r.contextInferred).toBe(false)
  })

  it('takes the LAST token count, because the file is a log', () => {
    const r = parseRollout([meta('/p', 100), tokens(10), tokens(90), tokens(50)].join('\n'))
    expect(r.contextUsed).toBe(50)
  })

  it('prefers the per-turn window, which can change with the model', () => {
    const r = parseRollout([meta('/p', 100), started(272_000)].join('\n'))
    expect(r.contextWindow).toBe(272_000)
  })

  it('counts completed turns, not started ones', () => {
    // A turn in progress has a start and no completion. Counting it makes TASKS
    // jump forward and then back when the turn lands.
    const r = parseRollout([meta('/p', 100), started(), complete(), started()].join('\n'))
    expect(r.tasksCompleted).toBe(1)
  })

  it('reports no subagents for a turn without delegation', () => {
    expect(parseRollout([meta('/p', 100), started()].join('\n')).mercs).toEqual([])
  })

  it('survives a half-written trailing line', () => {
    // A JSONL tail is routinely torn when a watcher fires mid-append.
    const torn = [meta('/p', 100), tokens(42), '{"type":"event_msg","payl'].join('\n')
    expect(parseRollout(torn).contextUsed).toBe(42)
  })

  it('reports nothing rather than guessing when the file is empty', () => {
    const r = parseRollout('')
    expect(r.contextUsed).toBeNull()
    expect(r.tasksCompleted).toBe(0)
  })

  it('finds the cwd from the head of the file', () => {
    expect(rolloutCwd(meta('/Users/you/projects/harNES', 100))).toBe('/Users/you/projects/harNES')
    expect(rolloutCwd('')).toBeNull()
    expect(rolloutCwd('{"type":"session_meta","pay')).toBeNull()
  })
})

describe('codex locate - finding a session nobody could name', () => {
  /** A tree written here rather than on disk. The port is what makes this possible. */
  function fakeFs(files: Record<string, { mtime: number; head: string }>): FileSystemPort {
    const dirs = new Set<string>()
    for (const f of Object.keys(files)) {
      const parts = f.split('/')
      for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join('/'))
    }
    return {
      list: (dir) => {
        const seen = new Map<string, boolean>()
        for (const f of [...Object.keys(files), ...dirs]) {
          if (!f.startsWith(dir + '/')) continue
          const rest = f.slice(dir.length + 1)
          const name = rest.split('/')[0]!
          if (!seen.has(name)) seen.set(name, rest.includes('/') || dirs.has(dir + '/' + name))
        }
        return [...seen].map(([name, isDir]) => ({ name, isDir }))
      },
      mtime: (f) => files[f]?.mtime ?? null,
      head: (f) => files[f]?.head ?? null,
      join: (...p) => p.join('/'),
      home: () => '/home/you',
    }
  }
  const ROOT = '/home/you/.codex/sessions'
  const meta2 = (cwd: string) => JSON.stringify({ type: 'session_meta', payload: { cwd, context_window: 100 } })
  const ctx = (cwd: string, startedAt: number) =>
    ({ cwd, sessionId: 'pane-1', startedAt, configDir: null })

  it('picks the newest rollout recorded in this pane’s directory', () => {
    const fs = fakeFs({
      [`${ROOT}/2026/08/29/rollout-a.jsonl`]: { mtime: 1_000, head: meta2('/work/other') },
      [`${ROOT}/2026/08/29/rollout-b.jsonl`]: { mtime: 3_000, head: meta2('/work/mine') },
      [`${ROOT}/2026/08/29/rollout-c.jsonl`]: { mtime: 2_000, head: meta2('/work/mine') },
    })
    expect(getAdapter('codex').locate(ctx('/work/mine', 0), fs)).toBe(`${ROOT}/2026/08/29/rollout-b.jsonl`)
  })

  it('ignores a rollout written before the pane existed', () => {
    // Otherwise every new pane adopts the last session in that directory and
    // reports someone else's context as its own.
    const fs = fakeFs({
      [`${ROOT}/2026/08/29/rollout-old.jsonl`]: { mtime: 1_000, head: meta2('/work/mine') },
    })
    expect(getAdapter('codex').locate(ctx('/work/mine', 9_000_000), fs)).toBeNull()
  })

  it('returns null rather than guessing when nothing matches', () => {
    const fs = fakeFs({
      [`${ROOT}/2026/08/29/rollout-a.jsonl`]: { mtime: 5_000, head: meta2('/somewhere/else') },
    })
    expect(getAdapter('codex').locate(ctx('/work/mine', 0), fs)).toBeNull()
  })

  it('survives an empty or missing sessions tree', () => {
    expect(getAdapter('codex').locate(ctx('/work/mine', 0), fakeFs({}))).toBeNull()
  })
})

/**
 * The defects found by running the shipping parser over thousands of real rollouts. Every one of them was silent: no error, no empty
 * state, just a pane that never filled in.
 */
describe('codex against what real rollouts actually look like', () => {
  /** A session_meta line shaped like the real thing: cwd early, then bulk. */
  const realMeta = (cwd: string, bulkBytes: number) =>
    JSON.stringify({
      type: 'session_meta',
      payload: {
        session_id: '01a03786-83c6-7d83-879f-f6adfe8f05ef',
        cwd,
        originator: 'codex-tui',
        cli_version: '0.149.1',
        model_provider: 'claude-code-router',
        // What actually made the line enormous: the agent's whole prompt.
        base_instructions: { text: 'x'.repeat(bulkBytes) },
        // AND IT IS AN OBJECT NOW. It used to be the context window as a number.
        context_window: { window_id: '01a03786-9c0c-7268-8a8b-8f28d2520988' },
      },
    })

  it('finds the cwd in a session_meta line the reader had to cut short', () => {
    // THE BUG THIS PINS, and it broke Codex support outright. session_meta now
    // embeds the agent's base instructions, so on real rollouts that first line
    // runs to a median of 7KB and up to 28KB, while the caller reads a head of a
    // few KB. JSON.parse threw on every modern rollout, rolloutCwd returned
    // null, locate matched nothing, and every Codex pane sat with no title, no
    // context gauge and no turn count - for ever, without an error anywhere.
    const head = realMeta('/Users/me/projects/repo', 40_000).slice(0, 16_000)
    expect(() => JSON.parse(head)).toThrow() // the line really is unparseable
    expect(rolloutCwd(head)).toBe('/Users/me/projects/repo')
  })

  it('still prefers the parse when the line arrives whole', () => {
    expect(rolloutCwd(realMeta('/work/here', 10))).toBe('/work/here')
  })

  it('reads a path containing a quote or a backslash', () => {
    const odd = '/Users/me/a "quoted" dir\\deep'
    expect(rolloutCwd(realMeta(odd, 40_000).slice(0, 2_000))).toBe(odd)
  })

  it('refuses a path that is itself cut off, rather than matching the wrong pane', () => {
    // A half path would match a DIFFERENT directory - worse than no answer,
    // because the pane would adopt somebody else's session.
    const cut = realMeta('/Users/me/projects/repo', 0)
    const at = cut.indexOf('/Users/me/projects')
    expect(rolloutCwd(cut.slice(0, at + 10))).toBeNull()
  })

  it('takes the window from the token count, where it lives now', () => {
    // session_meta.context_window is an object in current rollouts, so the only
    // numbers left are on task_started and inside token_count.info.
    const info = JSON.stringify({
      type: 'event_msg',
      payload: {
        type: 'token_count',
        info: {
          total_token_usage: { total_tokens: 24_075 },
          last_token_usage: { total_tokens: 24_075 },
          model_context_window: 121_600,
        },
      },
    })
    const r = parseRollout([realMeta('/w', 10), info].join('\n'))
    expect(r.contextUsed).toBe(24_075)
    expect(r.contextWindow).toBe(121_600)
  })

  it('does not take an object-shaped context_window for a number', () => {
    const r = parseRollout(realMeta('/w', 10))
    expect(r.contextWindow).toBeNull()
  })

  it('names the MODEL, not the provider that routed it', () => {
    // The rail derives a party class from this. Reporting "claude-code-router"
    // named the plumbing and drew a class from it, while the model actually
    // running was a Qwen build - restated per turn, which is where it lives.
    const turn = JSON.stringify({
      type: 'turn_context',
      payload: { turn_id: 't1', cwd: '/w', model: 'lanbox-qwen/qwen3-coder:30b' },
    })
    expect(parseRollout([realMeta('/w', 10), turn].join('\n')).model)
      .toBe('lanbox-qwen/qwen3-coder:30b')
  })

  it('reads the effort the newest turn ran at', () => {
    const turn = (effort: string) => JSON.stringify({ type: 'turn_context', payload: { turn_id: 't', cwd: '/w', model: 'gpt-6-astra', effort } })
    expect(parseRollout([realMeta('/w', 10), turn('low'), turn('medium')].join('\n')).effort).toBe('medium')
    expect(parseRollout(realMeta('/w', 10)).effort).toBeNull()
  })

  it('falls back to the provider when no turn has named a model yet', () => {
    // A session that has not taken a turn still has to say something.
    expect(parseRollout(realMeta('/w', 10)).model).toBe('claude-code-router')
  })
})

/**
 * WHERE A CODEX TURN STANDS, from the rollout's own lifecycle events.
 *
 * Real rollouts (codex-cli 0.149.1) bracket every turn: task_started carries a
 * turn_id, and the turn ends in task_complete - or in turn_aborted when it is
 * interrupted. In between, Codex writes `commentary` messages ("I'll read the
 * files first"). The relay reads a turn's reply the moment it thinks the turn
 * ended, so a reading that cannot tell mid-turn from finished relays the
 * commentary as the report.
 */
describe('codex turn lifecycle', () => {
  const ev = (payload: Record<string, unknown>) => JSON.stringify({ type: 'event_msg', payload })
  const say = (text: string, phase: string) =>
    JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'assistant', phase, content: [{ type: 'output_text', text }] } })
  const head = meta('/p', 100)

  it('a turn in flight has no stop reason, and names the turn', () => {
    const r = parseRollout([head, ev({ type: 'task_started', turn_id: 't1' }), say('Reading the files first.', 'commentary')].join('\n'))
    expect(r.stopReason).toBeNull()
    expect(r.lastTurnId).toBe('t1')
  })

  it('a completed turn ends in end_turn, under its own id', () => {
    const r = parseRollout([head, ev({ type: 'task_started', turn_id: 't1' }), ev({ type: 'task_complete', turn_id: 't1', last_agent_message: 'done' })].join('\n'))
    expect(r.stopReason).toBe('end_turn')
    expect(r.lastTurnId).toBe('t1')
  })

  it('an interrupted turn is not a finished one', () => {
    const r = parseRollout([
      head,
      ev({ type: 'task_started', turn_id: 't1' }), ev({ type: 'task_complete', turn_id: 't1', last_agent_message: 'first' }),
      ev({ type: 'task_started', turn_id: 't2' }), ev({ type: 'turn_aborted', turn_id: 't2', reason: 'interrupted' }),
    ].join('\n'))
    expect(r.stopReason).toBe('interrupted')
    expect(r.lastTurnId).toBe('t2')
  })

  it('reports no lifecycle at all before the first turn', () => {
    const r = parseRollout(head)
    expect(r.stopReason).toBeNull()
    expect(r.lastTurnId).toBeNull()
  })
})

it('uses the latest Codex context after compaction, even when lifetime tokens exceed the window', () => {
  const count = (n: number) => JSON.stringify({ type: 'event_msg', payload: { type: 'token_count', info: {
    total_token_usage: { total_tokens: 890_000 }, last_token_usage: { total_tokens: n }, model_context_window: 121_600,
  } } })
  expect(parseRollout([count(100_000), count(24_075)].join('\n')).contextUsed).toBe(24_075)
})
