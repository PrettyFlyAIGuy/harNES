/**
 * ROUND 14: ONE REPORT READER PER SESSION; A PENDING
 * PANEL REFRESHES BY ITSELF; NO ACKNOWLEDGEMENT FROM A READ THAT FAILED;
 * STAMPS RE-READ AT THE CLICK; AN INDEX CHECKED AGAINST THE BYTES IT WAS
 * BUILT FROM; EVERY PANEL TEXT A TRUE CLAIM.
 *
 * 1. A pane closed while its helper worked: each DETACHED click made a new
 *    watcher with no checkpoint folder, which said "Still reading its
 *    record." above 4 MiB, built the index and was thrown away; the next
 *    click started over. The reader is now one per profile and session.
 * 2. A result opened before its index existed stayed on "Still
 *    reading its record." after the build finished: the panel now asks again
 *    until it is built (followPending).
 * 3. (a) a LOST CONTACT row whose record is gone was marked seen by an open
 *    that showed nothing; (b) a delivery-less CLEAR compared the click with
 *    the watcher's cached stamp, and a row restored from its record had none;
 *    (c) a same-size rewrite on the same inode was answered from the old index.
 * Shapes are the real records', text replaced by placeholders.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/main/pty', () => ({ ptyPid: () => null, processStarts: async () => new Map() }))

import { CH, REPORT_WORDS, helperNone, type MercReport } from '@shared/ipc'
import { ORPHAN_DETACHED, OWN_CAMP, cleanPicks, newRecord, questKey } from '@core/quests'
import { ASKED_WHOLE_MAX } from '@core/subagents'
import { QuestStore } from '../src/main/quests'
import { SessionWatcher, savedRow } from '../src/main/watcher'
import { ReportReader, PrintTaker, PRINT_BYTES } from '../src/main/reportIndex'
import { diskFiles, printVia } from '../src/main/recordFile'
import { registerPanesIpc, type PanesIpcDeps } from '../src/main/ipc/panes'
import { createBoard } from '../src/main/board'
import { createPrefs } from '../src/main/prefs'
import type { Lifecycle } from '../src/main/lifecycle'
import type { IpcRouter } from '../src/main/ipc/router'
import type { Pane } from '../src/main/panes'
import { UNREAD, askedCutText, askedFolds, followPending, reportNone, settledReport, sweepPicks, whoOf } from '../src/renderer/components/QuestRail'
import { makePane } from './helpers/pane'

const SESSION = '14141414-0000-4000-8000-000000000001'
const SLUG = '-w-r14-report'
const T0 = Date.parse('2026-12-12T02:00:00Z')
const at = (ms: number) => new Date(T0 + ms).toISOString()
const J = (rows: object[]) => rows.map((r) => JSON.stringify(r)).join('\n') + '\n'

// The account folder (CLAUDE_CONFIG_DIR) the records name: a click's watcher reads `<profile>/projects` (projectsRootFor).
let profile: string
let root: string
let sub: string
beforeEach(() => {
  profile = fs.mkdtempSync(path.join(os.tmpdir(), 'harnes-r14-'))
  root = path.join(profile, 'projects')
  sub = path.join(root, SLUG, SESSION, 'subagents')
  fs.mkdirSync(sub, { recursive: true })
  fs.writeFileSync(path.join(root, SLUG, `${SESSION}.jsonl`), J([{ type: 'user', timestamp: at(0), uuid: 'u0', message: { role: 'user', content: '[text:10]' } }]))
})
afterEach(() => {
  vi.useRealTimers()
  // A watcher let go as the test ended may still be writing its last file.
  fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
})

const prompt = (uuid: string, text = 'Placeholder task') => ({ type: 'user', timestamp: at(100), uuid, message: { role: 'user', content: text } })
const text = (uuid: string, ms: number, words: string, stop: string | null = null) => ({ type: 'assistant', timestamp: at(ms), uuid, message: { id: `msg_${uuid}`, role: 'assistant', stop_reason: stop, content: [{ type: 'text', text: words }] } })
const call = (uuid: string, ms: number) => ({ type: 'assistant', timestamp: at(ms), uuid, message: { id: `msg_${uuid}`, role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: `t-${uuid}`, name: 'Bash', input: {} }] } })
const result = (uuid: string, ms: number, size: number) => ({ type: 'user', timestamp: at(ms), uuid: `r-${uuid}`, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `t-${uuid}`, content: 'x'.repeat(size) }] } })
const work = (from: number, mb: number) => Array.from({ length: mb * 10 }, (_, i) => [call(`b${i}`, from + i * 10), result(`b${i}`, from + i * 10 + 5, 100 * 1024)]).flat()

const fileOf = (agent: string) => path.join(sub, `agent-${agent}.jsonl`)
function write(agent: string, rows: object[]) {
  fs.writeFileSync(path.join(sub, `agent-${agent}.meta.json`), JSON.stringify({ agentType: 'general-purpose', description: 'Placeholder' }))
  fs.writeFileSync(fileOf(agent), J(rows))
}

function router() {
  const handlers = new Map<string, (e: unknown, ...a: unknown[]) => unknown>()
  const add = (c: string, fn: (e: unknown, ...a: unknown[]) => unknown) => void handlers.set(c, fn)
  const ipc: IpcRouter = { handle: add, on: add }
  return { ipc, call: (c: string, ...a: unknown[]) => handlers.get(c)!({}, ...a) as Promise<unknown> }
}
function harness(quests: QuestStore, panes: Pane[]) {
  const r = router()
  const deps: PanesIpcDeps = {
    panes: new Map(panes.map((p) => [p.id, p])), board: createBoard(), prefs: createPrefs({}),
    life: { markPrompt: vi.fn() } as unknown as Lifecycle,
    writePty: vi.fn(), resizePty: vi.fn(), ackOutput: vi.fn(), outputReady: vi.fn(), paintDemo: vi.fn(), sendOutput: vi.fn(),
    groups: () => [], readTail: async () => '', revealPath: vi.fn(), push: vi.fn(), quests,
    // A click's watcher would keep its checkpoints here; the reader is shared either way.
    noticeDir: null,
  }
  registerPanesIpc(r.ipc, deps)
  return { call: r.call, deps }
}
async function live(agent: string, quests = new QuestStore()) {
  const w = new SessionWatcher(SESSION, SLUG, () => {}, root, path.join(root, 'harnes', 'notices'), quests)
  w.setOwner({ paneId: 'p1', generation: 0, proof: 'launched', label: 'P1', profile })
  const m = (await w.read()).mercs.find((x) => x.agentId === agent)
  return { w, m, quests }
}
/** A helper record of a closed pane, as detachPane leaves it, that no watcher of this run has read. */
function detachedRecord(quests: QuestStore, agent: string, over: Record<string, unknown> = {}) {
  quests.settle(SESSION, [newRecord('helper', agent.slice(1), {
    sessionId: SESSION, profile, paneId: 'p1', ownerProof: 'launched', state: 'working', attemptId: 'uuid:w1', lastObservedAt: T0,
    extra: { agentId: agent, slug: SLUG }, ...over,
  })], true)
  quests.detachPane('p1', 'P9')
}

