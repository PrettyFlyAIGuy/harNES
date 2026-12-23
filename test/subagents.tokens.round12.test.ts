/**
 * ROUND 12: A HELPER'S TOKENS, ONCE PER ASSISTANT MESSAGE, AND NO TOTAL FROM
 * PART OF ONE.
 *
 * Claude Code writes one row per content block of a message and repeats the
 * message's usage on each row (one real record: 100 assistant rows for 52
 * message ids, 109,846 summed per row against 54,729 per message). A streamed
 * message's earlier rows carry a partial output count; its last row the final
 * one (output 9, 9, 255 on one message). The fold now counts
 * each message id once, by its last row, and resumes across a checkpoint
 * without counting a message twice. And a helper whose count is not its whole
 * record's (read from its tail, or drawn from a saved record) makes any summed
 * figure none, never an undercount shown as a total.
 */
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { vi } from 'vitest'

vi.mock('../src/main/pty', () => ({ ptyPid: () => null, processStarts: async () => new Map() }))

import { doneLineTitle, emptyAgentFacts, foldAgentEntries, isAgentFacts, mercTally, railBand, sumTokens } from '../src/core/subagents'
import { TAIL_BYTES } from '../src/core/transcript'
import { QuestStore } from '../src/main/quests'
import { SessionWatcher } from '../src/main/watcher'
import type { Mercenary } from '@shared/types'

const T0 = Date.parse('2026-12-01T10:00:00Z')
const at = (ms: number) => new Date(T0 + ms).toISOString()
/** One content-block row of message `id`, carrying the message's usage as Claude Code writes it. */
const row = (id: string, ms: number, input: number, output: number, block: object = { type: 'text', text: 'Placeholder' }, stop: string | null = null) => ({
  type: 'assistant', uuid: `${id}-${ms}`, timestamp: at(ms),
  message: { id, role: 'assistant', model: 'claude-opus-5-5', stop_reason: stop, content: [block], usage: { input_tokens: input, output_tokens: output, cache_read_input_tokens: 50_000 } },
})
const prompt = { type: 'user', uuid: 'w1', timestamp: at(0), message: { role: 'user', content: 'Placeholder task' } }

describe('tokens once per assistant message id', () => {
  it('repeated content-block rows of one message count once, by the last row (the final output count)', () => {
    const f = foldAgentEntries(emptyAgentFacts(true), [
      prompt,
      row('msg_a', 10, 2, 9, { type: 'thinking', thinking: '' }),
      row('msg_a', 11, 2, 9, { type: 'text', text: 'Placeholder' }),
      row('msg_a', 12, 2, 255, { type: 'tool_use', id: 't1', name: 'Read', input: {} }, 'tool_use'),
      { type: 'user', uuid: 'r1', timestamp: at(13), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'x' }] } },
      row('msg_b', 20, 3, 40),
      row('msg_b', 21, 3, 40, { type: 'text', text: 'Done' }, 'end_turn'),
    ])
    expect(f.tokens).toBe(2 + 255 + 3 + 40)
  })

  it('a message whose rows straddle a checkpoint is not counted twice', () => {
    const before = foldAgentEntries(emptyAgentFacts(true), [prompt, row('msg_a', 10, 2, 9), row('msg_a', 11, 2, 9)])
    // The checkpoint is JSON on disk; read back, it still knows the newest message and what was counted for it.
    const saved = JSON.parse(JSON.stringify(before))
    expect(isAgentFacts(saved)).toBe(true)
    const after = foldAgentEntries(saved, [row('msg_a', 12, 2, 255, { type: 'text', text: 'end' }, 'end_turn')])
    expect(after.tokens).toBe(2 + 255)
    // The same rows folded in one go agree.
    expect(foldAgentEntries(emptyAgentFacts(true), [prompt, row('msg_a', 10, 2, 9), row('msg_a', 11, 2, 9), row('msg_a', 12, 2, 255, { type: 'text', text: 'end' }, 'end_turn')]).tokens).toBe(after.tokens)
  })

  it('a row with no message id counts as its own message', () => {
    const noId = { type: 'assistant', uuid: 'x', timestamp: at(5), message: { role: 'assistant', content: [{ type: 'text', text: 'x' }], usage: { input_tokens: 1, output_tokens: 1 } } }
    expect(foldAgentEntries(emptyAgentFacts(true), [noId, noId]).tokens).toBe(4)
  })
})

