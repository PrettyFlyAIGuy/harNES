/**
 * ROUND 13: RESULT AND TASK READ THE ATTEMPT'S OWN
 * ROWS, WHEREVER THEY ARE; AN OPEN THAT SHOWED NOTHING IS NO LOOK; WHOLE
 * PROMPT IS WHOLE; CLEAR TAKES A FINISHED HELPER WITH NO DELIVERY.
 *
 * 1. A working helper wrote its latest text 10 MB before the end, a killed one 2.6 MB before;
 *    the reader looked at the last 512 KiB, said "Nothing written yet.", and the
 *    open marked the attempt read. Now each record's delivery and answer rows
 *    are indexed by byte range (main/reportIndex), the open reads exactly
 *    those, and an open that could not show the answer leaves it unread.
 * 2. A request of over 7,000 characters: WHOLE PROMPT expanded the
 *    first 2,000.
 * 3. A finished helper with no delivery was left out of CLEAR's picks while
 *    the store's sweep took it: the pick now carries its file stamp.
 * Shapes are the real records', text replaced by placeholders.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/main/pty', () => ({ ptyPid: () => null, processStarts: async () => new Map() }))

import { CH } from '@shared/ipc'
import { OWN_CAMP, cleanPicks, newRecord, recordMerc } from '@core/quests'
import { ASKED_WHOLE_MAX } from '@core/subagents'
import { QuestStore } from '../src/main/quests'
import { SessionWatcher } from '../src/main/watcher'
import { registerPanesIpc, type PanesIpcDeps } from '../src/main/ipc/panes'
import { createBoard } from '../src/main/board'
import { createPrefs } from '../src/main/prefs'
import type { Lifecycle } from '../src/main/lifecycle'
import type { IpcRouter } from '../src/main/ipc/router'
import { reportNone, sweepPicks, whoOf } from '../src/renderer/components/QuestRail'
import { makePane } from './helpers/pane'

const SESSION = '13131313-0000-4000-8000-000000000001'
const SLUG = '-w-r13-report'
const T0 = Date.parse('2026-12-12T01:00:00Z')
const at = (ms: number) => new Date(T0 + ms).toISOString()
const J = (rows: object[]) => rows.map((r) => JSON.stringify(r)).join('\n') + '\n'

let root: string
let sub: string
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'harnes-r13-'))
  sub = path.join(root, SLUG, SESSION, 'subagents')
  fs.mkdirSync(sub, { recursive: true })
  fs.writeFileSync(path.join(root, SLUG, `${SESSION}.jsonl`), J([{ type: 'user', timestamp: at(0), uuid: 'u0', message: { role: 'user', content: '[text:10]' } }]))
})
// A watcher let go as the test ended may still be writing its last file.
afterEach(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }))

const prompt = (uuid: string, text = 'Placeholder task') => ({ type: 'user', timestamp: at(100), uuid, message: { role: 'user', content: text } })
const text = (uuid: string, ms: number, words: string, stop: string | null = null) => ({ type: 'assistant', timestamp: at(ms), uuid, message: { id: `msg_${uuid}`, role: 'assistant', stop_reason: stop, content: [{ type: 'text', text: words }] } })
const call = (uuid: string, ms: number) => ({ type: 'assistant', timestamp: at(ms), uuid, message: { id: `msg_${uuid}`, role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: `t-${uuid}`, name: 'Bash', input: {} }] } })
const result = (uuid: string, ms: number, size: number) => ({ type: 'user', timestamp: at(ms), uuid: `r-${uuid}`, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `t-${uuid}`, content: 'x'.repeat(size) }] } })
/** Tool work after the text, about `mb` megabytes of results and no text. */
const work = (from: number, mb: number) => Array.from({ length: mb * 10 }, (_, i) => [call(`b${i}`, from + i * 10), result(`b${i}`, from + i * 10 + 5, 100 * 1024)]).flat()

function write(agent: string, rows: object[]) {
  fs.writeFileSync(path.join(sub, `agent-${agent}.meta.json`), JSON.stringify({ agentType: 'general-purpose', description: 'Placeholder' }))
  fs.writeFileSync(path.join(sub, `agent-${agent}.jsonl`), J(rows))
}

