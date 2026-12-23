/**
 * A DROP GETS THERE OR SAYS WHY NOT (main/attach, core/attach). The pane is a
 * stand-in that draws what the agent would; the clock is the test's own.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import RENAMED from './fixtures/renamedBoxes.json'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { attachArrived, attachSays, attachWait, attachWrites, dropNames, sameBox, type AttachPane } from '@core/attach'
import { KEPT_MS, createAttacher, sweepKept, type AttachDeps, type AttachNote } from '../src/main/attach'

const RULE = '─'.repeat(40)
const claude = (draft = '', above = '●  done') => `${above}\n\n${RULE}\n❯ ${draft}\n${RULE}\n  ? for shortcuts`
const QUESTION = 'Bash(rm -r fern)\nDo you want to proceed?\n❯ 1. Yes\n  2. No'
const PANE: AttachPane = { name: 'P3', agent: true, shell: false, agentId: 'claude', screen: claude(), draft: false, help: false, parked: false, pictures: true }
const pic = (p: string) => ({ path: p, picture: true })
const file = (p: string) => ({ path: p, picture: false })

describe('may it go in now', () => {
  const wait = (over: Partial<AttachPane>) => attachWait({ ...PANE, ...over })
  it('at a prompt, empty or with a draft, also a long one', () => {
    expect(wait({})).toBe(null)
    expect(wait({ screen: claude('look at this') })).toBe(null)
    expect(wait({ screen: claude(Array.from({ length: 25 }, (_, i) => `line ${i}`).join('\n  ')) })).toBe(null)
  })
  it.each(RENAMED.boxes.map((b) => [`${b.what}, ${b.empty ? 'empty' : 'with a draft'}`, b.screen] as const))('after /rename, the name in the rule over the box: %s', (_n, screen) => {
    expect(wait({ screen })).toBe(null)
    expect(wait({ screen: `● Shall I go on?\n\n${screen}`, help: true })).toBe(null)
  })
  it('a question is not taken for a box with a name over it', () => {
    expect(wait({ screen: 'Rewrite the page ─\n❯ 1. Yes\n  2. No\n────────────────' })).toBe('asking')
    expect(wait({ screen: ' Trust this folder?\n\n ❯ No, exit\n   Yes, I trust this folder\n\n enter to confirm · esc to cancel' })).toBe('asking')
  })
  it('never into a question, whatever else is known', () => {
    expect(wait({ screen: QUESTION })).toBe('asking')
    expect(wait({ screen: `${RULE}\n❯ 1. Yes\n  2. No\n${RULE}` })).toBe('asking')
    expect(wait({ screen: 'something', help: true })).toBe('asking')
  })
  it('a reply that ends in a question is answered in the prompt box, so it holds nothing up', () => {
    expect(wait({ screen: claude('', '●  Do you want to proceed?'), help: true })).toBe(null)
    expect(wait({ screen: claude('here is what I see', '●  Shall I go on?'), help: true })).toBe(null)
  })
  it('not into a pane on STANDBY or with nothing drawn', () => {
    expect(wait({ parked: true })).toBe('starting')
    expect(wait({ screen: '\n \n' })).toBe('starting')
    expect(wait({ screen: 'Loading' })).toBe('unseen')
  })
  it('Codex: not in the seconds between its box and its status row, when a path stays a path', () => {
    const first = ' >_ OpenAI Codex (v0.179.0)\n    ~/work\n────────\n› Ask Codex to do anything\n────────\n  ? for shortcuts'
    expect(wait({ agentId: 'codex', screen: first })).toBe('settling')
    expect(wait({ agentId: 'codex', screen: `${first}\n  GPT-6.2-Sol default · ~/work` })).toBe(null)
    expect(wait({ agentId: 'codex', screen: '• done\n› ' })).toBe(null)
  })
  it('a plain terminal takes it as soon as it has a prompt', () => {
    expect(wait({ agent: false, shell: true, screen: '~/fern %' })).toBe(null)
    expect(wait({ agent: false, shell: true, screen: '' })).toBe('starting')
  })
})

describe('what is written', () => {
  it('never holds a Return', () => {
    for (const agentId of ['claude', 'codex']) for (const agent of [true, false]) {
      expect(attachWrites([pic('/a/b c.png'), file('/a/d.pdf'), pic('/a/e.png')], { ...PANE, agent, agentId }).join('')).not.toMatch(/[\r\n]/)
    }
  })
  it('Claude Code: all pictures in one paste, files typed. Codex: a paste for each picture. A terminal: typed', () => {
    const items = [pic('/a/b c.png'), file('/a/d.pdf'), pic('/a/e.png')]
    expect(attachWrites(items, PANE)).toEqual(['/a/d.pdf ', '\u001b[200~/a/b\\ c.png /a/e.png \u001b[201~'])
    expect(attachWrites(items, { ...PANE, agentId: 'codex' })).toEqual(['\u001b[200~/a/d.pdf \u001b[201~', '\u001b[200~/a/b\\ c.png \u001b[201~', '\u001b[200~/a/e.png \u001b[201~'])
    expect(attachWrites(items, { ...PANE, agent: false })).toEqual(['/a/b\\ c.png /a/d.pdf /a/e.png '])
  })
})

describe('did it arrive', () => {
  it('a picture by its mark, also when an older one is on the screen', () => {
    expect(attachArrived(claude(), claude('[Image #1]'), [pic('/a/b.png')])).toBe(1)
    const old = claude('', '❯ [Image #1] what is this')
    expect(attachArrived(old, old, [pic('/a/b.png')])).toBe(0)
    expect(attachArrived(old, claude('[Image #2]', '❯ [Image #1] what is this'), [pic('/a/b.png')])).toBe(1)
    // Codex numbers each message from 1.
    expect(attachArrived('› [Image #1] one\n› ', '› [Image #1] one\n› [Image #1]', [pic('/a/b.png')])).toBe(1)
  })
  it('counts: one of two is not two', () => {
    expect(attachArrived(claude(), claude('[Image #1]'), [pic('/a/b.png'), pic('/a/c.png')])).toBe(1)
  })
  it('a path, wrapped and escaped as the screen has it, and the same file a second time', () => {
    const p = '/Users/x/Some Folder/with a long name (1).pdf'
    const once = claude('/Users/x/Some\\ Folder/with\\ a\\ lo\n  ng\\ name\\ \\(1\\).pdf')
    expect(attachArrived(claude(), once, [file(p)])).toBe(1)
    expect(attachArrived(once, once, [file(p)])).toBe(0)
  })
  it('a box that has not changed is known from one that has', () => {
    expect(sameBox(claude('a', 'one'), claude('a', 'two'), 'claude')).toBe(true)
    expect(sameBox(claude('a'), claude('ab'), 'claude')).toBe(false)
    expect(sameBox(QUESTION, 'nothing', 'claude')).toBe(false)
  })
})

describe('what is said', () => {
  it('names the pane and the files, and has none of the marks the house does not use', () => {
    for (const why of ['asking', 'starting', 'unseen', 'settling', 'stuck', 'reading', 'adding', 'gone', 'name', 'closed', 'gave-up', 'not-shown', 'no-file', 'unread', 'lost', 'covered', 'left'] as const) {
      const said = attachSays(why, 'P3', dropNames(['/a/one.png', '/a/b.png', '/a/c.png']))
      expect(said).not.toMatch(/·|undefined|console/)
      expect(said).toMatch(/\.$/)
    }
    expect(attachSays('asking', 'P3', dropNames(['/a/one.png', '/a/b.png']))).toBe("P3 is waiting for an answer. Answer it, and I'll add one.png and 1 more.")
    expect(dropNames([`/a/${'long '.repeat(20)}end.png`])).toMatch(/^long long .*….*end\.png$/)
    expect(dropNames(['/a/folder/'])).toBe('folder')
  })
})

describe('a choice list in Codex: letters and digits choose in it, so no path goes near it', () => {
  // The screens of test/status.test.ts, and its approval list in the shapes it is drawn in.
  it.each([
    ['trust', '› 1. Yes, continue\n  2. No, quit\n  Press enter to continue'],
    ['trust, no hint', '› 1. Yes, continue\n  2. No, quit'],
    ['update', '› 1. Update now (runs `npm install -g @openai/codex`)\n  2. Skip\n  Press enter to continue'],
    ['approval', '  Would you like to run the following command?\n\n  $ touch fern\n\n› 1. Yes, proceed (y)\n  2. Yes, and don\'t ask again (p)\n  3. No, and tell Codex what to do differently (esc)\n\n  Press enter to confirm or esc to cancel'],
    ['approval on its second choice', '  $ touch fern\n\n  1. Yes, proceed (y)\n› 2. No, and tell Codex what to do differently (esc)'],
    ['no numbers', '› Yes, proceed\n  No\n\n  Press enter to confirm or esc to cancel'],
    ['a long list', ['› 1. first', ...Array.from({ length: 24 }, (_, i) => `  ${i + 2}. another`)].join('\n')],
  ])('%s', (_n, screen) => {
    expect(attachWait({ ...PANE, agentId: 'codex', screen })).toBe('asking')
    expect(attachWait({ ...PANE, agentId: 'codex', screen, draft: true })).toBe('asking')
  })
  it('a numbered message sent earlier is not a list', () => {
    expect(attachWait({ ...PANE, agentId: 'codex', screen: '› 1. do this\n\n• Done\n\n› \n  GPT-6.2-Sol default · ~/work' })).toBe(null)
  })
})

let dir = ''
beforeEach(() => { dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'attach-'))) })
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

/** `takes`: what the program does with what is written to it. */
function rig(over: Partial<AttachPane> = {}, takes: (data: string, p: AttachPane) => void = (d, p) => { p.screen = claude(d.includes('200~') ? '[Image #1]' : d) }) {
  const p: AttachPane | null = { ...PANE, ...over }
  const r = { p: p as AttachPane | null, t: 0, prints: 0, typed: 0, wrote: [] as string[], notes: [] as Array<string | null>, asks: [] as Array<AttachNote['ask']>, each: (() => {}) as (t: number) => void, temp: [] as string[], deps: null as unknown as AttachDeps }
  r.deps = {
    pane: () => r.p, current: () => true, printed: () => r.prints, typed: () => r.typed,
    write: (_id, d) => { if (!r.p) return false; r.wrote.push(d); takes(d, r.p); return true },
    drafted: () => {}, note: (n) => { r.notes.push(n.say); r.asks.push(n.ask) }, keepDir: () => path.join(dir, 'kept'), tempDirs: () => r.temp,
    toPng: () => Buffer.from('png'), now: () => r.t,
    // The time limit on keeping a copy runs on real work, not on this clock.
    wait: async (ms) => { if (ms === 5_000) await new Promise(() => {}); r.t += ms; r.each(r.t); await Promise.resolve() },
  }
  return Object.assign(r, { a: createAttacher(r.deps) })
}
const make = (name: string, body = 'x') => { const f = path.join(dir, name); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, body); return f }

