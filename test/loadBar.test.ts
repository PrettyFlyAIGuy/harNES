/**
 * PROJECT SELECT's detail bar: every sentence it can show (core/loadBar), and
 * the bar itself rendered to markup - the new names are there, the old ones
 * are gone, LOGIN follows the agent, and hiding is not drawn as danger.
 */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import {
  SELECTING_LINE,
  TIP_TEXT,
  accountLabel,
  ago,
  conversationsLine,
  helpLine,
  loginApplies,
  modelLabel,
  opensWithNote,
  worksInLine,
  type LoadTip,
} from '@core/loadBar'
import { LoadBar, SelectionBar, type ProjectOption } from '../src/renderer/components/LevelSelect'

const NOW = 10_000_000_000

describe('the conversations line', () => {
  it('says so plainly when there are none', () => {
    expect(conversationsLine(0, 0, NOW)).toBe('No earlier conversations here')
  })
  it('one, and when', () => {
    expect(conversationsLine(1, NOW - 12 * 60_000, NOW)).toBe('1 earlier conversation\u2003last used 12m ago')
  })
  it('many, and when', () => {
    expect(conversationsLine(42, NOW - 61 * 60_000, NOW)).toBe('42 earlier conversations\u2003last used 1h ago')
  })
  it('with no time on record, just the count', () => {
    expect(conversationsLine(3, 0, NOW)).toBe('3 earlier conversations')
  })
  it('ago is unchanged', () => {
    expect(ago(NOW - 30_000, NOW)).toBe('just now')
    expect(ago(NOW - 3 * 86_400_000, NOW)).toBe('3d ago')
    expect(ago(NOW + 1, NOW)).toBe('')
  })
})

describe('OPENS WITH, and its buttons', () => {
  it('says whose choices these are', () => {
    expect(opensWithNote(true)).toBe('Saved for this project')
    expect(opensWithNote(false)).toBe('The app defaults. What you choose here is saved for this project')
  })
  it('auto reads AGENT DEFAULT; a model reads as itself', () => {
    expect(modelLabel('auto')).toBe('AGENT DEFAULT')
    expect(modelLabel('opus')).toBe('OPUS')
    expect(modelLabel('gpt-6.2-sol')).toBe('SOL 6.2')
  })
  it('no profile is STANDARD; a profile is its name', () => {
    expect(accountLabel(null)).toBe('STANDARD')
    expect(accountLabel('work')).toBe('work')
  })
  it('a login only reaches Claude Code', () => {
    expect(loginApplies('claude')).toBe(true)
    expect(loginApplies('codex')).toBe(false)
  })
})

describe('the help line', () => {
  it('explains exactly the four confusing controls, in the agreed words', () => {
    expect(helpLine({ tip: 'this-folder', selecting: false, works: null })).toEqual({
      name: 'THIS FOLDER',
      text: 'Panes opened here edit the same files, so their changes can overlap.',
    })
    expect(helpLine({ tip: 'separate-copy', selecting: false, works: null }).text).toBe(
      'Each pane gets its own folder beside this one, on its own branch, so two panes cannot overwrite each other. Changes you have not committed are not copied.',
    )
    expect(helpLine({ tip: 'login', selecting: false, works: null }).text).toBe(
      'STANDARD is your usual Claude sign-in, shared by every pane that uses it. A named login keeps its own sign-in. This is chosen for this load only.',
    )
    expect(helpLine({ tip: 'hide', selecting: false, works: null })).toEqual({
      name: 'HIDE FROM SHELF',
      text: 'Takes this project off the shelf. Nothing on disk is deleted and its conversations stay. UNDO or HIDDEN brings it back.',
    })
    expect(Object.keys(TIP_TEXT).sort()).toEqual(['hide', 'login', 'separate-copy', 'this-folder'])
  })
  it('at rest it restates WORKS IN, quietly', () => {
    expect(helpLine({ tip: null, selecting: false, works: { git: true, worktree: false } })).toEqual({
      name: null,
      text: 'Each pane opened here edits the same files.',
    })
    expect(worksInLine(true, true)).toBe('Each pane opened here works in its own separate copy.')
  })
  it('says nothing for a folder that is not a repository, or for LOAD FOLDER', () => {
    expect(helpLine({ tip: null, selecting: false, works: { git: false, worktree: true } }).text).toBe('')
    expect(helpLine({ tip: null, selecting: false, works: null }).text).toBe('')
  })
  it('while selecting, says why nothing loads - unless a control is being explained', () => {
    expect(helpLine({ tip: null, selecting: true, works: { git: true, worktree: false } }).text).toBe(SELECTING_LINE)
    expect(helpLine({ tip: 'hide', selecting: true, works: null }).name).toBe('HIDE FROM SHELF')
  })
})

