/**
 * Layout persistence.
 *
 * The file these functions read is on disk between runs, so most of what is tested
 * here is what happens when it is WRONG - truncated by a crash, hand-edited, or
 * written by a version that no longer exists. Every one of those has to land on
 * "boot fresh", never on a crash at startup or a half-applied board.
 */

import { describe, it, expect } from 'vitest'
import {
  LAYOUT_VERSION,
  MIN_WINDOW,
  cleanStage,
  parseLayout,
  pruneLayout,
  rememberChoice,
  launchModel,
  loadEffects,
  serializeLayout,
  MAX_PROJECT_CHOICES,
  MAX_SHELF,
  backfillShelf,
  cleanShelf,
  recordShelf,
  type LayoutInput,
  type PersistedPane,
  type ProjectChoice,
} from '@core/layout'
import { hoverTarget, MAX_VISIBLE } from '@core/stage'
import { DEFAULT_SYSTEM_ID } from '../src/systems'
import { DEFAULT_SPELLS } from '@core/spells'
import { DEFAULT_SETTINGS,
  MAX_BAND_CAP,
  applySetting,
  changedSettings,
  resetSummary,
  restoreDefaults,
  settingSpecs,
  settingValue,
  type Settings,
} from '@core/settings'
import { FEATURE_SETTINGS } from '../src/features/data'
import { ofFeatures } from './helpers/featureHere'

const pane = (id: string, slot: number, account: string | null = null): PersistedPane => ({
  id, cwd: `/work/${id}`, account, slot, railPinned: false, archetype: null, agentId: null, model: null,
})

describe('a pane keeps the name you gave it and when you last spoke to it', () => {
  it('round-trips both, and drops what is blank or impossible', () => {
    const p = { ...pane('a', 1), label: '  release fix ', lastPromptAt: 1_700_000_000_000 }
    const q = { ...pane('b', 2), label: '   ', lastPromptAt: -5 }
    const text = JSON.stringify(serializeLayout(input({ panes: [p, q] })))
    const back = parseLayout(text)!
    expect(back.panes.map((x) => [x.label ?? null, x.lastPromptAt ?? null])).toEqual([
      ['release fix', 1_700_000_000_000],
      [null, null],
    ])
  })

  it('an old layout without them reads as never named, never spoken to', () => {
    const legacy = { ...serializeLayout(input()), panes: [{ id: 'b', cwd: '/work/b', account: null, slot: 1, railPinned: false }] }
    const back = parseLayout(JSON.stringify(legacy))!
    expect(back.panes[0]!.label ?? null).toBeNull()
    expect(back.panes[0]!.lastPromptAt ?? null).toBeNull()
  })
})

describe('a pane keeps which session it was bound to', () => {
  it('round-trips the binding, and drops a broken one', () => {
    const p = { ...pane('a', 1), binding: { sessionId: 'S2', generation: 3 } }
    const q = { ...pane('b', 2), binding: { sessionId: '', generation: -1 } as never }
    const back = parseLayout(JSON.stringify(serializeLayout(input({ panes: [p, q] }))))!
    expect(back.panes.map((x) => x.binding ?? null)).toEqual([{ sessionId: 'S2', generation: 3 }, null])
  })
  it('a board saved before bindings reads as never moved', () => {
    const back = parseLayout(JSON.stringify(serializeLayout(input())))!
    expect(back.panes.every((x) => x.binding === undefined)).toBe(true)
  })
})

const input = (over: Partial<LayoutInput> = {}): LayoutInput => ({
  window: { x: 10, y: 20, width: 1440, height: 900 },
  systemId: 'nes-01',
  terminalFont: 'mono',
  panes: [pane('a', 1), pane('b', 2)],
  projects: {},
  stage: { active: 'a', pinned: ['b'] },
  settings: DEFAULT_SETTINGS,
  spells: DEFAULT_SPELLS,
  ...over,
})

