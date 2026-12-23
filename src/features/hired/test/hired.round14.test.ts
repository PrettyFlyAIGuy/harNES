/**
 * ROUND 14 OF THE QUEST ACCURACY WORK, hired jobs: RESULT shows the request
 * and the answer whole, read from the record when opened, of the very turn the
 * row was drawn at; never a silent cut, never an older or empty text for one
 * that cannot be read. The real case (a request a little over 2,000 characters shown as 2,000,
 * an answer over 15,000 given as 8,000) is rebuilt
 * with placeholder text of the same lengths.
 */

import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

// Main's pty module loads node-pty, built for Electron; nothing here has a pty.
vi.mock('../../../main/pty', () => ({ ptyPid: () => null, processStarts: async () => new Map() }))

import { ASKED_WHOLE_MAX } from '@core/subagents'
import { hiredRenderer } from '../renderer'
import type { HiredReport } from '../ipc'
import { Board, L, asked, bash, bashResult, complete, meta, started, traffic } from './harness'

const boards: Board[] = []
const board = (...a: ConstructorParameters<typeof Board>) => {
  const b = new Board(...a)
  boards.push(b)
  return b
}
afterEach(() => {
  for (const b of boards.splice(0)) b.dispose()
  vi.unstubAllGlobals()
})

const MIN = 60_000
const SITE = '/Users/me/projects/site'
const S1 = '11111111-1111-4111-8111-111111111111'
const ID = '01a2666c-0f59-7c5c-8f43-2b0e325bcc90'
const T1 = '01a2666c-5f06-7ad6-a8ed-975e30af3f29'

/** A placeholder text of exactly `n` characters, its first line a title. */
const textOf = (n: number, title = 'Title: Placeholder platform rules') => {
  const body = `${title}\n\n`
  return body + 'x'.repeat(n - body.length)
}
const REQUEST = textOf(2137)
const ANSWER = textOf(15_069, '# Placeholder answer')

/** An agent message line (its last word, or a final answer). */
const said = (turn: string, at: number, text: string, phase?: string) =>
  L({ timestamp: new Date(at).toISOString(), type: 'event_msg', payload: { type: 'item_completed', turn_id: turn, item: { type: 'AgentMessage', content: [{ type: 'text', text }], ...(phase ? { phase } : {}) } } })

async function p8(b: Board, lines?: (t: number) => string[]) {
  const t = b.now - 30 * MIN
  b.say('p8', [bash('toolu_a', t - 2000, `cd ${SITE} && codex exec "Title: Placeholder platform rules"`), bashResult('toolu_a', t - 1000, { task: 'b0000a8aa' })])
  const file = b.rollout(ID, t, lines ? lines(t) : [meta(ID, SITE, t), started(T1, t + 1000), asked(REQUEST, T1, t + 2000), complete(T1, t + 4 * MIN, ANSWER)])
  await b.scan(2)
  return { file, t }
}

const report = async (b: Board, key: string, attempt: string | null): Promise<HiredReport> =>
  (await b.ipc().get('harnes:hiredReport')!({}, key, attempt)) as HiredReport