describe('one report reader per profile and session', () => {
  const A = 'a9cdbfe8e4354fb92'
  const big = () => write(A, [prompt('w1'), text('t1', 200, 'Latest words of f851.'), ...work(1_000, 5)])

  it('DETACHED, never indexed: the first click says it is being read; the next click\'s new watcher finds the finished build', async () => {
    big()
    expect(fs.statSync(fileOf(A)).size).toBeGreaterThan(4 * 1024 * 1024)
    const quests = new QuestStore()
    detachedRecord(quests, A)
    const { call } = harness(quests, [])
    const who = { session: SESSION, profile, attempt: 'uuid:w1' }
    const first = await call(CH.openReport, ORPHAN_DETACHED, A.slice(1), false, who) as MercReport
    expect(first.status).toBe('pending')
    expect(first.none).toBe(REPORT_WORDS.pending)
    // The build the first click started, joined from another watcher of the session.
    await new SessionWatcher(SESSION, SLUG, () => {}, root, null, quests).buildReport(fileOf(A))
    const second = await call(CH.openReport, ORPHAN_DETACHED, A.slice(1), false, who) as MercReport
    expect(second.text).toBe('Latest words of f851.')
    expect(second.status).toBeUndefined()
  })

  it('the pane\'s own watcher indexed it before the pane closed: the DETACHED click shows it at once', async () => {
    big()
    const { w, quests } = await live(A)
    w.dispose()
    quests.detachPane('p1', 'P9')
    const { call } = harness(quests, [])
    const r = await call(CH.openReport, ORPHAN_DETACHED, A.slice(1), false, { session: SESSION, profile, attempt: 'uuid:w1' }) as MercReport
    expect(r.text).toBe('Latest words of f851.')
  })
})

