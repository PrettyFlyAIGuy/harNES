/**
 * A KEY GOES TO harNES OR TO THE AGENT, never to both (renderer/keyboard).
 *
 * The second half reads the source: every screen, menu and question harNES
 * draws must be one keyboard.ts recognises, and must be in the list here. A new
 * one fails this test until somebody has thought about its keys.
 */
import fs from 'node:fs'
import path from 'node:path'
import { Arrival, Presses, tooEarly, SURFACES, UNSEEN_MS, type PressEvent, agentHears, behind, covered, isHarnesKey, mayTakeFocus, takeFocus, typingInHarnes } from '../src/renderer/keyboard'
import { SHORTCUTS, boardKey, goesOnHeld } from '@core/boardKeys'
import { atQuestion, boxInSight, keysAnswer } from '@core/cast'

const key = (k: string, m: Partial<Record<'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey', boolean>> = {}) => ({ key: k, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...m })
/** A page with these selectors on it, and this element focused. */
const page = (open: string[], focus: { tag: string; terminal?: boolean | 'intro' } | null = null) => ({
  querySelector: (s: string) => (s.split(', ').some((x) => open.includes(x)) ? {} : null),
  activeElement: focus && { tagName: focus.tag, closest: (sel: string) => (focus.terminal && (sel !== '[data-own-terminal]' || focus.terminal === 'intro') ? {} : null) },
}) as unknown as Document

describe('in a pane, with nothing open', () => {
  const clear = page([])
  it('the agent hears what is typed, and its own control keys', () => {
    for (const k of [key('a'), key('8'), key('Enter'), key('Escape'), key('Tab'), key('Tab', { shiftKey: true }), key('ArrowUp'), key('b', { ctrlKey: true }), key('k', { ctrlKey: true }), key('c', { ctrlKey: true }), key('1', { ctrlKey: true })]) {
      expect(agentHears(k, clear), JSON.stringify(k)).toBe(true)
    }
  })
  it('and none of harNES\'s chords: control Tab, and every command key CONFIG lists', () => {
    expect(agentHears(key('Tab', { ctrlKey: true }), clear)).toBe(false)
    expect(agentHears(key('Tab', { ctrlKey: true, shiftKey: true }), clear)).toBe(false)
    const names: Record<string, string> = { '\u2191': 'ArrowUp', '\u2193': 'ArrowDown', '\u2212': '-' }
    const chords = SHORTCUTS.flatMap((s) => s.keys.split(' ')).filter((k) => k.includes('\u2318'))
    expect(chords.length).toBeGreaterThan(15)
    for (const c of chords) {
      const last = c.replace(/[\u2318\u21e7\u2325]/g, '')
      const k = last === '1-6' ? '1' : names[last] ?? last.toLowerCase()
      const e = { ...key(k, { metaKey: true, shiftKey: c.includes('\u21e7'), altKey: c.includes('\u2325') }), code: /^[a-z]$/.test(k) ? `Key${k.toUpperCase()}` : '' }
      expect(isHarnesKey(e), c).toBe(true)
    }
  })
  it('copy, paste and select all are neither: the menu bar and the terminal do those', () => {
    for (const k of ['c', 'v', 'a', 'x', 'z']) expect(isHarnesKey(key(k, { metaKey: true })), k).toBe(false)
  })
})