describe('RESULT reads the whole exchange from the record', () => {
  it('a request over 2,000 characters and an answer over 15,000, whole', async () => {
    const b = board([{ id: 'p8', slot: 8, cwd: SITE, sessionId: S1, pid: 100 }])
    await p8(b)
    const [row] = b.view()['p8']!
    expect(row).toMatchObject({ id: ID, state: 'done', attempt: `turn:${T1}` })
    const r = await report(b, row!.key!, row!.attempt!)
    expect(r.asked).toBe(REQUEST)
    expect(r.asked!.length).toBe(2137)
    expect(r.askedCut).toBeUndefined()
    expect(r.text).toBe(ANSWER)
    expect(r.text!.length).toBe(15_069)
    expect(r.status).toBeUndefined()
  })

  it('in the window: the camp\'s RESULT (and so COPY, which copies its text) gives the whole answer', async () => {
    const b = board([{ id: 'p8', slot: 8, cwd: SITE, sessionId: S1, pid: 100 }])
    await p8(b)
    const ipc = b.ipc()
    vi.stubGlobal('window', {
      harnes: {
        hiredSeen: vi.fn(async () => {}),
        hiredReport: (key: string, attempt: string | null) => ipc.get('harnes:hiredReport')!({}, key, attempt),
      },
    })
    const ui = hiredRenderer.useFeature({ snap: { features: { hired: b.snap() } } } as never)
    const camp = ui.questCamps!('p8').find((c) => c.key === 'hired')!
    const got = (await camp.report(camp.mercs[0]!))!
    expect(got.text).toBe(ANSWER)
    expect(got.asked).toBe(REQUEST)
  })

  it('the answer of a later turn never answers for the row drawn at an earlier one', async () => {
    const b = board([{ id: 'p8', slot: 8, cwd: SITE, sessionId: S1, pid: 100 }])
    const { file } = await p8(b)
    const [row] = b.view()['p8']!
    // `codex exec resume`: a second turn, with its own request and answer.
    b.append(file, [started('t2', b.now), asked('Title: Placeholder second pass', 't2', b.now + 1), complete('t2', b.now + 2, 'Second answer.')])
    b.procs = [{ pid: 400, ppid: 100, command: `codex exec resume ${ID}`, birth: b.now, holds: [file] }]
    await b.scan(2)
    expect(b.view()['p8']![0]!.attempt).toBe('turn:t2')
    // The row still on screen was drawn at turn 1: not that attempt any more, so no text at all.
    const old = await report(b, row!.key!, row!.attempt!)
    expect(old).toMatchObject({ text: null, asked: null, status: 'not-found' })
    // The row drawn now: turn 2's own request and answer, not the first turn's.
    const now = await report(b, row!.key!, 'turn:t2')
    expect(now).toMatchObject({ text: 'Second answer.', asked: 'Title: Placeholder second pass' })
  })

  it('a turn read from a record whose facts are stale (another turn since): read through for the turn asked', async () => {
    const b = board([{ id: 'p8', slot: 8, cwd: SITE, sessionId: S1, pid: 100 }])
    const { file } = await p8(b)
    const [row] = b.view()['p8']!
    // Turn 2 begins in the record; this look has not updated the row yet (no scan).
    b.append(file, [started('t2', b.now), asked('Title: Later', 't2', b.now + 1)])
    const r = await report(b, row!.key!, row!.attempt!)
    expect(r).toMatchObject({ text: ANSWER, asked: REQUEST })
  })

  it('a row held from its saved record, not read again yet: read through the record for its turn, whole', async () => {
    const b = board([{ id: 'p8', slot: 8, cwd: SITE, sessionId: S1, pid: 100 }])
    await p8(b)
    b.restart()
    const [row] = b.view()['p8']!
    expect(row!.checkedAt).toBeDefined()
    const r = await report(b, row!.key!, row!.attempt!)
    expect(r).toMatchObject({ text: ANSWER, asked: REQUEST })
  })

  it('a record there but unreadable is unavailable; one deleted is not-found; never an empty or older text', async () => {
    if (process.getuid?.() === 0) return
    const b = board([{ id: 'p8', slot: 8, cwd: SITE, sessionId: S1, pid: 100 }])
    const { file } = await p8(b)
    const [row] = b.view()['p8']!
    fs.chmodSync(file, 0o000)
    try {
      const r = await report(b, row!.key!, row!.attempt!)
      expect(r).toMatchObject({ text: null, asked: null, status: 'unavailable' })
    } finally {
      fs.chmodSync(file, 0o644)
    }
    // Gone altogether: the same.
    fs.rmSync(file)
    expect(await report(b, row!.key!, row!.attempt!)).toMatchObject({ text: null, status: 'not-found' })
  })

  it('a turn still running: its whole request, no answer, no status, and it says it is still at work', async () => {
    const b = board([{ id: 'p8', slot: 8, cwd: SITE, sessionId: S1, pid: 100 }])
    const t = b.now - 3 * MIN
    b.say('p8', [bash('toolu_a', t - 2000, `cd ${SITE} && codex exec "Title: Placeholder platform rules"`)])
    const file = b.rollout(ID, t, [meta(ID, SITE, t), started(T1, t + 1000), asked(REQUEST, T1, t + 2000), said(T1, t + 3000, 'An interim word.')])
    b.procs = [{ pid: 300, ppid: 100, command: 'codex exec x', birth: t, holds: [file] }]
    await b.scan(2)
    const [row] = b.view()['p8']!
    expect(row!.state).toBe('working')
    const r = await report(b, row!.key!, row!.attempt!)
    expect(r.asked).toBe(REQUEST)
    expect(r.text).toBeNull()
    expect(r.status).toBeUndefined()
    expect(r.none).toBe('Still at work: no final message yet.')
    expect(r.askedNone).toBeUndefined()
  })

  it('an open record with no request yet says so under ASKED, not a blank section', async () => {
    const b = board([{ id: 'p8', slot: 8, cwd: SITE, sessionId: S1, pid: 100 }])
    const t = b.now - 3 * MIN
    b.say('p8', [bash('toolu_a', t - 2000, `cd ${SITE} && codex exec "Title: Placeholder platform rules"`)])
    const file = b.rollout(ID, t, [meta(ID, SITE, t), started(T1, t + 1000)])
    b.procs = [{ pid: 300, ppid: 100, command: 'codex exec x', birth: t, holds: [file] }]
    await b.scan(2)
    const [row] = b.view()['p8']!
    const r = await report(b, row!.key!, row!.attempt!)
    expect(r).toMatchObject({ text: null, asked: null, askedNone: 'Its request is not in the record yet.', none: 'Still at work: no final message yet.' })
    expect(r.status).toBeUndefined()
  })

  it('a turn ended with no final message says that, after reading its end', async () => {
    const b = board([{ id: 'p8', slot: 8, cwd: SITE, sessionId: S1, pid: 100 }])
    await p8(b, (t) => [meta(ID, SITE, t), started(T1, t + 1000), asked(REQUEST, T1, t + 2000),
      L({ timestamp: new Date(t + 4000).toISOString(), type: 'event_msg', payload: { type: 'task_complete', turn_id: T1 } })])
    const [row] = b.view()['p8']!
    const r = await report(b, row!.key!, row!.attempt!)
    expect(r).toMatchObject({ text: null, asked: REQUEST, none: 'Its turn ended with no final message in the record.' })
    expect(r.status).toBeUndefined()
  })

  it('an answer from the final_answer message (no last_agent_message) is read whole too', async () => {
    const b = board([{ id: 'p8', slot: 8, cwd: SITE, sessionId: S1, pid: 100 }])
    await p8(b, (t) => [meta(ID, SITE, t), started(T1, t + 1000), asked(REQUEST, T1, t + 2000), said(T1, t + 3000, ANSWER, 'final_answer'),
      L({ timestamp: new Date(t + 4000).toISOString(), type: 'event_msg', payload: { type: 'task_complete', turn_id: T1 } })])
    const [row] = b.view()['p8']!
    expect((await report(b, row!.key!, row!.attempt!)).text).toBe(ANSWER)
  })

  it('a request past the cap is cut at it, and says by how much', async () => {
    const b = board([{ id: 'p8', slot: 8, cwd: SITE, sessionId: S1, pid: 100 }])
    const huge = textOf(ASKED_WHOLE_MAX + 1234)
    await p8(b, (t) => [meta(ID, SITE, t), started(T1, t + 1000), asked(huge, T1, t + 2000), ...Array.from({ length: 3 }, (_, i) => traffic(1000, t + 3000 + i)), complete(T1, t + 4 * MIN, 'Done.')])
    const [row] = b.view()['p8']!
    const r = await report(b, row!.key!, row!.attempt!)
    expect(r.asked).toBe(huge.slice(0, ASKED_WHOLE_MAX))
    expect(r.askedCut).toBe(1234)
  })
})

