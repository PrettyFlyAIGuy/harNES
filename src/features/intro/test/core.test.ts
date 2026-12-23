import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from '@core/settings'
import {
  ANSWER_AFTER_MS, HUSH_MS, LAMPS, STAND_MS, standsFor, SKY, answering, answers, gridOf, hushLeft,
  AGENTS, AGENT_WORDS, hasClaudeStatus, introVolume, lookEvery, playsAtStart, scripted, stateFromExit, typable, typedBinary,
} from '../core'

describe('when it plays', () => {
  const env = { HOME: '/Users/x', PATH: '/bin' }
  it('on a Mac with no board, and again until it has ended', () => {
    expect(playsAtStart({ mark: null, board: false, env })).toBe(true)
    // harNES saves an empty board within seconds, so a board says nothing once it has begun.
    expect(playsAtStart({ mark: 'begun', board: true, env })).toBe(true)
    expect(playsAtStart({ mark: 'begun', board: false, env })).toBe(true)
  })
  it('never for somebody who has a board, and never twice', () => {
    expect(playsAtStart({ mark: null, board: true, env })).toBe(false)
    expect(playsAtStart({ mark: 'done', board: true, env })).toBe(false)
    expect(playsAtStart({ mark: 'done', board: false, env })).toBe(false)
  })
  it('never in a demo, a smoke run or a script; a log level is not one', () => {
    for (const k of ['HARNES_DEMO', 'HARNES_SMOKE_SCRIPT', 'HARNES_ANYTHING']) {
      expect(playsAtStart({ mark: null, board: false, env: { ...env, [k]: '1' } })).toBe(false)
      expect(playsAtStart({ mark: 'begun', board: false, env: { ...env, [k]: '1' } })).toBe(false)
    }
    expect(scripted({ HARNES_LOG: 'debug' })).toBe(false)
    expect(scripted({ HARNES_DEMO: '' })).toBe(false)
  })
})

describe('answering a question', () => {
  it('only a key that went down once it had been visible long enough, and never one held down', () => {
    expect([0, 300, ANSWER_AFTER_MS - 1, ANSWER_AFTER_MS, 5_000].map((ms) => answers(1_000, 1_000 + ms))).toEqual([false, false, false, true, true])
    expect(answers(1_000, 9_000, true)).toBe(false)
  })
  it('ENTER every 0.3 or 0.9 seconds: each of nine questions is seen for at least that long', () => {
    for (const every of [300, 600, 900]) {
      // A question comes up 130 ms after the last was answered, wherever that falls between two presses.
      let shown = 130
      const seen: number[] = []
      for (let t = 0; seen.length < 9; t += every) if (answers(shown, t)) { seen.push(t - shown); shown = t + 130 }
      expect(Math.min(...seen), `every ${every} ms`).toBeGreaterThanOrEqual(ANSWER_AFTER_MS)
    }
  })
})

describe('HARNES_INTRO=1', () => {
  it('a script that asks for it gets it, by the same rules as a person', () => {
    const env = { HARNES_SMOKE_HIDDEN: '1', HARNES_DEMO: '1', HARNES_INTRO: '1' }
    expect(playsAtStart({ mark: null, board: false, env })).toBe(true)
    expect(playsAtStart({ mark: null, board: true, env })).toBe(false)
    expect(playsAtStart({ mark: 'done', board: false, env })).toBe(false)
  })
  it('any other value keeps it away', () => {
    expect(playsAtStart({ mark: null, board: false, env: { HARNES_INTRO: '0' } })).toBe(false)
  })
})

