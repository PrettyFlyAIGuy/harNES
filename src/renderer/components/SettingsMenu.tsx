/**
 * The config window.
 *
 * Drawn as a Final Fantasy command window: one bordered panel, a cursor on the
 * focused line, values in the right column, and no controls that a 1987 console
 * could not have rendered - no sliders, no switches, no drop shadows. Choosing
 * is moving a cursor and pressing a key, which is also why the whole thing works
 * from the keyboard: arrows move, Enter/Space toggles, Esc leaves.
 *
 * It reads settings off the snapshot and writes them one at a time through IPC,
 * so main stays the only owner of the values and the window can never hold a
 * stale copy of what it is editing.
 */

import { modelChoices, type ModelCatalog } from '@core/models'
import { useEffect, useRef, useState } from 'react'
import { wrap, type MenuAction, type MenuFocus } from '@core/menuKeys'
import { HintKeys, keepTab, useMenuKeys } from './menuFrame'
import { CONFIG_BANNER, OPEN_SETTINGS } from '@core/bannerHelp'
import { SHORTCUTS } from '@core/boardKeys'
import { parseStart, startNotes } from '@core/startCommand'
import { checkLines, failureLine, observedNow, sameLine, type StartCheck, type StartFailure, type StartLine, type StartObservation } from '@core/startFlags'
import { modelButton } from '@core/loadBar'
import {
  CONFIG_TABS,
  DEFAULT_SETTINGS,
  TAB_LABELS,
  resetSummary,
  settingSpecs,
  settingValue,
  changedSettings,
  cutWarning,
  historyCut,
  resetExtras,
  type HistoryCut,
  type ConfigTab,
  type SettingSpec,
  type Settings,
} from '@core/settings'
import type { ConfigAction } from '../feature'
import { whenBack } from '../comeBack'
import { ALL_ARCHETYPES } from '@core/archetypes'
import { FEATURE_SETTINGS } from '../../features/data'
// The registry, not a copy of it: the menu offers exactly what is installed.
import { agentIds, getAdapter } from '../../agents'
// Same rule for themes - including any a user dropped in ~/.harnes/systems.
import { DEFAULT_SYSTEM_ID, SYSTEMS, getSystem, systemIds } from '../../systems'

/** A flag in the help is never broken at its dashes ("codex -" / "-search"). By style, not by a character: the text can be copied. */
export const wholeFlags = (text: string): React.ReactNode[] =>
  text.split(/((?<=^|\s)--?\w[\w-]*)/).map((t, i) => (i % 2 ? <span key={i} style={{ whiteSpace: 'nowrap' }}>{t}</span> : t))

/** The host's rows, with whatever the features in this build add. */
const SPECS = settingSpecs(FEATURE_SETTINGS)
/** The tabs this build has rows for. A feature's tab (SOUND) goes when the feature does. */
export const TABS: readonly ConfigTab[] = CONFIG_TABS.filter((t) => SPECS.some((s) => s.tab === t))
/**
 * WHERE YOU WERE, for the life of the window. ESC from the roster comes back
 * to the roster's own row rather than the top of BOARD, and reopening CONFIG
 * opens the tab you left.
 */
let lastPlace: { tab: ConfigTab; key: string | null } = { tab: TABS[0] ?? 'board', key: null }
/**
 * The key hints for where you are, by what pressing does there (core/menuKeys).
 * On a row: what its keys do, `[ ]` for the tabs, ESC BACK out of the row. With
 * no row focused (just opened, after ESC) or on the tab strip, ← → switch tabs
 * too, ↓ goes into the rows, and ESC closes.
 */
export function rowKeys(spec: SettingSpec | undefined, action: string | readonly string[] | null, focus: 'row' | 'none' | 'tabs' = 'row'): string[] {
  if (focus !== 'row') return ['↓ ROWS', '← → [ ] TAB', focus === 'tabs' ? 'ESC BACK' : 'ESC CLOSE']
  const out = ['↑↓ MOVE']
  if (spec?.kind === 'toggle') out.push('←→ ENTER TOGGLE')
  else if (spec?.kind === 'choice') out.push('←→ CHANGE')
  else if (spec?.kind === 'number') out.push('←→ ADJUST', '0-9 TYPE')
  else if (spec?.kind === 'screen') out.push('ENTER OPEN')
  else if (spec?.kind === 'text') out.push('ENTER EDIT')
  // Each button's own word, and its first letter for a key: P PLAY; T TEST and O OPEN MAC SETTINGS. One key and one word, so its spaces hold.
  for (const a of typeof action === 'string' ? [action] : action ?? []) out.push(`${a[0]} ${a.replace(/ /g, '\u00a0')}`)
  out.push('[ ] TAB', 'ESC BACK')
  return out
}
/** Digits typed this close together are one number. */
const TYPE_GAP_MS = 1_500

/**
 * AN OPEN TEXT FIELD HOLDS THE WINDOW. Typing a START command,
 * the mouse drifting onto another row moved the cursor there, the cursor's
 * focus-follows moved focus off the field, and the field's blur threw the
 * typed text away. Now, until Enter (save) or Esc (put back):
 *  - hovering a row does not move the cursor, and the help line stays put;
 *  - the menu's keys stand down except Esc (the field keeps ← → and the rest);
 *  - a press anywhere but the field, its SAVE and CANCEL, or the list's
 *    scrollbar, does nothing;
 *  - the wheel still scrolls the list;
 *  - closing CONFIG some other way (the logo) saves what was typed.
 */