describe('Claude jobs: the whole answer, of the run the row shows', () => {
  const P23 = 'p23'
  const iso = (t: number) => new Date(t).toISOString()
  const jobState = (b: Board, over: Record<string, unknown>) => L({
    state: 'done', detail: 'placeholder', intent: REQUEST, name: 'Placeholder job',
    respawnFlags: ['--plugin-dir', `/Users/me/.harnes/summon-link/${P23}`],
    sessionId: '7178d1da-2fde-43d9-8bfa-e8c351840c7f', cwd: SITE, createdAt: iso(b.now - 60 * MIN),
    updatedAt: iso(b.now - 30 * MIN), lastTerminalAt: iso(b.now - 30 * MIN), output: { result: ANSWER },
    ...over,
  })

  it('its 15,069-character result whole, not 8,000; its intent whole; a newer run since the draw gives no text', async () => {
    const b = board([{ id: P23, slot: 23, cwd: SITE, sessionId: S1, pid: 100 }])
    const dir = path.join(b.claude, 'jobs', '7178d1da')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'state.json'), jobState(b, {}))
    await b.scan()
    const [row] = b.view()[P23]!
    expect(row).toMatchObject({ id: 'claude-job:7178d1da', state: 'done' })
    const r = await report(b, row!.key!, row!.attempt!)
    expect(r.text).toBe(ANSWER)
    expect(r.asked).toBe(REQUEST)
    // Run again and done again; the row on screen is the first run's.
    fs.writeFileSync(path.join(dir, 'state.json'), jobState(b, { lastTerminalAt: iso(b.now - 5 * MIN), updatedAt: iso(b.now - 5 * MIN), output: { result: 'Second run.' } }))
    await b.scan()
    expect(await report(b, row!.key!, row!.attempt!)).toMatchObject({ text: null, status: 'not-found' })
  })
})

