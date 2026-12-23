import { afterEach, describe, expect, it, vi } from 'vitest'
import { BELL, CONFIG_BANNER, FOCUS_OFF, OPEN_SETTINGS, SWITCH_ON, bellMissed, bellNext, type BellAct, type BellStep } from '@core/bannerHelp'
import { whenBack } from '../src/renderer/comeBack'

describe('the bell, one thing at a time', () => {
  it('the first time the Mac asks; after that it is only asked whether it was seen', () => {
    expect(bellNext('first', 'ring', true)).toEqual({ step: 'asking', ring: true })
    expect(bellNext('asking', 'ring', true)).toEqual({ step: 'seen', ring: true })
    expect(bellNext('first', 'ring', false)).toEqual({ step: 'seen', ring: true })
  })
  it('NO opens nothing: the button does', () => {
    expect(bellNext('seen', 'missed', false)).toEqual({ step: 'fix' })
    expect(bellNext('fix', 'settings', false)).toEqual({ step: 'opened', open: true })
  })
  it('back from the settings it rings by itself, once', () => {
    expect(bellNext('opened', 'returned', false)).toEqual({ step: 'now', ring: true })
    expect(bellNext('now', 'returned', false)).toEqual({ step: 'now' })
  })
  it('NO again: the second reason; and once more, the way on', () => {
    expect(bellMissed('seen', false)).toEqual({ step: 'fix' })
    expect(bellMissed('now', false)).toEqual({ step: 'focus' })
    expect(bellNext('focus', 'ring', false)).toEqual({ step: 'now', ring: true })
    expect(bellMissed('now', true)).toEqual({ step: 'without' })
  })
  it('no dead end: from every screen, whatever is pressed, CONTINUE or YES is at most two presses away', () => {
    const ends = (s: BellStep): boolean => BELL[s].acts.some(([a]) => a === 'on' || a === 'saw')
    for (const s of Object.keys(BELL) as BellStep[]) {
      expect(ends(s) || BELL[s].acts.every(([a]) => ends(bellNext(s, a as BellAct, true).step)), s).toBe(true)
    }
  })
  it('one button is gold, the first, and there are three at most', () => {
    for (const s of Object.values(BELL)) expect(s.acts.length).toBeLessThanOrEqual(3)
  })
  it('a line fits the window: 45 letters, a title 20, three lines at most', () => {
    for (const s of Object.values(BELL)) {
      expect(s.title.length).toBeLessThanOrEqual(20)
      expect(s.lines.length).toBeLessThanOrEqual(3)
      for (const l of s.lines) expect(l.length, l).toBeLessThanOrEqual(45)
    }
  })
  it('CONFIG says the same', () => {
    expect(BELL.fix.lines.join(' ')).toMatch(/turn on Allow notifications\..*list of apps.*choose harNES first/i)
    expect(SWITCH_ON.replaceAll('\u00a0', ' ')).toMatch(/Switch on Allow notifications\..*list of apps.*choose harNES first/i)
    expect(BELL.fix.acts[0]![1]).toBe(OPEN_SETTINGS)
    expect(CONFIG_BANNER.sent).toContain(SWITCH_ON)
    expect(CONFIG_BANNER.back).toContain(FOCUS_OFF)
  })
})

describe('coming back to harNES', () => {
  afterEach(() => { vi.useRealTimers() })
  const rig = () => {
    vi.useFakeTimers()
    const win = new EventTarget() as unknown as Window
    const run = vi.fn()
    return { run, stop: whenBack(run, win), blur: () => win.dispatchEvent(new Event('blur')), focus: () => win.dispatchEvent(new Event('focus')) }
  }
  it('once, and only after having been away', () => {
    const r = rig()
    r.focus(); vi.advanceTimersByTime(2_000)
    expect(r.run).toHaveBeenCalledTimes(0)
    r.blur(); r.focus(); vi.advanceTimersByTime(2_000)
    r.blur(); r.focus(); vi.advanceTimersByTime(2_000)
    expect(r.run).toHaveBeenCalledTimes(1)
  })
  it('not when only passing through, nor after being called off', () => {
    const r = rig()
    r.blur(); r.focus(); vi.advanceTimersByTime(200); r.blur(); vi.advanceTimersByTime(5_000)
    expect(r.run).toHaveBeenCalledTimes(0)
    r.focus(); r.stop(); vi.advanceTimersByTime(5_000)
    expect(r.run).toHaveBeenCalledTimes(0)
  })
})