export function keyWhileEditing(a: MenuAction): boolean {
  return a.kind === 'back'
}
/** Whether a press at `target` is let through while a field is open: only the field, its SAVE and CANCEL, and the list's scrollbar. */
export function pressWhileEditing(target: { closest?(sel: string): unknown; classList?: { contains(c: string): boolean } } | null): boolean {
  if (!target) return false
  if (target.closest?.('.cfg-input') || target.closest?.('.cfg-edit-act')) return true
  // A press on the scroll box itself (not a row in it) is its scrollbar.
  return target.classList?.contains('cfg-scroll') ?? false
}
/** What closing CONFIG with a field open writes: the typed text, unless it is what is already saved. */
export function textOnClose(edit: { key: string; text: string } | null, saved: (key: string) => unknown): { key: string; value: string } | null {
  if (!edit || badCommand(edit.key, edit.text)) return null
  return edit.text === String(saved(edit.key) ?? '') ? null : { key: edit.key, value: edit.text }
}

/** A press on a row's value, as against its name or the space between. */
export const onValue = (target: unknown): boolean => !!(target as { closest?(sel: string): unknown } | null)?.closest?.('.cfg-value')

/**
 * A ROW THAT DOES NOTHING AS THINGS STAND is dim: the merc rows with COMPACT
 * cards, and the limit when no card lists mercs. It can still be set.
 */
export function idleRow(key: string, s: Pick<Settings, 'partyDensity' | 'bandMode'>): boolean {
  if (key === 'bandMode') return s.partyDensity === 'compact'
  return key === 'mercBandCap' && (s.partyDensity === 'compact' || s.bandMode === 'none')
}

/** Why a command line cannot be saved, in the owner's words, or null. harNES would ignore such a line and start the agent without it. */
export function badCommand(key: string, text: string): string | null {
  const id = key === 'claudeStart' ? 'claude' : key === 'codexStart' ? 'codex' : null
  const rules = id ? getAdapter(id).start : undefined
  const why = rules ? parseStart(text, rules).errors[0] : undefined
  return why ? `Cannot be saved yet. ${why}` : null
}