describe('serializeLayout', () => {
  it('round-trips a normal board', () => {
    const out = parseLayout(JSON.stringify(serializeLayout(input())))
    expect(out).toEqual(serializeLayout(input()))
  })

  it('is idempotent - saving what was just saved changes nothing', () => {
    const once = serializeLayout(input())
    expect(serializeLayout(once)).toEqual(once)
  })

  it('orders panes by slot, not by the order they came in', () => {
    const out = serializeLayout(input({ panes: [pane('c', 3), pane('a', 1), pane('b', 2)] }))
    expect(out.panes.map((p) => p.id)).toEqual(['a', 'b', 'c'])
  })

  it('drops a stage id that no pane matches - the file can never name a ghost', () => {
    const out = serializeLayout(input({ stage: { active: 'gone', pinned: ['b', 'also-gone'] } }))
    expect(out.stage).toEqual({ active: null, pinned: ['b'] })
  })

  it('refuses a window smaller than the minimum rather than saving an unusable frame', () => {
    const out = serializeLayout(input({
      window: { x: 0, y: 0, width: MIN_WINDOW.width - 1, height: 900 },
    }))
    expect(out.window).toBeNull()
  })

  it('keeps a null window - no frame saved is a legal state', () => {
    expect(serializeLayout(input({ window: null })).window).toBeNull()
  })

  it('rounds fractional bounds; a window frame is whole pixels', () => {
    const out = serializeLayout(input({ window: { x: 10.6, y: 20.2, width: 1440.7, height: 900.4 } }))
    expect(out.window).toEqual({ x: 11, y: 20, width: 1441, height: 900 })
  })
})

describe('parseLayout', () => {
  it('returns null for junk rather than throwing', () => {
    expect(parseLayout('')).toBeNull()
    expect(parseLayout('{"version":1,')).toBeNull() // truncated mid-write
    expect(parseLayout('null')).toBeNull()
    expect(parseLayout('[]')).toBeNull()
    expect(parseLayout('"a string"')).toBeNull()
  })

  it('ignores a layout from another version - starting fresh is the migration', () => {
    const text = JSON.stringify({ ...serializeLayout(input()), version: LAYOUT_VERSION + 1 })
    expect(parseLayout(text)).toBeNull()
    expect(parseLayout(JSON.stringify({ ...serializeLayout(input()), version: undefined }))).toBeNull()
  })

  it('survives a missing panes array', () => {
    const out = parseLayout(JSON.stringify({ version: LAYOUT_VERSION }))
    expect(out?.panes).toEqual([])
    expect(out?.stage).toEqual({ active: null, pinned: [] })
  })

  it('drops pane entries that could never be respawned', () => {
    const out = parseLayout(JSON.stringify({
      version: LAYOUT_VERSION,
      panes: [
        { id: 'ok', cwd: '/work/ok', slot: 1 },
        { id: 'no-cwd', slot: 2 },
        { cwd: '/work/no-id', slot: 3 },
        { id: 'bad-cwd', cwd: 42, slot: 4 },
        null,
        'not-an-object',
      ],
    }))
    expect(out?.panes.map((p) => p.id)).toEqual(['ok'])
  })

  it('dedupes panes by id - two panes cannot share a conversation', () => {
    const out = parseLayout(JSON.stringify({
      version: LAYOUT_VERSION,
      panes: [pane('a', 1), pane('a', 2)],
    }))
    expect(out?.panes).toHaveLength(1)
  })

  it('coerces a bad terminal font and a missing system to the defaults', () => {
    const out = parseLayout(JSON.stringify({
      version: LAYOUT_VERSION, terminalFont: 'comic-sans', systemId: 7,
    }))
    expect(out?.terminalFont).toBe('mono')
    expect(out?.systemId).toBe(DEFAULT_SYSTEM_ID)
  })

  it('keeps a pixel font, which is a real setting and not a fallback', () => {
    const out = parseLayout(JSON.stringify({ version: LAYOUT_VERSION, terminalFont: 'pixel' }))
    expect(out?.terminalFont).toBe('pixel')
  })

  it('rejects a window with a non-finite coordinate', () => {
    // JSON has no NaN, but a hand-edited or foreign file can carry a string.
    const out = parseLayout(JSON.stringify({
      version: LAYOUT_VERSION, window: { x: 'left', y: 0, width: 1440, height: 900 },
    }))
    expect(out?.window).toBeNull()
  })

  it('gives a slot to a pane that lost one, so the rail still has an order', () => {
    const out = parseLayout(JSON.stringify({
      version: LAYOUT_VERSION,
      panes: [{ id: 'a', cwd: '/a' }, { id: 'b', cwd: '/b' }],
    }))
    expect(out?.panes.map((p) => p.slot)).toEqual([1, 2])
  })
})

