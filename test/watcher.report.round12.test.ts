/**
 * ROUND 12: RESULT SHOWS THE
 * ATTEMPT'S OWN REQUEST AND ANSWER.
 *
 * ASKED was the first text row of the record's first 256 KiB. An inline fork
 * opens with its parent's transcript copied in, so ASKED showed the parent's
 * words: one took a copied "This session is being continued" row, one took line 1, its launch
 * past the head. Now the request is the text of the
 * delivery row that starts the attempt shown, the row that names it, read
 * wherever it is; a `<fork-boilerplate>` row gives the parent's directive
 * after the boilerplate; the answer is the attempt's own, before the next
 * attempt starts. Shapes are the real records', text replaced.
 */
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { vi } from 'vitest'

vi.mock('../src/main/pty', () => ({ ptyPid: () => null, processStarts: async () => new Map() }))

import { requestText } from '../src/core/subagents'
import { QuestStore } from '../src/main/quests'
import { SessionWatcher } from '../src/main/watcher'

const SESSION = '12121212-3333-4333-8444-555555555555'
const SLUG = '-home-fixture-r12r'
const T0 = Date.parse('2026-12-01T10:00:00Z')
const at = (ms: number) => new Date(T0 + ms).toISOString()
const L = (o: unknown) => JSON.stringify(o)

let root: string
let subagents: string
beforeEach(async () => {
  root = await fsp.mkdtemp(path.join(os.tmpdir(), 'harnes-r12r-'))
  subagents = path.join(root, SLUG, SESSION, 'subagents')
  await fsp.mkdir(subagents, { recursive: true })
  fs.writeFileSync(path.join(root, SLUG, `${SESSION}.jsonl`), L({ type: 'assistant', uuid: 'p0', timestamp: at(0), message: { role: 'assistant', content: [{ type: 'text', text: 'parent' }] } }) + '\n')
})
afterEach(async () => {
  await fsp.rm(root, { recursive: true, force: true })
})