describe('a press stays where it went down until it is released', () => {
  const pane = { pane: 1 } as unknown as EventTarget
  const other = { pane: 2 } as unknown as EventTarget
  const field = { box: 1 } as unknown as EventTarget
  const clear = page([], { tag: 'TEXTAREA', terminal: true })
  const open = page(['.map'], { tag: 'DIV' })
  const HELD = ['Enter', 'Escape', ' ', 'ArrowUp', 'ArrowDown', '1', '8', 'a', 'Tab']
  const run = () => {
    const p = new Presses()
    const at = (type: string, k: string, target: EventTarget, doc: Document, more: Partial<PressEvent> & { metaKey?: boolean; ctrlKey?: boolean } = {}) =>
      p.passes({ ...key(k), code: `C${k}`, type, repeat: false, target, ...more } as PressEvent, target === pane || target === other, doc)
    return { p, at }
  }
  it('a key that closed a screen: no keypress, no repeat, no release for the agent; then a new press arrives', () => {
    for (const k of HELD) {
      const { at } = run()
      at('keydown', k, field, open)
      // The screen is gone and the pane has the focus, before the browser is done with this press.
      expect(at('keypress', k, pane, clear), `${k} keypress`).toBe(false)
      const quiet = run()
      quiet.at('keydown', k, field, open)
      expect(quiet.at('keypress', k, pane, clear, { code: '' }), `${k} keypress that does not say its key`).toBe(false)
      for (let i = 0; i < 3; i++) {
        expect(at('keydown', k, pane, clear, { repeat: true }), `${k} repeat`).toBe(false)
        expect(at('keypress', k, pane, clear, { repeat: true }), `${k} repeated keypress`).toBe(false)
      }
      expect(at('keyup', k, pane, clear), `${k} release`).toBe(false)
      for (const t of ['keydown', 'keypress', 'keyup']) expect(at(t, k, pane, clear), `new ${k} ${t}`).toBe(true)
    }
  })
  it('the same from FIND or a button, with nothing open', () => {
    const { at } = run()
    at('keydown', 'Enter', field, page([], { tag: 'INPUT' }))
    expect(at('keypress', 'Enter', pane, clear)).toBe(false)
    expect(at('keydown', 'Enter', pane, clear, { repeat: true })).toBe(false)
  })
  it('a chord held down, and what is left of it when the command key goes first', () => {
    for (const [k, m] of [['n', { metaKey: true }], ['1', { metaKey: true }], ['Tab', { ctrlKey: true }]] as const) {
      const { at } = run()
      at('keydown', k, pane, clear, m)
      expect(at('keydown', k, pane, clear, { repeat: true }), k).toBe(false)
      expect(at('keypress', k, pane, clear, { repeat: true }), k).toBe(false)
      // No release came: the next press is the agent's all the same.
      expect(at('keydown', k, pane, clear), `${k} again`).toBe(true)
      expect(at('keypress', k, pane, clear), `${k} again`).toBe(true)
    }
  })
  it('a key held in a pane goes on there, and not into the pane that takes its place', () => {
    const { at } = run()
    at('keydown', 'a', pane, clear)
    expect(at('keydown', 'a', pane, clear, { repeat: true })).toBe(true)
    expect(at('keypress', 'a', pane, clear, { repeat: true })).toBe(true)
    expect(at('keydown', 'a', other, clear, { repeat: true })).toBe(false)
  })
  it('the window losing the keyboard forgets it all: still no repeat, and a new press arrives', () => {
    const { p, at } = run()
    at('keydown', 'Enter', field, open)
    p.clear()
    expect(at('keydown', 'Enter', pane, clear, { repeat: true })).toBe(false)
    expect(at('keypress', 'Enter', pane, clear, { repeat: true })).toBe(false)
    expect(at('keydown', 'Enter', pane, clear)).toBe(true)
    expect(at('keypress', 'Enter', pane, clear)).toBe(true)
  })
  it('text with no key of its own is not the last key\'s: a dictation tool\'s characters arrive', () => {
    const say = (at: ReturnType<typeof run>['at'], why: string) => {
      for (const c of 'hello') expect(at('keypress', c, pane, clear, { code: '' }), `${why}: ${c}`).toBe(true)
    }
    const a = run()
    say(a.at, 'nothing pressed yet')
    // After a letter, released.
    for (const t of ['keydown', 'keypress', 'keyup']) a.at(t, 'x', pane, clear)
    say(a.at, 'after a letter')
    // After ENTER closed a screen, and after \u2318W did, whose W is never heard released.
    const b = run()
    b.at('keydown', 'Enter', field, open)
    b.at('keyup', 'Enter', pane, clear)
    say(b.at, 'after ENTER closed a screen')
    const c = run()
    c.at('keydown', 'w', field, open, { metaKey: true })
    say(c.at, 'after command W')
    c.at('keyup', 'Meta', pane, clear)
    expect(c.at('keypress', 'w', pane, clear), 'its own letter, once command is up').toBe(true)
  })
  it('overlap: the next letter goes down before the last is up, right after a screen closed', () => {
    const { at } = run()
    at('keydown', 'Enter', field, open)
    let last = 'Enter'
    for (const c of 'quick') {
      expect(at('keydown', c, pane, clear), c).toBe(true)
      expect(at('keypress', c, pane, clear), c).toBe(true)
      expect(at('keyup', last, pane, clear), `${last} up`).toBe(last !== 'Enter')
      last = c
    }
  })
  it('in harNES, held ENTER, SPACE and ESC act once, and what is typed or moved with goes on', () => {
    const { at } = run()
    const held = (k: string, doc: Document) => { at('keydown', k, field, doc); return at('keydown', k, field, doc, { repeat: true }) }
    for (const k of ['Enter', ' ', 'Escape']) expect(held(k, open), k).toBe(false)
    expect(held('ArrowDown', open)).toBe(true)
    const text = page(['.overlay'], { tag: 'TEXTAREA' })
    for (const k of ['Enter', ' ', 'a', 'Backspace']) expect(held(k, text), k).toBe(true)
    expect(held('Escape', text)).toBe(false)
    // ENTER held on KEEP EDITING adds no lines to the field it goes back to.
    at('keydown', 'Enter', { button: 1 } as unknown as EventTarget, open)
    expect(at('keydown', 'Enter', field, text, { repeat: true })).toBe(false)
  })
  it('a chord held casts, opens and ejects once; moving about and the zoom go on', () => {
    const goes = (k: string) => goesOnHeld(boardKey(key(k, { metaKey: true }))!.action)
    for (const k of ['1', '6', 't', 'n', 'w', 'k', 'm', 'b', 'p']) expect(goes(k), k).toBe(false)
    for (const k of ['ArrowUp', 'ArrowDown', '[', ']', '=', '-']) expect(goes(k), k).toBe(true)
    expect(fs.readFileSync(path.join(__dirname, '../src/renderer/App.tsx'), 'utf8')).toContain('if (chord && e.repeat && !goesOnHeld(chord.action)) return e.preventDefault()')
  })
})

