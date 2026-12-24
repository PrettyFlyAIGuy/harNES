/**
 * A HELPER RUN BY ANOTHER HELPER, IN THE FOREGROUND. Its result is
 * in the record of the helper that ran it, not in the pane's transcript: three
 * finished ones on the real board read "ended, outcome not on record" and stood
 * under NEEDS YOU though their launcher had their answers.
 */
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { SessionWatcher } from '../src/main/watcher'
import { TAIL_BYTES } from '../src/core/transcript'
import { questStanding } from '@core/questView'
import type { Mercenary } from '@shared/types'

const SESSION = '710af846-e0bf-4bca-87a7-98bb8ed693b4'
const SLUG = '-Users-test-projects-app'
const LEAD = 'a0000000000000001'
const KID = 'a0000000000000002'
const T0 = Date.now() - 30 * 60_000
const iso = (s: number) => new Date(T0 + s * 1000).toISOString()
const line = (o: unknown) => JSON.stringify(o) + '\n'
const prompt = (uuid: string, s: number) => line({ type: 'user', uuid, timestamp: iso(s), message: { role: 'user', content: 'Sort the fern list.' } })
const says = (s: number, stop: string, content: unknown[]) => line({ type: 'assistant', timestamp: iso(s), message: { id: `m${s}`, model: 'claude-sonnet-5', stop_reason: stop, content, usage: { input_tokens: 1, output_tokens: 1 } } })
const result = (s: number, tool: string, toolUseResult: unknown, text = 'done') => line({ type: 'user', timestamp: iso(s), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: tool, content: text }] }, toolUseResult })

let root: string
let sub: string
beforeEach(async () => {
  root = await fsp.mkdtemp(path.join(os.tmpdir(), 'harnes-returned-'))
  sub = path.join(root, SLUG, SESSION, 'subagents')
  await fsp.mkdir(sub, { recursive: true })
  await fsp.writeFile(path.join(root, SLUG, `${SESSION}.jsonl`), line({ type: 'user', timestamp: iso(0), message: { role: 'user', content: 'go' } }))
})
afterEach(() => fsp.rm(root, { recursive: true, force: true }))

const agent = async (id: string, meta: Record<string, unknown>, lines: string[]) => {
  await fsp.writeFile(path.join(sub, `agent-${id}.meta.json`), JSON.stringify(meta))
  await fsp.writeFile(path.join(sub, `agent-${id}.jsonl`), lines.join(''))
}
const kid = () => agent(KID, { agentType: 'coder', description: 'Sort the ferns', toolUseId: 'toolu_kid', parentAgentId: LEAD }, [prompt('u-kid', 10), says(60, 'end_turn', [{ type: 'text', text: 'Sorted.' }])])
const lead = (...rest: string[]) => agent(LEAD, { agentType: 'lead', description: 'Lead the ferns' }, [prompt('u-lead', 5), says(9, 'tool_use', [{ type: 'tool_use', id: 'toolu_kid', name: 'Agent', input: {} }]), ...rest])
const read = async (): Promise<Mercenary> => {
  const w = new SessionWatcher(SESSION, SLUG, () => {}, root)
  try {
    return (await w.read()).mercs.find((m) => m.agentId.endsWith(KID.slice(1)))!
  } finally {
    w.dispose()
  }
}

