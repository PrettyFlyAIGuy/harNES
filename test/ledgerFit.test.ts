/**
 * THE ONE-ROW LEDGER: what gives way, in what order, and that it does not flap
 * at a boundary. The level is pure (core/ledgerFit); the ports' three forms
 * are checked as markup.
 */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import {
  LEDGER_HYSTERESIS_PX,
  LEDGER_LEVEL,
  MAX_LEDGER_LEVEL,
  MIN_ABOUT_PX,
  MIN_TITLE_PX,
  MIN_PANE_PX,
  MIN_NAME_PX,
  ledgerNeeds,
  ledgerShows,
  pickLevel,
  type LedgerLevel,
  type LedgerPieces,
} from '@core/ledgerFit'
import type { PortInfo } from '@core/ports'
import { PortsMenu, StagePorts, portText, portsMenuLabel } from '../src/renderer/components/StagePorts'
import { gridFor } from '@core/stage'

/** Unpaired: SUMMON CODEX ALPHA (230), SUMMON CODEX (180), SUMMON (110). */
const pieces: LedgerPieces = {
  base: 400,
  title: 200,
  hasAbout: true,
  portsFull: 400,
  portsShort: 260,
  portsMenu: 90,
  modelFull: 150,
  modelShort: 100,
  actionsFull: 230,
  actionsNoTags: 180,
  actionsShort: 180,
  actionsTiny: 180,
  actionsKeep: false,
  chipFull: 0,
  chipShort: 0,
}
const summon = { ...pieces, actionsShort: 110, actionsTiny: 110 }
/**
 * Paired: SEND ▶ STOP DISMISS (300), as glyphs (120), kept, so never hidden; and
 * the summon chip, SUMMON A · DEV → P23 · BUILD · RND 1/2 (360), short (240).
 */
const paired = {
  ...pieces, actionsFull: 300, actionsNoTags: 300, actionsShort: 300, actionsTiny: 120, actionsKeep: true,
  chipFull: 360, chipShort: 240,
}

/** Shrink a pane a pixel at a time and record the level at each width. */
function sweep(p: LedgerPieces, from: number, to: number): Array<[number, LedgerLevel]> {
  const needs = ledgerNeeds(p)
  let level: LedgerLevel = LEDGER_LEVEL.FULL
  const out: Array<[number, LedgerLevel]> = []
  const step = from > to ? -1 : 1
  for (let w = from; w !== to + step; w += step) {
    level = pickLevel(needs, w, level)
    out.push([w, level])
  }
  return out
}
const stages = (p: LedgerPieces, from = 2000, to = 300) => [...new Set(sweep(p, from, to).map(([, l]) => l))]
const L = LEDGER_LEVEL

describe('ledgerNeeds', () => {
  it('needs less at every level than at the one before', () => {
    for (const p of [pieces, summon, paired]) {
      const needs = ledgerNeeds(p)
      expect(needs).toHaveLength(MAX_LEDGER_LEVEL + 1)
      for (let i = 1; i < needs.length; i++) expect(needs[i]).toBeLessThanOrEqual(needs[i - 1]!)
    }
  })

  it('takes away, in order: subtitle, tool names, ports into a menu, effort, model, ALPHA, CODEX, SUMMON, then the name', () => {
    const n = ledgerNeeds(summon)
    const fixed = 400 + 200
    expect(n).toEqual([
      fixed + MIN_ABOUT_PX + 400 + 150 + 230,
      fixed + 400 + 150 + 230,
      fixed + 260 + 150 + 230,
      fixed + 90 + 150 + 230,
      fixed + 90 + 100 + 230,
      fixed + 90 + 230,
      fixed + 90 + 180,
      fixed + 90 + 110,
      fixed + 90,
      400 + MIN_TITLE_PX + 90,
      400 + MIN_TITLE_PX + 90,
      400 + MIN_TITLE_PX,
      // No slot, zoom or EJECT measured: the last four levels free nothing.
      ...Array(4).fill(400 + MIN_TITLE_PX),
    ])
  })

  it('a pane with nothing to take away needs the same at every level but the name’s', () => {
    const bare: LedgerPieces = {
      ...pieces, title: 80, hasAbout: false, portsFull: 0, portsShort: 0, portsMenu: 0, modelFull: 0, modelShort: 0,
      actionsFull: 0, actionsNoTags: 0, actionsShort: 0, actionsTiny: 0,
    }
    expect(new Set(ledgerNeeds(bare)).size).toBe(1)
  })
})

