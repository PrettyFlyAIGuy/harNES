import { describe, it, expect } from 'vitest'
import { DEFAULT_SETTINGS, applySetting, cleanSettings, settingSpecs } from '@core/settings'
import {
  BURST_MS, CUES, MAX_GAIN, REPEAT_MS, cueKey, decide, freshMemory,
  hpFell, newCues, quietNow, soundConfig, soundSettings, statusCue, urgency, volumeGain,
  type Cue, type SoundConfig, type SoundContext,
} from '../core'

describe('the cues', () => {
  it('six, in CONFIG order; MERC DONE is gone', () => {
    expect(CUES).toEqual(['asked', 'failed', 'done', 'verdict', 'lowhp', 'spell'])
    expect(CUES as readonly string[]).not.toContain('merc')
  })
  it('most urgent first: failed, asked, verdict, done, low hp, spell', () => {
    const byUrgency = [...CUES].sort((a, b) => urgency(b) - urgency(a))
    expect(byUrgency).toEqual(['failed', 'asked', 'verdict', 'done', 'lowhp', 'spell'])
  })
})

describe('the volume', () => {
  it('linear from 0 to MAX_GAIN, which is -11 dB', () => {
    expect(volumeGain(0)).toBe(0)
    expect(volumeGain(100)).toBeCloseTo(MAX_GAIN, 9)
    expect(volumeGain(50)).toBeCloseTo(MAX_GAIN / 2, 9)
    expect(20 * Math.log10(MAX_GAIN)).toBeCloseTo(-11, 0)
  })
  it('the default 25% is about -23 dB: the -16 LUFS files land near the old beeps', () => {
    expect(20 * Math.log10(volumeGain(25))).toBeCloseTo(-23, 0)
  })
  it('out of range or nonsense is clamped, never louder than 100%', () => {
    expect(volumeGain(-5)).toBe(0)
    expect(volumeGain(NaN)).toBe(0)
    expect(volumeGain(400)).toBeCloseTo(MAX_GAIN, 9)
  })
})

describe('the settings', () => {
  it('defaults: on, 25%, HELP and FAILED on, the rest off, QUIET off', () => {
    const c = soundConfig(DEFAULT_SETTINGS)
    expect(c.on).toBe(true)
    expect(c.volume).toBe(25)
    expect(c.cues).toEqual({ asked: true, failed: true, done: false, verdict: false, lowhp: false, spell: false })
    expect(c.quiet).toBe('off')
  })
  it('every row is on the SOUND tab, in order: switch, volume, the cues, quiet', () => {
    const rows = settingSpecs(soundSettings).filter((s) => s.tab === 'sound').map((s) => s.key)
    expect(rows).toEqual(['sound', 'soundVolume', ...CUES.map(cueKey), 'soundQuiet', 'soundQuietFrom', 'soundQuietUntil'])
  })
  it('a saved switch for the old MERC DONE cue is kept, unread, and harmless', () => {
    const saved = cleanSettings({ ...DEFAULT_SETTINGS, features: { soundMerc: true, soundDone: true } })
    const c = soundConfig(saved)
    expect(Object.keys(c.cues)).toEqual([...CUES])
    expect(c.cues.done).toBe(true)
    expect(settingSpecs(soundSettings).some((s) => s.key === 'soundMerc')).toBe(false)
    // Setting it is a no-op, not an error.
    expect(() => applySetting(saved, 'soundMerc', false, soundSettings)).not.toThrow()
  })
  it('no row names notes any more: PLAY is how to hear one', () => {
    for (const s of settingSpecs(soundSettings).filter((r) => CUES.map(cueKey).includes(r.key))) {
      expect(s.effect).toBe('PLAY, or P, plays it now.')
    }
  })
  it('a volume is clamped to 0-100', () => {
    expect(soundConfig(applySetting(DEFAULT_SETTINGS, 'soundVolume', 400, soundSettings)).volume).toBe(100)
    expect(soundConfig(applySetting(DEFAULT_SETTINGS, 'soundVolume', -3, soundSettings)).volume).toBe(0)
  })
})