describe('putting it in', () => {
  it('a picture: once, seen, nothing said', async () => {
    const r = rig()
    expect(await r.a.attach('a', [pic(make('s.png'))])).toEqual({ ok: true })
    expect(r.wrote).toHaveLength(1)
    expect(r.notes.filter(Boolean)).toEqual([])
  })
  it('a pane on STANDBY gets it when it is up, and somebody is told meanwhile', async () => {
    const r = rig({ parked: true, screen: '' })
    r.each = (t) => { if (t === 9_000) Object.assign(r.p!, { parked: false, screen: claude() }) }
    expect(await r.a.attach('a', [pic(make('s.png'))])).toEqual({ ok: true })
    expect(r.wrote).toHaveLength(1)
    expect(r.notes[0]).toBe("P3 is still starting. I'll add s.png when it's ready.")
    expect(r.notes.at(-1)).toBe(null)
  })
  it('a question: nothing is written until it is answered', async () => {
    const r = rig({ screen: QUESTION })
    r.each = (t) => { if (t === 60_000) { expect(r.wrote).toEqual([]); r.p!.screen = claude() } }
    expect((await r.a.attach('a', [pic(make('s.png'))])).ok).toBe(true)
    expect(r.notes[0]).toBe("P3 is waiting for an answer. Answer it, and I'll add s.png.")
    expect(r.asks[0]).toBe('wait')
  })
  it('a draft too long for the pane hides its box: it goes in after a moment, not a quarter of a minute', async () => {
    const r = rig({ screen: 'the middle of a long draft', draft: true }, (d, p) => { p.screen += '[Image #1]' })
    expect((await r.a.attach('a', [pic(make('s.png'))])).ok).toBe(true)
    expect(r.t).toBeLessThan(3_000)
  })
  it('a slow agent is waited for, not given it twice', async () => {
    const r = rig({}, () => {})
    r.each = (t) => { r.prints += t === 30_000 ? 1 : 0; if (t === 30_000) r.p!.screen = claude('[Image #1]') }
    expect((await r.a.attach('a', [pic(make('s.png'))])).ok).toBe(true)
    expect(r.wrote).toHaveLength(1)
  })
  it('heard and ignored: once more, as the path; then it says so', async () => {
    const f = make('s.png')
    let n = 0
    const second = rig({}, (d, p) => { if (++n === 2) p.screen = claude(d) })
    second.each = () => { second.prints += 1 }
    expect((await second.a.attach('a', [pic(f)])).ok).toBe(true)
    expect(second.wrote).toEqual([`\u001b[200~${f} \u001b[201~`, `${f} `])
    const never = rig({}, () => {})
    never.each = () => { never.prints += 1 }
    expect(await never.a.attach('a', [pic(f)])).toEqual({ ok: false, say: "I can't see s.png in P3. Check its prompt before you send." })
    expect(never.wrote).toHaveLength(2)
  })
  it('the owner typed meanwhile: no second try', async () => {
    const r = rig({}, () => {})
    r.each = (t) => { r.prints += 1; if (t === 1_000) r.typed += 1 }
    expect((await r.a.attach('a', [pic(make('s.png'))])).ok).toBe(false)
    expect(r.wrote).toHaveLength(1)
  })
  it('dropped again while the first is still waiting: it goes in once', async () => {
    const r = rig({ parked: true, screen: '' })
    r.each = (t) => { if (t === 5_000) Object.assign(r.p!, { parked: false, screen: claude() }) }
    const f = make('s.png')
    expect((await Promise.all([r.a.attach('a', [pic(f)]), r.a.attach('a', [pic(f)])])).every((x) => x.ok)).toBe(true)
    expect(r.wrote).toHaveLength(1)
  })
  it('a file macOS is about to delete is copied while it is there', async () => {
    const f = make('tmp/Screenshot 1.png', 'pixels')
    fs.utimesSync(f, new Date(0), new Date(0))
    const r = rig({ parked: true, screen: '' })
    r.temp = [path.join(dir, 'tmp')]
    r.each = (t) => { if (t === 2_000) { fs.rmSync(f); Object.assign(r.p!, { parked: false, screen: claude() }) } }
    expect((await r.a.attach('a', [pic(f)])).ok).toBe(true)
    const kept = path.join(dir, 'kept', 'Screenshot 1.png')
    expect(r.wrote[0]).toContain('kept/Screenshot\\ 1.png')
    expect(fs.readFileSync(kept, 'utf8')).toBe('pixels')
    // For the owner's eyes alone, and as old as the copy, not as the file.
    expect(fs.statSync(kept).mode & 0o777).toBe(0o600)
    expect(fs.statSync(path.dirname(kept)).mode & 0o777).toBe(0o700)
    expect(Date.now() - fs.statSync(kept).mtimeMs).toBeLessThan(60_000)
  })
  it('a copy that takes too long is not waited for: the file goes in as it is, and somebody was told', async () => {
    const f = make('tmp/film.mov')
    const r = rig()
    r.temp = [path.join(dir, 'tmp')]
    r.deps.clone = () => new Promise(() => {})
    r.deps.wait = async (ms) => { if (ms === 5_000) await new Promise((go) => setTimeout(go, 1_400)); r.t += ms }
    const a = createAttacher(r.deps)
    expect((await a.attach('a', [file(f)])).ok).toBe(true)
    expect(r.wrote).toEqual([`${f} `])
    expect(r.notes[0]).toBe('Getting film.mov ready for P3.')
    expect(r.notes.at(-1)).toBe(null)
  })
  it('a picture no agent opens is made a PNG; a folder and a text file go as paths', async () => {
    const r = rig({}, (d, p) => { p.screen = claude(`${p.screen!.split('❯ ')[1]!.split('\n')[0]}${d.includes('200~') ? '[Image #1]' : d}`) })
    expect((await r.a.attach('a', [pic(make('a.heic')), file(path.join(dir, 'tmp2/..')), file(make('n.txt'))])).ok).toBe(true)
    expect(r.wrote[1]).toMatch(/kept\/paste-.*\.png \u001b/)
  })
  it('what cannot go in is said: a file that is gone, a Return in a name, a pane that closed', async () => {
    const r = rig()
    expect((await r.a.attach('a', [pic('/nowhere/x.png')])).say).toMatch(/^Couldn't read x\.png\./)
    expect((await r.a.attach('a', [file(make('a\rb.txt'))])).say).toMatch(/hidden character/)
    r.p = null
    expect((await r.a.attach('a', [file(make('b.txt'))])).say).toMatch(/has closed/)
    expect(r.wrote).toEqual([])
  })
  it('a pane that never shows it is ready: said, offered, and nothing typed until somebody says so', async () => {
    const first = ' >_ OpenAI Codex (v0.179.0)\n────────\n› Ask Codex to do anything\n────────\n  ? for shortcuts'
    for (const over of [{ agentId: 'codex', screen: first }, { screen: 'a list harNES does not know' }]) {
      const r = rig(over, (d, p) => { p.screen += d })
      r.each = (t) => { if (t === 60_000) { expect(r.wrote).toEqual([]); r.a.answer('a', 'add') } }
      expect((await r.a.attach('a', [pic(make('s.png'))])).ok).toBe(true)
      expect(r.notes).toContain("Not added yet: s.png. I can't see that P3 is ready for it.")
      expect(r.asks).toContain('add')
      expect(r.wrote).toHaveLength(1)
    }
  })
  it('ADD NOW does not get past a question', async () => {
    const r = rig({ screen: 'what is this' }, (d, p) => { p.screen += d })
    r.each = (t) => {
      if (t === 20_000) { r.p!.screen = QUESTION; r.a.answer('a', 'add') }
      if (t === 40_000) { expect(r.wrote).toEqual([]); r.p!.screen = claude() }
    }
    expect((await r.a.attach('a', [pic(make('s.png'))])).ok).toBe(true)
    expect(r.t).toBeGreaterThanOrEqual(40_000)
  })
  it('two drops waiting: the note names both, and letting go lets go of both; the next drop is not touched by it', async () => {
    const r = rig({ screen: QUESTION })
    r.each = (t) => { if (t === 10_000) r.a.answer('a', 'cancel') }
    const one = r.a.attach('a', [pic(make('s.png'))])
    const two = r.a.attach('a', [file(make('n.txt'))])
    expect((await Promise.all([one, two])).every((x) => x.ok)).toBe(true)
    expect(r.notes).toContain("P3 is waiting for an answer. Answer it, and I'll add s.png and 1 more.")
    expect(r.notes.at(-1)).toBe(null)
    r.p!.screen = claude()
    expect(r.wrote).toEqual([])
    expect((await r.a.attach('a', [pic(make('s.png'))])).ok).toBe(true)
    expect(r.wrote).toHaveLength(1)
  })
  it('old copies are deleted after a week: nothing newer, no folder, nothing outside', async () => {
    const old = make('kept/old.png'), young = make('kept/young.png'), inner = make('kept/sub/x.png'), out = make('mine.png')
    fs.symlinkSync(out, path.join(dir, 'kept/link.png'))
    const then = new Date(Date.now() - KEPT_MS - 1_000)
    for (const f of [old, inner, out]) fs.utimesSync(f, then, then)
    fs.utimesSync(young, new Date(Date.now() - KEPT_MS + 60_000), new Date(Date.now() - KEPT_MS + 60_000))
    expect(await sweepKept(path.join(dir, 'kept'))).toBe(1)
    expect([old, young, inner, out].map((f) => fs.existsSync(f))).toEqual([false, true, true, true])
    expect(await sweepKept(path.join(dir, 'not there'))).toBe(0)
  })
})
