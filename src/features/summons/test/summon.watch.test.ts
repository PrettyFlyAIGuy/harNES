/**
 * WATCH's pure rules: the turn cursor, batch IDs and fix reports, the queue,
 * the hourly cap, the reviewer's answers, WRAP UP and restore.
 */

import { describe, it, expect } from 'vitest'
import {
  batchId, cleanWatchView, completedTurns, createWatch, findingsMessage, fixReportFor, needsRefresh, nextWatchReview,
  parseWatchVerdict, reviewPrompt, sentLastHour, watchFromView, watchReply, watchStatus, watchTurn, watchView, wrapUpPrompt,
  MAX_PENDING, type WatchState,
} from '../watch'

const J = (o: unknown) => JSON.stringify(o)
const claudeEntry = (uuid: string, stop: string | null, text: string | null, extra: Record<string, unknown> = {}) =>
  J({ type: 'assistant', uuid, timestamp: '2026-12-05T10:00:00.000Z', message: { id: extra['mid'] ?? `m-${uuid}`, stop_reason: stop, content: text === null ? [{ type: 'tool_use', name: 'Bash' }] : [{ type: 'text', text }] }, ...extra })

describe('completedTurns: the cursor reads every finished turn, in order', () => {
  it('Claude: each end_turn entry, its uuid and its text from the same entry', () => {
    const chunk = [
      claudeEntry('a1', 'tool_use', null),
      J({ type: 'user', message: { content: 'tool result' } }),
      claudeEntry('a2', 'end_turn', 'First turn done.'),
      claudeEntry('b1', 'end_turn', 'Second turn, fast.'),
      claudeEntry('c1', null, 'still thinking'),
    ].join('\n')
    expect(completedTurns('claude', chunk)).toEqual([
      { id: 'a2', text: 'First turn done.', at: Date.parse('2026-12-05T10:00:00.000Z') },
      { id: 'b1', text: 'Second turn, fast.', at: Date.parse('2026-12-05T10:00:00.000Z') },
    ])
  })

  it('Claude: a text block written on an earlier line of the same message is that turn\'s text', () => {
    const chunk = [claudeEntry('x1', null, 'The answer.', { mid: 'M' }), claudeEntry('x2', 'end_turn', null, { mid: 'M' })].join('\n')
    expect(completedTurns('claude', chunk).map((t) => [t.id, t.text])).toEqual([['x2', 'The answer.']])
  })

  it('Claude: a subagent\'s side chain is not the pane\'s turn; half-written lines are skipped', () => {
    const chunk = [claudeEntry('s1', 'end_turn', 'merc talk', { isSidechain: true }), '{"type":"assistant","uu', claudeEntry('ok', 'end_turn', 'mine')].join('\n')
    expect(completedTurns('claude', chunk).map((t) => t.id)).toEqual(['ok'])
  })

  it('Codex: each task_complete, with its turn id and last message', () => {
    const chunk = [
      J({ type: 'event_msg', payload: { type: 'task_started', turn_id: 't1' } }),
      J({ type: 'response_item', payload: { type: 'message', role: 'assistant', phase: 'commentary' } }),
      J({ timestamp: '2026-12-05T10:00:01.000Z', type: 'event_msg', payload: { type: 'task_complete', turn_id: 't1', last_agent_message: 'REVIEW R1\nVERDICT: APPROVE' } }),
    ].join('\n')
    expect(completedTurns('codex', chunk)).toEqual([{ id: 't1', text: 'REVIEW R1\nVERDICT: APPROVE', at: Date.parse('2026-12-05T10:00:01.000Z') }])
  })
})

describe('batch IDs and fix reports', () => {
  it('names a batch by the duo letter and a count', () => {
    expect(batchId('A', 3)).toBe('QA-A3')
  })
  it('a turn naming an unverified batch is its fix report; A1 is not A10', () => {
    const batches = [{ id: 'QA-A1', findings: ['x'], verified: false }, { id: 'QA-A10', findings: ['y'], verified: false }]
    expect(fixReportFor('Fixed everything in QA-A1.', batches)).toBe('QA-A1')
    expect(fixReportFor('QA-A10: 1. FIXED', batches)).toBe('QA-A10')
    expect(fixReportFor('Nothing about batches here', batches)).toBeNull()
    expect(fixReportFor('QA-A1 again', [{ id: 'QA-A1', findings: [], verified: true }])).toBeNull()
  })
})

const T = 1_000_000
const w0 = (): WatchState => createWatch('keep the build green', T)

