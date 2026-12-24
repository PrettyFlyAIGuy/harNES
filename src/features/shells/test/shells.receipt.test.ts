/**
 * A SHELL'S RECEIPT: its ending reached the agent that started
 * it when the agent stopped it itself (TaskStop, or its own kill call open as
 * a signal ended it) or its notice was delivered: a row of its own, or taken
 * off the queue into the running turn (core/delivery). A harNES quit on record
 * is settled when it happened. Anything else is unconfirmed (NEEDS YOU for a day).
 */
import { describe, it, expect } from 'vitest'
import { absorb, bookFacts, bookFromFacts, judge, newBook, reasonText, runsKill, shellFromRecord, shellQuestRecord, shellReceipt, shellWord, viewOf } from '../core'

const n = (o: Record<string, unknown>) => ({ notice: { status: 'completed', exitCode: 0, at: 1000, orphan: false, ...o } }) as never
const j = (o: Record<string, unknown> = {}) => ({ state: 'done', reason: null, ...o }) as never

describe('shellReceipt', () => {
  it('stopped by its own agent: delivered, at the stop', () => {
    expect(shellReceipt(n({ from: 'stop', at: 1500 }), j({ state: 'killed' }))).toEqual({ state: 'delivered', at: 1500 })
  })
  it('its notice delivered: delivered, at the delivery (not when it was queued)', () => {
    expect(shellReceipt(n({ at: 1000, deliveredAt: 9000 }), j())).toEqual({ state: 'delivered', at: 9000 })
  })
  it('its notice only queued, or none at all: unconfirmed', () => {
    expect(shellReceipt(n({ at: 1000 }), j())).toEqual({ state: 'unconfirmed', at: null })
    expect(shellReceipt({ notice: null } as never, j({ state: 'failed' }))).toEqual({ state: 'unconfirmed', at: null })
  })
  it('stopped by a harNES quit on record: settled at the quit, never NEEDS YOU', () => {
    expect(shellReceipt({ notice: null } as never, j({ state: 'stopped', reason: { kind: 'restart', by: 'harNES', at: 700 } }))).toEqual({ state: 'delivered', at: 700 })
  })
  it('its session ended with no notice delivered: unconfirmed', () => {
    expect(shellReceipt({ notice: null } as never, j({ state: 'stopped', reason: { kind: 'restart', by: 'session', at: null } }))).toEqual({ state: 'unconfirmed', at: null })
  })
})

const T0 = Date.parse('2026-12-21T16:00:00Z')
const iso = (t: number) => new Date(t).toISOString()
const L = (o: unknown) => JSON.stringify(o)
const call = (id: string, command: string, at: number) => L({ type: 'assistant', timestamp: iso(at), message: { content: [{ type: 'tool_use', id, name: 'Bash', input: { command, description: 'fern' } }] } })
const answer = (id: string, at: number, task?: string) => L({ type: 'user', timestamp: iso(at), message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] }, toolUseResult: { stdout: '', interrupted: false, ...(task ? { backgroundTaskId: task } : {}) } })
const envelope = (task: string, id: string, code: number) => `<task-notification>\n<task-id>${task}</task-id>\n<tool-use-id>${id}</tool-use-id>\n<status>failed</status>\n<summary>Background command "fern" failed with exit code ${code}</summary>\n</task-notification>`
const queue = (operation: string, content: string, at: number, reason?: string) => L({ type: 'queue-operation', operation, timestamp: iso(at), content, ...(reason ? { reason } : {}) })
const ctx = { now: T0 + 600_000, paneStartedAt: null }
const HELPER = { helper: 'a1', helperName: 'fern' }