describe('cleanStage', () => {
  it('two panes side by side come back as they were: which is held, which is only beside it', () => {
    const pair = { active: 'a', pinned: ['a'], beside: ['b'] }
    expect(cleanStage(pair, ['a', 'b'])).toEqual(pair)
    expect(parseLayout(JSON.stringify(serializeLayout(input({ stage: pair }))))!.stage).toEqual(pair)
    expect(cleanStage({ ...pair, beside: ['gone', 'a', 7, 'b', 'b'] }, ['a', 'b'])).toEqual(pair)
  })
  it('a held active pane takes one place of the four, and the rest gives way', () => {
    const ids = ['a', 'b', 'c', 'd', 'e']
    expect(cleanStage({ active: 'a', pinned: ['a', 'b', 'c'], beside: ['d', 'e'] }, ids)).toEqual({ active: 'a', pinned: ['a', 'b', 'c'], beside: ['d'] })
  })

  it('dedupes the pinned list', () => {
    expect(cleanStage({ active: null, pinned: ['b', 'b'] }, ['b']).pinned).toEqual(['b'])
  })

  it('caps pinned at the visible budget minus the active pane', () => {
    const ids = ['a', 'b', 'c', 'd', 'e', 'f']
    const out = cleanStage({ active: 'a', pinned: ['b', 'c', 'd', 'e', 'f'] }, ids)
    expect(out.pinned).toHaveLength(MAX_VISIBLE - 1)
  })

  it('drops non-string ids without disturbing the rest', () => {
    expect(cleanStage({ active: 3, pinned: ['b', null, 7] }, ['a', 'b'])).toEqual({
      active: null, pinned: ['b'],
    })
  })
})

describe('pruneLayout', () => {
  it('drops panes whose conversation is gone', () => {
    const layout = serializeLayout(input({
      panes: [pane('a', 1), pane('b', 2), pane('c', 3)],
      stage: { active: 'b', pinned: ['c'] },
    }))
    const out = pruneLayout(layout, (p) => p.id !== 'b')
    expect(out.panes.map((p) => p.id)).toEqual(['a', 'c'])
  })

  it('repairs the stage when the pruned pane was the one on it', () => {
    const layout = serializeLayout(input({
      panes: [pane('a', 1), pane('b', 2)],
      stage: { active: 'b', pinned: ['a'] },
    }))
    const out = pruneLayout(layout, (p) => p.id !== 'b')
    // The stage must not name a pane that is not coming back; the app's own
    // reconcile then promotes a survivor.
    expect(out.stage.active).toBeNull()
    expect(out.stage.pinned).toEqual(['a'])
  })

  it('keeps the chrome settings even when the whole party is gone', () => {
    const layout = serializeLayout(input({ terminalFont: 'pixel', systemId: 'gb-01' }))
    const out = pruneLayout(layout, () => false)
    expect(out.panes).toEqual([])
    expect(out.terminalFont).toBe('pixel')
    expect(out.systemId).toBe('gb-01')
    expect(out.window).not.toBeNull()
  })
})

describe('settings persistence', () => {
  it('round-trips settings with the layout', () => {
    const out = parseLayout(JSON.stringify(serializeLayout(input({
      settings: { ...DEFAULT_SETTINGS, bandMode: 'none', mercBandCap: 8 },
    }))))
    expect(out?.settings.bandMode).toBe('none')
    expect(out?.settings.mercBandCap).toBe(8)
  })

  it('a new board lists the mercs of the pane you are on; a saved choice stays', () => {
    expect(parseLayout(JSON.stringify({ version: LAYOUT_VERSION }))?.settings.bandMode).toBe('active')
    for (const bandMode of ['none', 'active', 'all'] as const) {
      expect(parseLayout(JSON.stringify(serializeLayout(input({ settings: { ...DEFAULT_SETTINGS, bandMode } }))))?.settings.bandMode).toBe(bandMode)
    }
    // Written before the three choices existed: its "off" is COUNTS ONLY.
    expect(parseLayout(JSON.stringify({ version: LAYOUT_VERSION, settings: { showMercsInParty: false } }))?.settings.bandMode).toBe('none')
  })

  it('falls back to defaults when the file has no settings at all', () => {
    const out = parseLayout(JSON.stringify({ version: LAYOUT_VERSION }))
    expect(out?.settings).toEqual(DEFAULT_SETTINGS)
  })

  it('repairs a settings block that is the wrong shape', () => {
    // Hand-edited or written by an older build: a bad value must never be able
    // to blank the interface it controls.
    const out = parseLayout(JSON.stringify({
      version: LAYOUT_VERSION,
      settings: { bandMode: 'yes', mercBandCap: 999, animations: null },
    }))
    expect(out?.settings.bandMode).toBe(DEFAULT_SETTINGS.bandMode)
    expect(out?.settings.mercBandCap).toBe(MAX_BAND_CAP)
    expect(out?.settings.animations).toBe(DEFAULT_SETTINGS.animations)
  })
})