function router() {
  const handlers = new Map<string, (e: unknown, ...a: unknown[]) => unknown>()
  const add = (c: string, fn: (e: unknown, ...a: unknown[]) => unknown) => void handlers.set(c, fn)
  const ipc: IpcRouter = { handle: add, on: add }
  return { ipc, call: (c: string, ...a: unknown[]) => handlers.get(c)!({}, ...a) as Promise<unknown> }
}
async function setup(agent: string) {
  const quests = new QuestStore()
  const w = new SessionWatcher(SESSION, SLUG, () => {}, root, path.join(root, 'harnes', 'notices'), quests)
  w.setOwner({ paneId: 'p1', generation: 0, proof: 'launched', label: 'P1', profile: null })
  const m = (await w.read()).mercs.find((x) => x.agentId === agent)
  const r = router()
  const pane = makePane({ id: 'p1', watcher: w as never })
  const deps: PanesIpcDeps = {
    panes: new Map([[pane.id, pane]]), board: createBoard(), prefs: createPrefs({}),
    life: { markPrompt: vi.fn() } as unknown as Lifecycle,
    writePty: vi.fn(), resizePty: vi.fn(), ackOutput: vi.fn(), outputReady: vi.fn(), paintDemo: vi.fn(), sendOutput: vi.fn(),
    groups: () => [], readTail: async () => '', revealPath: vi.fn(), push: vi.fn(), quests,
  }
  registerPanesIpc(r.ipc, deps)
  const rec = () => quests.all().find((x) => x.kind === 'helper' && x.nativeId === agent.slice(1))
  return { w, m, call: r.call, rec, quests }
}

describe('the answer far before the end', () => {
  it('working: its latest text, megabytes before the end, is what TASK shows', async () => {
    const A = 'a9cdbfe8e4354fb92'
    write(A, [prompt('w1'), text('t1', 200, 'Latest words of f851.'), ...work(1_000, 6)])
    expect(fs.statSync(path.join(sub, `agent-${A}.jsonl`)).size).toBeGreaterThan(5 * 1024 * 1024)
    const { w, m, call } = await setup(A)
    expect(m?.state).toBe('working')
    const r = await call(CH.openReport, 'p1', A.slice(1), true, whoOf(m!)) as { text: string | null; status?: string }
    expect(r.text).toBe('Latest words of f851.')
    expect(r.status).toBeUndefined()
    w.dispose()
  })

  it('killed: RESULT shows its text and the open marks it read', async () => {
    const A = 'aec12410c82a4a98d'
    write(A, [prompt('w1'), text('t1', 200, 'What f492 found.'), ...work(1_000, 3)])
    const { w, m, call, rec } = await setup(A)
    const r = await call(CH.openReport, 'p1', A.slice(1), false, whoOf(m!)) as { text: string | null }
    expect(r.text).toBe('What f492 found.')
    expect(rec()?.seenAttempt).toBe(m!.attempt)
    w.dispose()
  })

  it('an open before its record is indexed says so and leaves the row unread; once built, it shows the answer', async () => {
    const A = 'aec12410c82a4a98d'
    write(A, [prompt('w1'), text('t1', 200, 'What f492 found.'), ...work(1_000, 1)])
    const { w, m, call, rec } = await setup(A)
    // The record grows by more than an open reads inline, and the read that would follow it has not run.
    const file = path.join(sub, `agent-${A}.jsonl`)
    fs.appendFileSync(file, J(work(50_000, 5)))
    const first = await call(CH.openReport, 'p1', A.slice(1), false, whoOf(m!)) as { text: string | null; status?: string }
    expect(first).toMatchObject({ text: null, status: 'pending' })
    expect(rec()?.seenAttempt ?? null).toBeNull()
    expect(reportNone(first as never, false, 'none')).toBe('Still reading its record.')
    await (w as unknown as { buildReport(f: string): Promise<void> }).buildReport(file)
    const second = await call(CH.openReport, 'p1', A.slice(1), false, whoOf(m!)) as { text: string | null; status?: string }
    expect(second.text).toBe('What f492 found.')
    expect(rec()?.seenAttempt).toBe(m!.attempt)
    w.dispose()
  })

  it('an attempt the record does not hold: could not be found, and not marked', async () => {
    const A = 'aec12410c82a4a98d'
    write(A, [prompt('w1'), text('t1', 200, 'What f492 found.', 'end_turn')])
    const { w, m, call, rec } = await setup(A)
    const r = await call(CH.openReport, 'p1', A.slice(1), false, { ...whoOf(m!), attempt: 'uuid:not-in-the-record' }) as { status?: string }
    expect(r.status).toBe('not-found')
    expect(rec()?.seenAttempt ?? null).toBeNull()
    w.dispose()
  })

  it('"nothing written" only when the whole attempt holds no text', async () => {
    const A = 'a1313131313131313'
    write(A, [prompt('w1'), ...work(1_000, 1)])
    const { w, m, call } = await setup(A)
    const r = await call(CH.openReport, 'p1', A.slice(1), true, whoOf(m!)) as { text: string | null; status?: string }
    expect(r).toMatchObject({ text: null })
    expect(r.status).toBeUndefined()
    w.dispose()
  })
})