describe('a pending panel refreshes by itself', () => {
  it('asks again until the answer comes, as a look only while on screen, then stops', async () => {
    vi.useFakeTimers()
    const answers: MercReport[] = [
      { text: null, file: '/f', status: 'pending' },
      { text: null, file: '/f', status: 'pending' },
      { text: 'All five passed.', file: '/f' },
    ]
    const looks: boolean[] = []
    const load = vi.fn(async (look: boolean) => {
      looks.push(look)
      return answers.shift() ?? null
    })
    const seen = [false, true, true, true]
    const shown: MercReport[] = []
    followPending(load, () => seen.shift() ?? true, (r) => shown.push(r), 1_000)
    for (let i = 0; i < 6; i++) await vi.advanceTimersByTimeAsync(1_000)
    expect(load).toHaveBeenCalledTimes(3)
    expect(looks).toEqual([false, true, true])
    expect(shown.map((r) => r.text)).toEqual([null, null, 'All five passed.'])
  })

  it('stopped when the panel closes; a failed load says it could not be read, not nothing', async () => {
    vi.useFakeTimers()
    const load = vi.fn(async () => { throw new Error('gone') })
    const shown: MercReport[] = []
    const stop = followPending(load, () => true, (r) => shown.push(r), 1_000)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(shown).toEqual([UNREAD])
    stop()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(load).toHaveBeenCalledTimes(1)
  })

  it('end to end: pending before its index, then the refresh shows it, marked read only as a look', async () => {
    const A = 'aa5b8e4e72ff28749'
    write(A, [prompt('w1'), ...work(100, 5), text('t1', 900_000, 'Answer of c5ec.', 'end_turn')])
    // As a launch finds it: its record saved (DONE on uuid:w1), the pane's watcher not yet read, no report index built.
    const quests = new QuestStore()
    quests.settle(SESSION, [newRecord('helper', A.slice(1), { sessionId: SESSION, profile, paneId: 'p1', ownerProof: 'launched', state: 'done', attemptId: 'uuid:w1', lastObservedAt: T0, endedAt: T0 + 1, extra: { agentId: A, slug: SLUG } })], true)
    const fresh = new SessionWatcher(SESSION, SLUG, () => {}, root, null, quests)
    fresh.setOwner({ paneId: 'p1', generation: 0, proof: 'launched', label: 'P1', profile })
    const { call } = harness(quests, [makePane({ id: 'p1', watcher: fresh as never })])
    const who = { session: SESSION, profile, attempt: 'uuid:w1' }
    expect((await call(CH.openReport, 'p1', A.slice(1), false, who) as MercReport).status).toBe('pending')
    await fresh.buildReport(fileOf(A))
    const rec = () => quests.all().find((r) => r.nativeId === A.slice(1))!
    // Off screen: read as not a look (App sends live=true), shown but not marked.
    expect((await call(CH.openReport, 'p1', A.slice(1), true, who) as MercReport).text).toBe('Answer of c5ec.')
    expect(rec().seenAttempt).toBeNull()
    expect((await call(CH.openReport, 'p1', A.slice(1), false, who) as MercReport).text).toBe('Answer of c5ec.')
    expect(rec().seenAttempt).toBe('uuid:w1')
    fresh.dispose()
  })
})