describe('LOST CONTACT in the window: its no-end words in place of an answer, never as one', () => {
  it('none carries the words; text stays null, so COPY is not offered', async () => {
    const b = board([{ id: 'p8', slot: 8, cwd: SITE, sessionId: S1, pid: 100 }])
    const t = b.now - 3 * MIN
    b.say('p8', [bash('toolu_a', t - 2000, `cd ${SITE} && codex exec "Title: Placeholder platform rules"`)])
    const file = b.rollout(ID, t, [meta(ID, SITE, t), started(T1, t + 1000), asked(REQUEST, T1, t + 2000)])
    b.procs = [{ pid: 300, ppid: 100, command: 'codex exec x', birth: t, holds: [file] }]
    await b.scan(2)
    b.procs = []
    await b.scan(3)
    expect(b.view()['p8']![0]!.state).toBe('lost-contact')
    const ipc = b.ipc()
    vi.stubGlobal('window', { harnes: { hiredSeen: vi.fn(async () => {}), hiredReport: (k: string, a: string | null) => ipc.get('harnes:hiredReport')!({}, k, a) } })
    const ui = hiredRenderer.useFeature({ snap: { features: { hired: b.snap() } } } as never)
    const camp = ui.questCamps!('p8').find((c) => c.key === 'hired')!
    const got = (await camp.report(camp.mercs[0]!))!
    expect(got.text).toBeNull()
    expect(got.asked).toBe(REQUEST)
    expect(got.none).toMatch(/cannot say how it ended/)
    expect(JSON.stringify(got)).not.toContain('\u00b7')
  })
})

describe('a command shown by its first line says how much is left out', () => {
  it('firstLine: a true prefix, labelled', async () => {
    const { firstLine } = await import('../renderer')
    expect(firstLine('cat inventory.txt')).toBe('cat inventory.txt')
    expect(firstLine('python3 - <<EOF\nprint(1)\nEOF')).toBe('python3 - <<EOF (+2 more lines)')
  })
})