describe('WHOLE PROMPT is the whole request', () => {
  it('a request of over 7,000 characters comes whole, folded only by the panel', async () => {
    const A = 'a9cdbfe8e4354fb92'
    const ask = 'Q'.repeat(7_366)
    write(A, [prompt('w1', ask), text('t1', 200, 'Done.', 'end_turn')])
    const { w } = await setup(A)
    const r = await w.readReport(A.slice(1))
    expect(r.asked).toHaveLength(7_366)
    expect(r.askedCut).toBeUndefined()
    w.dispose()
  })

  it('past what RESULT carries it is cut, and says by how much', async () => {
    const A = 'a9cdbfe8e4354fb92'
    write(A, [prompt('w1', 'Q'.repeat(ASKED_WHOLE_MAX + 1_234)), text('t1', 200, 'Done.', 'end_turn')])
    const { w } = await setup(A)
    const r = await w.readReport(A.slice(1))
    expect(r.asked).toHaveLength(ASKED_WHOLE_MAX)
    expect(r.askedCut).toBe(1_234)
    w.dispose()
  })
})

describe('CLEAR takes a finished helper with no delivery, through the pick', () => {
  const A = 'a5050505050505050'
  const rows = [{ type: 'assistant', timestamp: at(400), uuid: 'x1', message: { role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'Placeholder answer' }] } }]

  it('the pick carries its file stamp, the click clears it, and the count, the pick and the rows removed agree', async () => {
    write(A, rows)
    const { w, m, call } = await setup(A)
    expect(m?.attempt ?? null).toBeNull()
    expect(m?.clearStamp).toBeTruthy()
    const picks = sweepPicks('p1', [{ kind: OWN_CAMP, merc: m!, children: [] }])
    expect(picks).toHaveLength(1)
    const sent = cleanPicks(JSON.parse(JSON.stringify(picks)))
    expect(sent[0]!.stamp).toBe(m!.clearStamp)
    expect(await call(CH.clearQuests, ['p1'], sent)).toBe(1)
    expect((await w.read()).mercs.find((x) => x.agentId === A)).toBeUndefined()
    w.dispose()
  })

  it('LOST CONTACT with no attempt and no stamp (only its record holds it): picked as itself, cleared by the store\'s token', async () => {
    const L = 'a6060606060606060'
    // Another helper of the session still has its record (P1's other rows).
    write('a7070707070707070', [prompt('w1'), text('t1', 200, 'Done.', 'end_turn')])
    const { w, call, quests } = await setup(A)
    quests.settle(SESSION, [newRecord('helper', L.slice(1), { sessionId: SESSION, paneId: 'p1', ownerProof: 'launched', state: 'lost-contact', attemptId: null, lastObservedAt: T0, extra: { agentId: L } })], false)
    // The row as the board draws a record only the store holds (core/quests recordMerc).
    const m = recordMerc(quests.all().find((r) => r.nativeId === L.slice(1))!)
    expect(m!.attempt ?? null).toBeNull()
    expect(m!.clearStamp).toBeUndefined()
    const picks = sweepPicks('p1', [{ kind: OWN_CAMP, merc: m!, children: [] }])
    // The button's count is the picks'.
    expect(picks).toHaveLength(1)
    expect(await call(CH.clearQuests, ['p1'], cleanPicks(JSON.parse(JSON.stringify(picks))))).toBe(1)
    expect(quests.all().find((r) => r.nativeId === L.slice(1))?.clearedAttempt).toMatch(/^cleared:/)
    // Cleared once: the same row clicked again takes nothing.
    expect(await call(CH.clearQuests, ['p1'], cleanPicks(JSON.parse(JSON.stringify(picks))))).toBe(0)
    w.dispose()
  })

  it('its record written since it was drawn: the stale stamp clears nothing', async () => {
    write(A, rows)
    const { w, m, call } = await setup(A)
    const sent = cleanPicks(JSON.parse(JSON.stringify(sweepPicks('p1', [{ kind: OWN_CAMP, merc: m!, children: [] }]))))
    fs.appendFileSync(path.join(sub, `agent-${A}.jsonl`), J([text('x2', 900, 'More.', 'end_turn')]))
    await w.read()
    expect(await call(CH.clearQuests, ['p1'], sent)).toBe(0)
    w.dispose()
  })
})