describe('a persisted pane carries the class it was summoned as', () => {
  it('round-trips a chosen class and defaults an old file to derived', () => {
    const layout = serializeLayout(input({ panes: [{ ...pane('a', 1), archetype: 'ninja' }] }))
    expect(layout.panes[0]!.archetype).toBe('ninja')
    expect(parseLayout(JSON.stringify(layout))?.panes[0]!.archetype).toBe('ninja')
    // A layout written before the setting existed has no class, which is not
    // the same as having chosen one - it means "derive it", as it always did.
    const legacy = { ...layout, panes: [{ id: 'b', cwd: '/work/b', account: null, slot: 1, railPinned: false }] }
    expect(parseLayout(JSON.stringify(legacy))?.panes[0]!.archetype).toBeNull()
  })
  it('round-trips the RANDOM pick, and an old file has none', () => {
    const layout = serializeLayout(input({ panes: [{ ...pane('a', 1), randomClass: 'monk' }] }))
    expect(parseLayout(JSON.stringify(layout))?.panes[0]!.randomClass).toBe('monk')
    const legacy = { ...layout, panes: [{ id: 'b', cwd: '/work/b', account: null, slot: 1, railPinned: false }] }
    expect(parseLayout(JSON.stringify(legacy))?.panes[0]!.randomClass).toBeNull()
  })
})

/**
 * THE CARTRIDGE REMEMBERS. One global default meant a repo only ever opened with
 * Claude came back as Codex the moment the setting changed - a fresh agent, no
 * history, and nothing on screen saying why.
 */
describe('per-project agent and model', () => {
  it('round-trips a project choice', () => {
    const saved = serializeLayout(
      input({ projects: { '/work/repo': { agentId: 'codex', model: 'auto', worktree: false } } }),
    )
    const back = parseLayout(JSON.stringify(saved))
    expect(back?.projects['/work/repo']).toEqual({ agentId: 'codex', model: 'auto', worktree: false })
  })

  it('records a choice and moves a re-opened project to the most recent end', () => {
    let map = rememberChoice({}, '/a', { agentId: 'claude', model: 'opus', worktree: false })
    map = rememberChoice(map, '/b', { agentId: 'codex', model: 'auto', worktree: false })
    map = rememberChoice(map, '/a', { agentId: 'claude', model: 'sonnet', worktree: true })
    expect(Object.keys(map)).toEqual(['/b', '/a'])
    expect(map['/a']).toEqual({ agentId: 'claude', model: 'sonnet', worktree: true })
  })

  it('drops the least recently opened project at the ceiling', () => {
    let map: Record<string, ProjectChoice> = {}
    for (let i = 0; i < MAX_PROJECT_CHOICES + 5; i++) {
      map = rememberChoice(map, `/p${i}`, { agentId: 'claude', model: 'auto', worktree: false })
    }
    expect(Object.keys(map).length).toBe(MAX_PROJECT_CHOICES)
    expect(map['/p0']).toBeUndefined()
    expect(map[`/p${MAX_PROJECT_CHOICES + 4}`]).toBeDefined()
  })

  it('refuses entries that are not absolute paths or not choices', () => {
    expect(rememberChoice({}, 'relative', { agentId: 'claude', model: 'auto', worktree: false })).toEqual({})
    const back = parseLayout(
      JSON.stringify({
        ...serializeLayout(input()),
        projects: { '/ok': { agentId: 'claude', model: 'opus' }, '/bad': { agentId: 42 }, rel: {} },
      }),
    )
    expect(Object.keys(back?.projects ?? {})).toEqual(['/ok'])
  })

  it('treats a layout with no project map as having none, not as broken', () => {
    const raw = JSON.parse(JSON.stringify(serializeLayout(input()))) as Record<string, unknown>
    delete raw['projects']
    expect(parseLayout(JSON.stringify(raw))?.projects).toEqual({})
  })
})