const project = (over: Partial<ProjectOption> = {}): ProjectOption => ({
  slug: 's', path: '/Users/me/w/emberly', sessionCount: 0, lastUsedMs: 0,
  agentId: 'claude', model: 'auto', worktree: false, git: true, remembered: false, ...over,
})
const handlers = () => ({ onMouseEnter() {}, onMouseLeave() {}, onFocus() {}, onBlur() {} })
const bar = (over: Partial<Parameters<typeof LoadBar>[0]> = {}) =>
  renderToStaticMarkup(
    createElement(LoadBar, {
      target: { kind: 'project', project: project() },
      favorite: false,
      selecting: false,
      now: NOW,
      onChoose: () => {},
      login: { account: null, accounts: ['work'], onAccount: () => {}, onCreate: async () => {}, onNamingChange: () => {} },
      tip: null as LoadTip | null,
      bindTip: handlers,
      onFavorite: () => {},
      onHide: () => {},
      onLoad: () => {},
      ...over,
    }),
  )

describe('the bar, drawn', () => {
  it('carries the new names and none of the old', () => {
    const html = bar()
    for (const word of ['OPENS WITH', 'AGENT', 'MODEL', 'AGENT DEFAULT', 'WORKS IN', 'THIS FOLDER', 'SEPARATE COPY',
      'LOGIN', 'STANDARD', '+ NEW', 'HIDE FROM SHELF', 'LOAD CARTRIDGE', 'No earlier conversations here',
      'The app defaults. What you choose here is saved for this project', 'Each pane opened here edits the same files.']) {
      expect(html).toContain(word)
    }
    for (const gone of ['HARNESS', 'FILES', 'OWN COPY', 'SHARED', 'past session', '>AUTO<', '>DEFAULT<']) {
      expect(html).not.toContain(gone)
    }
  })
  it('no native tooltip on anything it explains itself', () => {
    expect(bar()).not.toContain('title=')
  })
  it('HIDE FROM SHELF is not drawn as danger, here or in the selection bar', () => {
    expect(bar()).not.toContain('d-danger')
    const sel = renderToStaticMarkup(
      createElement(SelectionBar, { marked: 3, markedPinned: 0, onFavorite: () => {}, onHide: () => {}, onDone: () => {} }),
    )
    expect(sel).toContain('HIDE FROM SHELF 3')
    expect(sel).not.toContain('d-danger')
  })
  it('LOGIN is offered for Claude Code and not for Codex, which never reads it', () => {
    expect(bar()).toContain('>LOGIN<')
    const codex = bar({ target: { kind: 'project', project: project({ agentId: 'codex' }) } })
    expect(codex).not.toContain('>LOGIN<')
    expect(codex).not.toContain('STANDARD')
  })
  it('WORKS IN only for a repository', () => {
    expect(bar({ target: { kind: 'project', project: project({ git: false }) } })).not.toContain('WORKS IN')
  })
  it('the help line names the control it explains', () => {
    expect(bar({ tip: 'separate-copy' })).toMatch(/<b>SEPARATE COPY<\/b>Each pane gets its own folder/)
  })
  it('LOAD FOLDER: what it does, the login, and CHOOSE FOLDER', () => {
    const html = bar({ target: { kind: 'browse' } })
    expect(html).toContain('LOAD FOLDER')
    expect(html).toContain('Choose any folder on disk. It stays on the shelf once loaded.')
    expect(html).toContain('>LOGIN<')
    expect(html).toContain('CHOOSE FOLDER…')
    expect(html).not.toContain('HIDE FROM SHELF')
    expect(html).not.toContain('>MODEL<')
  })
  it('selecting: LOAD stands down and the line says why', () => {
    const html = bar({ selecting: true })
    expect(html).toMatch(/<button[^>]*class="d-act d-primary"[^>]*disabled/)
    expect(html).toContain(SELECTING_LINE)
  })
})