export function SettingsMenu({
  settings,
  systemId,
  onSet,
  onSetSystem,
  onOpenRoster,
  onReset,
  onClose,
  models,
  rowAction,
  keyHints = [],
  startFound,
  startMissing,
  startObserved,
  startFailures,
  checkStart,
}: {
  settings: Settings
  /** What each agent says it can run, for DEFAULT MODEL. See core/models. */
  models?: ModelCatalog
  /** The theme, which lives on the snapshot rather than in Settings. */
  systemId: string
  onSet: (key: string, value: unknown) => void
  /** ...and so is written through its own call. See the THEME spec. */
  onSetSystem: (id: string) => void
  /** A `screen` row hands off rather than holding a value. */
  onOpenRoster: () => void
  /** RESET CONFIG: puts every value row back. The theme is put back here, through onSetSystem. */
  onReset: () => void
  onClose: () => void
  /** A feature's button on one of its rows (a sound's TEST). See FeatureUi.configAction. */
  rowAction?: (key: string) => ConfigAction | null
  /** The features' shortcuts, appended to KEYBOARD SHORTCUTS. See FeatureUi.keyHints. */
  keyHints?: ReadonlyArray<readonly [string, string]>
  /** Whether each START row's binary is on the PATH (AppSnapshot.startFound). */
  startFound?: Record<string, boolean | null>
  /** Agents not on this Mac at all (AppSnapshot.startMissing). */
  startMissing?: Record<string, boolean>
  /** What new panes of each agent recorded they ran with (AppSnapshot.startObserved). */
  startObserved?: Record<string, StartObservation[]>
  /** The newest launch of each agent that quit as it started (AppSnapshot.startFailures). */
  startFailures?: Record<string, StartFailure>
  /** Ask an agent's own parser about a line (HarnesApi.checkStart). Absent: no check. */
  checkStart?: (agentId: string, line: string) => Promise<StartCheck>
}) {
  /**
   * SIX TABS, one list each. The tab and the row under the cursor are kept in
   * `lastPlace` too, so the roster's ESC lands back on PARTY ROSTER.
   */
  const [tab, setTabState] = useState<ConfigTab>(() => (TABS.includes(lastPlace.tab) ? lastPlace.tab : TABS[0] ?? 'board'))
  const rows = SPECS.filter((s) => s.tab === tab)
  const [cursor, setCursorState] = useState(() => Math.max(0, rows.findIndex((s) => s.key === lastPlace.key)))
  const setCursor = (i: number) => {
    setCursorState(i)
    lastPlace = { tab, key: rows[i]?.key ?? null }
  }
  const setTab = (t: ConfigTab) => {
    setTabState(t)
    setCursorState(0)
    lastPlace = { tab: t, key: SPECS.find((s) => s.tab === t)?.key ?? null }
  }
  const stepTab = (by: number) => {
    const at = TABS.indexOf(tab)
    setTab(TABS[wrap(at, by, TABS.length)]!)
  }
  const hostRef = useRef<HTMLDivElement | null>(null)
  /**
   * WHERE THE KEYBOARD IS: on a row, on the tab strip, or nowhere (just
   * opened, or after ESC). Read off the focus (core/menuKeys focusKind), kept
   * here to draw the cursor and the hints. See useMenuKeys.
   */
  const [zone, setZone] = useState<'row' | 'tabs' | 'none'>('none')
  /**
   * A TEXT ROW BEING EDITED (CLAUDE START): its key and what is typed so far.
   * Enter saves it, Esc puts it back, and the field keeps its own arrows.
   */
  const [edit, setEdit] = useState<{ key: string; text: string } | null>(null)
  /**
   * WHAT EACH AGENT SAID ABOUT ITS LINE, by agent id: the line as typed (the
   * open field, else the saved value). The saved line is asked as soon as
   * CONFIG opens, on any tab (main caches by binary, version and line, so this
   * is one run per new line); a line being typed, a moment after typing stops.
   * An answer for a line no longer showing is dropped
   * by checkLines, so a slow one can never land on the wrong text.
   */
  const [checks, setChecks] = useState<Record<string, StartCheck>>({})
  const lineFor = (key: 'claudeStart' | 'codexStart') => (edit?.key === key ? edit.text : String(settings[key] ?? ''))
  const claudeLine = lineFor('claudeStart')
  const codexLine = lineFor('codexStart')
  // CLOSING WITH A FIELD OPEN SAVES IT (the logo, or anything else that takes
  // the window away): a typed command is never dropped without Esc.
  const closing = useRef({ edit, settings, onSet })
  closing.current = { edit, settings, onSet }
  useEffect(
    () => () => {
      const { edit: e, settings: s, onSet: set } = closing.current
      const out = textOnClose(e, (k) => settingValue(s, k, FEATURE_SETTINGS))
      if (out) set(out.key, out.value)
    },
    [],
  )
  /** What to focus once the next render is in: a tab's own button, or the cursor row. */
  const focusNext = useRef<'tab' | 'row' | null>(null)
  /**
   * RESET asks twice, like EJECT. It is the one control that can undo every
   * other row on the screen, and a single stray press is exactly how that
   * would happen.
   */
  const [armed, setArmed] = useState(false)
  useEffect(() => {
    if (!armed) return
    const t = setTimeout(() => setArmed(false), 3_000)
    return () => clearTimeout(t)
  }, [armed])
  // Touching anything else disarms it: an armed control you have looked away
  // from is a trap.
  useEffect(() => {
    setArmed(false)
    if (rows[cursor]?.key !== 'scrollback') setCut(null)
  }, [cursor, tab])
  /**
   * A LOWER TERMINAL HISTORY, CHOSEN BUT NOT APPLIED. Stepping through the
   * choices used to trim every terminal on the way; a cut now waits here until
   * CUT is pressed (or Enter), and leaving the row or Esc keeps what there was.
   */
  const [cut, setCut] = useState<HistoryCut | null>(null)
  const changed = changedSettings(settings, FEATURE_SETTINGS)
  /**
   * WHAT RESET PUTS BACK, by name: every row off its default, the theme
   * included (it lives on the snapshot, so the window resets it itself).
   */
  const resetLabels = [
    ...SPECS.filter((s) => changed.includes(s.key)).map((s) => s.label),
    ...resetExtras(settings, (id) => getAdapter(id).start?.name ?? getAdapter(id).label),
    ...(systemId !== DEFAULT_SYSTEM_ID ? [SPECS.find((s) => s.key === 'system')?.label ?? 'THEME'] : []),
  ]
  const reset = resetSummary(resetLabels, historyCut(settings.scrollback, DEFAULT_SETTINGS.scrollback))
  /**
   * Whether the explanation block is speaking for RESET rather than for the
   * focused row. There is one place in this window where things are explained,
   * and the control in the corner uses it too.
   */
  const [onRestore, setOnRestore] = useState(false)
  /**
   * A value as the menu prints it. Shared by the row and by the sentence that
   * names the default, so the two can never disagree about what OFF looks like.
   */
  const show = (spec: SettingSpec, value: unknown): string => {
    // A row may name a value (0 is OFF on a timer) before the generic printers.
    const named = spec.labels?.[String(value)]
    if (named) return named
    if (typeof value === 'boolean') return value ? 'ON' : 'OFF'
    // A command line is typed, case and all.
    if (spec.kind === 'text') return String(value)
    // An agent by its name, as LOAD and the cards have it.
    if (spec.choicesFrom === 'agents') return getAdapter(String(value)).label
    if (spec.choicesFrom === 'models') return modelButton(String(value))
    // A system prints its NAME, which is already cased the way the nameplate
    // is: LIGHT, not nes-01l.
    if (spec.key === 'system') return getSystem(String(value)).name
    if (spec.unit && typeof value === 'number') return spec.unit.startsWith(':') || spec.unit === '%' ? `${value}${spec.unit}` : `${value} ${spec.unit}`
    return String(value).toUpperCase()
  }

  /** What a row is showing. THEME reads off the snapshot; every other row out of Settings. */
  useEffect(() => {
    if (!checkStart) return
    let live = true
    const typing = edit?.key === 'claudeStart' || edit?.key === 'codexStart'
    const timer = setTimeout(() => {
      for (const [id, line] of [['claude', claudeLine], ['codex', codexLine]] as const) {
        void checkStart(id, line)
          .then((c) => { if (live) setChecks((was) => ({ ...was, [id]: c })) })
          .catch(() => {})
      }
    }, typing ? 450 : 0)
    return () => {
      live = false
      clearTimeout(timer)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [checkStart, claudeLine, codexLine])

  const valueOf = (spec: SettingSpec): unknown =>
    spec.key === 'system' ? systemId : settingValue(settings, spec.key, FEATURE_SETTINGS)

  /** ...and the matching writer. */
  const write = (spec: SettingSpec, value: unknown) => {
    if (spec.key === 'scrollback') {
      const less = historyCut(settings.scrollback, value)
      setCut(less)
      if (less || value === settings.scrollback) return
    }
    if (spec.key === 'system') onSetSystem(String(value))
    else onSet(spec.key, value)
  }

  /** The default for the focused row, named only when the row is not on it. */
  const focused = rows[cursor]
  const focusedDefault = !focused
    ? ''
    : focused.key === 'system'
      ? systemId === DEFAULT_SYSTEM_ID
        ? ''
        : show(focused, DEFAULT_SYSTEM_ID)
      : changed.includes(focused.key)
        ? show(focused, settingValue(DEFAULT_SETTINGS, focused.key, FEATURE_SETTINGS))
        : ''
  /**
   * MAC NOTIFICATIONS' OWN BUTTON. harNES cannot see whether macOS draws a banner: a
   * Focus hides it, or harNES is switched off there, and nothing comes back.
   * So the row has two: TEST sends one to look for, and the other opens the page that decides.
   */
  const [banner, setBanner] = useState<keyof typeof CONFIG_BANNER>('before')
  const stopWaiting = useRef<(() => void) | null>(null)
  useEffect(() => () => stopWaiting.current?.(), [])
  const openBannerSettings = () => {
    stopWaiting.current?.()
    // Back from there, it rings once more by itself, as in the intro.
    stopWaiting.current = whenBack(() => { void window.harnes.testBanner(); setBanner('back') })
    void window.harnes.bannerSettings()
  }
  const actionsOf = (key: string): ConfigAction[] => {
    if (key === 'notifyNeedsYou') {
      return [{ label: 'TEST', run: () => { void window.harnes.testBanner(); setBanner('sent') } }, { label: OPEN_SETTINGS, run: openBannerSettings }]
    }
    const one = rowAction?.(key)
    return one ? [one] : []
  }
  const focusedActions = focused ? actionsOf(focused.key) : []
  const tabHasActions = rows.some((s) => actionsOf(s.key).length > 0)

  useEffect(() => {
    hostRef.current?.focus()
  }, [])

  // The list scrolls, so arrowing past its edge would otherwise move a cursor
  // you cannot see. And KEYBOARD FOCUS FOLLOWS THE CURSOR: the rows are buttons,
  // so Tab used to put the focus ring on one row while ▶ and Enter stayed on
  // another - pressing Enter changed a row you were not looking at. Now the
  // focused row is the cursor row, whichever moved first.
  const rowsRef = useRef<HTMLDivElement | null>(null)
  const tabsRef = useRef<HTMLDivElement | null>(null)
  const keysRef = useRef<HTMLDetailsElement | null>(null)
  useEffect(() => {
    const el = rowsRef.current?.querySelector<HTMLElement>(`[data-row="${cursor}"]`)
    el?.scrollIntoView({ block: 'nearest' })
    const want = focusNext.current
    focusNext.current = null
    if (want === 'tab') tabsRef.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus()
    else if (el && (want === 'row' || (rowsRef.current?.contains(document.activeElement) ?? false)) && document.activeElement !== el) {
      el.focus({ preventScroll: true })
    }
    // `edit` too: saving or cancelling a command returns to its own row, which moved nothing else.
  }, [cursor, tab, edit === null])

  /** A row's options, static or runtime (agents, models, themes come from registries). */
  const optionsFor = (spec: SettingSpec): readonly string[] => {
    if (spec.choicesFrom === 'agents') return agentIds()
    if (spec.choicesFrom === 'systems') return systemIds()
    if (spec.choicesFrom === 'models') {
      const agent = String(settings.loadAgent)
      return modelChoices(models, agent, getAdapter(agent).models)
    }
    return spec.choices ?? []
  }

  /**
   * @param step +1/-1 nudges; 0 means "activate", which toggles a boolean,
   *   steps a choice on, and wraps a number round to its minimum.
   */
  const commit = (index: number, step = 0) => {
    const spec = rows[index]
    if (!spec) return
    if (spec.kind === 'text') {
      // Enter opens the field; ← → leave a closed text row alone.
      if (step === 0) setEdit({ key: spec.key, text: String(valueOf(spec) ?? '') })
      return
    }
    if (spec.kind === 'screen') {
      if (step === 0) {
        lastPlace = { tab, key: spec.key }
        onOpenRoster()
      }
      return
    }
    // ← and → flip it as Enter does: two values, cycled.
    if (spec.kind === 'toggle') {
      onSet(spec.key, !valueOf(spec))
      return
    }
    if (spec.kind === 'choice') {
      const opts = optionsFor(spec)
      if (opts.length === 0) return
      const at = opts.indexOf(String(spec.key === 'scrollback' && cut ? cut.to : valueOf(spec)))
      const by = step === 0 ? 1 : step
      write(spec, opts[(at + by + opts.length) % opts.length])
      return
    }
    const lo = spec.min ?? 0
    const hi = spec.max ?? 99
    const by = spec.step ?? 1
    const current = valueOf(spec) as number
    const next = step === 0 ? (current + by > hi ? lo : current + by) : current + step * by
    onSet(spec.key, Math.min(hi, Math.max(lo, next)))
  }

  /**
   * DIGITS TYPE A NUMBER. Keys pressed close together build one number; a
   * pause starts a new one; Backspace takes the last digit off.
   */
  const typed = useRef<{ key: string; text: string; at: number } | null>(null)
  const typeDigit = (key: string): boolean => {
    const spec = rows[cursor]
    if (!spec || spec.kind !== 'number') return false
    const now = performance.now()
    const was = typed.current && typed.current.key === spec.key && now - typed.current.at < TYPE_GAP_MS ? typed.current.text : null
    let text: string
    if (key === 'Backspace') text = (was ?? String(valueOf(spec))).slice(0, -1)
    else if (/^[0-9]$/.test(key)) text = `${was ?? ''}${key}`.replace(/^0+(?=\d)/, '').slice(0, 6)
    else return false
    typed.current = { key: spec.key, text, at: now }
    const lo = spec.min ?? 0
    const hi = spec.max ?? 99
    const n = text === '' ? lo : Number(text)
    onSet(spec.key, Math.min(hi, Math.max(lo, n)))
    return true
  }

  const makeCut = () => {
    if (cut) onSet('scrollback', String(cut.to))
    setCut(null)
  }

  /** Focus the cursor row (or, after a tab change, the new tab's first) once it is drawn. */
  const toRow = () => {
    focusNext.current = 'row'
    const el = rowsRef.current?.querySelector<HTMLElement>(`[data-row="${cursor}"]`)
    if (el) el.focus({ preventScroll: true })
  }

  /** THE MENU'S KEYS, core/menuKeys's rule, wherever the focus is. */
  const act = (a: MenuAction, { focus, e }: { focus: MenuFocus; e: KeyboardEvent }): boolean => {
    if (edit && !keyWhileEditing(a)) return false
    switch (a.kind) {
      case 'tab':
        focusNext.current = focus === 'tabs' ? 'tab' : focus === 'row' ? 'row' : null
        stepTab(a.by)
        setOnRestore(false)
        return true
      case 'tabTo':
        focusNext.current = 'tab'
        setTab(a.at === 'first' ? TABS[0]! : TABS[TABS.length - 1]!)
        return true
      case 'enter':
        toRow()
        setOnRestore(false)
        return true
      case 'move':
        // In an open text field ↑ ↓ are the field's (start and end of the line).
        if (focus === 'text') return false
        focusNext.current = 'row'
        setCursor(wrap(cursor, a.by, rows.length))
        setOnRestore(false)
        return true
      case 'change':
        commit(cursor, a.by)
        return true
      case 'activate': {
        // A button that is not a row (RESET, a tab) is its own; Enter and Space are the browser's there.
        if (focus !== 'row') return false
        if (cut) makeCut()
        else commit(cursor)
        return true
      }
      case 'back':
        // ESC in an open field puts the value back and returns to its row.
        if (edit) {
          setEdit(null)
          focusNext.current = 'row'
          return true
        }
        if (cut) {
          setCut(null)
          return true
        }
        // The shortcut list lies over the rows: it is the innermost thing open.
        if (keysRef.current?.open) {
          keysRef.current.open = false
          return true
        }
        if (focus === 'none') onClose()
        else hostRef.current?.focus()
        return true
    }
    void e
    return false
  }
  useMenuKeys(hostRef, act)

  // What only a row does: the letter of a row's button, and digits typed into a number.
  const onKey = (e: React.KeyboardEvent) => {
    // An open command keeps TAB between itself, SAVE and CANCEL. Otherwise renderer/keyboard keeps it in the window.
    if (edit) keepTab(e, hostRef.current?.querySelector<HTMLElement>('.cfg-editing') ?? null)
    if (e.metaKey || e.ctrlKey || e.altKey || zone !== 'row' || edit) return
    const pressed = focusedActions.find((a) => e.key.toUpperCase() === a.label[0])
    if (pressed) {
      e.preventDefault()
      pressed.run()
      return
    }
    if (typeDigit(e.key)) e.preventDefault()
  }

  /**
   * THE LINES UNDER A START ROW, in order: what harNES left out of it (dim);
   * the agent's own verdict on it (red only when it refuses, amber for advice);
   * a launch that quit as it started (red); and whether the line is working,
   * from what new panes started on it recorded (amber when that is more access
   * than the default). Until a pane has reported, a passed probe says the agent
   * accepts the line, and a probe still running says "Checking…".
   */
  const startLines = (spec: SettingSpec): StartLine[] => {
    const id = spec.key === 'claudeStart' ? 'claude' : spec.key === 'codexStart' ? 'codex' : null
    const rules = id ? getAdapter(id).start : undefined
    if (!id || !rules) return []
    const line = lineFor(spec.key as 'claudeStart' | 'codexStart')
    const saved = String(valueOf(spec) ?? '')
    // What the row says is about the line on show: the one being typed, else the saved one.
    const parsed = parseStart(line, rules)
    const missing = startMissing?.[id] === true
    // Not found is said above, and only while it is still so.
    const failed = startFailures?.[id]?.missing ? undefined : startFailures?.[id]
    const check = checks[id]
    const checked = !!check && sameLine(check.line, line)
    const found = checked && check.found !== undefined ? check.found : sameLine(line, saved) ? startFound?.[id] ?? null : null
    const observed = observedNow(startObserved?.[id], saved, rules.name, { missing, check, found: sameLine(line, saved) ? found : startFound?.[id] ?? null })
    // A pane's report speaks for the saved line only: a line being typed is the probe's.
    const reported = !!observed && sameLine(line, saved)
    const checking = !!checkStart && !reported && !checked
    return [
      ...(missing ? [{ text: `${rules.product ?? rules.name} was not found on this Mac. Install it, or type its full path\u00a0here.`, tone: 'red' as const }] : []),
      ...startNotes(parsed, rules, found, missing).map((text) => ({ text, tone: 'neutral' as const })),
      ...(checking && !missing ? [{ text: 'Checking\u2026', tone: 'neutral' as const }] : []),
      ...checkLines(check, line, rules.name, reported),
      ...(failed ? [failureLine(failed, saved)] : []),
      ...(observed ? [observed] : []),
    ]
  }

  const renderRow = (spec: SettingSpec, i: number, sizer = false) => {
    const value = valueOf(spec)
    if (spec.kind === 'text') return renderText(spec, i, sizer)
    const steps = spec.kind === 'number' || spec.kind === 'choice'
    const actions = actionsOf(spec.key)
    const hasActs = sizer ? true : tabHasActions
    const on = !sizer && i === cursor
    if (sizer) {
      // The same row, inert: only its size counts. See .menu-stack.
      return (
        <li key={spec.key}>
          <div className={`cfg-row ${hasActs ? 'has-act' : ''}${actions.length > 1 ? ' two-acts' : ''}`}>
            <span className="cfg-cursor"> </span>
            <span className="cfg-label silk">{spec.label}</span>
            {hasActs ? <span className="cfg-acts">{actions.length ? actions.map((a) => <span key={a.label} className="cfg-act silk blank">{a.label}</span>) : <span className="cfg-act silk blank" />}</span> : null}
            <span className="cfg-value silk">
              <span className="cfg-step">‹</span>
              <span className="cfg-val-text">{spec.kind === 'screen' ? '00 / 00 ▸' : show(spec, value)}</span>
              <span className="cfg-step">›</span>
            </span>
          </div>
        </li>
      )
    }
    return (
      <li key={spec.key}>
        <button
          type="button"
          data-row={i}
          data-menu-row=""
          // ONE TAB STOP FOR THE LIST: the cursor row. Arrows move within it.
          tabIndex={i === cursor ? 0 : -1}
          // THE CURSOR IS LIT WHILE YOU ARE ON THE ROWS; dim (ghost) with the
          // keyboard on the tabs or nowhere, so it is plain which one ← → move.
          className={`cfg-row ${on ? 'on' : ''} ${on && zone !== 'row' ? 'ghost' : ''} ${tabHasActions ? 'has-act' : ''}${actions.length > 1 ? ' two-acts' : ''}${idleRow(spec.key, settings) ? ' idle' : ''}`}
          /* HOVER IS THE TOOLTIP: pointing at a row puts its explanation below. */
          onMouseEnter={() => { if (edit) return; setCursor(i); setOnRestore(false) }}
          onFocus={() => { if (edit) return; if (i !== cursor) setCursor(i); setOnRestore(false) }}
          // A CLICK ON THE ROW CHOOSES IT and shows its help; only its value, or
          // the arrows beside it, change it. Nobody sets a thing by reading about it.
          onClick={(e) => { setCursor(i); if (onValue(e.target)) commit(i) }}
        >
          <span className="cfg-cursor">{on ? '▶' : ' '}</span>
          <span className="cfg-label silk">{spec.label}</span>
          {tabHasActions ? (
            <span className="cfg-acts">
              {actions.length === 0 ? <span className="cfg-act silk blank" /> : actions.map((a) => (
                <span
                  key={a.label}
                  role="button"
                  tabIndex={-1}
                  className="cfg-act silk"
                  title={`${a.label} (${a.label[0]})`}
                  onClick={(e) => {
                    e.stopPropagation()
                    setCursor(i)
                    a.run()
                  }}
                >
                  {a.label}
                </span>
              ))}
            </span>
          ) : null}
          <span className={`cfg-value silk ${value === true ? 'yes' : value === false ? 'no' : ''}`}>
            <span
              role={steps ? 'button' : undefined}
              tabIndex={-1}
              className={`cfg-step ${steps ? '' : 'blank'}`}
              onClick={(e) => {
                if (!steps) return
                e.stopPropagation()
                setCursor(i)
                commit(i, -1)
              }}
            >
              {steps ? '‹' : ''}
            </span>
            <span className="cfg-val-text">
              {spec.kind === 'screen'
                ? `${
                    (settings.roster as string[]).length === 0
                      ? ALL_ARCHETYPES.length
                      : (settings.roster as string[]).length
                  } / ${ALL_ARCHETYPES.length} ▸`
                : spec.key === 'scrollback' && cut
                  ? `${show(spec, cut.to)} ?`
                  : show(spec, value)}
            </span>
            <span
              role={steps ? 'button' : undefined}
              tabIndex={-1}
              className={`cfg-step ${steps ? '' : 'blank'}`}
              onClick={(e) => {
                if (!steps) return
                e.stopPropagation()
                setCursor(i)
                commit(i, 1)
              }}
            >
              {steps ? '›' : ''}
            </span>
          </span>
        </button>
        {spec.key === 'scrollback' && cut ? (
          <div className="cfg-ask" role="alert">
            <span className="cfg-ask-text">{cutWarning(cut)}</span>
            <span className="cfg-ask-acts">
              <button type="button" className="cfg-edit-act silk danger" onClick={makeCut}>CUT TO {show(spec, cut.to)}</button>
              <button type="button" className="cfg-edit-act silk" onClick={() => setCut(null)}>KEEP {show(spec, cut.from)}</button>
            </span>
          </div>
        ) : null}
      </li>
    )
  }

  /**
   * A TEXT ROW: the value on the right like any other row; Enter opens it as a
   * field across the row, with SAVE and CANCEL beside it. Under it, the lines startLines gives. The sizer keeps
   * three for them, so their appearing never moves the frame.
   */
  function renderText(spec: SettingSpec, i: number, sizer: boolean) {
    const text = String(valueOf(spec) ?? '')
    if (sizer) {
      return (
        <li key={spec.key}>
          <div className="cfg-row has-act">
            <span className="cfg-cursor"> </span>
            <span className="cfg-label silk">{spec.label}</span>
            <span className="cfg-act silk blank" />
            <span className="cfg-value silk"><span className="cfg-val-text">{text}</span></span>
          </div>
          <div className="cfg-note">{'\u00a0'}</div>
          <div className="cfg-note">{'\u00a0'}</div>
          <div className="cfg-note">{'\u00a0'}</div>
        </li>
      )
    }
    const on = i === cursor
    const open = edit?.key === spec.key
    const lines = startLines(spec)
    const bad = open && edit ? badCommand(spec.key, edit.text) : null
    const save = () => {
      if (!edit || bad) return
      onSet(spec.key, edit.text)
      setEdit(null)
      focusNext.current = 'row'
    }
    return (
      <li key={spec.key}>
        {open ? (
          <div className={`cfg-row on cfg-editing ${tabHasActions ? 'has-act' : ''}`} data-row={i} data-menu-row="">
            <span className="cfg-cursor">▶</span>
            <span className="cfg-label silk">{spec.label}</span>
            <input
              className="cfg-input"
              aria-label={spec.label}
              value={edit.text}
              spellCheck={false}
              autoFocus
              onChange={(e) => setEdit({ key: spec.key, text: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  save()
                }
              }}
              // LOSING FOCUS IS NOT LEAVING: only Enter saves and only Esc puts
              // it back. If something in this window takes the focus anyway, it
              // comes straight back; if the whole app lost it (another app in
              // front), the browser hands it back on return.
              onBlur={(e) => {
                const input = e.currentTarget
                requestAnimationFrame(() => {
                  const at = document.activeElement
                  // SAVE and CANCEL may have it: they are the field's own.
                  if (input.isConnected && document.hasFocus() && at !== input && !at?.closest('.cfg-edit-act')) input.focus({ preventScroll: true })
                })
              }}
            />
            <button type="button" className="cfg-edit-act silk" disabled={bad !== null} onClick={save}>SAVE</button>
            <button type="button" className="cfg-edit-act silk" onClick={() => { focusNext.current = 'row'; setEdit(null) }}>CANCEL</button>
          </div>
        ) : (
          <button
            type="button"
            data-row={i}
            data-menu-row=""
            tabIndex={on ? 0 : -1}
            className={`cfg-row ${on ? 'on' : ''} ${on && zone !== 'row' ? 'ghost' : ''} ${tabHasActions ? 'has-act' : ''}`}
            onMouseEnter={() => { if (edit) return; setCursor(i); setOnRestore(false) }}
            onFocus={() => { if (edit) return; if (i !== cursor) setCursor(i); setOnRestore(false) }}
            onClick={(e) => { setCursor(i); if (onValue(e.target)) commit(i) }}
            title={text}
          >
            <span className="cfg-cursor">{on ? '▶' : ' '}</span>
            <span className="cfg-label silk">{spec.label}</span>
            <span className="cfg-value silk cfg-text-value"><span className="cfg-val-text">{text}</span></span>
          </button>
        )}
        {bad ? <div className="cfg-note cfg-error" role="alert">{bad}</div> : null}
        {(bad ? [] : lines).map((l) => (
          <div key={l.text} className={`cfg-note ${l.tone === 'red' ? 'cfg-error' : l.tone === 'amber' ? 'cfg-amber' : ''}`} title={l.text}>{l.text}</div>
        ))}
      </li>
    )
  }

  // THE THEME EXPLAINS ITSELF: its useful sentence is what the system you are
  // standing on is dressed as. A user system with no `about` falls back.
  const detail = focused?.key === 'system' ? SYSTEMS[systemId]?.about || focused.detail : focused?.detail

  return (
    <div
      className="overlay"
      onMouseDown={(e) => {
        // A press outside the window while a field is open does nothing (and keeps the field's focus).
        if (edit) {
          e.preventDefault()
          return
        }
        onClose()
      }}
    >
      <div
        className="cfg"
        role="dialog"
        aria-label="Config"
        tabIndex={-1}
        ref={hostRef}
        onKeyDown={onKey}
        onFocusCapture={(e) => {
          const t = e.target as HTMLElement
          setZone(t === hostRef.current ? 'none' : t.getAttribute('role') === 'tab' ? 'tabs' : t.closest('[data-menu-row]') ? 'row' : 'none')
        }}
        onMouseDown={(e) => e.stopPropagation()}
        // WHILE A FIELD IS OPEN, a press anywhere else in the window does
        // nothing: no row, tab, RESET or SHORTCUTS. Caught on the way down so
        // no control sees it, and the field keeps the focus.
        onMouseDownCapture={(e) => {
          if (!edit || pressWhileEditing(e.target as HTMLElement)) return
          e.preventDefault()
          e.stopPropagation()
        }}
        onClickCapture={(e) => {
          if (!edit || pressWhileEditing(e.target as HTMLElement)) return
          e.preventDefault()
          e.stopPropagation()
        }}
      >
        <div className="cfg-head">
          <span className="cfg-title silk">CONFIG</span>
          <button
            type="button"
            className={`cfg-restore silk ${armed ? 'armed' : ''}`}
            onMouseEnter={() => { if (!edit) setOnRestore(true) }}
            onMouseLeave={() => setOnRestore(false)}
            onFocus={() => setOnRestore(true)}
            onBlur={() => setOnRestore(false)}
            onClick={() => {
              if (resetLabels.length === 0) return
              if (!armed) {
                setArmed(true)
                return
              }
              setArmed(false)
              onReset()
              if (systemId !== DEFAULT_SYSTEM_ID) onSetSystem(DEFAULT_SYSTEM_ID)
            }}
          >
            {armed ? 'CONFIRM RESET' : 'RESET CONFIG'}
          </button>
        </div>

        {/* THE TABS. [ and ] step through them from anywhere in the window. */}
        <div className="cfg-tabs" role="tablist" aria-label="Config sections" ref={tabsRef}>
          {TABS.map((t) => (
            <button
              key={t}
              type="button"
              role="tab"
              id={`cfg-tab-${t}`}
              aria-selected={t === tab}
              aria-controls="cfg-panel"
              // A proper tablist: one tab stop, the selected tab; ← → Home End move along it.
              tabIndex={t === tab ? 0 : -1}
              className={`cfg-tab silk ${t === tab ? 'on' : ''}`}
              onClick={() => setTab(t)}
            >
              {TAB_LABELS[t]}
            </button>
          ))}
        </div>

        {/* ONE FRAME FOR EVERY TAB. Every tab's rows are drawn into the same
            cell, the others invisible, so the window is as tall as its tallest
            tab and does not move when you switch (menu-stack). */}
        <div className="cfg-body menu-stack">
          <div className="menu-sizer" aria-hidden="true">
            {TABS.map((t) => (
              <ul key={t} className="cfg-list">
                {SPECS.filter((s) => s.tab === t).map((spec, i) => renderRow(spec, i, true))}
              </ul>
            ))}
          </div>
          <div className="cfg-scroll" ref={rowsRef} role="tabpanel" id="cfg-panel" aria-labelledby={`cfg-tab-${tab}`}>
            <ul className="cfg-list">
              {rows.map((spec, i) => renderRow(spec, i))}
            </ul>
          </div>
        </div>

        {/* THE HELP: what the row is, then what changing it does, dimmer. The
            default is named only when the row is not on it. */}
        <div className="cfg-detail">
          {onRestore || armed ? (
            <>
              <span className="cfg-detail-what">{reset.detail}</span>
              {reset.effect ? <span className="cfg-effect">{reset.effect}</span> : null}
            </>
          ) : (
            <>
              <span className="cfg-detail-what">
                {wholeFlags(detail ?? '')}
                {focusedDefault ? <span className="cfg-default"> Default: {focusedDefault}.</span> : null}
              </span>
              {focused?.key === 'notifyNeedsYou'
                ? <span className="cfg-effect">{CONFIG_BANNER[banner]}{banner === 'before' ? ` ${focused.effect}` : ''}</span>
                : focused?.effect ? <span className="cfg-effect">{focused.effect}</span> : null}
            </>
          )}
        </div>

        <details className="cfg-ref" ref={keysRef}>
          <summary className="tiny cfg-ref-k">KEYBOARD SHORTCUTS</summary>
          <div className="cfg-ref-grid tiny">
            {[...SHORTCUTS.map((k) => [k.keys, k.label] as const), ...keyHints].map(([k, v]) => (
              <span key={k} className={k.split(' ').length > 2 ? 'wide' : undefined}><b>{k}</b> {v}</span>
            ))}
          </div>
        </details>

        {/* THE KEYS FOR THIS ROW: what Enter, the arrows and digits do here. */}
        <HintKeys
          className="cfg-keys tiny"
          hints={edit ? ['ENTER SAVE', 'ESC CANCEL'] : cut ? ['ENTER CUT', 'ESC KEEP'] : rowKeys(onRestore ? undefined : focused, onRestore ? null : focusedActions.map((a) => a.label), zone)}
        />
      </div>
    </div>
  )
}