/** A helper's shell, ended by `code` 60 s in. Its launcher runs `cmd` from `from` to `to` (seconds). */
function run(code: number, cmd: string, from: number, to: number, by: typeof HELPER | Record<string, never> = HELPER, order: 'end-first' | 'kill-first' = 'kill-first') {
  const b = newBook()
  absorb(b, call('t1', 'npx serve', T0), HELPER)
  absorb(b, answer('t1', T0 + 1000, 'bfern0001'), HELPER)
  const kill = () => { absorb(b, call('t2', cmd, T0 + from * 1000), by); absorb(b, answer('t2', T0 + to * 1000), by) }
  const end = () => absorb(b, queue('enqueue', envelope('bfern0001', 't1', code), T0 + 60_000))
  if (order === 'kill-first') { kill(); end() } else { end(); kill() }
  return { b, s: b.shells.get('bfern0001')! }
}

describe('a notice taken into the running turn', () => {
  it('is a delivery at the time it left the queue, five minutes after it was queued', () => {
    const { b, s } = run(1, 'ls', 5, 6)
    expect(viewOf(s, 'p', ctx)!.receipt).toEqual({ state: 'unconfirmed', at: null })
    for (const reason of ['absorbed_mid_turn', 'delivered_to_agent']) {
      const again = run(1, 'ls', 5, 6)
      expect(absorb(again.b, queue('remove', envelope('bfern0001', 't1', 1), T0 + 360_000, reason))).toBe(true)
      expect(viewOf(again.s, 'p', ctx)).toMatchObject({ state: 'failed', endedAt: T0 + 60_000, receipt: { state: 'delivered', at: T0 + 360_000 } })
    }
    // Any other removal proves nothing.
    absorb(b, queue('remove', envelope('bfern0001', 't1', 1), T0 + 360_000, 'cleared'))
    absorb(b, queue('remove', envelope('bfern0001', 't1', 1), T0 + 360_000))
    expect(viewOf(s, 'p', ctx)!.receipt).toEqual({ state: 'unconfirmed', at: null })
  })
})

describe('who sent the signal', () => {
  it.each(['kill-first', 'end-first'] as const)('its own agent, whose kill was open as it ended (%s): STOPPED, and it knows', (order) => {
    for (const code of [143, 144]) {
      const { s } = run(code, 'pkill -f "npx serve"; sleep 2', 59, 62, HELPER, order)
      const v = viewOf(s, 'p', ctx)!
      expect(shellWord(v)).toBe('STOPPED')
      expect(reasonText(v.reason)).toBe(`its agent killed it, exit ${code}`)
      expect(v.receipt).toEqual({ state: 'delivered', at: T0 + 60_000 })
    }
  })
  it('nobody on record: it stays FAILED with its code, and unconfirmed', () => {
    const cases: Array<[number, string, number, number, typeof HELPER | Record<string, never>]> = [
      [143, 'pkill -f serve', 10, 20, HELPER], // its kill was answered long before
      [143, 'pkill -f serve', 61, 62, HELPER], // asked after the end
      [143, 'pkill -f serve', 59, 62, {}], // another agent's kill
      [143, 'kill -0 123; sleep 3', 59, 62, HELPER], // only asks
      [143, 'pkill -f fern', 59, 62, HELPER], // a kill of something else
      [143, 'PID=$(lsof -ti tcp:8899); kill $PID', 59, 62, HELPER], // a pid worked out as it ran: nobody can say whose
      [1, 'pkill -f serve', 59, 62, HELPER], // no signal
    ]
    for (const [code, cmd, from, to, by] of cases) {
      const v = viewOf(run(code, cmd, from, to, by).s, 'p', ctx)!
      expect(v).toMatchObject({ state: 'failed', receipt: { state: 'unconfirmed' } })
      expect(reasonText(v.reason)).toBe(code === 1 ? 'exit 1' : `a stop signal ended it, exit ${code}; who sent it is not known`)
    }
  })
  it('is kept in the checkpoint and in the saved record', () => {
    const { b, s } = run(144, 'pkill -f serve', 59, 62)
    expect(bookFromFacts(JSON.parse(JSON.stringify(bookFacts(b, {})))).book.shells.get('bfern0001')!.agentKill).toBe(true)
    const r = shellQuestRecord(s, judge(s, ctx), { paneId: 'p', file: null, sessionId: null, ownerLabel: null, now: ctx.now }, { cleared: false, seen: false })
    expect(r).toMatchObject({ state: 'killed', extra: { receipt: 'delivered', receiptAt: T0 + 60_000 } })
    expect(judge(shellFromRecord(r)!, ctx)!.reason).toEqual({ kind: 'killed', by: 'agent', code: 144 })
  })
  it('a kill is a command, not a word', () => {
    for (const c of ['kill 1 2', 'pkill -f x; ls', 'lsof -ti tcp:1 | xargs kill', "ssh box 'kill 12'", 'for i in 1; do sleep 1; done; kill $P']) expect(runsKill(c), c).toBe(true)
    for (const c of ['kill -0 $PID', 'grep skill notes', 'echo skill ', "cat > a.sh <<'EOF'\nkill 1\nEOF\nls"]) expect(runsKill(c), c).toBe(false)
  })
})

