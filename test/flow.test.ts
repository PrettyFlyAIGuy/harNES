import { FLOW_ACK_EVERY, FLOW_HIGH, FLOW_LOW, OutputFlow } from '@core/flow'
import { createFlowControl } from '../src/main/flow'

describe('a pane the window is keeping up with', () => {
  it('is never paused', () => {
    const f = new OutputFlow(100, 10)
    for (let i = 0; i < 1000; i++) {
      expect(f.sent(5)).toBeNull()
      expect(f.acked(5)).toBeNull()
    }
  })
})

describe('a pane the window has fallen behind', () => {
  it('pauses at the high mark, once', () => {
    const f = new OutputFlow(100, 10)
    expect(f.sent(99)).toBeNull()
    expect(f.sent(1)).toBe('pause')
    expect(f.sent(50)).toBeNull()
  })
  it('stays paused until the window has caught up to the low mark, and resumes once', () => {
    const f = new OutputFlow(100, 10)
    f.sent(100)
    expect(f.acked(50)).toBeNull()
    expect(f.acked(40)).toBe('resume')
    expect(f.acked(5)).toBeNull()
  })
  it('can pause again', () => {
    const f = new OutputFlow(100, 10)
    f.sent(100); f.acked(100)
    expect(f.sent(100)).toBe('pause')
  })
  it('a window saying too much cannot run the count negative', () => {
    const f = new OutputFlow(100, 10)
    f.acked(1000)
    expect(f.sent(99)).toBeNull()
    expect(f.sent(1)).toBe('pause')
  })
  it('a window that went away releases it', () => {
    const f = new OutputFlow(100, 10)
    f.sent(100)
    expect(f.reset()).toBe('resume')
    expect(f.reset()).toBeNull()
    expect(f.sent(99)).toBeNull()
  })
  it('the marks leave room: the window answers well before the pause', () => {
    expect(FLOW_ACK_EVERY).toBeLessThan(FLOW_LOW)
    expect(FLOW_LOW).toBeLessThan(FLOW_HIGH)
  })
})

describe('per pane', () => {
  const control = () => {
    const pause = vi.fn(); const resume = vi.fn()
    return { c: createFlowControl({ pause, resume }), pause, resume }
  }
  it('pauses and resumes the right one', () => {
    const { c, pause, resume } = control()
    c.sent('a', FLOW_HIGH)
    c.sent('b', 1)
    expect(pause.mock.calls).toEqual([['a']])
    c.acked('a', FLOW_HIGH)
    expect(resume.mock.calls).toEqual([['a']])
  })
  it('an answer for a pane it never sent to, or one that is junk, changes nothing', () => {
    const { c, resume } = control()
    c.acked('nope', 5)
    c.sent('a', FLOW_HIGH)
    c.acked('a', Number.NaN); c.acked('a', -5); c.acked('a', 'x' as never)
    expect(resume).not.toHaveBeenCalled()
  })
  it('the window going releases every pane', () => {
    const { c, resume } = control()
    c.sent('a', FLOW_HIGH); c.sent('b', FLOW_HIGH); c.sent('c', 1)
    c.resetAll()
    expect(resume.mock.calls.map((x) => x[0]).sort()).toEqual(['a', 'b'])
  })
  it('a closed pane starts clean if its id comes back', () => {
    const { c, pause } = control()
    c.sent('a', FLOW_HIGH)
    c.forget('a')
    c.sent('a', FLOW_HIGH)
    expect(pause).toHaveBeenCalledTimes(2)
  })
})