describe('pickLevel', () => {
  it('draws everything when it fits', () => {
    expect(pickLevel(ledgerNeeds(pieces), 5000, L.FULL)).toBe(L.FULL)
  })

  it('narrowing goes through every stage in order and never skips back', () => {
    const levels = sweep(summon, 2000, 300).map(([, l]) => l)
    for (let i = 1; i < levels.length; i++) expect(levels[i]).toBeGreaterThanOrEqual(levels[i - 1]!)
    // Unkept controls: ACTIONS_TINY frees nothing over NAME_SHORT, so it is skipped.
    expect(stages(summon)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 11])
  })

  it('skips a stage that frees nothing: no ports, so straight from the subtitle to the model', () => {
    expect(stages({ ...summon, portsFull: 0, portsShort: 0, portsMenu: 0 })).toEqual([
      L.FULL, L.NO_ABOUT, L.MODEL_SHORT, L.NO_MODEL, L.NO_TAGS, L.ACTIONS_SHORT, L.NO_ACTIONS, L.NAME_SHORT,
    ])
  })

  it('gives way the moment the row would not fit', () => {
    const needs = ledgerNeeds(pieces)
    expect(pickLevel(needs, needs[0]!, L.FULL)).toBe(L.FULL)
    expect(pickLevel(needs, needs[0]! - 1, L.FULL)).toBe(L.NO_ABOUT)
  })

  it('comes back only with HYSTERESIS to spare, so a boundary does not flap', () => {
    const needs = ledgerNeeds(pieces)
    const edge = needs[L.PORTS_SHORT]!
    expect(pickLevel(needs, edge - 1, L.PORTS_SHORT)).toBe(L.PORTS_MENU)
    expect(pickLevel(needs, edge, L.PORTS_MENU)).toBe(L.PORTS_MENU)
    expect(pickLevel(needs, edge + LEDGER_HYSTERESIS_PX - 1, L.PORTS_MENU)).toBe(L.PORTS_MENU)
    expect(pickLevel(needs, edge + LEDGER_HYSTERESIS_PX, L.PORTS_MENU)).toBe(L.PORTS_SHORT)
  })

  it('a pane wobbling a few pixels around a boundary holds one level', () => {
    const needs = ledgerNeeds(pieces)
    const edge = needs[L.NO_ABOUT]!
    let level: LedgerLevel = L.NO_ABOUT
    const seen = new Set<LedgerLevel>()
    for (const w of [edge - 3, edge + 2, edge - 1, edge + 5, edge - 4, edge + 10]) {
      level = pickLevel(needs, w, level)
      seen.add(level)
    }
    expect([...seen]).toEqual([L.PORTS_SHORT])
  })

  it('UNPAIRED, the name outranks SUMMON: it shortens, then goes, before the name may truncate', () => {
    const needs = ledgerNeeds(summon)
    expect(pickLevel(needs, needs[L.NO_TAGS]!, L.FULL)).toBe(L.NO_TAGS)
    expect(pickLevel(needs, needs[L.NO_TAGS]! - 1, L.FULL)).toBe(L.ACTIONS_SHORT)
    expect(pickLevel(needs, needs[L.ACTIONS_SHORT]! - 1, L.FULL)).toBe(L.NO_ACTIONS)
    // Only once SUMMON is gone does the name give way.
    expect(pickLevel(needs, needs[L.NO_ACTIONS]! - 1, L.FULL)).toBe(L.NAME_SHORT)
    expect(ledgerShows(L.NAME_SHORT, false)).toMatchObject({ actions: 'none', name: 'short' })
  })

  it('PAIRED, the live controls are never hidden: after their short words the name truncates, then they go to glyphs', () => {
    const needs = ledgerNeeds(paired)
    // Stage g frees nothing for kept controls.
    expect(needs[L.NO_ACTIONS]).toBe(needs[L.ACTIONS_SHORT])
    // No tag on SEND / STOP / DISMISS, and stage g frees nothing; stage f shortens the chip.
    expect(stages(paired)).toEqual([
      L.FULL, L.NO_ABOUT, L.PORTS_SHORT, L.PORTS_MENU, L.MODEL_SHORT, L.NO_MODEL, L.ACTIONS_SHORT, L.NAME_SHORT, L.ACTIONS_TINY, L.NO_PORTS,
      L.PANE_MENU,
    ])
    for (let level = 0; level <= MAX_LEDGER_LEVEL; level++) {
      expect(ledgerShows(level as LedgerLevel, true).actions).not.toBe('none')
    }
    // The name truncates first...
    expect(pickLevel(needs, needs[L.ACTIONS_SHORT]! - 1, L.FULL)).toBe(L.NAME_SHORT)
    expect(ledgerShows(L.NAME_SHORT, true)).toMatchObject({ actions: 'short', name: 'short' })
    // ...and only then SEND / STOP / DISMISS shrink to their glyphs.
    expect(pickLevel(needs, needs[L.NAME_SHORT]! - 1, L.FULL)).toBe(L.ACTIONS_TINY)
    expect(ledgerShows(L.ACTIONS_TINY, true)).toMatchObject({ actions: 'tiny', name: 'short', chip: 'none' })
    expect(ledgerShows(L.ACTIONS_SHORT, true).chip).toBe('short')
  })

  it('the ports go last of all, only so EJECT is never pushed off the edge', () => {
    const needs = ledgerNeeds(paired)
    expect(pickLevel(needs, needs[L.ACTIONS_TINY]!, L.FULL)).toBe(L.ACTIONS_TINY)
    expect(pickLevel(needs, needs[L.ACTIONS_TINY]! - 1, L.FULL)).toBe(L.NO_PORTS)
    expect(ledgerShows(L.NO_PORTS, true)).toMatchObject({ ports: 'none', actions: 'tiny', name: 'short' })
  })

  it('when nothing fits, the first level that needs as little as the last; the title never below MIN_TITLE_PX', () => {
    // Kept controls fold into the pane menu; with no menu button measured that costs nothing.
    expect(pickLevel(ledgerNeeds(paired), 100, L.FULL)).toBe(L.PANE_MENU)
    expect(ledgerNeeds(paired)[MAX_LEDGER_LEVEL]! - paired.base).toBe(MIN_TITLE_PX)
    // No ports and unkept controls: the name stage is the end of the line.
    const bare = { ...summon, portsFull: 0, portsShort: 0, portsMenu: 0 }
    expect(pickLevel(ledgerNeeds(bare), 100, L.FULL)).toBe(L.NAME_SHORT)
    // Unkept with a chip: the glyph stage still frees the chip.
    expect(pickLevel(ledgerNeeds({ ...bare, chipFull: 100, chipShort: 80 }), 100, L.FULL)).toBe(L.ACTIONS_TINY)
  })

  it('a short name is never padded up to the minimum', () => {
    const short = { ...summon, title: 60 }
    expect(ledgerNeeds(short)[L.NAME_SHORT]).toBe(ledgerNeeds(short)[L.NO_ACTIONS])
  })
})