describe('QUIET', () => {
  const q = (quiet: SoundConfig['quiet'], quietFrom = 22, quietUntil = 8) => ({ quiet, quietFrom, quietUntil })
  it('ON holds at every hour; OFF never', () => {
    for (let h = 0; h < 24; h++) {
      expect(quietNow(q('on'), h)).toBe(true)
      expect(quietNow(q('off'), h)).toBe(false)
    }
  })
  it('a schedule through midnight: 22 to 8', () => {
    expect(quietNow(q('schedule'), 21)).toBe(false)
    expect(quietNow(q('schedule'), 22)).toBe(true)
    expect(quietNow(q('schedule'), 3)).toBe(true)
    expect(quietNow(q('schedule'), 8)).toBe(false)
  })
  it('a schedule inside a day: 13 to 14', () => {
    expect(quietNow(q('schedule', 13, 14), 13)).toBe(true)
    expect(quietNow(q('schedule', 13, 14), 14)).toBe(false)
  })
  it('a schedule from an hour to itself is no schedule', () => {
    expect(quietNow(q('schedule', 9, 9), 9)).toBe(false)
  })
})

describe('the rules', () => {
  const config = (over: Partial<SoundConfig> = {}): SoundConfig => ({
    ...soundConfig(DEFAULT_SETTINGS),
    cues: Object.fromEntries(CUES.map((c) => [c, true])) as Record<Cue, boolean>,
    ...over,
  })
  const ctx = (over: Partial<SoundContext> = {}): SoundContext => ({
    config: config(), hour: 12, settled: true, focused: true, seen: false, ...over,
  })

  it('plays a HELP from a pane you cannot see', () => {
    expect(decide(freshMemory(), { cue: 'asked', paneId: 'a', at: 0 }, ctx())).toBe('play')
  })
  it('the master switch and the cue switch', () => {
    expect(decide(freshMemory(), { cue: 'asked', paneId: 'a', at: 0 }, ctx({ config: config({ on: false }) }))).toBe('off')
    expect(decide(freshMemory(), { cue: 'done', paneId: 'a', at: 0 }, ctx({ config: config({ cues: { ...config().cues, done: false } }) }))).toBe('disabled')
  })
  it('QUIET mutes everything, failures included', () => {
    expect(decide(freshMemory(), { cue: 'failed', paneId: 'a', at: 0 }, ctx({ config: config({ quiet: 'on' }) }))).toBe('quiet')
    expect(decide(freshMemory(), { cue: 'failed', paneId: 'a', at: 0 }, ctx({ config: config({ quiet: 'schedule' }), hour: 23 }))).toBe('quiet')
    expect(decide(freshMemory(), { cue: 'failed', paneId: 'a', at: 0 }, ctx({ config: config({ quiet: 'schedule' }), hour: 12 }))).toBe('play')
  })
  it('silent while the board comes back', () => {
    expect(decide(freshMemory(), { cue: 'asked', paneId: 'a', at: 0 }, ctx({ settled: false }))).toBe('restoring')
  })
  it('silent in the background: the banner plays its own sound', () => {
    expect(decide(freshMemory(), { cue: 'asked', paneId: 'a', at: 0 }, ctx({ focused: false }))).toBe('background')
  })
  it('never for the pane you are looking at, except a spell you cast', () => {
    expect(decide(freshMemory(), { cue: 'done', paneId: 'a', at: 0 }, ctx({ seen: true }))).toBe('seen')
    expect(decide(freshMemory(), { cue: 'spell', paneId: 'a', at: 0 }, ctx({ seen: true }))).toBe('play')
  })
  it('the same cue from the same pane waits 15 seconds', () => {
    const m = freshMemory()
    expect(decide(m, { cue: 'asked', paneId: 'a', at: 0 }, ctx())).toBe('play')
    expect(decide(m, { cue: 'asked', paneId: 'a', at: REPEAT_MS - 1 }, ctx())).toBe('repeat')
    expect(decide(m, { cue: 'asked', paneId: 'a', at: REPEAT_MS }, ctx())).toBe('play')
  })
  it('another pane is not a repeat, but it is the same burst', () => {
    const m = freshMemory()
    expect(decide(m, { cue: 'done', paneId: 'a', at: 0 }, ctx())).toBe('play')
    expect(decide(m, { cue: 'done', paneId: 'b', at: 100 }, ctx())).toBe('burst')
    expect(decide(m, { cue: 'done', paneId: 'c', at: BURST_MS + 100 }, ctx())).toBe('play')
  })
  it('one sound per burst of finishes', () => {
    const m = freshMemory()
    const played = ['a', 'b', 'c', 'd', 'e', 'f'].map((p, i) => decide(m, { cue: 'done', paneId: p, at: i * 50 }, ctx()))
    expect(played.filter((v) => v === 'play')).toHaveLength(1)
  })
  it('a more urgent cue still gets through a burst; a less urgent one does not', () => {
    const m = freshMemory()
    expect(decide(m, { cue: 'done', paneId: 'a', at: 0 }, ctx())).toBe('play')
    expect(decide(m, { cue: 'failed', paneId: 'b', at: 200 }, ctx())).toBe('play')
    expect(decide(m, { cue: 'asked', paneId: 'c', at: 400 }, ctx())).toBe('burst')
  })
  it('a refused event leaves no trace: it does not start a burst or a cooldown', () => {
    const m = freshMemory()
    expect(decide(m, { cue: 'asked', paneId: 'a', at: 0 }, ctx({ seen: true }))).toBe('seen')
    expect(decide(m, { cue: 'asked', paneId: 'a', at: 10 }, ctx())).toBe('play')
  })
})