describe('through the watcher, across a checkpoint', () => {
  const SESSION = '12121212-4444-4333-8444-555555555555'
  const SLUG = '-home-fixture-r12t'
  const AGENT = 'a1212121212121212'
  let root: string
  let file: string
  beforeEach(async () => {
    root = await fsp.mkdtemp(path.join(os.tmpdir(), 'harnes-r12t-'))
    const sub = path.join(root, SLUG, SESSION, 'subagents')
    await fsp.mkdir(sub, { recursive: true })
    fs.writeFileSync(path.join(root, SLUG, `${SESSION}.jsonl`), JSON.stringify({ type: 'assistant', uuid: 'p0', timestamp: at(0), message: { role: 'assistant', content: [{ type: 'text', text: 'parent' }] } }) + '\n')
    fs.writeFileSync(path.join(sub, `agent-${AGENT}.meta.json`), JSON.stringify({ agentType: 'general-purpose', description: 'Helper' }))
    file = path.join(sub, `agent-${AGENT}.jsonl`)
  })
  afterEach(async () => {
    await fsp.rm(root, { recursive: true, force: true })
  })
  const read = async () => {
    const w = new SessionWatcher(SESSION, SLUG, () => {}, root, path.join(root, 'index'), new QuestStore())
    const r = await w.read()
    w.dispose()
    return r.mercs.find((m) => m.agentId === AGENT)
  }

  it('a message read part-way, checkpointed, then finished on the next read: counted once, at its final usage', async () => {
    fs.writeFileSync(file, [prompt, row('msg_a', 10, 2, 9), row('msg_a', 11, 2, 9)].map((e) => JSON.stringify(e)).join('\n') + '\n')
    expect((await read())?.tokens).toBe(11)
    fs.appendFileSync(file, JSON.stringify(row('msg_a', 12, 2, 255, { type: 'text', text: 'end' }, 'end_turn')) + '\n')
    const m = await read()
    expect(m?.tokens).toBe(257)
    expect(m?.tokensHidden).toBeUndefined()
  })

  it('a record read cold from its tail: its figure is hidden', async () => {
    const big = Array.from({ length: 4 }, (_, i) => [row(`msg_${i}`, 100 + i * 10, 1, 1, { type: 'tool_use', id: `t${i}`, name: 'Read', input: {} }, 'tool_use'), { type: 'user', uuid: `r${i}`, timestamp: at(101 + i * 10), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `t${i}`, content: 'x'.repeat(100 * 1024) }] } }]).flat()
    fs.writeFileSync(file, [prompt, ...big, row('msg_z', 900, 5, 5, { type: 'text', text: 'end' }, 'end_turn')].map((e) => JSON.stringify(e)).join('\n') + '\n')
    expect(fs.statSync(file).size).toBeGreaterThan(TAIL_BYTES)
    const m = await read()
    expect(m?.tokensHidden).toBe(true)
  })
})

describe('a summed token figure needs every helper\'s whole count', () => {
  const done = (id: string, tokens: number, hidden = false) => ({ agentId: id, label: id, agentType: null, model: null, state: 'paid', currentTool: null, tokens, hasReport: true, ...(hidden ? { tokensHidden: true } : {}) }) as unknown as Mercenary

  it('one helper read from its tail: the done line, the tally and the band show no total', () => {
    const mercs = [done('a1', 30_000), done('a2', 3_000), done('a3', 0, true)]
    const t = mercTally([{ kind: 'own', name: 'CLAUDE', mercs }])
    expect(t.doneTokens).toBe(0)
    expect(t.doneBy[0]).toMatchObject({ name: 'CLAUDE', n: 3, tokens: 0, hidden: true })
    expect(doneLineTitle(t)).not.toMatch(/tokens/)
    expect(railBand(mercs, { focused: true }).doneTokens).toBe(0)
    expect(sumTokens(mercs)).toBe(0)
  })

  it('every helper whole: the total, as before; a Codex job still reports none', () => {
    const t = mercTally([{ kind: 'own', name: 'CLAUDE', mercs: [done('a1', 30_000), done('a2', 3_000)] }, { kind: 'hired', name: 'CODEX', mercs: [done('j1', 0)] }])
    expect(t.doneTokens).toBe(33_000)
    expect(doneLineTitle(t)).toMatch(/33K tokens is the Claude ones; the Codex ones report none\./)
  })
})