describe('the agents', () => {
  it('looked for every 3 seconds, and every 15 once nobody has done anything for a minute', () => {
    expect([0, 59_999, 60_000, 3_600_000].map(lookEvery)).toEqual([3_000, 3_000, 15_000, 15_000])
  })
  it('asks only a Claude Code that knows the question', () => {
    expect(hasClaudeStatus('2.1.100 (Claude Code)')).toBe(true)
    expect(hasClaudeStatus('2.2.0 (Claude Code)')).toBe(true)
    expect(hasClaudeStatus('2.1.99 (Claude Code)')).toBe(false)
    expect(hasClaudeStatus('1.9.300')).toBe(false)
    expect(hasClaudeStatus('')).toBe(false)
  })
  it('only a plain no is a no', () => {
    expect([0, 1, 2, null].map(stateFromExit)).toEqual(['ready', 'signin', 'ready', 'ready'])
  })
  it('each command is one line, from its maker, and cannot run by itself', () => {
    for (const a of AGENTS) {
      const w = AGENT_WORDS[a]
      expect(w.install).toMatch(/^curl -fsSL https:\/\/(claude\.ai|chatgpt\.com)\//)
      expect(typable(w.install)).toBe(w.install)
    }
    expect(typable('login\r\n; rm\x1b[A\x03')).toBe('login; rm[A')
  })
  it('a program the shell does not know yet is typed by its path', () => {
    const home = '/Users/x'
    expect(typedBinary('codex', '/Users/x/.local/bin/codex', home, true)).toBe('codex')
    expect(typedBinary('codex', '/Users/x/.local/bin/codex', home, false)).toBe('~/.local/bin/codex')
    expect(typedBinary('codex', "/Volumes/it's/codex", home, false)).toBe(`'/Volumes/it'\\''s/codex'`)
  })
})

describe('words that nobody can read must not appear', () => {
  it('what changes by itself waits until a second has passed', () => {
    expect(STAND_MS).toBeGreaterThanOrEqual(1_000)
    expect(standsFor(5_000, 5_300)).toBe(STAND_MS - 300)
    expect(standsFor(5_000, 5_000 + STAND_MS)).toBe(0)
    // Nothing is in view.
    expect(standsFor(-Infinity, 5)).toBe(0)
  })
})

describe('hammering ENTER from the title on never lights a lantern unread', () => {
  it.each([50, 100, 300, 600, 650, 900])('a press every %i ms: the first that counts comes when the question has stood a second', (every) => {
    for (let phase = 0; phase < every; phase += 10) {
      let t = phase
      while (!answers(0, t, false, STAND_MS)) t += every
      expect(t).toBeGreaterThanOrEqual(STAND_MS)
    }
  })
  it('held down, never', () => {
    expect(answers(0, 60_000, true, STAND_MS)).toBe(false)
  })
})

describe('the keyboard is handed over', () => {
  it('only once the keys that answer an agent have been still', () => {
    expect(hushLeft(1_000, 1_000)).toBe(HUSH_MS)
    expect(hushLeft(1_000, 1_000 + HUSH_MS - 1)).toBe(1)
    expect(hushLeft(1_000, 1_000 + HUSH_MS)).toBe(0)
    // By mouse, with no key at all: at once.
    expect(hushLeft(-Infinity, 5)).toBe(0)
  })
  it('longer than somebody takes between two presses who is not reading', () => {
    expect(HUSH_MS).toBeGreaterThan(900)
  })
  it('ENTER, ESC and SPACE answer; a letter does not', () => {
    expect(['Enter', 'Escape', ' ', 'a', 'ArrowDown'].map(answering)).toEqual([true, true, true, false, false])
  })
})

describe('one grid of whole pixels', () => {
  const sizes = [[840, 480], [1680, 960], [1024, 768], [1200, 700], [1440, 810], [1440, 900], [2880, 1800], [1914, 1429], [3828, 2858], [2560, 1000], [3840, 2160]] as const
  it.each(sizes)('%i by %i: the longest line fits, and the gates do', (w, h) => {
    const g = gridOf(w, h)
    expect(Number.isInteger(g.k) && Number.isInteger(g.world)).toBe(true)
    // A line of 45 letters is about 300 of these; the frame of the member beside it is smaller where it is narrow.
    expect(w / g.k - 16 - (g.narrow ? 82 : 138)).toBeGreaterThanOrEqual(314)
    expect(((h / g.k - 34 - g.high) * g.k) / g.world).toBeGreaterThanOrEqual(SKY)
    expect(g.world).toBeLessThanOrEqual(g.k)
  })
  it('the usual windows, in their own size', () => {
    expect(gridOf(1440, 900)).toMatchObject({ k: 3, world: 3 })
    expect(gridOf(1914, 1429)).toMatchObject({ k: 4, world: 4, high: 138 })
    // The same picture on a Retina screen, on twice the pixels.
    expect(gridOf(2880, 1800)).toMatchObject({ k: 6, world: 6 })
  })
})

describe('the lanterns', () => {
  it('three lines at most, 45 letters each, and each says that it uses allowance', () => {
    for (const l of LAMPS) {
      expect(l.title.length).toBeLessThanOrEqual(20)
      expect(l.lines.length).toBeLessThanOrEqual(3)
      expect(l.litLines.length).toBeLessThanOrEqual(3)
      for (const s of [...l.lines, ...l.litLines]) expect(s.length, s).toBeLessThanOrEqual(45)
      expect(l.lines.join(' ')).toMatch(/allowance/)
      expect(l.litLines.join(' ')).toMatch(/your allowance/)
    }
  })
})

describe('its sounds follow CONFIG', () => {
  const at = (features: Record<string, unknown>, hour = 12): number => introVolume({ ...DEFAULT_SETTINGS, features }, hour)
  it('SOUND off, QUIET MODE on, and its hours', () => {
    expect(at({})).toBe(0.25)
    expect(at({ sound: false })).toBe(0)
    expect(at({ soundQuiet: 'on' })).toBe(0)
    expect(at({ soundQuiet: 'schedule' }, 23)).toBe(0)
    expect(at({ soundQuiet: 'schedule' }, 7)).toBe(0)
    expect(at({ soundQuiet: 'schedule' }, 8)).toBe(0.25)
    expect(at({ soundQuiet: 'schedule', soundQuietFrom: 9, soundQuietUntil: 17 }, 12)).toBe(0)
  })
  it('VOLUME, clamped', () => {
    expect(at({ soundVolume: 100 })).toBe(1)
    expect(at({ soundVolume: 0 })).toBe(0)
    expect(at({ soundVolume: 900 })).toBe(1)
  })
})
