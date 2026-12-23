/**
 * THE TABBED CONFIG WINDOW, rendered to markup: six tabs (SOUND only with the
 * sound feature), rows on their own tab, a help line and a consequence line,
 * key hints for the row under the cursor, and RESET CONFIG naming what it puts
 * back.
 */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import {
  CONFIG_TABS, DEFAULT_SETTINGS, applySetting, changedSettings, cutWarning, historyCut, resetExtras, resetSummary, restoreDefaults, settingSpecs, settingValue,
  type SettingSpec,
} from '@core/settings'
import { FEATURE_SETTINGS } from '../src/features/data'
import { SettingsMenu, TABS, idleRow, onValue, rowKeys } from '../src/renderer/components/SettingsMenu'

const menu = (over: Record<string, unknown> = {}) =>
  renderToStaticMarkup(createElement(SettingsMenu, {
    settings: DEFAULT_SETTINGS, systemId: 'nes-01', onSet: () => {}, onSetSystem: () => {}, onOpenRoster: () => {},
    onReset: () => {}, onClose: () => {}, ...over,
  }))

/** The tab that is showing: the frame also holds every tab's rows, invisible, to size itself. */
const panel = (html: string) => /<div class="cfg-scroll"[^]*$/.exec(html)![0]

describe('CONFIG tabs', () => {
  it('the host\'s five always, in order, and SOUND only when the sound feature is in the build', () => {
    const sound = FEATURE_SETTINGS.some((c) => c.row?.tab === 'sound')
    expect(TABS).toEqual(CONFIG_TABS.filter((t) => t !== 'sound' || sound))
    const html = menu()
    const tabs = [...html.matchAll(/role="tab"[^>]*>([A-Z]+)</g)].map((m) => m[1])
    expect(tabs).toEqual(['BOARD', 'SESSIONS', 'TERMINAL', 'APPEARANCE', 'BACKGROUND', ...(sound ? ['SOUND'] : [])])
  })
  it('every row is on a tab, and every drawn tab has rows', () => {
    const specs = settingSpecs(FEATURE_SETTINGS)
    for (const s of specs) expect(CONFIG_TABS).toContain(s.tab)
    for (const t of TABS) expect(specs.some((s) => s.tab === t)).toBe(true)
  })
  it('opens on one tab and draws only its rows', () => {
    const html = panel(menu())
    expect(html).toContain('PARTY RAIL')
    expect(html).not.toContain('TERMINAL HISTORY')
  })
  it('the names, in words a newcomer has', () => {
    const labels = settingSpecs(FEATURE_SETTINGS).map((s) => s.label)
    expect(labels).toContain('THEME')
    for (const now of ['SHOW MERCS', 'MERC ROW LIMIT', 'CLAUDE COMMAND', 'CODEX COMMAND', 'CONFIRM BUSY EJECT', 'TEXT SIZE', 'TERMINAL HISTORY', 'PANE BAR COLOR', 'MAC NOTIFICATIONS']) expect(labels).toContain(now)
    for (const was of ['MERC ROWS', 'BAND SIZE', 'CLAUDE START', 'CODEX START', 'GUARD BUSY PANES', 'TERMINAL SIZE', 'BAR FILL', 'NOTIFY', 'WALK-AWAY TIMER', 'AI SESSION LABELS', 'SAVE QUEST WORDS', 'VERDICT', 'LOW HP', 'QUIET']) expect(labels).not.toContain(was)
    expect(labels).not.toContain('SYSTEM')
    expect(labels).not.toContain('FOCUS LINE')
  })
  it('SHOW MERCS names its three as COUNTS ONLY, SELECTED PANE, EVERY PANE', () => {
    const merc = settingSpecs(FEATURE_SETTINGS).find((s) => s.key === 'bandMode')!
    expect(merc.labels).toEqual({ all: 'EVERY PANE', active: 'SELECTED PANE', none: 'COUNTS ONLY' })
  })
  it('the merc rows are on BOARD, after SPELL BAR', () => {
    expect(settingSpecs(FEATURE_SETTINGS).filter((s) => s.tab === 'board').map((s) => s.key)).toEqual(['showPartyRail', 'showQuestRail', 'showSpellBar', 'bandMode', 'mercBandCap'])
  })
  it('a press on a row chooses it; only its value or the arrows change it', () => {
    const at = (...inside: string[]) => ({ closest: (sel: string) => (inside.includes(sel) ? {} : null) })
    expect(onValue(at('.cfg-row', '.cfg-value'))).toBe(true)
    expect([onValue(at('.cfg-row')), onValue(null)]).toEqual([false, false])
  })
  it('the merc rows are dim where they do nothing, and say FULL cards', () => {
    const s = (partyDensity: 'cards' | 'compact', bandMode: 'all' | 'active' | 'none') => ['bandMode', 'mercBandCap', 'showSpellBar'].map((k) => idleRow(k, { partyDensity, bandMode }))
    expect(s('compact', 'all')).toEqual([true, true, false])
    expect(s('cards', 'none')).toEqual([false, true, false])
    expect(s('cards', 'active')).toEqual([false, false, false])
    for (const k of ['bandMode', 'mercBandCap']) expect(settingSpecs(FEATURE_SETTINGS).find((r) => r.key === k)!.detail).toMatch(/In FULL cards/)
    expect(panel(menu({ settings: { ...DEFAULT_SETTINGS, partyDensity: 'compact' } }))).toMatch(/cfg-row  *has-act? idle|cfg-row [^"]*idle/)
  })
  it('DEFAULT AGENT reads CLAUDE CODE, as LOAD and the cards do', () => {
    expect(menu()).toContain('CLAUDE CODE')
  })
  it('says pane, and none of the words nobody was told', () => {
    for (const s of settingSpecs(FEATURE_SETTINGS)) {
      const said = [s.detail, s.effect ?? '', ...Object.values(s.labels ?? {})].join(' ')
      expect(said, s.key).not.toMatch(/\b(consoles?|harness|ledger|bands?|linked task|subagents?)\b/i)
    }
  })
  it('every row has a help line and a what-this-changes line', () => {
    for (const s of settingSpecs(FEATURE_SETTINGS)) {
      expect(s.detail.length, s.key).toBeGreaterThan(10)
      expect(s.effect?.length ?? 0, s.key).toBeGreaterThan(5)
    }
  })
  it('the help block shows both lines for the row under the cursor', () => {
    const html = menu()
    expect(html).toContain('class="cfg-detail-what"')
    expect(html).toContain('class="cfg-effect"')
    expect(html).toContain('⌘B brings it back')
  })
  it('the list is one tab stop: only the cursor row is focusable', () => {
    const html = menu()
    expect((html.match(/class="cfg-row[^"]*"/g) ?? []).length).toBeGreaterThan(1)
    expect((html.match(/data-row="\d+" data-menu-row="" tabindex="0"/g) ?? []).length).toBe(1)
  })
  it('the button says RESET CONFIG', () => {
    expect(menu()).toContain('RESET CONFIG')
  })
  it('a row a feature gives a button draws it (TEST) on its tab only', () => {
    const html = menu({ rowAction: (k: string) => (k === 'soundAsked' ? { label: 'TEST', run: () => {} } : null) })
    // The window opens on BOARD, where no row has one.
    expect(panel(html)).not.toContain('cfg-act')
  })
})

describe('key hints per row', () => {
  const spec = (kind: SettingSpec['kind']) => ({ key: 'k', label: 'K', tab: 'board', detail: 'd', kind }) as SettingSpec
  it('says what Enter, the arrows and digits do on this row', () => {
    expect(rowKeys(spec('toggle'), null)).toContain('←→ ENTER TOGGLE')
    expect(rowKeys(spec('choice'), null)).toContain('←→ CHANGE')
    expect(rowKeys(spec('number'), null)).toEqual(expect.arrayContaining(['←→ ADJUST', '0-9 TYPE']))
    expect(rowKeys(spec('screen'), null)).toContain('ENTER OPEN')
    // A button's key is its word's first letter, so the hint follows the word: MAC NOTIFICATIONS has two.
    expect(rowKeys(spec('toggle'), 'PLAY')).toContain('P PLAY')
    expect(rowKeys(spec('choice'), 'TEST')).toContain('T TEST')
    expect(rowKeys(spec('choice'), ['TEST', 'OPEN MAC SETTINGS'])).toEqual(expect.arrayContaining(['T TEST', 'O OPEN\u00a0MAC\u00a0SETTINGS']))
    expect(rowKeys(spec('toggle'), null)).toEqual(expect.arrayContaining(['[ ] TAB', 'ESC BACK']))
  })
  it('off the rows (just opened, after ESC) or on the tab strip, ← → are the tabs and ↓ goes into the rows', () => {
    expect(rowKeys(spec('choice'), null, 'none')).toEqual(['↓ ROWS', '← → [ ] TAB', 'ESC CLOSE'])
    expect(rowKeys(spec('choice'), null, 'tabs')).toEqual(['↓ ROWS', '← → [ ] TAB', 'ESC BACK'])
  })
  it('draws each key in the shared hint style', () => {
    expect(menu()).toMatch(/<div class="cfg-keys tiny"><span><span class="hk">↓<\/span> ROWS<\/span><span><span class="hk">← → \[ \]<\/span> TAB<\/span>/)
  })
})

describe('one frame for every tab', () => {
  it('draws every tab\'s rows, invisible, into the frame, so it is as tall as the tallest tab', () => {
    const html = menu()
    const sizer = /<div class="menu-sizer" aria-hidden="true">([^]*?)<\/div><div class="cfg-scroll"/.exec(html)![1]!
    expect((sizer.match(/<ul class="cfg-list">/g) ?? []).length).toBe(TABS.length)
    for (const s of settingSpecs(FEATURE_SETTINGS)) expect(sizer).toContain(`>${s.label}<`)
    // Nothing in it can take the focus.
    expect(sizer).not.toMatch(/<button|tabindex/)
  })
  it('the tab strip is a tablist with one tab stop, the selected tab, controlling the panel', () => {
    const html = menu()
    expect((html.match(/role="tab"[^>]*tabindex="0"/g) ?? []).length).toBe(1)
    expect(html).toMatch(/id="cfg-tab-board" aria-selected="true" aria-controls="cfg-panel" tabindex="0"/)
    expect(html).toMatch(/role="tabpanel" id="cfg-panel" aria-labelledby="cfg-tab-board"/)
  })
})

describe('RESET CONFIG says what it resets', () => {
  it('names the rows by label', () => {
    expect(resetSummary(['THEME', 'VOLUME']).detail).toBe('Puts back to default: THEME, VOLUME.')
    expect(resetSummary(['THEME']).detail).toBe('Puts back to default: THEME.')
    expect(resetSummary(['THEME']).effect).toMatch(/favorites, the spells on your bar and your roster stay/)
  })
  it('names what no row shows: another agent\'s remembered model, and having chosen the default agent', () => {
    const name = (id: string) => id.toUpperCase()
    expect(resetExtras(DEFAULT_SETTINGS, name)).toEqual([])
    // A Codex model chosen, then back to Claude: the row reads AUTO and nothing looks changed.
    let s = applySetting(DEFAULT_SETTINGS, 'loadAgent', 'codex', FEATURE_SETTINGS)
    s = applySetting(s, 'loadModel', 'gpt-5', FEATURE_SETTINGS)
    s = applySetting(s, 'loadAgent', 'claude', FEATURE_SETTINGS)
    expect(changedSettings(s, FEATURE_SETTINGS)).toEqual([])
    expect(resetExtras(s, name)).toEqual(['DEFAULT AGENT', 'DEFAULT MODEL for CODEX'])
    // And that is all a reset takes: afterwards there is nothing left to name.
    const after = restoreDefaults(s, FEATURE_SETTINGS)
    expect([after.loadModels, after.agentChosen, resetExtras(after, name)]).toEqual([{}, false, []])
  })
  it('everything a reset changes is named, whatever was set', () => {
    // Every row moved off its default at once, on both agents.
    let s = applySetting(DEFAULT_SETTINGS, 'loadAgent', 'codex', FEATURE_SETTINGS)
    s = applySetting(s, 'loadModel', 'gpt-5', FEATURE_SETTINGS)
    s = applySetting(s, 'loadAgent', 'claude', FEATURE_SETTINGS)
    for (const r of settingSpecs(FEATURE_SETTINGS)) if (r.kind === 'toggle') s = applySetting(s, r.key, !settingValue(s, r.key, FEATURE_SETTINGS), FEATURE_SETTINGS)
    const after = restoreDefaults(s, FEATURE_SETTINGS)
    const moved = Object.keys(s).filter((k) => k !== 'features' && JSON.stringify(s[k as keyof typeof s]) !== JSON.stringify(after[k as keyof typeof after]))
    const named = [...changedSettings(s, FEATURE_SETTINGS), ...(resetExtras(s, String).length ? ['loadModels', 'agentChosen'] : [])]
    for (const k of moved) expect(named, k).toContain(k)
  })
  it('a cut in history is asked with both numbers, from its row and from RESET; raising it asks nothing', () => {
    expect(historyCut('50000', '1000')).toEqual({ from: 50000, to: 1000 })
    expect([historyCut('1000', '50000'), historyCut('10000', '10000')]).toEqual([null, null])
    expect(cutWarning({ from: 50000, to: 1000 })).toMatch(/from 50,000 to 1,000 lines.*cannot come back/)
    expect(resetSummary(['TERMINAL HISTORY'], historyCut('50000', DEFAULT_SETTINGS.scrollback)).effect).toMatch(/from 50,000 to 10,000 lines/)
    expect(resetSummary(['THEME']).effect).not.toMatch(/lines/)
  })
  it('says there is nothing to put back when nothing moved', () => {
    expect(resetSummary([]).detail).toMatch(/already on its default/)
  })
  it('is built from the rows that moved', () => {
    const settings = applySetting(DEFAULT_SETTINGS, 'terminalFontSize', 19, FEATURE_SETTINGS)
    const moved = changedSettings(settings, FEATURE_SETTINGS)
    const labels = settingSpecs(FEATURE_SETTINGS).filter((s) => moved.includes(s.key)).map((s) => s.label)
    expect(resetSummary(labels).detail).toBe('Puts back to default: TEXT SIZE.')
  })
})
