import { describe, it, expect } from 'vitest'
import { OutputBuffer, EchoTracker, MAX_PENDING_BYTES } from '@core/outputBuffer'

describe('OutputBuffer', () => {
  it('coalesces many chunks into one write', () => {
    const b = new OutputBuffer()
    b.push('a')
    b.push('b')
    b.push('c')
    expect(b.drain()).toBe('abc')
  })

  it('is empty after draining', () => {
    const b = new OutputBuffer()
    b.push('x')
    b.drain()
    expect(b.isEmpty).toBe(true)
    expect(b.pendingBytes).toBe(0)
    expect(b.drain()).toBe('')
  })

  it('IS BOUNDED no matter how long the renderer stalls', () => {
    // The 204GB heap: RAF stops in a hidden window while the PTY keeps producing.
    const b = new OutputBuffer(1000)
    for (let i = 0; i < 10_000; i++) b.push('x'.repeat(100))
    expect(b.pendingBytes).toBeLessThanOrEqual(1000)
  })

  it('evicts the OLDEST output, keeping what is most recent on screen', () => {
    const b = new OutputBuffer(10)
    b.push('1111111111') // fills it
    b.push('2222222222') // evicts the first
    expect(b.drain()).toBe('2222222222')
  })

  it('reports dropped bytes so falling behind is observable', () => {
    const b = new OutputBuffer(10)
    b.push('1111111111')
    b.push('2222222222')
    expect(b.droppedBytes).toBe(10)
  })

  it('does not drop anything while inside the cap', () => {
    const b = new OutputBuffer(100)
    b.push('short')
    expect(b.droppedBytes).toBe(0)
    expect(b.drain()).toBe('short')
  })

  it('ignores empty and non-string pushes', () => {
    const b = new OutputBuffer()
    b.push('')
    b.push(null as unknown as string)
    expect(b.isEmpty).toBe(true)
  })

  it('clears without draining', () => {
    const b = new OutputBuffer()
    b.push('x')
    b.clear()
    expect(b.isEmpty).toBe(true)
  })

  it('defaults to a sane cap', () => {
    expect(MAX_PENDING_BYTES).toBe(256 * 1024)
  })

  it('survives a single chunk larger than the whole cap', () => {
    const b = new OutputBuffer(10)
    b.push('x'.repeat(50))
    // Everything is evicted rather than the buffer being left over cap forever.
    expect(b.pendingBytes).toBeLessThanOrEqual(10)
  })
})

describe('EchoTracker', () => {
  it('recognises the echo of what was just typed', () => {
    const e = new EchoTracker(200)
    e.onInput('ls', 0)
    expect(e.isEcho('ls', 50)).toBe(true)
  })

  it('does NOT treat real output as echo', () => {
    const e = new EchoTracker(200)
    e.onInput('ls', 0)
    expect(e.isEcho('total 48\ndrwxr-xr-x', 50)).toBe(false)
  })

  it('forgets input outside the window, so later output counts as work', () => {
    const e = new EchoTracker(200)
    e.onInput('ls', 0)
    expect(e.isEcho('ls', 1000)).toBe(false)
  })

  it('is false when nothing has been typed', () => {
    expect(new EchoTracker().isEcho('anything', 0)).toBe(false)
  })

  it('handles empty input and output', () => {
    const e = new EchoTracker()
    e.onInput('', 0)
    expect(e.isEcho('', 0)).toBe(false)
    expect(e.pendingCount).toBe(0)
  })

  it('expires old entries rather than growing forever', () => {
    const e = new EchoTracker(100)
    for (let t = 0; t < 50; t++) e.onInput('x', t)
    e.isEcho('probe', 10_000)
    expect(e.pendingCount).toBe(0)
  })
})
