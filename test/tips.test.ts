/** harNES's own tooltip (core/tip, renderer/titles) and the character sheet (core/paneSheet). */
import fs from 'node:fs'
import path from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { LABEL_MAX, cleanPaneLabel } from '@core/paneLabel'
import { paneSheet, sheetFolder } from '@core/paneSheet'
import { onlyRepeats, placeTip, tipText, type Box } from '@core/tip'
import { PaneSheet } from '../src/renderer/components/PaneSheet'
import { TipBody } from '../src/renderer/components/Tips'
import { takeOverTitles } from '../src/renderer/titles'
import type { Session, Terminal } from '@shared/types'

describe('what a tooltip says', () => {
  it('draws a shortcut as a key, with or without its brackets', () => {
    // The thing's own shortcut stands apart from the sentence.
    expect(tipText('Config (⌘,)')).toEqual({ label: null, key: '⌘,', lines: [['Config']] })
    expect(tipText('Opens a terminal. (⌘T)\nHold ⇧ for this folder.')).toEqual({ label: null, key: '⌘T', lines: [['Opens a terminal.'], ['Hold ⇧ for this folder.']] })
    expect(tipText('Unmark (SPACE)').key).toBe('SPACE')
    expect(tipText('⌃TAB, ⌘[ or ⌘1-6').lines[0]!.filter((p) => typeof p !== 'string')).toEqual([{ key: '⌃TAB' }, { key: '⌘[' }, { key: '⌘1-6' }])
    expect(tipText('Clear (esc)').key).toBe('ESC')
    expect(tipText('Press ⌘K to open it')).toMatchObject({ key: null, lines: [['Press ', { key: '⌘K' }, ' to open it']] })
    expect(tipText('A pane (two of them) here').lines).toEqual([['A pane (two of them) here']])
  })
  it('a first line of one to three words in capitals is its heading; a sentence is not, nor a line alone', () => {
    expect(tipText('CLAUDE CODE\nsays this')).toMatchObject({ label: 'CLAUDE CODE', lines: [['says this']] })
    for (const t of ['Two words\nx', 'ONE TWO THREE FOUR\nx', 'ALONE', '12\nx']) expect(tipText(t).label, t).toBeNull()
  })
  it('one that only repeats the thing is not drawn, unless the thing is cut short', () => {
    expect(onlyRepeats('Show the file', 'SHOW  THE FILE', false)).toBe(true)
    expect(onlyRepeats('Config (⌘,)', 'CONFIG', false)).toBe(false)
    expect(onlyRepeats('A long name', 'A long name', true)).toBe(false)
  })
  it('is drawn with our keys', () => {
    expect(renderToStaticMarkup(createElement(TipBody, { text: 'MAC\nOpen it (⌘K)' }))).toMatch(/tip-label silk">MAC<.*Open it<\/div><\/div><span class="hk tip-key"><span class="cmdkey"/)
  })
})

describe('where it goes', () => {
  const win = { w: 840, h: 600 }
  const size = { w: 300, h: 120 }
  const apart = (a: Box, b: Box) => a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top
  it('off the thing it explains and inside the window, wherever the thing is', () => {
    for (const beside of [false, true]) for (let x = 0; x <= 800; x += 40) for (let y = 0; y <= 570; y += 30) {
      const on = { left: x, top: y, right: Math.min(840, x + 40), bottom: Math.min(600, y + 30) }
      const at = placeTip(on, size, win, beside)
      const box = { left: at.left, top: at.top, right: at.left + size.w, bottom: at.top + size.h }
      expect(apart(on, box), `${x},${y}`).toBe(true)
      expect(box.left >= 8 && box.top >= 8 && box.right <= 832 && box.bottom <= 592, `${x},${y}`).toBe(true)
    }
  })
  it('beside a card, not over the next one', () => {
    const card = { left: 20, top: 200, right: 332, bottom: 340 }
    expect(placeTip(card, size, win, true)).toEqual({ left: 340, top: 200 })
  })
})

describe('no native tooltip is left', () => {
  class Html {
    a = new Map<string, string>()
    textContent = ''
    setAttribute(n: string, v: string) { this.a.set(n, v) }
    removeAttribute(n: string) { this.a.delete(n) }
    getAttribute(n: string) { return this.a.get(n) ?? null }
    hasAttribute(n: string) { return this.a.has(n) }
  }
  takeOverTitles(Html.prototype as never, Html as never)
  const el = (text = '') => Object.assign(new Html(), { textContent: text })
  it('a title becomes data-tip and a description; changing and removing it leaves nothing stale', () => {
    const b = el('CONFIG')
    b.setAttribute('title', 'Config (⌘,)')
    expect(Object.fromEntries(b.a)).toEqual({ 'data-tip': 'Config (⌘,)', 'aria-description': 'Config (⌘,)' })
    b.setAttribute('title', 'Other')
    expect(b.a.get('data-tip')).toBe('Other')
    b.removeAttribute('title')
    expect(b.a.size).toBe(0)
  })
  it('names a thing with no text, and never touches a name somebody wrote', () => {
    const icon = el()
    icon.setAttribute('title', 'Eject')
    expect(icon.a.get('aria-label')).toBe('Eject')
    icon.removeAttribute('title')
    expect(icon.a.size).toBe(0)
    const own = el()
    own.setAttribute('aria-label', 'Mine')
    own.setAttribute('title', 'Tip')
    own.removeAttribute('title')
    expect(Object.fromEntries(own.a)).toEqual({ 'aria-label': 'Mine' })
  })
  it('is installed before React draws, and nothing gives a title another way', () => {
    const main = fs.readFileSync(path.join(__dirname, '../src/renderer/main.tsx'), 'utf8')
    expect(main.indexOf('takeOverTitles(Element.prototype')).toBeGreaterThan(-1)
    expect(main.indexOf('takeOverTitles(Element.prototype')).toBeLessThan(main.indexOf('createRoot(host)'))
    const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((f) => (f.isDirectory() ? files(path.join(dir, f.name)) : /\.tsx?$/.test(f.name) ? [path.join(dir, f.name)] : []))
    for (const f of [...files(path.join(__dirname, '../src/renderer')), ...files(path.join(__dirname, '../src/features'))].filter((x) => !/\/test\//.test(x))) {
      expect(fs.readFileSync(f, 'utf8'), f).not.toMatch(/<title>|\b(?:el|node|button)\.title\s*=[^=]/)
    }
  })
})

describe('the character sheet', () => {
  beforeAll(() => vi.stubGlobal('document', { hidden: false }))
  afterAll(() => vi.unstubAllGlobals())
  const agent = (over: Partial<Session> = {}) => ({
    id: 'p', kind: 'agent', slot: 10, title: 'copper', label: null, agentId: 'claude', model: 'claude-opus-5-6-20260901', effort: 'xhigh', archetype: 'wizard',
    cwd: '/Users/me/projects-a/copper', branch: null, account: null, status: 'working', ports: [], context: { used: 1, limit: 10 }, lastPromptAt: 1, ...over,
  }) as unknown as Session
  const opts = { classes: { mode: 'roster' as const, roster: [], families: {} }, weapons: true }
  const rows = (p: Session | Terminal, o = opts) => Object.fromEntries(paneSheet(p, o).rows.map((r) => [r.k, r.v]))
  it('says what the pane is, in the owner\'s order; a row with nothing to say is not there', () => {
    expect(paneSheet(agent(), opts)).toMatchObject({ slot: 10, title: 'copper', label: null, agentId: 'claude' })
    expect(paneSheet(agent(), opts).rows).toEqual([
      { k: 'MODEL', v: 'OPUS 5.6' }, { k: 'EFFORT', v: 'XHIGH' }, { k: 'CLASS', v: 'WIZARD' }, { k: 'WEAPON', v: 'TOME' }, { k: 'FOLDER', v: '~/projects-a/copper' },
    ])
    expect(rows(agent({ branch: 'feat/x', account: 'work', label: 'The long name in full' }))).toMatchObject({ BRANCH: 'feat/x', LOGIN: 'work' })
    expect(rows(agent({ model: null, effort: null }))).not.toHaveProperty('MODEL')
    // The shapes real Codex records hold (December 2026): each turn names its model and its effort.
    expect(rows(agent({ agentId: 'codex', model: 'gpt-6.2-astra', effort: 'high' }))).toMatchObject({ MODEL: 'ASTRA 6.2', EFFORT: 'HIGH' })
    expect(rows(agent({ agentId: 'codex', model: 'gpt-6.3-astra', effort: 'persistent' }))).toMatchObject({ MODEL: 'ASTRA 6.3', EFFORT: 'PERSISTENT' })
    // One it does not know is left as it is.
    for (const id of ['qwen3-coder-local', 'gpt-oss', 'gpt-6-astra-preview']) expect(rows(agent({ model: id })).MODEL).toBe(id)
    expect(rows(agent(), { ...opts, weapons: false })).not.toHaveProperty('WEAPON')
  })
  it('shows the whole label; one too long ends at a whole word', () => {
    const said = 'Move the pricing page to the new grid and keep its old address'
    expect(cleanPaneLabel(` ${said}  `)).toBe(said)
    const long = cleanPaneLabel(`${said}, `.repeat(4))!
    expect(long.length).toBeLessThanOrEqual(LABEL_MAX + 1)
    expect(long).toMatch(/ (Move|the|pricing|page|to|new|grid|and|keep|its|old|address)…$/)
    expect(cleanPaneLabel('x'.repeat(300))).toHaveLength(LABEL_MAX)
    expect([cleanPaneLabel('  '), cleanPaneLabel(5)]).toEqual([null, null])
  })
  it('never the status, CTX, an age or a waiting time', () => {
    const html = renderToStaticMarkup(createElement(PaneSheet, { sheet: paneSheet(agent({ statusSince: 5, lastActivityAt: 5 }), opts), seed: 'p' }))
    expect(html.replace(/<[^>]*>/g, ' ')).not.toMatch(/WORKING|CTX|ago|waiting|\b\d+[mhd]\b|·/i)
    expect(html).toContain('OPUS 5.6')
  })
  it('a plain terminal: its name, its folder and what runs in it, and no agent', () => {
    const t = { id: 't', kind: 'shell', slot: 7, title: 'zsh', label: 'dev server', cwd: '/tmp/x', ports: [{ port: 5173, label: 'vite', pids: [] }], status: 'idle' } as unknown as Terminal
    expect(paneSheet(t, opts)).toEqual({ slot: 7, title: 'zsh', label: 'dev server', agentId: null, class: null, rows: [{ k: 'FOLDER', v: '/tmp/x' }, { k: 'RUNS', v: 'vite on 5173' }] })
  })
  it('a long folder is cut in the middle: whose it is and which it is both stay', () => {
    const long = sheetFolder('/Users/me/clients/northwind/services/payments/api/checkout-service')
    expect(long.length).toBeLessThanOrEqual(30)
    expect(long).toMatch(/^~\/.*…\/checkout-service$/)
    expect(sheetFolder(`/Users/me/${'x'.repeat(80)}`).length).toBeLessThanOrEqual(32)
  })
  it('hovering asks main for nothing: neither the tooltip nor the sheet can reach it', () => {
    for (const f of ['src/renderer/components/Tips.tsx', 'src/renderer/components/PaneSheet.tsx', 'src/core/paneSheet.ts', 'src/core/tip.ts', 'src/renderer/titles.ts']) {
      expect(fs.readFileSync(path.join(__dirname, '..', f), 'utf8'), f).not.toMatch(/window\.harnes|ipcRenderer|fetch\(/)
    }
  })
})