describe('no key answers a question nobody has seen yet', () => {
  const pane = { pane: 1 } as unknown as EventTarget
  const clear = page([], { tag: 'TEXTAREA', terminal: true })
  const press = (p: Presses, type: string, k: string, unseen: boolean, more: object = {}) =>
    p.passes({ ...key(k), code: k === 'Enter' ? 'Enter' : `C${k}`, type, repeat: false, target: pane, ...more } as PressEvent, true, clear, () => unseen)
  it('the press is gone whole, held or not, and the next one is judged afresh', () => {
    const p = new Presses()
    expect(press(p, 'keydown', 'Enter', true)).toBe(false)
    expect(press(p, 'keypress', 'Enter', true)).toBe(false)
    // Held past the second, it is still that press.
    expect(press(p, 'keydown', 'Enter', false, { repeat: true })).toBe(false)
    expect(press(p, 'keypress', 'Enter', false, { repeat: true })).toBe(false)
    expect(press(p, 'keyup', 'Enter', false)).toBe(false)
    for (const t of ['keydown', 'keypress', 'keyup']) expect(press(p, t, 'Enter', false), t).toBe(true)
  })
  /** A pane by what is known of it. */
  const known = (k: Partial<Record<'answers' | 'agent' | 'ready', boolean>>) => ({ answers: () => !!k.answers, agent: () => k.agent !== false, ready: () => !!(k.ready ?? k.answers) })
  const KEYS = ['1', '2', 'y', 'a', 'n', 'Enter', 'Escape', ' ', 'Tab', 'ArrowDown', 'Backspace']
  const just = () => { const a = new Arrival(); a.came('p', 1_000); return a }

  it('ONE RULE for a pane that is asking: no key and no text', () => {
    const asks = known({ answers: true })
    for (const k of [...KEYS, null]) {
      expect(tooEarly(k, 'p', 1_500, just(), asks), `${k}`).toBe(true)
      expect(tooEarly(k, 'p', 2_000, just(), asks), `${k}, a second later`).toBe(false)
    }
  })
  it('a pane at its prompt loses nothing', () => {
    const idle = known({ ready: true })
    for (const k of [...KEYS, null]) expect(tooEarly(k, 'p', 1_001, just(), idle), `${k}`).toBe(false)
  })
  it('a chord with command, control Tab and a bare modifier are never asked about', () => {
    const p = new Presses()
    const asked = vi.fn(() => true)
    for (const [k, m] of [['1', { metaKey: true }], ['m', { metaKey: true }], ['c', { metaKey: true }], ['Tab', { ctrlKey: true }], ['Shift', { shiftKey: true }], ['Alt', { altKey: true }]] as const) {
      expect(p.passes({ ...key(k, m), code: k, type: 'keydown', repeat: false, target: pane } as PressEvent, true, clear, asked), k).toBe(true)
    }
    expect(asked).not.toHaveBeenCalled()
  })
  it('every recorded question is one, and no recorded prompt box is', () => {
    const read = (f: string): unknown => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', f), 'utf8'))
    const screens = (v: unknown): string[] => (typeof v === 'string' ? (v.split('\n').length > 3 ? [v] : []) : v && typeof v === 'object' ? Object.values(v).flatMap(screens) : [])
    const questions = screens(read('questions.json')).filter((s) => atQuestion(s))
    const boxes = ['questions.json', 'boxes.json', 'codexBoxes.json', 'renamedBoxes.json'].flatMap((f) => screens(read(f))).filter((s) => boxInSight(s))
    expect(questions.length).toBeGreaterThan(20)
    expect(boxes.length).toBeGreaterThan(50)
    for (const s of questions) expect(keysAnswer({ screen: s, help: false })).toBe(true)
    // Not even with HELP on the card: "Shall I go on?" is answered by a prompt.
    for (const s of boxes) expect(keysAnswer({ screen: s, help: true })).toBe(false)
  })
  it('for a second from when harNES gave it the keyboard, or drew it', () => {
    const a = new Arrival()
    expect(a.unseen('p', 50)).toBe(false)
    a.came('p', 1_000)
    for (const ms of [30, 200, 600, UNSEEN_MS - 1]) expect(a.unseen('p', 1_000 + ms), `${ms}`).toBe(true)
    expect(a.unseen('p', 1_000 + UNSEEN_MS)).toBe(false)
    expect(a.unseen('other', 1_010)).toBe(false)
    expect(a.unseen(null, 1_010)).toBe(false)
    // A busy Mac: drawn 3 s late, and a press from before that, heard only now.
    a.drawn('p', 4_000)
    expect(a.unseen('p', 3_900)).toBe(true)
    expect(a.unseen('p', 4_500)).toBe(true)
    expect(a.unseen('p', 5_000)).toBe(false)
    a.drawn('other', 9_000)
    expect(a.unseen('p', 9_100)).toBe(false)
  })
  it('ESC after the ESC that closed something: the same second, and only after an ESC', () => {
    const a = new Arrival()
    // \u2318M, ESC: the pane has the keyboard again.
    a.press('Escape', true)
    a.came('p', 1_000)
    // The second ESC goes down in the pane: it is not harNES's, and the first one still counts.
    a.press('Escape', false)
    for (const ms of [30, 200, 600]) expect(a.escaped('p', 1_000 + ms), `${ms}`).toBe(true)
    expect(a.escaped('p', 2_000)).toBe(false)
    expect(a.escaped('q', 1_100)).toBe(false)
    // Clicked into: somebody is looking.
    a.touch('p', 1_100)
    expect(a.escaped('p', 1_200)).toBe(false)
    // Closed with ENTER, or come to with \u2303TAB: ESC is the agent's at once.
    a.covered()
    a.press('Enter', true)
    a.came('p', 5_000)
    expect(a.escaped('p', 5_100)).toBe(false)
    expect(a.unseen('p', 5_100)).toBe(true)
    // An ESC the agent got does not count either.
    a.press('Escape', false)
    a.came('q', 9_000)
    expect(a.escaped('q', 9_100)).toBe(false)
  })
  it('the ESC is gone whole, held or not; each key is asked about as itself', () => {
    const p = new Presses()
    const which: string[] = []
    const go = (type: string, k: string, repeat = false) => p.passes({ ...key(k), code: k, type, repeat, target: pane } as PressEvent, true, clear, (x) => { which.push(x); return x === 'Escape' })
    expect([go('keydown', 'Escape'), go('keydown', 'Escape', true), go('keyup', 'Escape')]).toEqual([false, false, false])
    expect(go('keydown', 'Enter')).toBe(true)
    expect(which).toEqual(['Escape', 'Enter'])
  })
  it('a press on the pane itself is somebody looking at it', () => {
    const a = new Arrival()
    a.came('p', 1_000)
    a.touch('p', 1_100)
    expect(a.unseen('p', 1_150)).toBe(false)
    // The stage gives it the keyboard once more, as a click in a split does.
    a.came('p', 1_200)
    expect(a.unseen('p', 1_250)).toBe(false)
    // But not once a screen has been over it, and never for another pane.
    a.covered()
    a.came('p', 1_300)
    expect(a.unseen('p', 1_350)).toBe(true)
    a.touch('p', 2_000)
    a.came('q', 2_050)
    expect(a.unseen('q', 2_100)).toBe(true)
  })
})