describe('the last four levels: nothing clips at any width (2026-12-04)', () => {
  /** A real paired pane, measured: zoom 120 (with its gap), EJECT 96 / ✕ 34, ▾ 32 (with its gap), P1 25. */
  const real: LedgerPieces = {
    ...paired, base: 12 + 120 + 96, title: 160, slot: 25, zoom: 120, ejectFull: 96, ejectShort: 34, menu: 32,
    portsFull: 0, portsShort: 0, portsMenu: 0,
  }
  it('folds in the owner’s order: the name to its P-number, the zoom and controls into ▾, EJECT to ✕, then EJECT into ▾', () => {
    const n = ledgerNeeds(real)
    expect(n[L.NAME_SLOT]).toBe(n[L.NO_PORTS]! - MIN_TITLE_PX + 25)
    expect(n[L.PANE_MENU]).toBe(12 + 96 + 32 + 25)
    expect(n[L.EJECT_SHORT]).toBe(12 + 34 + 32 + 25)
    expect(n[L.EJECT_MENU]).toBe(12 + 32 + 25)
    const st = stages(real, 900, 60)
    expect(st.slice(-4)).toEqual([L.NAME_SLOT, L.PANE_MENU, L.EJECT_SHORT, L.EJECT_MENU])
  })
  it('the last level fits a MIN_PANE_PX pane: its row is the pane less 36px of frame and padding', () => {
    expect(ledgerNeeds(real)[MAX_LEDGER_LEVEL]).toBeLessThanOrEqual(MIN_PANE_PX - 36)
  })
  it('kept controls go into the menu, never away', () => {
    expect(ledgerShows(L.PANE_MENU, true)).toMatchObject({ actions: 'menu', menu: true, zoom: 'menu', eject: 'full' })
    expect(ledgerShows(L.EJECT_MENU, true)).toMatchObject({ actions: 'menu', eject: 'menu', name: 'slot' })
  })
  it('a pinned pane keeps a few letters of its name beside SPLIT P2, else goes to its P-number', () => {
    const pinned = { ...pieces, actionsFull: 0, actionsNoTags: 0, actionsShort: 0, actionsTiny: 0, title: 230, titleFixed: 96, slot: 32, menu: 32 }
    const n = ledgerNeeds(pinned)
    expect(n[L.NO_PORTS]! - n[L.NAME_SLOT]!).toBe(96 + MIN_NAME_PX - 32)
  })

  it('a pane with nothing to fold draws no menu button and pays for none', () => {
    const pinned = { ...pieces, actionsFull: 0, actionsNoTags: 0, actionsShort: 0, actionsTiny: 0, slot: 25, menu: 32 }
    const n = ledgerNeeds(pinned)
    expect(n[L.EJECT_MENU]).toBe(n[L.NAME_SLOT])
  })
})