describe('what makes a cue', () => {
  const t = (status: string, needsReason: string | null, wasStatus: string, wasReason: string | null = null) =>
    statusCue({ status, needsReason, wasStatus, wasReason })
  it('a fresh HELP or FAILED', () => {
    expect(t('needs-you', 'asked', 'working')).toBe('asked')
    expect(t('needs-you', 'failed', 'working')).toBe('failed')
    expect(t('needs-you', 'failed', 'needs-you', 'asked')).toBe('failed')
  })
  it('DONE only from a running turn', () => {
    expect(t('needs-you', 'done', 'working')).toBe('done')
    expect(t('needs-you', 'done', 'idle')).toBeNull()
  })
  it('DONE only for a success seen live: work lost, stopped by a quit or found in history makes none', () => {
    expect(statusCue({ status: 'needs-you', needsReason: 'done', wasStatus: 'working', wasReason: null, success: false })).toBeNull()
    expect(statusCue({ status: 'needs-you', needsReason: 'done', wasStatus: 'working', wasReason: null, success: true })).toBe('done')
    // HELP and FAILED are not completions: they still sound.
    expect(statusCue({ status: 'needs-you', needsReason: 'failed', wasStatus: 'working', wasReason: null, success: false })).toBe('failed')
  })
  it('nothing for a state that did not move, or that does not need you', () => {
    expect(t('needs-you', 'asked', 'needs-you', 'asked')).toBeNull()
    expect(t('working', null, 'idle')).toBeNull()
    expect(t('idle', null, 'needs-you', 'done')).toBeNull()
  })
  it('HP falling into the low band, from a known tier', () => {
    expect(hpFell('warn', 'low')).toBe(true)
    expect(hpFell('ok', 'low')).toBe(true)
    expect(hpFell('low', 'low')).toBe(false)
    expect(hpFell(null, 'low')).toBe(false)
    expect(hpFell('low', 'warn')).toBe(false)
  })
})

describe('the window plays each cue once', () => {
  it('a first look plays nothing it finds waiting', () => {
    expect(newCues({ cues: [{ n: 3, cue: 'asked' }] }, null)).toEqual({ play: [], seen: 3 })
  })
  it('a first look at nothing still lets the next cue play', () => {
    const first = newCues({ cues: [] }, null)
    expect(first.seen).toBe(0)
    expect(newCues({ cues: [{ n: 1, cue: 'asked' }] }, first.seen).play).toEqual(['asked'])
  })
  it('plays only what is newer, in order', () => {
    expect(newCues({ cues: [{ n: 1, cue: 'asked' }, { n: 2, cue: 'done' }, { n: 3, cue: 'failed' }] }, 1))
      .toEqual({ play: ['done', 'failed'], seen: 3 })
    expect(newCues({ cues: [{ n: 3, cue: 'failed' }] }, 3).play).toEqual([])
  })
})