describe('with anything of harNES\'s open', () => {
  it('the agent hears nothing, and no terminal takes the focus', () => {
    for (const { selector } of SURFACES) {
      const doc = page([selector], { tag: 'TEXTAREA', terminal: true })
      for (const k of [key('8'), key('Enter'), key('Escape'), key('ArrowDown'), key('Tab'), key('c', { ctrlKey: true })]) expect(agentHears(k, doc), `${selector} ${k.key}`).toBe(false)
      expect(mayTakeFocus(doc), selector).toBe(false)
      const focus = vi.fn()
      takeFocus('p', focus, doc)
      expect(focus, selector).not.toHaveBeenCalled()
    }
  })
  it('nor from FIND or a name being typed; a terminal\'s own hidden box is not that', () => {
    const find = page([], { tag: 'INPUT' })
    expect(typingInHarnes(find)).toBe(true)
    expect(mayTakeFocus(find)).toBe(false)
    expect(mayTakeFocus(page([], { tag: 'TEXTAREA', terminal: true }))).toBe(true)
    expect(mayTakeFocus(page([], { tag: 'BUTTON' }))).toBe(true)
    // The intro's own terminal is a box of harNES's, not a pane.
    expect(typingInHarnes(page(['.intro'], { tag: 'TEXTAREA', terminal: 'intro' }))).toBe(true)
  })
})