const said = (uuid: string, ms: number, text: string) => L({ type: 'assistant', isSidechain: true, uuid, timestamp: at(ms), message: { role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text }] } })
const toolUse = (uuid: string, ms: number) => L({ type: 'assistant', isSidechain: true, uuid, timestamp: at(ms), message: { role: 'assistant', content: [{ type: 'tool_use', id: `t-${uuid}`, name: 'Read', input: {} }] } })
const result = (uuid: string, ms: number, size: number) => L({ type: 'user', isSidechain: true, uuid: `r-${uuid}`, timestamp: at(ms), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `t-${uuid}`, content: 'x'.repeat(size) }] } })
const plain = (uuid: string, ms: number, text: string) => L({ type: 'user', isSidechain: true, uuid, timestamp: at(ms), message: { role: 'user', content: text } })
const coordinator = (uuid: string, ms: number, text: string) => L({ type: 'user', isSidechain: true, uuid, timestamp: at(ms), isMeta: true, origin: { kind: 'coordinator' }, message: { role: 'user', content: text } })
const forkLaunch = (uuid: string, ms: number, directive: string) => L({
  type: 'user', isSidechain: true, uuid, timestamp: at(ms),
  message: { role: 'user', content: [
    { type: 'tool_result', tool_use_id: 'toolu_fork_call', content: [{ type: 'text', text: 'Fork started.' }] },
    { type: 'text', text: `<fork-boilerplate>\nYou are a worker fork. [placeholder rules]\n</fork-boilerplate>\n${directive}` },
  ] },
})
const forkCall = (ms: number) => L({ type: 'assistant', isSidechain: true, uuid: `fc${ms}`, timestamp: at(ms), message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_fork_call', name: 'Agent', input: {} }] } })

function write(agent: string, lines: string[]) {
  fs.writeFileSync(path.join(subagents, `agent-${agent}.meta.json`), L({ agentType: 'general-purpose', description: 'Fork' }))
  fs.writeFileSync(path.join(subagents, `agent-${agent}.jsonl`), lines.join('\n') + '\n')
}
async function report(agent: string, attempt?: string | null) {
  const w = new SessionWatcher(SESSION, SLUG, () => {}, root, null, new QuestStore())
  try {
    return await w.readReport(agent.slice(1), attempt)
  } finally {
    w.dispose()
  }
}

describe('an inline fork\'s RESULT asks what the parent asked of it', () => {
  it('a copied "session continued" row and a copied coordinator message; the launch further on', async () => {
    const copied = [
      L({ type: 'system', isSidechain: true, uuid: 's1', timestamp: at(1) }),
      L({ type: 'attachment', isSidechain: true, uuid: 's2', timestamp: at(2) }),
      L({ type: 'attachment', isSidechain: true, uuid: 's3', timestamp: at(3) }),
      L({ type: 'attachment', isSidechain: true, uuid: 's4', timestamp: at(4) }),
      L({ type: 'attachment', isSidechain: true, uuid: 's5', timestamp: at(5) }),
      plain('copied-6', 6, 'This session is being continued from a previous conversation. [parent summary]'),
      toolUse('c7', 7), result('c7', 8, 200),
      coordinator('copied-coord', 9, 'The coordinator sent a message while you were working: [parent work]'),
      said('c10', 10, '[parent answer]'),
    ]
    write('a8a5ef3f6c3ea4cb6', [...copied, forkCall(20), forkLaunch('launch-33', 30, 'Fork directive: check the P9 records.'), toolUse('w1', 40), result('w1', 41, 1000), said('w2', 50, 'Fork answer for P9.')])
    const r = await report('a8a5ef3f6c3ea4cb6', 'uuid:launch-33')
    expect(r.asked).toBe('Fork directive: check the P9 records.')
    expect(r.text).toBe('Fork answer for P9.')
    // No attempt named: the newest, the same.
    expect((await report('a8a5ef3f6c3ea4cb6')).asked).toBe('Fork directive: check the P9 records.')
  })

  it('the copied row is first, the launch past the first 256 KiB', async () => {
    const copied = [plain('copied-1', 1, 'This session is being continued from a previous conversation. [parent summary]')]
    for (let i = 0; i < 150; i++) copied.push(toolUse(`c${i}`, 10 + i), result(`c${i}`, 10 + i, 4 * 1024))
    copied.push(said('c-end', 400, '[parent answer]'))
    write('a1ab6234863140bd6', [...copied, forkCall(500), forkLaunch('launch-311', 510, 'Fork directive: audit P11.'), said('w1', 600, 'Fork answer for P11.')])
    const head = fs.readFileSync(path.join(subagents, 'agent-a1ab6234863140bd6.jsonl'), 'utf8')
    expect(head.indexOf('launch-311')).toBeGreaterThan(256 * 1024)
    const r = await report('a1ab6234863140bd6', 'uuid:launch-311')
    expect(r.asked).toBe('Fork directive: audit P11.')
    expect(r.text).toBe('Fork answer for P11.')
  })
})

describe('a later attempt\'s RESULT is its own', () => {
  const lines = () => [
    plain('first', 0, 'First task.'), said('a1', 100, 'First answer.'),
    coordinator('second', 1_000, 'Second task.'), toolUse('b1', 1_100), result('b1', 1_101, 100), said('a2', 1_200, 'Second answer.'),
    coordinator('third', 2_000, 'Third task.'), toolUse('c1', 2_100),
  ]
  it('the request is the delivery that started it, the answer the last before the next attempt', async () => {
    write('a5555555555555555', lines())
    expect(await report('a5555555555555555', 'uuid:second')).toMatchObject({ asked: 'Second task.', text: 'Second answer.' })
    expect(await report('a5555555555555555', 'uuid:first')).toMatchObject({ asked: 'First task.', text: 'First answer.' })
    // The newest attempt has not answered: no answer of an earlier one is shown as its own.
    expect(await report('a5555555555555555', 'uuid:third')).toMatchObject({ asked: 'Third task.', text: null })
  })

  it('a first attempt named by its launch call (rounds 10 and 11) is the first; an attempt not in the record shows nothing', async () => {
    write('a5555555555555555', lines())
    expect(await report('a5555555555555555', 'tool:toolu_old')).toMatchObject({ asked: 'First task.', text: 'First answer.' })
    expect(await report('a5555555555555555', 'uuid:copied-coord')).toMatchObject({ asked: null, text: null })
  })
})

describe('requestText', () => {
  it('a fork\'s launch row gives the directive after the boilerplate; a plain row its text', () => {
    expect(requestText(JSON.parse(forkLaunch('f', 1, 'Do the thing.')))).toBe('Do the thing.')
    expect(requestText(JSON.parse(plain('p', 1, '  Task.  ')))).toBe('Task.')
  })
})