describe('a pane remembers its model', () => {
  it('round-trips the model a pane was launched with', () => {
    const saved = serializeLayout(input({ panes: [{ ...pane('a', 1), model: 'opus' }] }))
    expect(parseLayout(JSON.stringify(saved))?.panes[0]!.model).toBe('opus')
  })

  it('reads a pane written before models were carried as the agent default', () => {
    const raw = JSON.parse(JSON.stringify(serializeLayout(input()))) as Record<string, unknown>
    for (const p of raw['panes'] as Record<string, unknown>[]) delete p['model']
    expect(parseLayout(JSON.stringify(raw))?.panes[0]!.model).toBeNull()
  })
})

/**
 * The rule that stops a drag from flashing.
 *
 * Reported as the rail cycling between two arrangements several times a second
 * while a card was held: the preview put the dragged card under the pointer,
 * the pointer retargeted onto it, a card cannot displace itself, and the
 * preview reverted - which put the original card back under the pointer and
 * started again. Nothing in that loop needs the mouse to move.
 */
describe('hoverTarget', () => {
  it('takes the card the pointer is over', () => {
    expect(hoverTarget('a', 'b', null)).toBe('b')
    expect(hoverTarget('a', 'c', 'b')).toBe('c')
  })

  it('ignores the card being carried, which is what breaks the loop', () => {
    // The preview has just moved 'a' under the pointer; the target must stay.
    expect(hoverTarget('a', 'a', 'b')).toBe('b')
    // ...including before anything has been targeted at all.
    expect(hoverTarget('a', 'a', null)).toBeNull()
  })

  it('changes nothing when no drag is in progress', () => {
    expect(hoverTarget(null, 'b', 'c')).toBe('c')
    expect(hoverTarget(null, 'b', null)).toBeNull()
  })

  it('is stable: hovering the carried card repeatedly holds one answer', () => {
    // The loop was a sequence of alternating answers. This is the assertion
    // that it cannot alternate.
    let target: string | null = null
    for (const hovered of ['b', 'a', 'a', 'a', 'a']) {
      target = hoverTarget('a', hovered, target)
    }
    expect(target).toBe('b')
  })
})

/**
 * A MODEL BELONGS TO THE AGENT IT WAS CHOSEN FOR.
 *
 * Summoning a Codex reviewer onto a project remembered as Claude on opus used
 * to launch `codex -m opus`: the partner took the project's model because the
 * lookup never asked whose model it was. The same hole let DEFAULT MODEL leak
 * across a DEFAULT AGENT change.
 */
describe('launchModel', () => {
  const defaults = { agentId: 'claude', model: 'opus' }
  const claudeProject: ProjectChoice = { agentId: 'claude', model: 'sonnet', worktree: false }

  it('uses the project memory for the agent it remembers', () => {
    expect(launchModel('claude', undefined, claudeProject, defaults)).toBe('sonnet')
  })

  it('never hands one agent another agent\'s remembered model', () => {
    expect(launchModel('codex', undefined, claudeProject, defaults)).toBeNull()
  })

  it('never hands one agent the default model chosen for another', () => {
    expect(launchModel('codex', undefined, undefined, defaults)).toBeNull()
    expect(launchModel('claude', undefined, undefined, defaults)).toBe('opus')
  })

  it('takes an explicit model over everything, and AUTO means no flag', () => {
    expect(launchModel('codex', 'gpt-5', claudeProject, defaults)).toBe('gpt-5')
    expect(launchModel('claude', 'auto', claudeProject, defaults)).toBeNull()
    expect(launchModel('claude', undefined, { ...claudeProject, model: 'auto' }, defaults)).toBeNull()
  })
})

/**
 * A SUMMONED PARTNER IS NOT A LOAD. It must work in the summoner's folder -
 * never a fresh worktree copy of it - and it must not rewrite what the
 * project's cartridge remembers, or the next LOAD opens the partner's agent.
 */
