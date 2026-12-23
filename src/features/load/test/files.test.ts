import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it, expect } from 'vitest'
import {
  BANNERS_ARMED, CLIMB_FLOOR, FILES_HIGH, LOG_CAP_BYTES, addSample, addTrend, bannerStep, climbLine, climbing, displayPct, filesLevel,
  formatCount, parseLsof, riseOver, topNames, type BannerState, type PaneSample,
} from '../files'
import { appendCapped, logLine } from '../files-log'

describe('the files level', () => {
  it('is normal under 50%, warn from 50%, over from 75%', () => {
    expect(filesLevel(10)).toBe('normal')
    expect(filesLevel(49.9)).toBe('normal')
    expect(filesLevel(50)).toBe('warn')
    expect(filesLevel(74.9)).toBe('warn')
    expect(filesLevel(75)).toBe('over')
    expect(filesLevel(NaN)).toBe('normal')
  })
})

describe('the percentage shown', () => {
  it('never crosses a colour line the reading has not', () => {
    expect([49.9, 50, 74.9, 75, 99.7, 0.4].map((p) => [displayPct(p), filesLevel(p)])).toEqual([
      [49, 'normal'], [50, 'warn'], [74, 'warn'], [75, 'over'], [100, 'over'], [0, 'normal'],
    ])
  })
})

describe('the banners', () => {
  const run = (pcts: number[]) => {
    let s: BannerState = BANNERS_ARMED
    const fired: Array<75 | 90> = []
    for (const p of pcts) {
      const r = bannerStep(s, p)
      s = r.next
      if (r.fire) fired.push(r.fire)
    }
    return fired
  }

  it('fire once crossing 75%, not again while it stays up', () => {
    expect(run([40, 60, 76, 80, 77, 76, 79])).toEqual([75])
  })

  it('fire once more at 90%', () => {
    expect(run([76, 85, 91, 95, 92])).toEqual([75, 90])
  })

  it('a jump straight past 90% fires the 90% one alone', () => {
    expect(run([30, 93, 80, 95])).toEqual([90])
  })

  it('do not re-arm on a dip between 50% and 75%', () => {
    expect(run([80, 60, 80, 55, 91])).toEqual([75, 90])
  })

  it('re-arm only once back under 50%', () => {
    expect(run([80, 49, 80])).toEqual([75, 75])
    expect(run([95, 40, 76, 92])).toEqual([90, 75, 90])
  })
})

describe('climbing', () => {
  const s = (fds: number | null, procs = 10): PaneSample => ({ fds, procs })

  it('three rises in a row by a fifth, above the floor', () => {
    expect(climbing([s(2000), s(2200), s(2500), s(2900)])).toBe('rising')
  })

  it('not below the floor', () => {
    expect(climbing([s(100), s(200), s(400), s(800)])).toBeNull()
    expect(CLIMB_FLOOR).toBeGreaterThan(800)
  })

  it('not when one sample fell or stood still', () => {
    expect(climbing([s(2000), s(2600), s(2500), s(3000)])).toBeNull()
    expect(climbing([s(2000), s(2600), s(2600), s(3000)])).toBeNull()
  })

  it('not on a slow creep under a fifth in all', () => {
    expect(climbing([s(10_000), s(10_100), s(10_200), s(10_300)])).toBeNull()
  })

  it('not with too few samples, or with an unanswered count among them', () => {
    expect(climbing([s(2000), s(3000), s(4000)])).toBeNull()
    expect(climbing([s(2000), s(null), s(4000), s(5000)])).toBeNull()
  })

  it('always at a tenth of the limit, whatever the trend', () => {
    expect(climbing([s(FILES_HIGH)])).toBe('high')
  })

  it('on processes: forty or more and three times the fewest', () => {
    expect(climbing([s(100, 12), s(100, 14), s(100, 61)])).toBe('procs')
    expect(climbing([s(100, 30), s(100, 35), s(100, 61)])).toBeNull()
    expect(climbing([s(100, 5), s(100, 6), s(100, 30)])).toBeNull()
  })

  it('keeps a bounded history', () => {
    let h: PaneSample[] = []
    for (let i = 0; i < 100; i++) h = addSample(h, s(i))
    expect(h).toHaveLength(60)
    expect(h[59]!.fds).toBe(99)
  })

  it('the card line', () => {
    expect(climbLine({ procs: 61, fds: 291_000, climbing: 'high' })).toBe('OPEN FILES HIGH 291K')
    expect(climbLine({ procs: 61, fds: 24_000, climbing: 'rising' })).toBe('OPEN FILES RISING 24K')
    expect(climbLine({ procs: 61, fds: null, climbing: 'procs' })).toBe('PROCESS COUNT UP 61')
  })
})

describe('counting', () => {
  it('counts numbered descriptors per process, not cwd, txt or mapped files', () => {
    const out = parseLsof(['p10', 'fcwd', 'ftxt', 'f0', 'f1', 'f2', 'p11', 'fmem', 'f3', 'p12'])
    expect(out.get(10)).toBe(3)
    expect(out.get(11)).toBe(1)
    expect(out.get(12)).toBe(0)
  })

  it('formats counts short', () => {
    expect(formatCount(950)).toBe('950')
    expect(formatCount(8_837)).toBe('8.8K')
    expect(formatCount(291_000)).toBe('291K')
    expect(formatCount(1_200_000)).toBe('1.2M')
  })

  it('names the most common programs', () => {
    expect(topNames(['node', 'chrome', 'chrome', 'zsh', 'chrome', 'node'], 2)).toEqual([
      { name: 'chrome', count: 3 },
      { name: 'node', count: 2 },
    ])
  })
})

describe('the trend', () => {
  it('keeps one point a minute, the highest, and six hours at most', () => {
    let t: ReturnType<typeof addTrend> = []
    const start = 1_000 * 60_000
    for (let i = 0; i < 8 * 60 * 6; i++) t = addTrend(t, 1000 + i, start + i * 10_000)
    expect(t.length).toBeLessThanOrEqual(361)
    expect(t.length).toBeGreaterThan(350)
  })

  it('says how much it rose in the last hour', () => {
    let t: ReturnType<typeof addTrend> = []
    const start = 1_000 * 60_000
    for (let m = 0; m <= 120; m++) t = addTrend(t, 1000 + m * 100, start + m * 60_000)
    expect(riseOver(t, start + 120 * 60_000, 60 * 60_000)).toBe(6000)
    expect(riseOver([], 0, 60_000)).toBeNull()
  })
})

describe('the log', () => {
  it('rotates past the cap, so the two files never pass twice it', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harnes-files-log-'))
    const file = path.join(dir, 'files.log')
    const cap = 1_000
    const line = logLine({ now: 0, open: 8837, max: 491520, self: 165, top: [{ pane: 'P8', fds: 2910, procs: 61 }] })
    for (let i = 0; i < 100; i++) appendCapped(file, line, cap)
    const a = fs.statSync(file).size
    const b = fs.statSync(`${file}.1`).size
    expect(a).toBeLessThanOrEqual(cap)
    expect(b).toBeLessThanOrEqual(cap)
    expect(fs.existsSync(`${file}.2`)).toBe(false)
    expect(JSON.parse(fs.readFileSync(file, 'utf8').split('\n')[0]!)).toMatchObject({ open: 8837, self: 165, top: [['P8', 2910, 61]] })
    fs.rmSync(dir, { recursive: true })
  })

  it('has a small default cap', () => {
    expect(LOG_CAP_BYTES).toBeLessThanOrEqual(512 * 1024)
  })
})