describe('the result another helper holds', () => {
  it('without it: how it ended is not on record, and nobody is known to have been told', async () => {
    await kid()
    await lead()
    expect(await read()).toMatchObject({ outcome: { state: 'ended-unknown' }, receipt: { state: 'unconfirmed' } })
  })

  it('with it: DONE, delivered when the call came back, and filed', async () => {
    await kid()
    await lead(result(61, 'toolu_kid', { agentId: KID, status: 'completed', content: [] }), says(65, 'tool_use', [{ type: 'tool_use', id: 't9', name: 'Bash', input: {} }]))
    const m = await read()
    expect(m).toMatchObject({ state: 'paid', receipt: { state: 'delivered', at: Date.parse(iso(61)) } })
    expect(m.outcome).toBeUndefined()
    expect(questStanding(m, Date.now())).toBe('filed')
  })

  it('found far above the tail of a long record', async () => {
    await kid()
    await lead(
      result(61, 'toolu_kid', { agentId: KID, status: 'completed', content: [] }),
      ...Array.from({ length: 8 }, (_, i) => result(70 + i, `t${i}`, { stdout: '' }, 'x'.repeat(TAIL_BYTES))),
      says(90, 'end_turn', [{ type: 'text', text: 'All sorted.' }]),
    )
    expect((await read()).receipt).toEqual({ state: 'delivered', at: Date.parse(iso(61)) })
  })

  it('a launch is not a result, and an earlier result never ends work it was given since', async () => {
    await kid()
    await lead(result(9.5, 'toolu_kid', { agentId: KID, status: 'async_launched' }))
    expect((await read()).receipt).toMatchObject({ state: 'unconfirmed' })
    await agent(KID, { agentType: 'coder', description: 'Sort the ferns', toolUseId: 'toolu_kid', parentAgentId: LEAD }, [
      prompt('u-kid', 10), says(60, 'end_turn', [{ type: 'text', text: 'Sorted.' }]),
      line({ type: 'user', uuid: 'u-2', timestamp: iso(100), origin: { kind: 'coordinator' }, message: { role: 'user', content: 'Now the mosses.' } }), says(120, 'end_turn', [{ type: 'text', text: 'Mosses too.' }]),
    ])
    await lead(result(61, 'toolu_kid', { agentId: KID, status: 'completed', content: [] }))
    expect((await read()).receipt).toMatchObject({ state: 'unconfirmed' })
  })
})

describe('a helper its agent waited for, dead of an API error (2026-12-22)', () => {
  const DIED = 'Agent terminated early due to an API error: API Error: 500 the ferns are out'
  // As Claude Code writes it: an error answer to the Agent call, a bare string, naming no helper.
  const answer = (s: number, tool: string, text = DIED, error = true, extra: Record<string, unknown> = {}) => line({ type: 'user', timestamp: iso(s), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: tool, content: text, is_error: error }] }, toolUseResult: `Error: ${text}`, ...extra })
  const dead = (...rest: string[]) => agent(KID, { agentType: 'coder', description: 'Sort the ferns', toolUseId: 'toolu_kid' }, [prompt('u-kid', 10), line({ type: 'assistant', timestamp: iso(60), isApiErrorMessage: true, error: 'unknown', message: { id: 'm60', model: '<synthetic>', stop_reason: 'stop_sequence', content: [{ type: 'text', text: 'API Error: 500' }], usage: { input_tokens: 0, output_tokens: 0 } } }), ...rest])
  const parent = (...lines: string[]) => fsp.appendFile(path.join(root, SLUG, `${SESSION}.jsonl`), lines.join(''))
  const filed = { outcome: { state: 'failed' }, receipt: { state: 'delivered', at: Date.parse(iso(60.1)) } }

  it('its agent has the answer: FAILED, delivered with it, and filed', async () => {
    await dead()
    await parent(answer(60.1, 'toolu_kid'))
    const m = await read()
    expect(m).toMatchObject(filed)
    expect(questStanding(m, Date.now())).toBe('filed')
  })

  it('the answer read a look later than the helper: the same, in the same watcher', async () => {
    await dead()
    const w = new SessionWatcher(SESSION, SLUG, () => {}, root)
    try {
      const kidOf = async () => (await w.read()).mercs.find((m) => m.agentId.endsWith(KID.slice(1)))!
      expect(questStanding(await kidOf(), Date.now())).toBe('needs-you')
      await parent(answer(60.1, 'toolu_kid'))
      expect(await kidOf()).toMatchObject(filed)
    } finally { w.dispose() }
  })

  it('run by another helper: the answer in that one\'s record counts, near its end or far above it', async () => {
    await dead()
    await lead(answer(60.1, 'toolu_kid', DIED, true, { agentId: LEAD, toolUseResult: undefined }))
    expect(await read()).toMatchObject(filed)
    await lead(answer(60.1, 'toolu_kid', DIED, true, { agentId: LEAD, toolUseResult: undefined }), ...Array.from({ length: 8 }, (_, i) => result(70 + i, `t${i}`, { stdout: '' }, 'x'.repeat(TAIL_BYTES))))
    expect(await read()).toMatchObject(filed)
  })

  it.each([
    ['no answer on record (a helper in the background, its agent never told)', () => ''],
    ['the answer to another call', () => answer(60.1, 'toolu_other')],
    ['the words in an answer that is no error', () => answer(60.1, 'toolu_kid', DIED, false)],
    ['another error of that call', () => answer(60.1, 'toolu_kid', 'Lock file is already being held')],
  ])('still asks: %s', async (_n, row) => {
    await dead()
    await parent(row())
    const m = await read()
    expect(m.receipt?.state).not.toBe('delivered')
    expect(questStanding(m, Date.now())).toBe('needs-you')
  })

  it('woken again since: the old answer says nothing of the new work', async () => {
    await dead(line({ type: 'user', uuid: 'u-2', timestamp: iso(100), origin: { kind: 'coordinator' }, message: { role: 'user', content: 'Once more.' } }), says(120, 'end_turn', [{ type: 'text', text: 'Sorted now.' }]))
    await parent(answer(60.1, 'toolu_kid'))
    expect(questStanding(await read(), Date.now())).toBe('needs-you')
  })
})

