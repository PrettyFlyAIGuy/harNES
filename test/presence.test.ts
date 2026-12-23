/** Whether somebody is really looking at harNES (main/presence): an empty room never counts. */
import { AWAY_AFTER_S, LOOK_MS, createPresence, statedPresence } from '../src/main/presence'

function room(env: Record<string, string | undefined> = {}) {
  const s = { now: 1_000_000, front: true, input: 1_000_000, locked: false, env }
  const p = createPresence({
    now: () => s.now, inFront: () => s.front, locked: () => s.locked, env: () => s.env,
    idleSeconds: () => Math.floor((s.now - s.input) / 1000),
  })
  return {
    s, p,
    /** Time passes, asked as the status tick asks; `touch`: somebody uses the Mac throughout. */
    pass: (ms: number, touch = false) => { for (let t = 0; t < ms; t += 150) { s.now += 150; if (touch) s.input = s.now; p.here() } },
  }
}

describe('somebody is here', () => {
  it('who clicked harNES to the front, at once; and it is a look after a moment', () => {
    const r = room()
    r.p.focus(true)
    expect(r.p.here()).toBe(true)
    expect(r.p.looking()).toBe(false)
    r.pass(LOOK_MS)
    expect(r.p.looking()).toBe(true)
  })
  it('until a minute with no input, and again from the next touch', () => {
    const r = room()
    r.p.focus(true)
    r.pass((AWAY_AFTER_S - 1) * 1000)
    expect(r.p.here()).toBe(true)
    r.pass(8 * 3600_000 / 100)
    expect(r.p.here()).toBe(false)
    r.s.input = r.s.now
    expect(r.p.here()).toBe(true)
    // Back, but what waited is not seen in the same instant.
    expect(r.p.looking()).toBe(false)
    r.pass(LOOK_MS, true)
    expect(r.p.looking()).toBe(true)
  })
})

describe('nobody is here', () => {
  it('when another app is in front, or the window is closed or minimised', () => {
    const r = room()
    r.p.focus(true)
    r.s.front = false
    expect(r.p.here()).toBe(false)
  })
  it('while the Mac is locked, asleep or on another user, even with input', () => {
    const r = room()
    r.p.focus(true)
    for (const why of ['lock', 'sleep', 'user'] as const) {
      r.p.away(why, true)
      r.pass(300, true)
      if (why === 'user') expect(r.p.here(), why).toBe(false)
      r.p.away(why, false)
      r.pass(1_200, true)
      expect(r.p.here(), why).toBe(true)
    }
    r.s.locked = true
    expect(r.p.here()).toBe(false)
  })
  it('when harNES came forward by itself, until the Mac is touched after that', () => {
    const r = room()
    // Somebody typed elsewhere half a second before.
    r.s.input = r.s.now - 500
    r.p.focus(true, true)
    r.pass(3_000)
    expect(r.p.here()).toBe(false)
    r.pass(1_500, true)
    expect(r.p.here()).toBe(true)
  })
  it('when another app closed in the night and left harNES in front', () => {
    const r = room()
    r.s.input = r.s.now - 3 * 3600_000
    r.p.focus(true)
    r.pass(60_000)
    expect(r.p.here()).toBe(false)
  })
})

describe('what somebody has seen', () => {
  it('nothing that turned up after their last touch, though they count as here for a minute', () => {
    const r = room()
    r.p.focus(true)
    r.pass(60_000, true)
    r.pass(30_000)
    const drawn = r.s.now
    r.pass(10_000)
    expect(r.p.here()).toBe(true)
    expect(r.p.touchedSince(drawn)).toBe(false)
    expect(r.p.seenUpTo()!).toBeLessThan(drawn)
    r.s.input = r.s.now
    r.pass(1_200)
    expect(r.p.touchedSince(drawn)).toBe(true)
    expect(r.p.seenUpTo()!).toBeGreaterThan(drawn)
  })
  it('one touch is found whenever it is asked about, and a second that could be either is no', () => {
    const r = room()
    r.p.focus(true)
    const t = r.s.now
    r.s.input = t - 300
    r.pass(20_000)
    expect(r.p.touchedSince(t)).toBe(false)
    r.s.input = r.s.now
    const touched = r.s.now
    r.pass(20_000)
    expect(r.p.touchedSince(touched - 300)).toBe(true)
  })
  it('for somebody at the keys it is now, so a reply ending under their eyes never flashes DONE', () => {
    const r = room()
    r.p.focus(true)
    r.pass(5_000, true)
    expect(r.p.seenUpTo()).toBe(r.s.now)
  })
})

describe('coming back', () => {
  it('from sleep or a lock needs a new touch, even when the idle clock left the night out', () => {
    for (const why of ['sleep', 'lock', 'user'] as const) {
      const r = room()
      r.p.focus(true)
      r.pass(10_000, true)
      const slept = r.s.now
      r.p.away(why, true)
      r.s.now += 8 * 3600_000
      r.s.input = r.s.now - 5_000
      r.p.away(why, false)
      r.pass(5_000)
      expect(r.p.here(), why).toBe(false)
      expect(r.p.touchedSince(slept), why).toBe(false)
      r.pass(1_500, true)
      expect(r.p.here(), why).toBe(true)
      expect(r.p.looking(), why).toBe(false)
    }
  })
  it('a lost "unlocked" or "awake" heals once the Mac is touched and says it is not locked', () => {
    for (const why of ['lock', 'sleep'] as const) {
      const r = room()
      r.p.focus(true)
      r.p.away(why, true)
      r.s.locked = true
      r.pass(5_000, true)
      expect(r.p.here(), why).toBe(false)
      r.s.locked = false
      r.pass(3_000, true)
      expect(r.p.here(), why).toBe(true)
    }
  })
})

describe('a scripted run states it', () => {
  it('somebody, nobody, or worked out; somebody when it does not say', () => {
    expect(statedPresence({})).toBeNull()
    expect(statedPresence({ HARNES_DEMO: '1' })).toBe(true)
    expect(statedPresence({ HARNES_SMOKE_HIDDEN: '1' })).toBe(true)
    expect(statedPresence({ HARNES_SMOKE_HIDDEN: '1', HARNES_SMOKE_PRESENT: '0' })).toBe(false)
    expect(statedPresence({ HARNES_SMOKE_PRESENT: 'real' })).toBeNull()
  })
  it('the idle time can be stated too, and changed while it runs', () => {
    const r = room({ HARNES_SMOKE_PRESENT: 'real', HARNES_SMOKE_IDLE: '0' })
    r.p.focus(true)
    expect(r.p.here()).toBe(true)
    r.s.env['HARNES_SMOKE_IDLE'] = '28800'
    expect(r.p.here()).toBe(false)
  })
  it('and a stated somebody has touched it, unless an idle time says when', () => {
    const r = room({ HARNES_DEMO: '1' })
    expect(r.p.touchedSince(r.s.now)).toBe(true)
    r.s.env['HARNES_SMOKE_IDLE'] = '30'
    expect(r.p.touchedSince(r.s.now - 10_000)).toBe(false)
    expect(r.p.touchedSince(r.s.now - 40_000)).toBe(true)
    r.s.env = { HARNES_SMOKE_PRESENT: '0' }
    expect(r.p.touchedSince(0)).toBe(false)
  })
})
