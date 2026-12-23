/** LOAD in a small window: what gives way, in which order, and that it ends. */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { MOST_GIVEN, nextLoadFit, type LoadFit } from '../src/renderer/loadFit'

/** Draws until it is the same one twice. `fits`: from which level on there is a row. */
function settle(from: LoadFit, shape: string, fits: number): { fit: LoadFit; draws: number } {
  let fit = from
  for (let draws = 1; draws < 50; draws++) {
    const next = nextLoadFit(fit, shape, fit.level >= fits)
    if (next === fit) return { fit, draws }
    fit = next
  }
  throw new Error('never settles')
}

describe('what gives way on LOAD', () => {
  it('nothing where there is room, and only as much as it takes', () => {
    for (let need = 0; need <= MOST_GIVEN; need++) {
      const { fit, draws } = settle({ shape: '', level: 0 }, '960x600', need)
      expect(fit.level).toBe(need)
      expect(draws).toBeLessThanOrEqual(MOST_GIVEN + 2)
    }
  })
  it('it ends where nothing helps', () => {
    expect(settle({ shape: '', level: 0 }, '400x300', 99).fit.level).toBe(MOST_GIVEN)
  })
  it('from cartridge to cartridge it only gives more; a new window size starts over', () => {
    const small = settle({ shape: '', level: 0 }, '960x600', 5).fit
    expect(nextLoadFit(small, '960x600', true)).toBe(small)
    expect(settle(small, '960x600', 6).fit.level).toBe(6)
    expect(settle(small, '1914x1429', 0).fit).toEqual({ shape: '1914x1429', level: 0 })
  })
  it('with nothing given way no rule of it applies: every one asks for data-fit', () => {
    const css = fs.readFileSync(path.join(__dirname, '../src/renderer/styles.css'), 'utf8')
    const block = css.slice(css.lastIndexOf('--- LOAD in a small window'), css.lastIndexOf('min-height: 104px'))
    const rules = [...block.matchAll(/^([.@][^{]*)\{/gm)].map((m) => m[1]!.trim())
    expect(rules.length).toBeGreaterThan(20)
    expect(rules.filter((r) => !r.includes('data-fit'))).toEqual(['.drawer-body', '.drawer-more'])
    expect(block).toContain('.drawer-body { display: contents; }')
  })
})

it('the stylesheet states its encoding, first of all: its signs were read as garbage without it', () => {
  expect(fs.readFileSync(path.join(__dirname, '../src/renderer/styles.css')).subarray(0, 18).toString('latin1')).toBe('@charset "UTF-8";\n')
})
