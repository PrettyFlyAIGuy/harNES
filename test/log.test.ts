/**
 * Logging rules.
 *
 * The point of these tests is not that a line comes out - it is that the three
 * properties the design depends on actually hold: a log line can never throw, a
 * repeating failure cannot flood the file, and a hot path costs an integer add.
 */

import { describe, it, expect } from 'vitest'
import {
  Counters,
  DEFAULT_LEVEL,
  LEVELS,
  RepeatSuppressor,
  RingBuffer,
  formatRecord,
  levelFrom,
  logFileName,
  pruneLogFiles,
  shouldLog,
  type LogRecord,
} from '@core/log'

const rec = (over: Partial<LogRecord> = {}): LogRecord => ({
  t: Date.UTC(2026, 7, 29, 12, 0, 0),
  lvl: 'info',
  src: 'main',
  msg: 'session-start',
  ...over,
})

describe('levels', () => {
  it('admits everything at or below the configured level', () => {
    expect(shouldLog('info', 'error')).toBe(true)
    expect(shouldLog('info', 'info')).toBe(true)
    expect(shouldLog('info', 'debug')).toBe(false)
    expect(shouldLog('debug', 'debug')).toBe(true)
    expect(shouldLog('error', 'warn')).toBe(false)
  })

  it('falls back rather than accepting a junk level from the environment', () => {
    expect(levelFrom('debug')).toBe('debug')
    expect(levelFrom('  WARN ')).toBe('warn')
    expect(levelFrom('verbose')).toBe(DEFAULT_LEVEL)
    expect(levelFrom(undefined)).toBe(DEFAULT_LEVEL)
    expect(levelFrom('')).toBe(DEFAULT_LEVEL)
  })

  it('has a rank for every level it claims to know', () => {
    for (const l of LEVELS) expect(shouldLog('debug', l)).toBe(true)
  })
})

describe('formatRecord', () => {
  it('writes one parseable JSON line', () => {
    const parsed = JSON.parse(formatRecord(rec({ ctx: { pane: 'a', slot: 1 } })))
    expect(parsed.msg).toBe('session-start')
    expect(parsed.lvl).toBe('info')
    expect(parsed.src).toBe('main')
    expect(parsed.ctx).toEqual({ pane: 'a', slot: 1 })
    expect(parsed.t).toBe('2026-08-29T12:00:00.000Z')
  })

  it('keeps an error’s message AND its code - the code is the whole diagnosis', () => {
    // ENOENT ("it is gone") vs EACCES ("it is there and we cannot read it") is
    // exactly the distinction every silent catch in this codebase threw away.
    const err = Object.assign(new Error('permission denied'), { code: 'EACCES' })
    const parsed = JSON.parse(formatRecord(rec({ ctx: { err } })))
    expect(parsed.ctx.err).toEqual({ err: 'permission denied', code: 'EACCES' })
  })

  it('NEVER throws on a circular ctx - a logger that throws is an outage', () => {
    const circular: Record<string, unknown> = { name: 'loop' }
    circular['self'] = circular
    expect(() => formatRecord(rec({ ctx: circular }))).not.toThrow()
    const parsed = JSON.parse(formatRecord(rec({ ctx: circular })))
    expect(parsed.ctx.self).toBe('[unserialisable]')
    expect(parsed.ctx.name).toBe('loop')
  })

  it('truncates a huge value instead of writing a transcript into the log', () => {
    const parsed = JSON.parse(formatRecord(rec({ ctx: { dump: 'x'.repeat(50_000) } })))
    expect(parsed.ctx.dump.length).toBeLessThan(500)
    expect(parsed.ctx.dump).toContain('+49600')
  })

  it('survives values that JSON does not model', () => {
    const parsed = JSON.parse(formatRecord(rec({
      ctx: { big: BigInt(9), fn: () => 1, un: undefined, sym: Symbol('s') },
    })))
    expect(parsed.ctx.big).toBe('9')
    expect(parsed.ctx.un).toBe(null)
    expect(typeof parsed.ctx.fn).toBe('string')
  })

  it('omits the repeat count when there is nothing to report', () => {
    expect(JSON.parse(formatRecord(rec())).n).toBeUndefined()
    expect(JSON.parse(formatRecord(rec({ n: 12 }))).n).toBe(12)
  })
})