describe('a helper continued with a SendMessage that waited for its report (2026-12-23)', () => {
  // As on a real Mac: the report is inside the call's own answer, and no notice follows.
  const sent = (s: number, over: Record<string, unknown> = {}, who = KID) => says(s - 5, 'tool_use', [{ type: 'tool_use', id: 'toolu_send', name: 'SendMessage', input: { to: who, message: 'once more' } }]) + result(s, 'toolu_send', { success: true, message: 'Resumed agent. Its final report is not in this message.', inlineHandback: { content: 'Sorted.', displayName: 'kid' }, pin: { id: who, name: who, ref: 'x' }, ...over })
  const twice = () => agent(KID, { agentType: 'coder', description: 'Sort the ferns', toolUseId: 'toolu_kid' }, [
    prompt('u-kid', 10), says(60, 'end_turn', [{ type: 'text', text: 'Sorted.' }]),
    line({ type: 'user', uuid: 'u-2', timestamp: iso(100), origin: { kind: 'coordinator' }, message: { role: 'user', content: 'Once more.' } }), says(120, 'end_turn', [{ type: 'text', text: 'Sorted twice.' }]),
  ])
  const parent = (...l: string[]) => fsp.appendFile(path.join(root, SLUG, `${SESSION}.jsonl`), l.join(''))
  const first = () => says(8, 'tool_use', [{ type: 'tool_use', id: 'toolu_kid', name: 'Agent', input: {} }]) + result(61, 'toolu_kid', { agentId: KID, status: 'completed', content: [] })

  it('DONE, told with that answer, and filed', async () => {
    await twice(); await parent(first(), sent(121))
    const m = await read()
    expect(m).toMatchObject({ state: 'paid', receipt: { state: 'delivered', at: Date.parse(iso(121)) } })
    expect(questStanding(m, Date.now())).toBe('filed')
  })
  it('continued by another helper: the answer in that one\'s record counts', async () => {
    await twice(); await lead(sent(121))
    expect((await read()).receipt).toEqual({ state: 'delivered', at: Date.parse(iso(121)) })
  })
  it.each([
    ['only queued for it, no report in the answer', { inlineHandback: undefined }],
    ['the call failed', { success: false }],
    ['it names another helper', { pin: { id: 'a0000000000000003' } }],
  ])('still asks: %s', async (_n, over) => {
    await twice(); await parent(first(), sent(121, over))
    expect(questStanding(await read(), Date.now())).toBe('needs-you')
  })
})
