/**
 * AN ARMED BUTTON CAN BE READ, in every theme, at rest, under the pointer and
 * with the keyboard on it. CONFIRM RESET could not: a rule for quiet
 * text on light grounds outweighed the button's own armed colours.
 *
 * The stylesheets themselves are read, and the rule that wins is worked out as a
 * browser does, by weight and then order; the colours are the themes'. A press
 * that asks for a second one and is not in the list below fails the last test.
 */
import fs from 'node:fs'
import path from 'node:path'
import postcss from 'postcss'
import { contrast, isLightGround, smallInk, systemToCssVars, type System } from '@core/theme'
import { NES_SYSTEM } from '../src/systems/nes'
import { SYSTEMS } from '../src/systems'
import { featureHere } from './helpers/featureHere'

type El = { tag: string; classes: string[]; attrs: Record<string, string>; states: string[]; first?: boolean }
const el = (spec: string, states: string[] = []): El => {
  const [tag, ...classes] = spec.split('.')
  return { tag: tag || 'div', classes, attrs: {}, states }
}

/** Each press-again button, as it is drawn: what holds it, then itself. `ground` false: words on the page's own ground. */
const ALL: Array<{ name: string; at: string; feature?: string; file: string }> = [
  { name: 'CONFIRM RESET', at: 'div.cfg > div.cfg-head > button.cfg-restore.silk.armed', file: 'src/renderer/components/SettingsMenu.tsx' },
  { name: 'STOP 5173?', at: 'div.stage > span.stage-ports > span.port.front.armed > button.port-kill.armed', file: 'src/renderer/components/StagePorts.tsx' },
  { name: 'STOP 5173? in the PORTS menu', at: 'span.ports-menu > div.ports-menu-list > span.port.back.armed > button.port-kill.armed', file: 'src/renderer/components/StagePorts.tsx' },
  { name: 'EJECT', at: 'div.stage > span.ledger-eject > button.stage-eject.armed', file: 'src/renderer/App.tsx' },
  { name: 'EJECT, its key', at: 'div.stage > button.stage-eject.armed > span.hk', file: 'src/renderer/App.tsx' },
  { name: 'EJECT in the pane menu', at: 'div.pane-menu > span.pane-menu-eject > button.stage-eject.armed', file: 'src/renderer/App.tsx' },
  { name: 'UNLINK? on the stage', at: 'div.stage > span.sm-actions > button.stage-eject.sm-btn.armed', feature: 'summons', file: 'ui/Summon.tsx' },
  { name: 'DISMISS? on the stage', at: 'div.stage > span.sm-actions > button.stage-eject.sm-btn.armed.sm-stop', feature: 'summons', file: 'ui/Summon.tsx' },
  { name: 'UNLINK? and DISMISS? in the quest log', at: 'aside.quests > div.pq > button.railbtn.pq-btn.danger.armed', feature: 'summons', file: 'ui/Summon.tsx' },
  { name: 'CONFIRM END ALL', at: 'aside.quests > div.qcard.q-util.files-left > div.files-left-acts > button.files-end.silk.confirm', feature: 'load', file: 'files-renderer.tsx' },
  { name: 'CONFIRM STOP', at: 'div.mac-panel > div.mac-prog > button.mac-stop.silk.confirm', feature: 'load', file: 'renderer.tsx' },
  { name: 'CONFIRM DISBAND', at: 'div.rail-section.silk > div.cg-actions > button.confirm', feature: 'collections', file: 'ui/GroupHeader.tsx' },
  { name: 'CONFIRM DISBAND ALL', at: 'span.cg-hwrap > div.cg-hmenu > button.confirm', feature: 'collections', file: 'ui/GroupsMenu.tsx' },
  { name: 'DELETE a spell', at: 'div.book > div.edit-acts > button.railbtn.danger', file: 'src/renderer/components/SpellBook.tsx' },
]
/** Without those of a feature whose whole folder was deleted. */
const ARMED = ALL.filter((a) => !a.feature || featureHere(a.feature)).map((a) => ({ ...a, file: a.feature ? path.join('src/features', a.feature, a.file) : a.file }))

const SHEETS = ['src/renderer/styles.css', ...fs.readdirSync('src/features').flatMap((f) => ['styles.css', 'files.css'].map((n) => path.join('src/features', f, n)))].filter((f) => fs.existsSync(f))