it('no key handler anywhere takes control for command', () => {
  const src = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? (['test', 'assets', 'main'].includes(e.name) ? [] : src(path.join(dir, e.name))) : /\.tsx?$/.test(e.name) ? [path.join(dir, e.name)] : [])
  const both = src(path.join(__dirname, '../src')).flatMap((f) => fs.readFileSync(f, 'utf8').split('\n').map((l, i) => ({ at: `${path.basename(f)}:${i + 1}`, l })))
    .filter(({ l }) => /metaKey \|\| [\w.]*ctrlKey|ctrlKey \|\| [\w.]*metaKey/.test(l))
    // A key with any of these held is left alone; or a CLICK, where either adds to the selection.
    .filter(({ l }) => !/\) return\b/.test(l) && !/toggle: Boolean\(/.test(l) && !/^\s*meta: /.test(l))
  expect(both.map((x) => x.at)).toEqual([])
})

describe('behind a screen', () => {
  /** A little page: name, and what is in it. */
  interface El { name: string; children: El[]; parentElement: El | null; matches(s: string): boolean; querySelector(s: string): El | null }
  const el = (name: string, ...children: El[]): El => {
    const e: El = { name, children, parentElement: null, matches: () => name === 'logo', querySelector: () => null }
    e.querySelector = () => { const find = (x: El): El | null => x.children.find((c) => c.name === 'logo') ?? x.children.map(find).find(Boolean) ?? null; return find(e) }
    for (const c of children) c.parentElement = e
    return e
  }
  it('everything beside it is shut, all the way up, and the way out is not', () => {
    const screen = el('screen', el('field'))
    const page = el('body', el('app', el('hud', el('logo'), el('mac')), el('board', el('party'), el('stage'), screen, el('quests')), el('footer')), el('portal'))
    expect(behind(screen as never, page as never).map((x) => (x as unknown as El).name).sort()).toEqual(['footer', 'mac', 'party', 'portal', 'quests', 'stage'])
  })
})

/* ---- every screen and menu there is ---- */

const root = path.join(__dirname, '..')
const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
  e.isDirectory() ? (e.name === 'test' ? [] : files(path.join(dir, e.name))) : e.name.endsWith('.tsx') ? [path.join(dir, e.name)] : [])
const FEATURES = path.join(root, 'src/features')
/** `feature`: the folder it is in under src/features, whatever is between. */
const featureOf = (f: string): string | null => { const [a, ...rest] = path.relative(FEATURES, f).split(path.sep); return a === '..' || !rest.length ? null : a! }
const source = [...files(path.join(root, 'src/renderer')), ...files(FEATURES)].map((f) => ({ file: path.basename(f), feature: featureOf(f), text: fs.readFileSync(f, 'utf8') }))