describe('the unusual cases', () => {
  it('(a) LOST CONTACT with a known attempt and its record gone: the open says so and marks nothing', async () => {
    const L = 'a6161616161616161'
    write('a7070707070707070', [prompt('w1'), text('t1', 200, 'Done.', 'end_turn')])
    const { w, quests } = await live('a7070707070707070')
    quests.settle(SESSION, [newRecord('helper', L.slice(1), { sessionId: SESSION, profile, paneId: 'p1', ownerProof: 'launched', state: 'lost-contact', attemptId: 'uuid:l1', lastObservedAt: T0, extra: { agentId: L, slug: SLUG } })], false)
    const { call } = harness(quests, [makePane({ id: 'p1', watcher: w as never })])
    const r = await call(CH.openReport, 'p1', L.slice(1), false, { session: SESSION, profile, attempt: 'uuid:l1' }) as MercReport
    expect(r.status).toBe('not-found')
    expect(r.none).toBe(REPORT_WORDS.noRecord)
    expect(quests.get(questKey(quests.all().find((x) => x.nativeId === L.slice(1))!))!.seenAttempt).toBeNull()
    w.dispose()
  })

  const D = 'a5151515151515151'
  const deliveryLess = [{ type: 'assistant', timestamp: at(400), uuid: 'x1', message: { role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'Placeholder answer' }] } }]

  it('(b) a delivery-less helper written after it was drawn: the click re-reads its files and clears nothing', async () => {
    write(D, deliveryLess)
    const { w, m, quests } = await live(D)
    expect(m?.clearStamp).toBeTruthy()
    const picks = cleanPicks(JSON.parse(JSON.stringify(sweepPicks('p1', [{ kind: OWN_CAMP, merc: m!, children: [] }]))))
    // Written to before the next read: the watcher's cached stamp is still the drawn one.
    fs.appendFileSync(fileOf(D), JSON.stringify(text('x2', 500, 'More words.', 'end_turn')) + '\n')
    const { call } = harness(quests, [makePane({ id: 'p1', watcher: w as never })])
    expect(await call(CH.clearQuests, ['p1'], picks)).toBe(0)
    w.dispose()
  })

  it('(b) a finished delivery-less row drawn from its saved record alone keeps its stamp, and CLEAR takes it by that', async () => {
    write(D, deliveryLess)
    const { w, m, quests } = await live(D)
    const stamp = m!.clearStamp!
    const rec = () => quests.all().find((r) => r.nativeId === D.slice(1))!
    expect(rec().extra?.['clearStamp']).toBe(stamp)
    w.dispose()
    // After a restore: the pane's watcher has not read it yet, so its row is the saved record's (settleRecords savedRow).
    const fresh = new SessionWatcher(SESSION, SLUG, () => {}, root, null, quests)
    fresh.setOwner({ paneId: 'p1', generation: 0, proof: 'launched', label: 'P1', profile })
    const row = savedRow(rec())
    expect(row.clearStamp).toBe(stamp)
    const picks = cleanPicks(JSON.parse(JSON.stringify(sweepPicks('p1', [{ kind: OWN_CAMP, merc: row, children: [] }]))))
    expect(picks).toHaveLength(1)
    const { call } = harness(quests, [makePane({ id: 'p1', watcher: fresh as never })])
    expect(await call(CH.clearQuests, ['p1'], cleanPicks([{ ...picks[0]!, stamp: 'other' }]))).toBe(0)
    expect(await call(CH.clearQuests, ['p1'], picks)).toBe(1)
    expect(rec().clearedAttempt).toBe(`stamp:${stamp}`)
    fresh.dispose()
  })

  it('(c) a same-size rewrite on the same inode puts an answer where the index said none: the open shows it', async () => {
    const A = 'a1c1c1c1c1c1c1c1c'
    const rows = [prompt('w1'), text('t1', 200, 'Early words.'), call('c1', 300), result('c1', 310, 2_000)]
    write(A, rows)
    const { w } = await live(A)
    expect((await w.readReport(A.slice(1), 'uuid:w1')).text).toBe('Early words.')
    const ino = fs.statSync(fileOf(A)).ino
    // The last row replaced by an answer of exactly its length.
    const lastLen = Buffer.byteLength(JSON.stringify(rows[3]))
    const base = JSON.stringify(text('t2', 320, ''))
    const answer = text('t2', 320, 'Rewritten answer.' + ' '.repeat(lastLen - Buffer.byteLength(base) - 'Rewritten answer.'.length))
    expect(Buffer.byteLength(JSON.stringify(answer))).toBe(lastLen)
    const before = fs.statSync(fileOf(A)).size
    fs.writeFileSync(fileOf(A), J([...rows.slice(0, 3), answer]))
    expect(fs.statSync(fileOf(A)).size).toBe(before)
    expect(fs.statSync(fileOf(A)).ino).toBe(ino)
    expect((await w.readReport(A.slice(1), 'uuid:w1')).text).toBe('Rewritten answer.')
    w.dispose()
  })

  it('(c) the print a scan takes is printVia\'s, from the bytes it read, also when it starts part-way', async () => {
    const A = 'a2c2c2c2c2c2c2c2c'
    write(A, [prompt('w1'), text('t1', 200, 'Words.'), call('c1', 300), result('c1', 310, 3 * PRINT_BYTES)])
    const f = fileOf(A)
    const st = (await diskFiles.stat(f))!
    const bytes = fs.readFileSync(f)
    const whole = PrintTaker.fresh()
    whole.push(bytes)
    expect(whole.print()).toBe((await printVia(diskFiles, f, st.size))!.print)
    const cut = bytes.indexOf(0x0a) + 1
    const head = (await printVia(diskFiles, f, cut))!.print
    const part = (await PrintTaker.before(diskFiles, f, cut, st, head))!
    part.push(bytes.subarray(cut))
    expect(part.print()).toBe(whole.print())
    expect(await PrintTaker.before(diskFiles, f, cut, st, 'not-it')).toBeNull()
  })
})