describe('the queue', () => {
  it('one review in flight; later turns wait and are counted', () => {
    let w = watchTurn(w0(), { id: 't1', text: 'one' }, T)
    w = watchTurn(w, { id: 't2', text: 'two' }, T + 1)
    const a = nextWatchReview(w, T + 2)
    expect(a.review).toMatchObject({ n: 1, kind: 'organic', turn: { id: 't1' } })
    expect(a.w.pending.map((t) => t.id)).toEqual(['t2'])
    const b = nextWatchReview(a.w, T + 3)
    expect(b.review).toBeNull()
    expect(watchView(b.w)).toMatchObject({ pendingCount: 1, turns: 2, inFlight: { n: 1, kind: 'organic' } })
  })

  it('reviews short turns too: nothing is skipped for being brief', () => {
    const w = watchTurn(w0(), { id: 't1', text: 'Pipeline failed.' }, T)
    expect(nextWatchReview(w, T).review?.turn?.text).toBe('Pipeline failed.')
  })

  it('the hourly cap holds reviews back, says so, and lets them go after the hour', () => {
    let w: WatchState = { ...w0(), maxPerHour: 1 }
    w = watchTurn(watchTurn(w, { id: 't1', text: 'a' }, T), { id: 't2', text: 'b' }, T)
    let r = nextWatchReview(w, T)
    w = watchReply(r.w, 'REVIEW R1\nVERDICT: APPROVE', T + 10, 'A').w
    r = nextWatchReview(w, T + 20)
    expect(r.review).toBeNull()
    expect(r.w.held).toBe('HELD: 1/HR CAP')
    expect(watchStatus(r.w)).toBe('HELD: 1/HR CAP')
    expect(sentLastHour(r.w, T + 20)).toBe(1)
    const later = nextWatchReview(r.w, T + 61 * 60_000)
    expect(later.review?.turn?.id).toBe('t2')
    expect(later.w.held).toBeNull()
  })

  it('a flood keeps the newest organic turns and never drops a fix report', () => {
    let w: WatchState = w0()
    w = { ...w, batches: [{ id: 'QA-A1', findings: ['f'], verified: false }] }
    w = watchTurn(w, { id: 'fix', text: 'QA-A1 fixed' }, T)
    for (let i = 0; i < MAX_PENDING + 5; i++) w = watchTurn(w, { id: `o${i}`, text: 'tick' }, T)
    expect(w.pending).toHaveLength(MAX_PENDING)
    expect(w.pending[0]!.id).toBe('fix')
    expect(w.pending.at(-1)!.id).toBe(`o${MAX_PENDING + 4}`)
  })
})

describe('the reviewer\'s answers', () => {
  it('parses APPROVE, up to five findings, and calls anything else unreadable', () => {
    expect(parseWatchVerdict('REVIEW R2\nVERDICT: APPROVE')).toEqual({ verdict: 'approve', findings: [] })
    const many = `VERDICT: FINDINGS\n${[1, 2, 3, 4, 5, 6, 7].map((i) => `${i}. finding ${i}`).join('\n')}`
    expect(parseWatchVerdict(many).findings).toHaveLength(5)
    // The form itself, echoed back, is not an answer.
    expect(parseWatchVerdict('VERDICT: APPROVE | FINDINGS').verdict).toBe('unreadable')
    expect(parseWatchVerdict('looks fine to me').verdict).toBe('unreadable')
    expect(parseWatchVerdict('VERDICT: FINDINGS\n(none listed)').verdict).toBe('unreadable')
  })

  it('APPROVE is silent: nothing goes to the implementer', () => {
    const r = nextWatchReview(watchTurn(w0(), { id: 't1', text: 'x' }, T), T)
    const res = watchReply(r.w, 'REVIEW R1\nVERDICT: APPROVE', T + 5, 'A')
    expect(res.relay).toBeNull()
    expect(res.w).toMatchObject({ reviewed: 1, lastVerdict: 'approve', inFlight: null, lastSummary: 'R1 review: approve' })
  })

  it('findings go back as one batch with an ID, and stay open', () => {
    const r = nextWatchReview(watchTurn(w0(), { id: 't1', text: 'x' }, T), T)
    const res = watchReply(r.w, 'REVIEW R1\nVERDICT: FINDINGS\n1. [Important] a.ts:3 — off by one\n2. [Minor] b.ts:9 — typo', T + 5, 'A')
    expect(res.relay).toEqual({ batch: 'QA-A1', findings: ['[Important] a.ts:3 — off by one', '[Minor] b.ts:9 — typo'] })
    expect(res.w.open.map((f) => f.batch)).toEqual(['QA-A1', 'QA-A1'])
    expect(res.w.nextBatch).toBe(2)
  })

  it('a fix report is verified once: unresolved findings stay on the card, nothing is sent back', () => {
    let r = nextWatchReview(watchTurn(w0(), { id: 't1', text: 'x' }, T), T)
    let w = watchReply(r.w, 'VERDICT: FINDINGS\n1. a\n2. b', T, 'A').w
    w = watchTurn(w, { id: 't2', text: 'QA-A1: 1. FIXED 2. FIXED' }, T)
    expect(w.pending[0]!.fixOf).toBe('QA-A1')
    // A second turn naming the same batch is organic: the batch is verified once.
    w = watchTurn(w, { id: 't3', text: 'about QA-A1 again' }, T)
    expect(w.pending[1]!.fixOf).toBeNull()
    r = nextWatchReview(w, T)
    expect(r.review).toMatchObject({ kind: 'verify', batch: 'QA-A1' })
    const res = watchReply(r.w, 'REVIEW R2\nVERDICT: FINDINGS\n1. b is still wrong', T, 'A')
    expect(res.relay).toBeNull()
    expect(res.w.open).toEqual([{ batch: 'QA-A1', text: 'b is still wrong' }])
    const ok = watchReply(r.w, 'REVIEW R2\nVERDICT: APPROVE', T, 'A')
    expect(ok.w.open).toEqual([])
  })

  it('a reply naming another review is not this one\'s answer', () => {
    const r = nextWatchReview(watchTurn(w0(), { id: 't1', text: 'x' }, T), T)
    const res = watchReply(r.w, 'REVIEW R7\nVERDICT: APPROVE', T, 'A')
    expect(res.ignored).toBe(true)
    expect(res.w.inFlight?.n).toBe(1)
  })
})

