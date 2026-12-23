import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { BELL, type BellStep } from '@core/bannerHelp'
import { LAMPS } from '../core'
import { BUTTONS, HEADINGS, WORDS, kept, line, type Slot } from '../words'

/** The list the words were agreed in: `slot: text`, one to a line. */
const LIST = new Map(fs.readFileSync(path.join(__dirname, 'words.md'), 'utf8').split('\n')
  .flatMap((l) => { const m = /^([a-z][\w.?-]*): (.+)$/.exec(l); return m ? [[m[1]!, m[2]!] as const] : [] }))
const labels = (slot: string): string[] => LIST.get(slot)!.split('|').map((b) => b.replace(/\(.*?\)/g, '').trim())
/** Slots that are not a line of WORDS. */
const elsewhere = (slot: string): boolean => slot.startsWith('bell.') || slot.endsWith('buttons') || slot === 'lamp.labels.lit' || slot === 'shelf.first.headings'
const slots = [...LIST.keys()]

describe('every slot says what the list says', () => {
  it('the list was read', () => { expect(slots.length).toBeGreaterThan(90) })
  it.each(slots.filter((s) => !elsewhere(s)))('%s', (slot) => {
    expect(WORDS[slot as Slot]?.replace(/\s+/g, ' ')).toBe(LIST.get(slot))
  })
  it('and nothing is said that is not in it', () => {
    expect(Object.keys(WORDS).filter((s) => !LIST.has(s))).toEqual([])
  })
  it.each(Object.keys(BELL) as BellStep[])('the bell: %s', (step) => {
    const lines = [LIST.get(`bell.${step}`), ...[1, 2, 3].map((n) => LIST.get(`bell.${step}.${n}`))].filter(Boolean)
    expect(BELL[step].title).toBe(LIST.get(`bell.${step}.title`))
    expect(BELL[step].lines).toEqual(lines)
    expect(BELL[step].acts.map(([, label]) => label)).toEqual(labels(`bell.${step}.buttons`))
  })
  it('the buttons', () => {
    const known = new Set<string>(Object.values(BUTTONS))
    for (const slot of slots.filter((s) => s.endsWith('buttons') && !s.startsWith('bell.'))) for (const l of labels(slot)) expect(known, `${slot}: ${l}`).toContain(l)
    expect(labels('shelf.first.headings')).toEqual([...HEADINGS])
  })
  it('the lanterns', () => {
    const at = (s: string): string[] => ['', '.1', '.2', '.3'].flatMap((n) => LIST.get(s + n) ?? [])
    expect(LAMPS[0].lines).toEqual(at('lamp.warm'))
    expect(LAMPS[0].litLines).toEqual(at('lamp.warm.lit'))
    expect(LAMPS[1].lines).toEqual(at('lamp.labels'))
    expect(LAMPS[1].litLines).toEqual(at('lamp.labels'))
  })
})

describe('the lines themselves', () => {
  const ui = fs.readdirSync(path.join(__dirname, '../ui')).filter((f) => f.endsWith('.ts')).map((f) => fs.readFileSync(path.join(__dirname, '../ui', f), 'utf8')).join('\n')
    + fs.readFileSync(path.join(__dirname, '../core.ts'), 'utf8')
  it('each has a place where it is said', () => {
    // `tty.taken` stands for its two lines.
    expect(Object.keys(WORDS).filter((s) => !ui.includes(`'${s}'`) && !ui.includes(`'${s.replace(/\.[12]$/, '')}'`))).toEqual([])
  })
  it('fit the window: 45 letters, a title 20', () => {
    for (const [slot, text] of Object.entries(WORDS)) {
      if (/^(story|shelf)/.test(slot)) continue
      const full = line(slot as Slot, { AGENT: 'CLAUDE CODE', Agent: 'Claude Code', other: 'Claude Code', name: '' })
      expect(full.length, text).toBeLessThanOrEqual(slot.endsWith('.title') ? 20 : slot === 'tty.close?' ? 60 : 47)
    }
  })
  it('names and numbers are put in, and a last word is not left alone', () => {
    expect(line('shelf.count', { n: 12, m: 9 })).toBe('harNES found 12 projects. Here are the last 9.')
    expect(kept('one two three')).toBe('one two\u00a0three')
  })
})
