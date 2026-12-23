import { describe, expect, it } from 'vitest'
import { demoFiles, demoMac } from '../demo'
import { LEAST_ROWS, MOST_ROWS, UNFITTED, nextFit, panelParts, type Fit } from '../fit'
import { foldRows, suggest } from '../mac'

const NOW = 1e12
const HOUR = 3_600_000
const STATES = ['ok', 'busy', 'over', 'memory', 'files', 'files-over'] as const
/** A demo state as the panel sees it, with its longest advice: P5 long idle, P1 starting short programs. */
function state(want: string) {
  const v = demoMac(want).view(true, 'cpu', null)
  const f = demoFiles(want, NOW)
  const ctx = {
    state: v.state, backingUp: v.panel!.backingUp, short: v.panel!.short, leftovers: f.leftovers, memTotal: v.mem!.total, files: f.panes, now: NOW,
    panes: [{ id: 'demo-1', label: 'P1 EMBERLY', idleSince: null }, { id: 'demo-5', label: 'P5 DOTFILES', idleSince: NOW - 5 * HOUR }, { id: 'demo-8', label: 'P8 CINDER', idleSince: null }],
  }
  return { rows: v.panel!.rows, ctx }
}
type Parts = ReturnType<typeof panelParts>
type Draw = (limit: number, openKey: string | null) => Parts

/** Draws, measures and fits, over and over, as the window does. Answers how many draws it took, or null if it never settled. */
function settle(draw: Draw, height: number, openKey: string | null, from: Fit = UNFITTED): { draws: number; fit: Fit; cut: boolean } | null {
  let fit = from
  for (let draws = 1; draws <= 50; draws++) {
    const { rows, tips } = draw(fit.limit, openKey)
    // As styles.css has them: a row 27px, an opened one 90 more, a line of advice 20 and 17 around it.
    const list = 30 + rows!.length * 27 + (openKey && rows!.some((r) => r.key === openKey) ? 90 : 0)
    const others = 190 + 34 + (tips.length ? 35 + tips.reduce((n, t) => n + 17 + 20 * Math.ceil(t.text.length / 42), 0) : 0)
    const overflows = others + list > height - 88
    const next = nextFit(fit, [height, openKey, tips.map((t) => t.id).join()].join('/'), overflows)
    if (next === fit) return { draws, fit, cut: overflows }
    fit = next
  }
  return null
}
const HEIGHTS = Array.from({ length: 30 }, (_, i) => 480 + i * 20)

describe('the advice and the folded list', () => {
  it.each(STATES)('advice comes from every row, and folding never changes it: %s', (want) => {
    const { rows, ctx } = state(want)
    const whole = suggest({ ...ctx, rows })
    for (let limit = LEAST_ROWS; limit <= MOST_ROWS; limit++) {
      for (const open of [null, ...rows.map((r) => r.key)]) expect(panelParts(rows, limit, open, ctx).tips).toEqual(whole)
    }
  })
  it('it matters here: worked out from the folded rows, the advice does change', () => {
    const { rows, ctx } = state('over')
    expect(suggest({ ...ctx, rows: foldRows(rows, 3, null) })).not.toEqual(suggest({ ...ctx, rows }))
  })
})

describe('fitting settles', () => {
  it.each(STATES)('at 30 heights, with any row open or none, after a few draws: %s', (want) => {
    const { rows, ctx } = state(want)
    const draw: Draw = (limit, open) => panelParts(rows, limit, open, ctx)
    for (const open of [null, ...rows.map((r) => r.key)]) {
      let last = UNFITTED
      for (const h of [...HEIGHTS, ...[...HEIGHTS].reverse()]) {
        // Opened at this height, and resized to it from the one before.
        const fresh = settle(draw, h, open)
        const moved = settle(draw, h, open, last)
        expect(fresh, `${h}px`).not.toBeNull()
        expect(moved, `${h}px`).not.toBeNull()
        expect(Math.max(fresh!.draws, moved!.draws)).toBeLessThanOrEqual(MOST_ROWS + 2)
        expect(moved!.fit.limit).toBe(fresh!.fit.limit)
        // Cut only when the list has given up all it can.
        if (fresh!.cut) expect(fresh!.fit.limit).toBe(LEAST_ROWS)
        last = moved!.fit
      }
    }
  })
  it('and this would catch the loop that blanked the window: advice from the folded rows never settles', () => {
    const { rows, ctx } = state('over')
    const old: Draw = (limit, open) => {
      const folded = foldRows(rows, limit, open)
      return { rows: folded, tips: suggest({ ...ctx, rows: folded }) }
    }
    expect(HEIGHTS.some((h) => settle(old, h, null) === null)).toBe(true)
  })
  it('even if what it is fitted for changed at every draw, it goes back to every row, never past the least', () => {
    let f = UNFITTED
    for (let i = 0; i < 100; i++) {
      f = nextFit(f, String(i), true)
      expect(f.limit).toBeGreaterThanOrEqual(LEAST_ROWS)
      expect(f.limit).toBeLessThanOrEqual(MOST_ROWS)
    }
  })
})