describe('RepeatSuppressor', () => {
  it('emits once, then holds identical records for the window', () => {
    const s = new RepeatSuppressor(1000)
    expect(s.accept('read-failed:/a', 0).emit).toBe(true)
    expect(s.accept('read-failed:/a', 100).emit).toBe(false)
    expect(s.accept('read-failed:/a', 999).emit).toBe(false)
  })

  it('reports how many it held, so the line carries the frequency', () => {
    // The real case: a 1Hz poll failing for a minute is one line saying 59,
    // not 60 identical lines.
    const s = new RepeatSuppressor(1000)
    s.accept('k', 0)
    for (let t = 1; t < 60; t++) s.accept('k', t * 10)
    const next = s.accept('k', 1200)
    expect(next.emit).toBe(true)
    expect(next.repeated).toBe(59)
  })

  it('never conflates two different failures', () => {
    const s = new RepeatSuppressor(1000)
    expect(s.accept('read:/a', 0).emit).toBe(true)
    expect(s.accept('read:/b', 0).emit).toBe(true)
  })

  it('hands back what it is still holding, for a final flush at shutdown', () => {
    const s = new RepeatSuppressor(10_000)
    s.accept('k', 0)
    s.accept('k', 1)
    s.accept('k', 2)
    expect(s.outstanding()).toEqual([{ key: 'k', repeated: 2 }])
  })

  it('reports nothing outstanding when everything was already emitted', () => {
    const s = new RepeatSuppressor(10_000)
    s.accept('k', 0)
    expect(s.outstanding()).toEqual([])
  })
})

describe('Counters', () => {
  it('accumulates and then reads-and-zeroes', () => {
    const c = new Counters()
    c.add('out.bytes', 100)
    c.add('out.bytes', 50)
    c.add('out.chunks')
    expect(c.flush()).toEqual({ 'out.bytes': 150, 'out.chunks': 1 })
    expect(c.flush()).toBeNull()
  })

  it('returns null when nothing happened, so silence writes no line', () => {
    expect(new Counters().flush()).toBeNull()
  })

  it('ignores values that would corrupt a total', () => {
    const c = new Counters()
    c.add('a', NaN)
    c.add('a', Infinity)
    c.add('a', 0)
    expect(c.flush()).toBeNull()
  })
})

describe('RingBuffer', () => {
  it('keeps the newest lines once full, oldest first', () => {
    const r = new RingBuffer(3)
    r.push('1'); r.push('2'); r.push('3'); r.push('4')
    expect(r.toArray()).toEqual(['2', '3', '4'])
  })

  it('is correct before it wraps', () => {
    const r = new RingBuffer(3)
    r.push('1'); r.push('2')
    expect(r.toArray()).toEqual(['1', '2'])
    expect(r.size).toBe(2)
  })

  it('stays bounded no matter how much is pushed', () => {
    const r = new RingBuffer(10)
    for (let i = 0; i < 10_000; i++) r.push(String(i))
    expect(r.toArray()).toHaveLength(10)
    expect(r.toArray()[9]).toBe('9999')
  })
})

describe('log files', () => {
  it('names a run so the directory sorts chronologically as text', () => {
    const a = logFileName(Date.UTC(2026, 7, 29, 9, 0, 0))
    const b = logFileName(Date.UTC(2026, 7, 29, 11, 0, 0))
    expect(a < b).toBe(true)
    expect(a.endsWith('.jsonl')).toBe(true)
    expect(a).not.toContain(':')
  })

  it('keeps the newest runs and returns the rest for deletion', () => {
    const names = ['run-1.jsonl', 'run-2.jsonl', 'run-3.jsonl', 'run-4.jsonl']
    expect(pruneLogFiles(names, 2)).toEqual(['run-1.jsonl', 'run-2.jsonl'])
    expect(pruneLogFiles(names, 10)).toEqual([])
  })

  it('never proposes deleting something that is not one of its own logs', () => {
    const names = ['layout.json', 'notes.txt', 'run-1.jsonl', 'run-2.jsonl']
    expect(pruneLogFiles(names, 1)).toEqual(['run-1.jsonl'])
  })
})