// --- which rule wins -------------------------------------------------------------------
type Weight = [number, number, number]
const heavier = (a: Weight, b: Weight): number => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]
/** Split at the top level only: not inside brackets. */
function split(s: string, at: RegExp): string[] {
  const out = ['']
  let depth = 0
  for (const c of s) {
    if (c === '(' || c === '[') depth++
    if (c === ')' || c === ']') depth--
    if (depth === 0 && at.test(c)) out.push('')
    else out[out.length - 1] += c
  }
  return out.map((x) => x.trim()).filter(Boolean)
}
const PIECE = /^(?:\*|[a-z][\w-]*|\.[\w-]+|\[[^\]]+\]|::?[a-z-]+(?:\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\))?)/i
/** The weight with which one compound (`button.a:hover`) takes this element, or null. */
function takes(compound: string, e: El): Weight | null {
  const w: Weight = [0, 0, 0]
  let rest = compound
  while (rest) {
    const p = PIECE.exec(rest)?.[0]
    if (!p) return null
    rest = rest.slice(p.length)
    if (p === '*') continue
    if (p.startsWith('.')) { if (!e.classes.includes(p.slice(1))) return null; w[1]++; continue }
    if (p.startsWith('[')) {
      const [, k, v] = /^\[([\w-]+)(?:="?([^"\]]*)"?)?\]$/.exec(p) ?? []
      if (!k || !(k in e.attrs) || (v !== undefined && e.attrs[k] !== v)) return null
      w[1]++
      continue
    }
    if (p.startsWith('::')) return null
    if (p.startsWith(':')) {
      const [, name, args] = /^:([a-z-]+)(?:\((.*)\))?$/i.exec(p)!
      if (name === 'is' || name === 'where' || name === 'not') {
        // The heaviest of the list counts, whichever of them took it: the trap this test is about.
        const list = split(args!, /,/)
        const hit = list.some((s) => takes(s, e) !== null)
        if (name === 'not' ? hit : !hit) return null
        if (name !== 'where') { const h = list.map(weigh).sort(heavier).at(-1)!; w[0] += h[0]; w[1] += h[1]; w[2] += h[2] }
        continue
      }
      if (name === 'root' ? e.tag !== 'html' : !e.states.includes(name!)) return null
      w[1]++
      continue
    }
    if (p !== e.tag) return null
    w[2]++
  }
  return w
}
function weigh(compound: string): Weight {
  const w: Weight = [0, 0, 0]
  for (let rest = compound; rest;) {
    const p = PIECE.exec(rest)?.[0]
    if (!p) return w
    rest = rest.slice(p.length)
    if (/^[.[]|^:(?!:)/.test(p)) w[1]++
    else if (p !== '*') w[2]++
  }
  return w
}
/** The weight with which a selector takes the last of these elements, or null. */
function matches(selector: string, line: readonly El[]): Weight | null {
  const steps = split(selector.replace(/\s*([>+~])\s*/g, ' $1 '), /\s/)
  const go = (s: number, i: number): Weight | null => {
    const here = i >= 0 ? takes(steps[s]!, line[i]!) : null
    if (!here) return null
    if (s === 0) return here
    const add = (up: Weight | null): Weight | null => up && [up[0] + here[0], up[1] + here[1], up[2] + here[2]]
    if (steps[s - 1] === '+' || steps[s - 1] === '~') return null
    if (steps[s - 1] === '>') return add(go(s - 2, i - 1))
    for (let k = i - 1; k >= 0; k--) { const up = go(s - 1, k); if (up) return add(up) }
    return null
  }
  return go(steps.length - 1, line.length - 1)
}

const RULES: Array<{ selector: string; prop: string; value: string; important: boolean; order: number }> = []
for (const file of SHEETS) {
  postcss.parse(fs.readFileSync(file, 'utf8')).walkDecls(/^(color|background|background-color|opacity)$/, (d) => {
    const rule = d.parent as postcss.Rule
    // A narrow pane or less motion changes sizes, not these.
    if (rule.type !== 'rule' || rule.parent?.type !== 'root') return
    for (const selector of split(rule.selector.replace(/\s+/g, ' '), /,/)) RULES.push({ selector, prop: d.prop === 'background-color' ? 'background' : d.prop, value: d.value, important: d.important === true, order: RULES.length })
  })
}
function winner(prop: string, line: readonly El[]): string | null {
  let best: { w: Weight; r: (typeof RULES)[number] } | null = null
  for (const r of RULES) {
    if (r.prop !== prop) continue
    const w = matches(r.selector, line)
    if (w && (!best || Number(r.important) - Number(best.r.important) > 0 || (r.important === best.r.important && heavier(w, best.w) >= 0))) best = { w, r }
  }
  return best?.r.value ?? null
}

function colours(system: System, at: string, states: string[]) {
  const p = system.palette
  const light = isLightGround(p.bg)
  const vars: Record<string, string> = { ...systemToCssVars(system), '--hn-ink-small': smallInk(p), '--hn-ink-faint': light ? smallInk(p) : p.border }
  const root: El = { ...el('html'), attrs: { 'data-system': system.id, ...(light ? { 'data-light': '' } : {}), ...(p.markInk ? { 'data-mark-ink': '' } : {}) } }
  const parts = at.split(' > ')
  const button = parts.findIndex((x) => x.startsWith('button'))
  const line = [root, ...parts.map((x, i) => el(x, i === button ? states : states.includes('hover') && i < button ? ['hover'] : []))]
  const hex = (v: string): string => {
    const name = /^var\((--[\w-]+)/.exec(v)?.[1]
    const h = name ? vars[name] : v
    if (!h || !/^#[0-9a-f]{6}$/i.test(h)) throw new Error(`${at}: cannot work out ${v}`)
    return h
  }
  let ink = p.text, ground = p.bg, opacity = 1
  for (let i = 1; i <= line.length; i++) {
    const up = line.slice(0, i)
    const c = winner('color', up)
    if (c && c !== 'inherit') ink = hex(c)
    // Only what is drawn on the button counts: a tint further out is not under its words.
    if (i > button + 1) { const b = winner('background', up); if (b && !/^(none|transparent)$/.test(b)) ground = hex(b) }
    opacity *= Number(winner('opacity', up) ?? 1)
  }
  return { ink, ground, opacity }
}

const THEMES = Object.values(SYSTEMS).filter((s) => ['DARK', 'LIGHT', 'HANDHELD'].includes(s.name))
const STATES: string[][] = [[], ['hover'], ['focus', 'focus-visible'], ['hover', 'focus', 'focus-visible']]

it('the reader itself: the heaviest of an :is() counts, then the later rule', () => {
  const line = [{ ...el('html'), attrs: { 'data-light': '' } }, el('button.cfg-restore.armed')]
  expect(matches(':root[data-light] :is(.a.b, .cfg-restore)', line)).toEqual([0, 4, 0])
  expect(matches('.cfg-restore.armed', line)).toEqual([0, 2, 0])
  expect(matches('.x > .cfg-restore', line)).toBe(null)
  expect(matches('.cfg-restore:not(.armed)', line)).toBe(null)
  expect(THEMES.map((s) => s.name).sort()).toEqual(['DARK', 'HANDHELD', 'LIGHT'])
  expect(NES_SYSTEM.palette.bg).toBe('#101010')
})

describe.each(THEMES.map((s) => [s.name, s] as const))('%s: a button that asks for a second press can be read', (_n, system) => {
  it.each(ARMED.map((a) => [a.name, a] as const))('%s', (_name, a) => {
    for (const states of STATES) {
      const c = colours(system, a.at, states)
      expect(c.opacity, `${states.join(' ')}`).toBe(1)
      expect(contrast(c.ink, c.ground), `${states.join(' ') || 'at rest'}: ${c.ink} on ${c.ground}`).toBeGreaterThanOrEqual(4.5)
      // Filled, and so not taken for the button it was before the first press. DELETE is the one that asks in words beside it.
      if (a.name !== 'DELETE a spell') expect(c.ground, states.join(' ')).toBe(system.palette.dangerText)
    }
  })
})

it('every place that arms a button is in the list', () => {
  const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? files(path.join(dir, d.name)) : d.name.endsWith('.tsx') ? [path.join(dir, d.name)] : []))
  // `armed` or `confirm` chosen as a class by something that is true for a while.
  const arms = files('src').filter((f) => /\?\s*'(?:[\w -]* )?(?:armed|confirm)'/.test(fs.readFileSync(f, 'utf8')))
  // A group's drop zone is armed by a card being carried, not by a press.
  expect(arms.filter((f) => !f.endsWith('PartyRail.tsx')).sort()).toEqual([...new Set(ARMED.map((a) => a.file))].filter((f) => !f.endsWith('SpellBook.tsx')).sort())
})