describe("told only in the helper's own file (2026-12-22)", () => {
  // As on a real Mac: an attachment put into the helper's context, and no line of it in the main chat.
  const put = (content: string, over: Record<string, unknown> = {}, row: Record<string, unknown> = {}) => L({ type: 'attachment', isSidechain: true, agentId: 'a1', timestamp: iso(T0 + 60_000), attachment: { type: 'queued_command', commandMode: 'task-notification', origin: { kind: 'task-notification' }, prompt: content, ...over }, ...row })
  const launched = () => {
    const b = newBook()
    absorb(b, call('t1', 'npx serve', T0), HELPER)
    absorb(b, answer('t1', T0 + 1000, 'bfern0001'), HELPER)
    return b
  }
  const view = (b: ReturnType<typeof newBook>) => viewOf(b.shells.get('bfern0001')!, 'p', ctx)

  it('a failure: FAILED with its code, and its launcher has it', () => {
    const b = launched()
    expect(absorb(b, put(envelope('bfern0001', 't1', 3)), HELPER)).toBe(true)
    expect(view(b)).toMatchObject({ state: 'failed', exitCode: 3, receipt: { state: 'delivered', at: T0 + 60_000 } })
  })
  it('one that finished: over, no longer RUNNING', () => {
    const b = launched()
    absorb(b, put(envelope('bfern0001', 't1', 0).replace('failed</status>', 'completed</status>').replace('failed with exit code 0', 'completed (exit code 0)')), HELPER)
    const s = b.shells.get('bfern0001')
    expect(s === undefined || s.notice?.status === 'completed').toBe(true)
  })
  it('queued in the main chat as well: one ending, now delivered', () => {
    const b = launched()
    absorb(b, queue('enqueue', envelope('bfern0001', 't1', 3), T0 + 60_000))
    expect(view(b)!.receipt).toEqual({ state: 'unconfirmed', at: null })
    absorb(b, put(envelope('bfern0001', 't1', 3)), HELPER)
    expect(view(b)).toMatchObject({ state: 'failed', receipt: { state: 'delivered' } })
  })
  it('taken off the queue an hour later: told then, not when it was queued, whichever is read first', () => {
    const rows = [() => put(envelope('bfern0001', 't1', 3)), () => queue('remove', envelope('bfern0001', 't1', 3), T0 + 3_660_000, 'absorbed_mid_turn')]
    for (const order of [rows, [...rows].reverse()]) {
      const b = launched()
      absorb(b, queue('enqueue', envelope('bfern0001', 't1', 3), T0 + 60_000))
      for (const r of order) absorb(b, r(), HELPER)
      expect(view(b)!.receipt).toEqual({ state: 'delivered', at: T0 + 3_660_000 })
    }
  })
  it.each([
    ['typed by somebody (another origin)', { origin: { kind: 'human' } }, {}],
    ['no origin', { origin: undefined }, {}],
    ['another kind of queued command', { commandMode: 'prompt' }, {}],
    ['another attachment', { type: 'prompt_snapshot' }, {}],
    ['text that only quotes a notice', { prompt: `see ${envelope('bfern0001', 't1', 3)}` }, {}],
    ['not in a helper\'s file', {}, { isSidechain: false }],
    ['the notice of another call', { prompt: envelope('bfern0001', 't9', 3) }, {}],
  ])('says nothing: %s', (_n, over, row) => {
    const b = launched()
    absorb(b, put(envelope('bfern0001', 't1', 3), over, row), HELPER)
    expect(b.shells.get('bfern0001')!.notice).toBeNull()
  })
})