describe('WRAP UP', () => {
  it('takes the place of the queue, goes out once, and its answer ends the watch', () => {
    let w = watchTurn(watchTurn(w0(), { id: 't1', text: 'a' }, T), { id: 't2', text: 'b' }, T)
    w = { ...w, wrapping: true }
    const r = nextWatchReview(w, T)
    expect(r.review?.kind).toBe('wrapup')
    expect(r.w.pending).toEqual([])
    expect(nextWatchReview({ ...r.w, inFlight: null }, T).review).toBeNull()
    const res = watchReply(r.w, 'REVIEW R1\nVERDICT: FINDINGS\n1. still no test', T, 'A')
    expect(res.done).toBe(true)
    expect(res.relay).toBeNull()
    expect(res.w.open).toEqual([{ batch: 'WRAP', text: 'still no test' }])
  })

  it('waits for the review already out', () => {
    let r = nextWatchReview(watchTurn(w0(), { id: 't1', text: 'a' }, T), T)
    const w = { ...r.w, wrapping: true }
    expect(nextWatchReview(w, T).review).toBeNull()
    r = nextWatchReview(watchReply(w, 'VERDICT: APPROVE', T, 'A').w, T)
    expect(r.review?.kind).toBe('wrapup')
  })
})

describe('the prompts', () => {
  it('every review carries the standing task, the open findings, the reply and the caveat about other writers', () => {
    const w = { ...w0(), open: [{ batch: 'QA-A1', text: 'missing test' }] }
    const r = nextWatchReview(watchTurn(w, { id: 't', text: 'Done: ran the pipeline.' }, T), T)
    const text = reviewPrompt({ review: r.review!, task: w.task, open: w.open, implementer: 'P1 CLAUDE CODE', turnNumber: 1, delta: 'No file changes since the last review.' })
    expect(text).toContain('[PARTY MESSAGE]')
    expect(text).toContain('STANDING TASK: keep the build green')
    expect(text).toContain('[QA-A1] missing test')
    expect(text).toContain('Done: ran the pipeline.')
    expect(text).toContain('Other writers')
    expect(text).toContain("couldn't verify")
    expect(text).toContain('REVIEW R1')
    expect(text).toContain('Do not change files')
  })

  it('the findings message names its batch and asks for it back', () => {
    const t = findingsMessage({ batch: 'QA-B2', findings: ['x'], reviewer: 'P2 CODEX', task: 't' })
    expect(t).toContain('WATCH FINDINGS QA-B2')
    expect(t).toMatch(/name QA-B2 in that reply/)
  })

  it('WRAP UP carries the accumulated turns and the whole delta', () => {
    const t = wrapUpPrompt({ review: { n: 9, kind: 'wrapup', turn: null, batch: null, sentAt: T }, task: 't', open: [], reports: ['turn: did a'], delta: 'D', turns: 4 })
    expect(t).toContain('after 4 implementer turns')
    expect(t).toContain('1. turn: did a')
    expect(t).toContain('SINCE THE WATCH BEGAN')
  })
})

describe('the stamp', () => {
  it('is core\'s stamp, so a WATCH message reads as a party message', async () => {
    const { STAMP } = await import('../core')
    const { WATCH_STAMP } = await import('../watch')
    expect(WATCH_STAMP).toBe(STAMP)
  })
})

describe('restore and refresh', () => {
  it('comes back with the last completed review and nothing queued or in flight', () => {
    let r = nextWatchReview(watchTurn(watchTurn(w0(), { id: 't1', text: 'a' }, T), { id: 't2', text: 'b' }, T), T)
    const w = watchReply(r.w, 'VERDICT: FINDINGS\n1. bad', T + 1, 'A').w
    r = nextWatchReview(w, T + 2)
    const back = cleanWatchView(JSON.parse(JSON.stringify(watchView(r.w))))!
    expect(back).toMatchObject({ reviewed: 1, pendingCount: 0, inFlight: null, lastVerdict: 'findings', open: [{ batch: 'QA-A1', text: 'bad' }] })
    const state = watchFromView(back)
    expect(state.pending).toEqual([])
    expect(state.inFlight).toBeNull()
    expect(cleanWatchView({ nope: 1 })).toBeNull()
  })

  it('refreshes the reviewer past 85% of its window', () => {
    expect(needsRefresh(180_000, 200_000)).toBe(true)
    expect(needsRefresh(100_000, 200_000)).toBe(false)
    expect(needsRefresh(null, 200_000)).toBe(false)
  })
})
