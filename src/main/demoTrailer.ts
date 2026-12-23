/**
 * The trailer scene. HARNES_DEMO=1 with HARNES_DEMO_SCENE=trailer.
 *
 * The default demo board is the booklet's: eleven panes, one per archetype,
 * three summons and a split stage, because the booklet documents every
 * feature. A trailer needs the opposite - one ordinary afternoon with the app,
 * readable as a whole screen at a glance: a handful of sessions on different
 * kinds of project, one on stage doing ordinary work, a couple of mercenaries
 * in the quest log, one card asking. No summons, no split.
 *
 * The project names are the promo's own invented shelf (cavernrun, folio-web,
 * meals-ios) plus three more, invented for the same reason as main/demo's:
 * this board is pointed at a camera.
 *
 * Opt-in only. Without the variable the demo board is byte-for-byte the
 * booklet's, and nothing here is reachable.
 */

import type { DemoPane } from './demo'
import type { Mercenary } from '@shared/types'

/** The scene's name in HARNES_DEMO_SCENE. */
export const TRAILER_SCENE = 'trailer'

const merc = (agentId: string, label: string, state: Mercenary['state'], over: Partial<Mercenary> = {}): Mercenary => ({
  agentId, label, agentType: 'general-purpose', model: 'claude-sonnet-5', state, currentTool: null, tokens: 0, hasReport: false, ...over,
})

export const TRAILER_PANES: DemoPane[] = [
  {
    // On stage: a game, ordinary work, two mercenaries out.
    title: 'cavernrun',
    aiTitle: 'Add a double jump to the cave levels',
    cwd: '/Users/you/projects/cavernrun',
    model: 'claude-opus-5',
    effort: 'high',
    status: 'working',
    needsReason: null,
    ctxPct: 64,
    mercs: [
      merc('7c1d2e3f4a7c1d2e', 'find every jump input', 'working', { currentTool: 'Grep(src/input)', tokens: 11_200 }),
      merc('8d2e3f4a5b8d2e3f', 'check the ledge collisions', 'working', { currentTool: 'Read(src/physics/ledge.ts)', tokens: 7_900 }),
      merc('9e3f4a5b6c9e3f4a', 'list the levels with pits', 'paid', { tokens: 4_300, hasReport: true }),
    ],
    reports: {
      '9e3f4a5b6c9e3f4a': {
        asked: 'List every level that has a pit wider than one jump.',
        text: 'Four levels: cave-2, cave-5, cave-7 and the boss room. All four need the double jump to clear.',
      },
    },
    screen: [
      '● Read src/player/movement.ts (214 lines)',
      '',
      '● The jump is one impulse on keydown. A double jump needs a counter that resets when the player lands, and a smaller second impulse.',
      '',
      '● Update(src/player/movement.ts)',
      '  ⎿ Added 18 lines, removed 4 lines',
      '',
      '● Running the player tests…',
      '  ⎿ npm test -- player',
      '',
      '  Tinkering… (1m 52s · ↓ 6.4k tokens)',
    ],
  },
  {
    // A website, on Codex.
    title: 'folio-web',
    agentId: 'codex',
    aiTitle: 'Rebuild the project grid with subgrid',
    cwd: '/Users/you/projects/folio-web',
    model: 'claude-sonnet-5',
    status: 'working',
    needsReason: null,
    ctxPct: 47,
    mercs: [],
    screen: [
      '• Edited src/styles/grid.css (+22 -9)',
      '',
      '• Ran npm run build',
      '  └ built in 1.9s',
      '',
      '• The cards now line up across rows; checking the mobile breakpoint next.',
    ],
  },
  {
    // An iOS app, asking.
    title: 'meals-ios',
    aiTitle: 'Sync saved recipes with iCloud',
    cwd: '/Users/you/projects/meals-ios',
    model: 'claude-sonnet-5',
    status: 'needs-you',
    needsReason: 'asked',
    ctxPct: 31,
    mercs: [],
    screen: [
      '● The local store and CloudKit disagree on 12 recipes.',
      '',
      'Keep the newer copy of each, or ask for every conflict?',
      '',
      ' ❯ Keep the newer copy',
      '   Ask for each one',
      '',
      ' Enter to confirm · Esc to cancel',
    ],
  },
  {
    // A command-line tool, on Codex, finished.
    title: 'weatherctl',
    agentId: 'codex',
    aiTitle: 'Cache forecasts for ten minutes',
    cwd: '/Users/you/tools/weatherctl',
    model: 'claude-haiku-4-5',
    status: 'needs-you',
    needsReason: 'done',
    ctxPct: 82,
    mercs: [],
    screen: [
      '• Added a ten-minute cache in src/cache.rs; repeat calls skip the network.',
      '',
      '• All 31 tests pass.',
    ],
  },
  {
    // A blog, low on context.
    title: 'inkwell',
    aiTitle: 'Move the posts to MDX',
    cwd: '/Users/you/projects/inkwell',
    model: 'claude-haiku-4-5',
    status: 'working',
    needsReason: null,
    ctxPct: 12,
    mercs: [],
    screen: [
      '● Converted 38 of 52 posts. Two use a shortcode MDX does not know yet.',
      '',
      '  Converting… (6m 10s · ↓ 31.2k tokens)',
    ],
  },
  {
    // Resting.
    title: 'dotfiles',
    aiTitle: 'Speed up shell start',
    typedHoursAgo: 5,
    cwd: '/Users/you/dotfiles',
    model: 'claude-fable-5',
    status: 'idle',
    needsReason: null,
    ctxPct: 93,
    mercs: [],
    screen: ['● zsh starts in 41ms now.'],
  },
]