describe('loadEffects', () => {
  const isolating: ProjectChoice = { agentId: 'claude', model: 'auto', worktree: true }

  it('a new load goes on the shelf and isolates when the cartridge says so', () => {
    expect(loadEffects({}, isolating)).toEqual({ recordShelf: true, worktree: true })
    expect(loadEffects({}, undefined)).toEqual({ recordShelf: true, worktree: false })
  })

  it('a restored pane stays off the shelf and uses its existing copy', () => {
    expect(loadEffects({ resumeId: 'r' }, isolating)).toEqual({ recordShelf: false, worktree: false })
  })

  it('a pane born into a summon does neither', () => {
    expect(loadEffects({ caps: { guest: true } }, isolating)).toEqual({ recordShelf: false, worktree: false })
    expect(loadEffects({ caps: { guest: true }, resumeId: 'r' }, isolating)).toEqual({ recordShelf: false, worktree: false })
  })
})

describe('the shelf record', () => {
  const choice: ProjectChoice = { agentId: 'claude', model: 'auto', worktree: false }

  it('round-trips, chosen flag and all', () => {
    const shelf = { '/a': { lastUsedMs: 5, loads: 2 }, '/b': { lastUsedMs: 9, loads: 1, chosen: true as const } }
    const back = parseLayout(JSON.stringify(serializeLayout(input({ shelf }))))!
    expect(back.shelf).toEqual(shelf)
  })

  it('an old layout gets the backfill from its launch choices, sorted to the end', () => {
    const old = { ...serializeLayout(input({ projects: { '/p/one': choice, '/p/two': choice } })) } as Record<string, unknown>
    delete old['shelf']
    const back = parseLayout(JSON.stringify(old))!
    expect(back.shelf).toEqual({ '/p/one': { lastUsedMs: 0, loads: 0 }, '/p/two': { lastUsedMs: 0, loads: 0 } })
  })

  it('running the backfill twice changes nothing', () => {
    const once = backfillShelf({ '/p/one': { lastUsedMs: 7, loads: 3 } }, ['/p/one', '/p/two'])
    expect(backfillShelf(once, ['/p/one', '/p/two'])).toEqual(once)
    expect(once['/p/one']).toEqual({ lastUsedMs: 7, loads: 3 })
    // And the saved-then-reloaded file does not backfill again.
    const saved = serializeLayout(input({ projects: { '/p/three': choice }, shelf: once }))
    expect(parseLayout(JSON.stringify(saved))!.shelf).toEqual(once)
  })

  it('the backfill skips worktree copies', () => {
    expect(backfillShelf({}, ['/p/app-wt1', '/p/app'])).toEqual({ '/p/app': { lastUsedMs: 0, loads: 0 } })
  })

  it('keeps more than 300 folders: no eviction at the launch-choice ceiling', () => {
    let shelf = {}
    for (let i = 0; i < MAX_PROJECT_CHOICES + 50; i++) shelf = recordShelf(shelf, `/p/${i}`, { now: i + 1, load: true })
    const back = parseLayout(JSON.stringify(serializeLayout(input({ shelf }))))!
    expect(Object.keys(back.shelf)).toHaveLength(MAX_PROJECT_CHOICES + 50)
  })

  it('at its own ceiling the least recently used goes, not the oldest inserted', () => {
    const full: Record<string, { lastUsedMs: number; loads: number }> = { '/first-but-fresh': { lastUsedMs: 1e12, loads: 1 } }
    for (let i = 0; i < MAX_SHELF - 1; i++) full[`/p/${i}`] = { lastUsedMs: i + 1, loads: 1 }
    const shelf = recordShelf(full, '/one-more', { now: 1e9 })
    expect(Object.keys(shelf)).toHaveLength(MAX_SHELF)
    expect(shelf['/one-more']).toBeDefined()
    expect(shelf['/first-but-fresh']).toBeDefined()
    expect(shelf['/p/0']).toBeUndefined()
  })

  it('recording counts a load, moves last-used forward only, and keeps chosen', () => {
    let s = recordShelf({}, '/a', { now: 10, load: true, chosen: true })
    s = recordShelf(s, '/a', { now: 5, load: true })
    expect(s['/a']).toEqual({ lastUsedMs: 10, loads: 2, chosen: true })
    expect(recordShelf(s, 'relative', { now: 1 })).toBe(s)
  })

  it('a hostile file cannot put junk on the shelf', () => {
    expect(cleanShelf({ rel: { lastUsedMs: 1, loads: 1 }, '/a': 'x', '/b': { lastUsedMs: -3, loads: 'many', chosen: 'yes' } }))
      .toEqual({ '/b': { lastUsedMs: 0, loads: 0 } })
    expect(cleanShelf([])).toEqual({})
  })
})