/** Every file that draws something over the board, and what it is; a feature's as `<feature>/<file>`. ADD YOURS HERE once its keys have been tried. */
const KNOWN: Record<string, string> = {
  'SettingsMenu.tsx': 'CONFIG', 'RosterMenu.tsx': 'PARTY ROSTER', 'SpellBook.tsx': 'SPELLS, its editor and a spell\'s menu', 'summons/Summon.tsx': 'SUMMON and a pair\'s menu',
  'DiscardAsk.tsx': 'DISCARD CHANGES?', 'WorldMap.tsx': 'WORLD MAP', 'LevelSelect.tsx': 'LOAD, its folder menus and the cartridge plate', 'chats/renderer.tsx': 'CHATS',
  'load/renderer.tsx': 'the MAC panel', 'intro/renderer.tsx': 'the intro', 'collections/GroupsMenu.tsx': 'GROUPS',
  'collections/GroupPicker.tsx': 'the group picker', 'collections/GroupHeader.tsx': 'a group bar\'s menu', 'collections/SelectionBar.tsx': 'MOVE',
  'ViewMenu.tsx': 'VIEW', 'PaneMenu.tsx': 'the pane\'s menu', 'StagePorts.tsx': 'PORTS',
}
const name = (f: { file: string; feature: string | null }): string => (f.feature ? `${f.feature}/${f.file}` : f.file)
/** What gives a surface away: its role, a <dialog>, or a class made for covering things. */
const MARK = /role="(?:dialog|alertdialog|menu|listbox)"|<dialog\b|className=(?:"|\{`)(?:[\w-]+ )*(?:overlay|map|[\w-]*-scrim|scrim|[\w-]*-pop)(?:[ "`])/

it('every file that draws over the board is known here', () => {
  const found = source.filter((f) => MARK.test(f.text)).map(name).sort()
  expect(found.filter((f) => !(f in KNOWN)), 'new screens or menus: try their keys, then add them to KNOWN').toEqual([])
  // And the list is of things that exist, as long as their feature does: its whole folder can be deleted, one file of it cannot.
  const deleted = (k: string): boolean => k.includes('/') && !fs.existsSync(path.join(FEATURES, k.split('/')[0]!))
  expect(Object.keys(KNOWN).filter((k) => !deleted(k) && !source.some((f) => name(f) === k))).toEqual([])
})

it('and each marks itself as something keyboard.ts recognises', () => {
  const seen = (text: string): boolean => /role="(?:dialog|alertdialog|menu)"|<dialog\b|className=(?:"|\{`)(?:[\w-]+ )*(?:overlay|map|cg-menu)(?:[ "`])/.test(text)
  expect(source.filter((f) => MARK.test(f.text) && !seen(f.text)).map(name)).toEqual([])
  // A menu inside LOAD is under LOAD's own `.map`.
  expect(source.find((f) => f.file === 'LevelSelect.tsx')!.text).toContain('className="map tray"')
})

it('no terminal is focused past the rule', () => {
  const stage = source.find((f) => f.file === 'Stage.tsx')!.text
  // Asked first, whatever else a pane does with a key (a stopped one takes ENTER for its button).
  const handler = stage.slice(stage.indexOf('term.attachCustomKeyEventHandler((e) => {'), stage.indexOf('const focus = term.focus.bind(term)'))
  expect(handler).toContain('if (!again || !agentHears(e, document)) return agentHears(e, document)')
  expect(stage).toContain('term.focus = () => takeFocus(sessionId, focus)')
  expect(covered(page([]))).toBe(false)
})

describe('the intro lets go of the keyboard at its last button, not when its picture is gone', () => {
  const src = (f: string): string => fs.readFileSync(path.join(__dirname, '../src', f), 'utf8')
  const intro = src('features/intro/renderer.tsx')
  const letGo = /letGo: \(\) => \{[\s\S]*?return true/.exec(intro)?.[0] ?? ''
  // For the 0.6 s in which it still grows, a role="dialog" left on it kept the new pane from the
  // keyboard, and a new user's first letters went nowhere.
  it('nothing on it counts as something open any more, by the time the board looks', () => {
    const root = /createPortal\(<div ([^>]*)>/.exec(intro)![1]!
    for (const attribute of ['role', 'aria-modal']) {
      expect(root).toContain(`${attribute}="`)
      const off = letGo.indexOf(`removeAttribute('${attribute}')`)
      expect(off, attribute).toBeGreaterThan(-1)
      expect(off, attribute).toBeLessThan(letGo.indexOf("dataset['leaving']"))
    }
    expect(letGo.indexOf('leaveTo(id)')).toBeGreaterThan(-1)
  })
  it('its own rule knows that it leaves, and the board is told', () => {
    const own = SURFACES.filter((s) => s.selector.includes('.intro')).map((s) => s.selector)
    expect(own).toEqual(['.intro:not([data-leaving])'])
    expect(src('renderer/keyboard.ts')).toMatch(/attributeFilter: \[[^\]]*'data-leaving'/)
  })
})