describe('the stage grid', () => {
  it('stacks panes in one column when side by side they would be narrower than MIN_PANE_PX', () => {
    expect(gridFor(4, 1000).cols).toBe(2)
    expect(gridFor(4, 2 * MIN_PANE_PX + 14).cols).toBe(2)
    expect(gridFor(4, 2 * MIN_PANE_PX + 13)).toEqual({ columns: '1fr', rows: 'repeat(4, minmax(0, 1fr))', cols: 1 })
    expect(gridFor(2, 200).cols).toBe(1)
    expect(gridFor(1, 50).cols).toBe(1)
    expect(gridFor(4, 0).cols).toBe(2)
  })
})

describe('ledgerShows', () => {
  const unkept = [
    { about: true, ports: 'full', model: 'full', tags: true, actions: 'full', name: 'full', chip: 'full', menu: false, zoom: 'row', eject: 'full' },
    { about: false, ports: 'full', model: 'full', tags: true, actions: 'full', name: 'full', chip: 'full', menu: false, zoom: 'row', eject: 'full' },
    { about: false, ports: 'short', model: 'full', tags: true, actions: 'full', name: 'full', chip: 'full', menu: false, zoom: 'row', eject: 'full' },
    { about: false, ports: 'menu', model: 'full', tags: true, actions: 'full', name: 'full', chip: 'full', menu: false, zoom: 'row', eject: 'full' },
    { about: false, ports: 'menu', model: 'short', tags: true, actions: 'full', name: 'full', chip: 'full', menu: false, zoom: 'row', eject: 'full' },
    { about: false, ports: 'menu', model: 'none', tags: true, actions: 'full', name: 'full', chip: 'full', menu: false, zoom: 'row', eject: 'full' },
    { about: false, ports: 'menu', model: 'none', tags: false, actions: 'full', name: 'full', chip: 'full', menu: false, zoom: 'row', eject: 'full' },
    { about: false, ports: 'menu', model: 'none', tags: false, actions: 'short', name: 'full', chip: 'short', menu: false, zoom: 'row', eject: 'full' },
    { about: false, ports: 'menu', model: 'none', tags: false, actions: 'none', name: 'full', chip: 'short', menu: false, zoom: 'row', eject: 'full' },
    { about: false, ports: 'menu', model: 'none', tags: false, actions: 'none', name: 'short', chip: 'short', menu: false, zoom: 'row', eject: 'full' },
    { about: false, ports: 'menu', model: 'none', tags: false, actions: 'none', name: 'short', chip: 'none', menu: false, zoom: 'row', eject: 'full' },
    { about: false, ports: 'none', model: 'none', tags: false, actions: 'none', name: 'short', chip: 'none', menu: false, zoom: 'row', eject: 'full' },
    { about: false, ports: 'none', model: 'none', tags: false, actions: 'none', name: 'slot', chip: 'none', menu: false, zoom: 'row', eject: 'full' },
    { about: false, ports: 'none', model: 'none', tags: false, actions: 'none', name: 'slot', chip: 'none', menu: true, zoom: 'menu', eject: 'full' },
    { about: false, ports: 'none', model: 'none', tags: false, actions: 'none', name: 'slot', chip: 'none', menu: true, zoom: 'menu', eject: 'short' },
    { about: false, ports: 'none', model: 'none', tags: false, actions: 'none', name: 'slot', chip: 'none', menu: true, zoom: 'menu', eject: 'menu' },
  ]
  it.each(unkept.map((v, i) => [i, v] as const))('level %i, unkept', (level, v) => expect(ledgerShows(level as LedgerLevel)).toEqual(v))
  it('kept controls: short at stages g and the name, tiny only at the last', () => {
    expect(ledgerShows(L.NO_ACTIONS, true).actions).toBe('short')
    expect(ledgerShows(L.NAME_SHORT, true).actions).toBe('short')
    expect(ledgerShows(L.ACTIONS_TINY, true).actions).toBe('tiny')
  })
})