describe('a kill in a call that goes to the background (2026-12-23)', () => {
  // The call `t2` is answered with a task id of its own: at once (run in the background), or after a while (moved there).
  const world = (cmd: string, from: number, sent: number, by: typeof HELPER | Record<string, never> = HELPER) => {
    const b = newBook()
    absorb(b, call('t1', 'npx serve', T0), HELPER)
    absorb(b, answer('t1', T0 + 1000, 'bfern0001'), HELPER)
    const rows: Array<[number, () => void]> = [
      [from, () => absorb(b, call('t2', cmd, T0 + from * 1000), by)],
      [sent, () => absorb(b, answer('t2', T0 + sent * 1000, 'bkill0001'), by)],
      [60, () => absorb(b, queue('enqueue', envelope('bfern0001', 't1', 144), T0 + 60_000))],
    ]
    for (const [, run] of rows.sort((x, y) => x[0] - y[0])) run()
    return b
  }
  const word = (b: ReturnType<typeof newBook>) => { const v = viewOf(b.shells.get('bfern0001')!, 'p', ctx)!; return [v.state, v.receipt!.state] }
  it.each([
    ['run in the background, the end half a second after its answer', 59.4, 59.5],
    ['run in the background, its kill half a minute after its answer', 30, 30.1],
    ['moved to the background after the end', 59.8, 72],
  ])('%s: STOPPED by its agent, who knows', (_n, from, sent) => {
    expect(word(world('sleep 3; pkill -f "npx serve"', from, sent))).toEqual(['stopped', 'delivered'])
    // The same from its saved book.
    expect(word(bookFromFacts(JSON.parse(JSON.stringify(bookFacts(world('pkill -f "npx serve"', from, sent), {})))).book)).toEqual(['stopped', 'delivered'])
  })
  it.each([
    ['names another command', 'pkill -f "npx other"', 59, 59.5, HELPER],
    ['begun after the end', 'pkill -f "npx serve"', 61, 62, HELPER],
    ['another helper\'s', 'pkill -f "npx serve"', 59, 59.5, { helper: 'a2', helperName: 'moss' }],
  ] as const)('one that %s stops nothing: FAILED, and nobody was told', (_n, cmd, from, sent, by) => {
    expect(word(world(cmd, from, sent, by as typeof HELPER))).toEqual(['failed', 'unconfirmed'])
  })
  it('one whose own end came before: it had nothing to do with it', () => {
    const b = newBook()
    absorb(b, call('t1', 'npx serve', T0), HELPER); absorb(b, answer('t1', T0 + 1000, 'bfern0001'), HELPER)
    absorb(b, call('t2', 'pkill -f "npx serve"', T0 + 20_000), HELPER); absorb(b, answer('t2', T0 + 20_100, 'bkill0001'), HELPER)
    absorb(b, queue('enqueue', envelope('bkill0001', 't2', 1), T0 + 21_000))
    absorb(b, queue('enqueue', envelope('bfern0001', 't1', 144), T0 + 60_000))
    expect(word(b)).toEqual(['failed', 'unconfirmed'])
  })
})