describe('two defaults that went OFF in 1.0 (KEEP CACHE WARM, AI PANE LABELS)', () => {
  /** What a board saved before 1.0 holds: these keys are in it only if their owner ever changed them. */
  const oldFile = (features: Record<string, unknown>, over: Record<string, unknown> = {}) => {
    const { defaults: _new, ...d } = JSON.parse(JSON.stringify(serializeLayout(input()))) as Record<string, unknown>
    return JSON.stringify({ ...d, settings: { ...(d['settings'] as object), features }, ...over })
  }
  /** What is said of each, KEEP CACHE WARM's first; of a feature that was deleted, nothing. */
  const of = <T,>(warm: T, topic: T): T[] => ofFeatures(['warm', warm], ['topic', topic])
  const parse = (text: string) => parseLayout(text, [], FEATURE_SETTINGS)!
  const both = (l: { settings: Settings }) => of('warmCache', 'topicLine').map((k) => settingValue(l.settings, k, FEATURE_SETTINGS))
  const again = (l: ReturnType<typeof parse>, settings = l.settings) => parse(JSON.stringify(serializeLayout({ ...l, settings })))

  it('a new board starts with both OFF, and still has them OFF after a restart', () => {
    expect(both({ settings: DEFAULT_SETTINGS })).toEqual(of('off', 'off'))
    const saved = parse(JSON.stringify(serializeLayout(input({ settings: DEFAULT_SETTINGS }))))
    expect(both(saved)).toEqual(of('off', 'off'))
    expect(both(again(saved))).toEqual(of('off', 'off'))
  })
  it('an old board without the keys keeps both ON, written in, and through every later save', () => {
    // The key names of a real board from December 2026: neither key is there.
    const l = parse(oldFile({ partnerChoice: {}, soundAsked: true, soundDone: false, soundLowhp: true, soundMerc: true, soundSpell: true, soundVerdict: true, soundVolume: 40, summons: true }))
    expect(both(l)).toEqual(of('jobs', 'shared'))
    expect(l.settings.features).toMatchObject({ ...Object.fromEntries(of(['warmCache', 'jobs'], ['topicLine', 'shared'])), soundVolume: 40 })
    expect(both(again(l))).toEqual(of('jobs', 'shared'))
  })
  it('what its owner had chosen is never touched, wherever that version kept it', () => {
    expect(both(parse(oldFile({ warmCache: 'off', topicLine: 'all' })))).toEqual(of('off', 'all'))
    // An early file kept a feature's key beside the host's own.
    const { settings, ...rest } = JSON.parse(oldFile({})) as { settings: Record<string, unknown> }
    expect(both(parse(JSON.stringify({ ...rest, settings: { ...settings, topicLine: 'off' } })))).toEqual(of('jobs', 'off'))
  })
  it('an old board with no settings at all was on the old defaults too', () => {
    expect(both(parse(oldFile({}, { settings: undefined })))).toEqual(of('jobs', 'shared'))
  })
  it('turned OFF, or put back by RESET CONFIG, they stay OFF', () => {
    const l = parse(oldFile({}))
    expect(both(again(l, applySetting(l.settings, 'warmCache', 'off', FEATURE_SETTINGS)))).toEqual(of('off', 'shared'))
    // RESET CONFIG means what a new user gets, on an old board too, and its summary names both.
    const named = settingSpecs(FEATURE_SETTINGS).filter((s) => changedSettings(l.settings, FEATURE_SETTINGS).includes(s.key)).map((s) => s.label)
    expect(named).toEqual(of('KEEP CACHE WARM', 'AI PANE LABELS'))
    expect(resetSummary(named).detail).toBe(`Puts back to default: ${of('KEEP CACHE WARM', 'AI PANE LABELS').join(', ')}.`)
    expect(both(again(l, restoreDefaults(l.settings, FEATURE_SETTINGS)))).toEqual(of('off', 'off'))
  })
})