const ports: PortInfo[] = [
  { port: 8889, pids: [1], label: 'ladle', role: 'front' },
  { port: 24678, pids: [2], label: 'ladle', role: 'service' },
]
const noop = () => {}
const render = (mode: 'full' | 'short' | 'menu', armedPort: number | null = null) =>
  renderToStaticMarkup(createElement(StagePorts, { ports, mode, armedPort, onStop: noop, onDisarm: noop }))

describe('the ports, in their three forms', () => {
  it('full: PORTS, then each chip with role, number and tool', () => {
    const html = render('full')
    expect(html).toContain('<span class="ledger-label">PORTS</span>')
    expect(html).toContain('<span class="port-role">FRONT</span><span class="port-num">8889</span><span class="port-tool">ladle</span>')
    expect(html).toContain('<span class="port-role">SVC</span><span class="port-num">24678</span><span class="port-tool">ladle</span>')
  })

  it('short: no tool name, and the tooltip still says all of it', () => {
    const html = render('short')
    expect(html).not.toContain('port-tool')
    expect(html).toContain('<span class="port-role">FRONT</span><span class="port-num">8889</span></button>')
    expect(html).toContain(`title="${portText(ports[0]!)}\nOpen http://localhost:8889"`)
    expect(portText(ports[0]!)).toBe('FRONT 8889 ladle')
  })

  it('every chip keeps its colours class and its two-press stop', () => {
    for (const mode of ['full', 'short'] as const) {
      const html = render(mode, 8889)
      expect(html).toContain('class="port front armed"')
      expect(html).toContain('class="port service"')
      expect(html).toContain('STOP 8889?')
      expect(html).toContain('aria-label="Stop the server on 24678"')
    }
  })

  it('menu: one framed button, PORTS 2 ▾, the same control as GROUPS ▾', () => {
    const html = render('menu')
    expect(portsMenuLabel(2)).toBe('PORTS 2 ▾')
    expect(html).toMatch(/<button type="button" class="rail-menu silk ports-menu-btn" aria-haspopup="menu" aria-expanded="false"[^>]*>PORTS 2 ▾<\/button>/)
    expect(html).not.toContain('class="port ')
  })

  it('the menu button names every port on hover', () => {
    const html = renderToStaticMarkup(createElement(PortsMenu, { ports, armedPort: null, onStop: noop, onDisarm: noop }))
    expect(html).toContain('title="FRONT 8889 ladle\nSVC 24678 ladle"')
  })

  it('the last-resort stage draws no ports', () => {
    expect(renderToStaticMarkup(createElement(StagePorts, { ports, mode: 'none', armedPort: null, onStop: noop, onDisarm: noop }))).toBe('')
  })

  it('no ports, nothing at all', () => {
    expect(renderToStaticMarkup(createElement(StagePorts, { ports: [], mode: 'full', armedPort: null, onStop: noop, onDisarm: noop }))).toBe('')
  })
})

describe('the ledger never wraps', () => {
  const css = readFileSync(new URL('../src/renderer/styles.css', import.meta.url), 'utf8')
  it('the row and the controls are nowrap', () => {
    expect(css).toMatch(/\.ledger-row \{[^}]*flex-wrap: nowrap/)
    expect(css).toMatch(/\.ledger-right \{[^}]*flex-wrap: nowrap/)
    expect(css).not.toMatch(/\.ledger-(row|right) \{[^}]*flex-wrap: wrap/)
  })
  it('a hidden tag is the host’s rule, keyed on the level', () => {
    expect(css).toContain('.ledger[data-tags="off"] .ledger-tag { display: none; }')
  })
  it('a feature’s long words, then its controls, are hidden by level, never squeezed', () => {
    expect(css).toContain('.ledger:is([data-actions="short"], [data-actions="tiny"], [data-actions="none"]) .ledger-actions .ledger-long { display: none; }')
    expect(css).toContain('.ledger[data-chip="short"] .ledger-chip .ledger-long { display: none; }')
    expect(css).toContain('.ledger[data-actions="none"] .ledger-actions { display: none; }')
    // Nothing in the ledger is ever squeezed: no rule shrinks the controls.
    expect(css).not.toMatch(/\.ledger[^{]*\.ledger-(right|actions|own)[^{]*\{[^}]*min-width: 0/)
    // The name truncates only at NAME_SHORT, and never below MIN_TITLE_PX.
    expect(css).toContain(`.ledger[data-name="short"] .ledger-row > .stage-title { min-width: ${MIN_TITLE_PX}px; }`)
  })
  it('kept controls go to their glyphs, never away', () => {
    expect(css).toContain('.ledger[data-actions="tiny"] .ledger-actions .ledger-short { display: none; }')
    expect(css).toContain('.ledger[data-actions="tiny"] .ledger-actions .ledger-tiny { display: inline; }')
  })
})