describe('every panel text is a true claim', () => {
  it('a record there that could not be read says so, not that its answer is missing', async () => {
    const files = { ...diskFiles, stat: async () => { throw Object.assign(new Error('denied'), { code: 'EACCES' }) } }
    const r = await new ReportReader(files, { dir: null, slot: async () => () => {}, slotBytes: 1 }).read('/x/agent-a.jsonl', null)
    expect(r.status).toBe('unavailable')
    expect(helperNone(r)).toBe(REPORT_WORDS.unavailable)
  })
  it('a load that failed or gave nothing is unread, never "nothing written"', () => {
    expect(settledReport(null)).toEqual(UNREAD)
    expect(reportNone(UNREAD, false, 'No final message in this record.')).toBe(REPORT_WORDS.noRecord)
  })
  it('the report\'s own words win over the camp\'s', () => {
    expect(reportNone({ status: undefined, none: 'Output unavailable: its file was not found.' }, false, 'No output to show.')).toBe('Output unavailable: its file was not found.')
    expect(reportNone({ status: 'pending' }, false, 'x')).toBe(REPORT_WORDS.pending)
    expect(reportNone({}, false, 'No final message in this record.')).toBe('No final message in this record.')
  })
  it('a cut says how much, and points to the rest only where a button opens it', () => {
    expect(askedCutText(1_234, 'SHOW RECORD')).toBe('Cut here: 1,234 more characters, which SHOW RECORD opens in full.')
    expect(askedCutText(1_234, null)).toBe('Cut here: 1,234 more characters are not shown.')
  })
  it('the fold offers the whole prompt whenever it hides some: many short lines too', () => {
    expect(askedFolds('a\nb\nc\nd', false)).toBe(true)
    expect(askedFolds('short', false)).toBe(false)
    expect(askedFolds('short', true)).toBe(true)
  })
  it('a helper\'s cut request names SHOW RECORD; its status words travel as `none`', async () => {
    const A = 'a3c3c3c3c3c3c3c3c'
    write(A, [prompt('w1', 'Q'.repeat(ASKED_WHOLE_MAX + 10)), text('t1', 200, 'Done.', 'end_turn')])
    const { w, m, quests } = await live(A)
    const { call } = harness(quests, [makePane({ id: 'p1', watcher: w as never })])
    const r = await call(CH.openReport, 'p1', A.slice(1), false, whoOf(m!)) as MercReport
    expect(r.askedCut).toBe(10)
    expect(r.askedRest).toBe('SHOW RECORD')
    expect(r.none).toBeUndefined()
    w.dispose()
  })
})
