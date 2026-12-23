/**
 * Demo party. `npm run demo`, or HARNES_DEMO=1.
 *
 * THE PROJECT NAMES ARE INVENTED, and they have to stay that way. This board is
 * what every screenshot and every frame of promo footage is shot from, so real
 * directory names here become a published list of what their author was working
 * on that month. Invented names cost the demo nothing and they are the only
 * version of this file that is safe to point a camera at.
 *
 * Real panes cost a Claude session each to look at, which makes "what does a
 * full rail actually feel like" an expensive question - and the states worth
 * examining (a blocked pane, a pane at 8% context, a session with six
 * mercenaries) are exactly the ones you cannot load on demand.
 *
 * These are REAL panes in every way the interface cares about: they live in the
 * same map, so selecting, splitting, pinning, reordering and the keyboard all
 * work on them unmodified. What they lack is a PTY and a watcher - their status,
 * context and mercenaries are stated rather than observed.
 *
 * ELEVEN PANES, ONE PER ARCHETYPE. The party is the cast: every body in the pack
 * is on screen at once, which is the only way to judge whether eleven silhouettes
 * actually read apart in a column at rail size - the question a contact sheet
 * cannot answer, because a contact sheet gives each body its own row and the rail
 * does not.
 *
 * The bodies are not assigned; they are DERIVED, the same way a real session's
 * is - family from the model, variant from the pane id. `demo-1` through
 * `demo-11` land on all eleven with no collision, so the demo proves the real
 * derivation rather than bypassing it. Reorder this array and the cast changes,
 * which is why the test pins the coverage instead of the order.
 *
 * Nothing here is reachable without the flag, and no demo pane is ever written
 * to the saved layout: a fake session restored into a real board would be a lie
 * that outlived its session.
 */

import type { QuestAsks } from '@core/questView'
import { AskBook, askPlace } from './askBook'
import { DEFAULT_AGENT_ID } from '../agents'
import { pin as stagePin, setActive as stageSetActive } from '@core/stage'
import { agentKey } from '@core/subagents'
import type { PortInfo } from '@core/ports'
import type { ModelCatalog } from '@core/models'
import type { MercReport } from '@shared/ipc'
import type { Board } from './board'
import { log } from './log'
import { newPane, type Pane } from './panes'
import { noteExit } from './startReport'
import { TRAILER_PANES, TRAILER_SCENE } from './demoTrailer'
import type { Mercenary, NeedsReason, SessionStatus } from '@shared/types'
import { QUESTS_SCENE, questStatePanes } from './demoQuests'

export interface DemoPane {
  title: string
  /** Its helpers that were still at work at a /clear, by id: their results had nobody left to go to. See demoAsks. */
  cleared?: string[]
  /**
   * The agent's own name for the conversation, as a real board has.
   *
   * Stated, like everything else here - and stated because a demo whose cards
   * all lack one would not show the row that carries it, so the fixture would
   * be quietly demonstrating a version of the app nobody runs.
   */
  aiTitle?: string
  cwd: string
  model: string
  /**
   * The model it STARTED on, when that is not `model`: a pane switched
   * mid-session. Its class follows this one and its model chip is outlined.
   */
  startModel?: string
  /**
   * The effort its newest turn ran at, as a real record states it. Shown
   * beside the model on the stage's ledger. Absent means not recorded.
   */
  effort?: string
  /** Which harness this pane runs. Absent means the flagship. */
  agentId?: string
  /**
   * Its git branch and login profile, as a real board shows them on the card's
   * quiet line. Stated, so the demo has one card carrying every part a card can.
   */
  branch?: string
  account?: string
  status: SessionStatus
  needsReason: NeedsReason | null
  /** Percent of the context window still free. */
  ctxPct: number
  mercs: Mercenary[]
  /**
   * What REPORT reads for a finished merc, by its agentId: what it was asked
   * and its final message. Stated, because a demo merc has no record - and a
   * report reading "No final message in this record" on every row would show
   * the empty case as if it were the normal one.
   */
  reports?: Record<string, { asked: string; text: string; status?: 'pending' | 'not-found' }>
  /**
   * The local servers its process tree is said to hold: the stage's PORTS
   * strip. No process is behind them, so ✕ finds nothing to stop.
   */
  ports?: PortInfo[]
  /** Its first full read of quest history still going: READING HISTORY (main/demoQuests). */
  readingHistory?: boolean
  /** Past the default window with nothing measuring its own: WINDOW UNKNOWN (main/demoQuests). */
  contextUnknown?: boolean
  /** Restored but not started yet: the card reads STANDBY. See core/standby. */
  standby?: boolean
  /**
   * Restored, and its launch quit as it started: kept, parked in STANDBY, its
   * rows held as saved, and the party's notice saying why (main/startReport).
   */
  startFailed?: { line: string; code: number; text: string }
  /**
   * Hours since you last typed here: what VIEW's NOT USED IN N DAYS and FIND's
   * >7d read. Absent means just now.
   */
  typedHoursAgo?: number
  /**
   * Hours it has needed you: the order of NEEDS YOU, longest first, and so the
   * pane YOUR TURN names. Absent means since the app started.
   */
  needsHoursAgo?: number
  /** What the stage shows when this pane is selected. */
  screen: string[]
}

const merc = (
  agentId: string,
  label: string,
  state: Mercenary['state'],
  over: Partial<Mercenary> = {},
): Mercenary => ({
  agentId,
  label,
  agentType: 'general-purpose',
  model: 'claude-sonnet-5',
  state,
  currentTool: null,
  tokens: 0,
  hasReport: false,
  // Every quest at work has a start for its clock; every finished one reached the agent that sent it
  // (core/questView files it), as nearly all real ones do. A row may state otherwise.
  ...(state === 'working' || state === 'joined' ? { startedAt: Date.now() - (2 + (label.length % 11)) * 60_000 - label.length * 1_000 } : {}),
  ...(state === 'paid' && over.finishedAt != null ? { receipt: { state: 'delivered' as const, at: over.finishedAt } } : {}),
  ...over,
})

/**
 * WHEN A FINISHED MERC CAME HOME: hours before the app started. Stated, like
 * every other demo value, so the booklet's finished rows read 7H AGO and not a
 * few seconds' worth of nothing.
 */
const DEMO_START = Date.now()
const hoursAgo = (h: number): number => DEMO_START - h * 3_600_000

export const DEMO_PANES: DemoPane[] = [
  {
    // demo-1 · fable -> BARD
    title: 'emberly',
    cwd: '/Users/you/projects/emberly',
    model: 'claude-fable-5',
    status: 'working',
    needsReason: null,
    ctxPct: 62,
    // A session mid-fan-out: the case the quest rail exists for.
    mercs: [
      merc('a1f2c3d4e5a1f2c3', 'audit the status pipeline', 'working', {
        currentTool: 'Grep(core/status.ts)',
        tokens: 18_400,
      }),
      merc('b2e3d4c5f6b2e3d4', 'check every catch block', 'working', {
        currentTool: 'Read(src/main/watcher.ts)',
        tokens: 9_120,
      }),
      merc('c3d4e5f6a7c3d4e5', 'rewrite the layout tests', 'paid', {
        attempt: 'demo:layout-tests',
        finishedAt: hoursAgo(2),
        tokens: 41_800,
        hasReport: true,
      }),
      merc('d4e5f6a7b8d4e5f6', 'measure the tile grid', 'paid', { attempt: 'demo:tile-grid', finishedAt: hoursAgo(5), tokens: 12_060, hasReport: true }),
      merc('e5f6a7b8c9e5f6a7', 'trace the restore path', 'joined'),
      merc('f6a7b8c9d0f6a7b8', 'find the dead CSS', 'left', { attempt: 'demo:dead-css', finishedAt: hoursAgo(9), tokens: 3_300 }),
    ],
    reports: {
      c3d4e5f6a7c3d4e5: {
        asked: 'Rewrite the layout tests so they assert on the grid the user sees, not on internal state.',
        text: 'Rewrote 14 tests in test/layout. They now render the board and check each tile\'s row and column. All pass.',
      },
      d4e5f6a7b8d4e5f6: {
        asked: 'Measure how long the tile grid takes to lay out with 4, 8 and 12 panes.',
        text: '4 panes: 3ms. 8 panes: 5ms. 12 panes: 9ms. The time grows with the pane count; nothing to fix.',
      },
    },
    screen: [
      '● Running 2 shell commands…',
      '  ⎿ npm run verify',
      '',
      '● Fixed the flicker. The list was drawn again on every keystroke; now it waits until you stop typing.',
      '',
      '● Next: the same search with ten thousand rows.',
      '',
      '  Hyperspacing… (2m 14s · ↓ 8.1k tokens)',
    ],
  },
  {
    // demo-2 · fable -> MAGE. Runs Codex, so the board shows both harnesses.
    title: 'tidepool',
    agentId: 'codex',
    aiTitle: 'Migrate the pricing page off the old grid',
    cwd: '/Users/you/projects/tidepool',
    model: 'gpt-6.2-astra',
    // A branch, so the card the booklet labels has its details row.
    branch: 'feat/pricing',
    // The state the jump exists for: genuinely blocked on a person.
    status: 'needs-you',
    needsReason: 'asked',
    // First in NEEDS YOU, a plain HELP: CINDER, WORKING with a result nobody collected, is the rarest case and comes last.
    needsHoursAgo: 12,
    ctxPct: 38,
    mercs: [
      merc('11a22b33c411a22b', 'inventory the routes', 'paid', { model: 'gpt-6.2-sol', attempt: 'demo:routes', finishedAt: hoursAgo(2 * 24), tokens: 7_400, hasReport: true }),
    ],
    reports: {
      '11a22b33c411a22b': {
        asked: 'List every route that renders the pricing page or links to it.',
        text: 'Three routes: /pricing, /plans (a redirect) and /checkout/compare. Only /pricing uses the old grid.',
      },
    },
    screen: [
      '• The search finds the right plans now. One check is left: the page in a real browser.',
      '',
      // Codex's own question, in its words and layout (test/fixtures/questions.json, 0.179.0).
      '  Would you like to run the following command?',
      '',
      '  Environment: local',
      '',
      '  Reason: May I try the search on the pricing page in a browser?',
      '',
      '  $ npx playwright test tests/pricing.spec.ts',
      '',
      '› 1. Yes, proceed (y)',
      "  2. Yes, and don't ask again for commands that start with `npx playwright test` (p)",
      '  3. No, and tell Codex what to do differently (esc)',
      '',
      '  Press enter to confirm or esc to cancel',
    ],
  },
  {
    // demo-3 · fable -> SUMMONER
    title: 'saltmarsh',
    cwd: '/Users/you/work/saltmarsh',
    model: 'claude-fable-5',
    status: 'working',
    needsReason: null,
    ctxPct: 71,
    mercs: [
      merc('9a8b7c6d5e9a8b7c', 'map the parquet schema', 'working', {
        currentTool: 'Read(schema/events.py)',
        tokens: 31_200,
      }),
      merc('8b7c6d5e4f8b7c6d', 'sample ten bad rows', 'paid', { attempt: 'demo:bad-rows', finishedAt: hoursAgo(3), tokens: 6_800, hasReport: true }),
    ],
    reports: {
      '8b7c6d5e4f8b7c6d': {
        asked: 'Pull ten rows from the 2024 shard that fail the int64 cast and show what column 7 holds.',
        text: 'All ten hold the literal string "NULL" in column 7. No other column is affected.',
      },
    },
    screen: [
      '● The nulls are not nulls. Column 7 carries the literal string "NULL" for 1.2M rows, which is why the cast to int64 fails only on the 2024 shard.',
      '',
      '● Writing the coercion and a test that pins the literal.',
      '',
      '  Divining… (4m 02s · ↓ 22.4k tokens)',
    ],
  },
  {
    // demo-4 · sonnet -> FIGHTER. Codex too: Link B runs the roles the other way round.
    title: 'kestrel',
    agentId: 'codex',
    aiTitle: 'Why does the restore path drop the last frame?',
    cwd: '/Users/you/projects/kestrel',
    model: 'gpt-6.2-sol',
    // Finished while you looked elsewhere. Worth a colour, NOT worth a jump.
    status: 'needs-you',
    needsReason: 'done',
    needsHoursAgo: 9,
    ctxPct: 84,
    mercs: [
      // Both are back: a pane with a helper at work reads WORKING, never DONE (core/cardStatus).
      merc('22b33c44d522b33c', 'replay the recorder steps', 'paid', { model: 'gpt-6.2-sol', attempt: 'demo:recorder-steps', finishedAt: hoursAgo(9), tokens: 22_900 }),
      merc('33c44d55e633c44d', 'diff the panel HTML', 'paid', { model: 'gpt-6.2-sol', attempt: 'demo:panel-html', finishedAt: hoursAgo(9), tokens: 5_600, hasReport: true }),
    ],
    reports: {
      '33c44d55e633c44d': {
        asked: 'Diff the panel HTML before and after the restore and list what changed.',
        text: 'One change: the last frame\'s <canvas> is missing after restore. Everything else matches.',
      },
    },
    screen: [
      '• Eight of the nine assertions were stale; one was a real color-rule break.',
      '',
      '• Fixed that one and added requirements for the new feature.',
    ],
  },
  {
    // demo-5 · sonnet -> MONK
    title: 'dotfiles',
    aiTitle: 'Split the shell config into per-machine files',
    typedHoursAgo: 5,
    cwd: '/Users/you/dotfiles',
    // Switched to Fable mid-session: still the class Opus drew, chip outlined.
    startModel: 'claude-opus-5',
    model: 'claude-fable-5',
    status: 'idle',
    needsReason: null,
    ctxPct: 94,
    mercs: [],
    screen: [
      '● zsh starts in 41ms now. The compinit rebuild was running on every shell because the dump file lived in a directory the cache check never saw.',
      '',
      '  ⎿ 2 files changed, 18 insertions(+), 31 deletions(-)',
      '',
      // Claude's timer line, newest on screen: the card skips it for the
      // line above and carries the timing in its tooltip (core/status peekTimer).
      '✻ Cooked for 1m 3s · done 9:41 AM',
      '',
      '> ',
    ],
  },
  {
    // demo-6 · haiku -> NINJA
    title: 'scratch',
    cwd: '/Users/you/scratch',
    // Switched to Sonnet mid-session, the same way.
    startModel: 'claude-opus-5',
    model: 'claude-sonnet-5',
    // The other true intervention: it stopped because it could not continue.
    status: 'needs-you',
    needsReason: 'failed',
    needsHoursAgo: 10,
    ctxPct: 46,
    mercs: [],
    screen: [
      '● Bash(pnpm install)',
      '  ⎿ Error: ERR_PNPM_NO_MATCHING_VERSION',
      '     No matching version found for @internal/ui@^4.2.0',
      '',
      '● That package is on your private registry and this shell has no token for it. I can switch the range to 4.1.x, or you can export NPM_TOKEN.',
      '',
      '> ',
    ],
  },
  {
    // demo-7 · haiku -> RANGER
    title: 'nightjar',
    typedHoursAgo: 2 * 24,
    cwd: '/Users/you/projects/nightjar',
    model: 'claude-sonnet-5',
    status: 'idle',
    needsReason: null,
    // Nearly full: the tier the gauge turns red for.
    ctxPct: 11,
    mercs: [],
    screen: [
      '● Done. The adoption filters ship behind the flag.',
      '',
      '  ⎿ 14 files changed, 402 insertions(+), 96 deletions(-)',
      '',
      '> ',
    ],
  },
  {
    // demo-8 · haiku -> DANCER
    title: 'cinder',
    cleared: ['45e56f67a845e56f'],
    // Short, so the ledger can show the project, the topic and the model with
    // its effort on one line: the booklet's page on the stage reads all three.
    aiTitle: 'Render the spot reel',
    cwd: '/Users/you/projects/cinder',
    model: 'claude-sonnet-5',
    effort: 'high',
    status: 'working',
    needsReason: null,
    ctxPct: 55,
    mercs: [
      merc('44d55e66f744d55e', 'time the bar wipes to the beat', 'working', {
        currentTool: 'Read(src/lib/nes.tsx)',
        tokens: 14_600,
      }),
      // Its result came after a /clear (`cleared`), so nobody collected it: DONE under NEEDS YOU, with RESULT.
      merc('45e56f67a845e56f', 'find the swallowed errors', 'paid', { attempt: 'demo:swallowed-errors', receipt: { state: 'unconfirmed', at: null }, finishedAt: hoursAgo(7), tokens: 11_300, hasReport: true }),
    ],
    reports: {
      // Its TASK ▾ while it works: what it was asked, and the latest thing it wrote.
      '44d55e66f744d55e': {
        asked: 'Time each bar wipe in the spot reel to the beat grid in src/lib/nes.tsx, and report any wipe off by more than a frame.',
        text: 'Wipes 1 to 4 land on the beat. Wipe 5 is two frames late at 30fps; checking whether the grid or the wipe is off.',
      },
      '45e56f67a845e56f': {
        asked: 'Check every catch block in src/render and say which ones swallow errors.',
        text: 'Two swallow errors: encoder.ts drops a failed frame write, and queue.ts ignores a rejected job. Both now log the error and rethrow.',
      },
    },
    // Its dev server, so the stage has a PORTS strip to show.
    ports: [{ port: 5173, pids: [], label: 'vite', role: 'front' }],
    screen: [
      '● The fit is coverage-based now, so no shot needs a hand-picked scale.',
      '',
      '● Rendering spot 3 at 30fps…',
      '  ⎿ 412/900 frames',
      '',
      '  Choreographing… (1m 47s · ↓ 11.2k tokens)',
    ],
  },
  {
    // demo-9 · opus -> MARTIAL ARTIST
    title: 'lanternfish',
    cwd: '/Users/you/projects/lanternfish',
    model: 'claude-sonnet-5',
    status: 'working',
    needsReason: null,
    ctxPct: 29,
    mercs: [
      merc('55e66f77a855e66f', 'read every events.jsonl writer', 'working', {
        currentTool: 'Grep(qcdecide)',
        tokens: 8_900,
      }),
      merc('66f77a88b966f77a', 'find the rubric reader', 'paid', { attempt: 'demo:rubric-reader', finishedAt: hoursAgo(7), tokens: 19_400, hasReport: true }),
    ],
    reports: {
      '66f77a88b966f77a': {
        asked: 'Find what reads the rubric file.',
        text: 'score/rubric.py. It skips any entry it does not know, without a warning.',
      },
    },
    screen: [
      '● qclearn reads exactly one entry shape, and two of the three loggers write into a file nothing reads. Dropping those is free.',
      '',
      '● Confirming the third is load-bearing before I touch anything.',
      '',
      '  Auditing… (3m 18s · ↓ 15.8k tokens)',
    ],
  },
  {
    // demo-10 · opus -> WIZARD
    title: 'glasshouse',
    cwd: '/Users/you/projects/glasshouse',
    model: 'claude-haiku-4-5',
    status: 'idle',
    needsReason: null,
    ctxPct: 88,
    // Brought back by RESTORE but not opened yet, and untouched for over a week.
    standby: true,
    typedHoursAgo: 9 * 24,
    mercs: [],
    screen: [
      '● The license section now says plainly what is and isn\'t covered, which is the honest version of the same paragraph.',
      '',
      '> ',
    ],
  },
  {
    // demo-11 · opus -> CLERIC
    title: 'quarry',
    cwd: '/Users/you/work/quarry',
    // Moved up a version mid-session, inside one tier: the chip still reads
    // HAIKU, outlined, beside its group's filled HAIKU chips (booklet page 11).
    startModel: 'claude-haiku-4',
    model: 'claude-haiku-4-5',
    status: 'working',
    needsReason: null,
    ctxPct: 7,
    mercs: [
      merc('77a88b99c077a88b', 'summarize before the compact', 'working', {
        currentTool: 'Read(NOTES.md)',
        tokens: 44_100,
      }),
    ],
    screen: [
      '● Context is nearly out. Writing the handoff before it compacts, so the next window starts from a summary rather than a cliff.',
      '',
      '  Preserving… (0m 51s · ↓ 6.4k tokens)',
    ],
  },
  {
    // demo-12 · haiku -> DANCER. The twelfth pane exists for the twelfth body:
    // the demo's job is to show the whole cast, and a class nobody can see in
    // the demo is a class nobody reviews.
    title: 'reel-cutter',
    // THE SAME FOLDER AS EMBERLY, on purpose. Two consoles editing one tree is
    // the first failure of running several at once, and it is a state you
    // cannot load on demand to look at - which is what this board is for.
    // Two sessions in one directory carry different AI titles, exactly as
    // these two do.
    cwd: '/Users/you/projects/emberly',
    // On its own branch and login, so the board has a card with a full quiet line.
    branch: 'attract-reel',
    account: 'studio',
    model: 'claude-haiku-4-5',
    status: 'idle',
    needsReason: null,
    ctxPct: 63,
    mercs: [],
    screen: [
      '● Re-rendered the attract reel at thirteen seconds. The band shot holds longest because it is the only claim that needs the time.',
      '',
      '> ',
    ],
  },
]

/**
 * THE DEMO BOARD'S MODEL CATALOGUE, fixed and checked in.
 *
 * A real board asks the installed agents what they can run (main/models), and
 * the answer is that machine's own: its Codex catalogue, and the model and
 * effort its config files pick for AUTO. A screenshot would publish all of
 * that. So the demo never asks: the pickers read this instead, the same on
 * every machine, and nothing is spawned or read from the user's config.
 */
export const DEMO_CATALOG: ModelCatalog = {
  codex: {
    models: [
      { id: 'gpt-6.2-astra', label: 'GPT-6.2 Astra', efforts: ['low', 'medium', 'high', 'xhigh'], defaultEffort: 'medium' },
      { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', efforts: ['low', 'medium', 'high', 'xhigh'], defaultEffort: 'medium' },
      { id: 'gpt-6.1-terra', label: 'GPT-6.1 Terra', efforts: ['low', 'medium', 'high'], defaultEffort: 'medium' },
      { id: 'gpt-6-luna', label: 'GPT-6 Luna', efforts: ['low', 'medium', 'high'], defaultEffort: 'medium' },
    ],
    efforts: [],
    auto: { model: 'gpt-6.2-sol', effort: 'medium' },
    live: true,
  },
  claude: {
    models: [],
    efforts: ['low', 'medium', 'high', 'max'],
    auto: { model: null, effort: null },
    live: true,
  },
}

/** A terminal's width until its pane has been measured. */
const DEMO_COLS = 80
/** What a line's later rows stand under: its text, past the indent and the agent's mark. */
const HANG = /^\s*(?:[●•⎿└✻❯›>]\s+)?(?:\d+\. )?/
/** The agent's timer: "Hyperspacing… (2m 14s · ↓ 8.1k tokens)". */
const TIMER = /^(\s*(?:✻ )?\S+…) \((.+)\)$/

/**
 * ONE LINE OF A DEMO SCREEN AS AN AGENT DRAWS IT AT THIS WIDTH: between words,
 * the later rows under the text and not under the mark. The agents do this for
 * themselves; a demo pane has none, and its lines were cut wherever the pane
 * ended. A word longer than the pane is left to the terminal. The timer never
 * breaks: what does not fit is left out from its end.
 */
export function demoWrap(line: string, cols: number): string[] {
  const long = (s: string): number => [...s].length
  if (long(line) <= cols) return [line]
  const timer = TIMER.exec(line)
  if (timer) {
    const parts = timer[2]!.split(' · ')
    for (let n = parts.length - 1; n > 0; n--) {
      const shorter = `${timer[1]} (${parts.slice(0, n).join(' · ')})`
      if (long(shorter) <= cols) return [shorter]
    }
    return [timer[1]!]
  }
  const lead = HANG.exec(line)![0]
  const hang = ' '.repeat(long(lead))
  const rows: string[] = []
  let row = lead
  for (const word of line.slice(lead.length).split(' ')) {
    const bare = row === lead || row === hang
    if (!bare && long(row) + 1 + long(word) > cols) {
      rows.push(row)
      row = hang + word
    } else row += bare ? word : ` ${word}`
  }
  return [...rows, row]
}

/** Terminal bytes for a demo pane. CRLF because a PTY would send CRLF. */
export function demoScreen(pane: DemoPane, cols = DEMO_COLS): string {
  return `${pane.screen.flatMap((l) => demoWrap(l, cols)).join('\r\n')}\r\n`
}

/** The screen from a clear terminal: what is there, and what a narrower size pushed above it. */
export function demoPaint(pane: DemoPane, cols?: number): string {
  return `\u001b[2J\u001b[3J\u001b[H${demoScreen(pane, cols)}`
}

/**
 * WHICH DEMO QUESTS ASK FOR THE OWNER: the real book (main/askBook), told the
 * real order of events for each `cleared` helper: at work in one conversation,
 * a /clear, then its end. Nothing here says where a row is drawn.
 */
export function demoAsks(panes: Iterable<{ id: string; demo?: DemoPane | null | undefined }>): QuestAsks {
  const book = new AskBook()
  for (const { id, demo } of panes) {
    for (const m of demo?.mercs ?? []) {
      if (!demo?.cleared?.includes(m.agentId) || !m.finishedAt) continue
      const [before, after] = [askPlace(id, 'before'), askPlace(id, 'after')]
      book.note(before, [{ kind: 'own', mercs: [{ ...m, state: 'working', finishedAt: null }] }], true, m.finishedAt - 60_000)
      book.note(after, [{ kind: 'own', mercs: [m] }], true, m.finishedAt)
      book.settle(new Set([after]), m.finishedAt)
    }
  }
  return book.view()
}

/** What REPORT shows for a demo merc: its stated report, or null when none is stated. */
export function demoReport(pane: DemoPane, key: string): MercReport | null {
  const m = pane.mercs.find((x) => agentKey(x.agentId) === key)
  const r = m ? pane.reports?.[m.agentId] : undefined
  // A stated status shows the panel's words for a read that found no answer.
  return r ? { text: r.status ? null : r.text, file: null, asked: r.asked, ...(r.status ? { status: r.status } : {}) } : null
}

export interface DemoDeps {
  panes: Map<string, Pane>
  board: Board
  paint(pane: Pane): void
  /** Let the features state what they show on this board. */
  features(now: number): void
  push(): void
}

/**
 * Build the demo party. No PTYs, no watchers, no transcripts - everything else
 * is a real pane, so every interaction in the rail works on them unmodified.
 */
export function startDemo(env: Record<string, string | undefined>, deps: DemoDeps): void {
  const { panes, board, push, paint } = deps
  /**
   * REVEAL, for the promo. HARNES_SMOKE_REVEAL_MS seeds the panes one at a
   * time instead of all at once.
   *
   * The demo board springs into existence complete, which is the right default
   * - you asked for a full board and you get one. But a promo's best shot is a
   * rail FILLING: an empty console, then a session, then another, until twelve
   * of them are running and the density is the argument. That cannot be faked
   * in the edit without redrawing the interface in the compositor, and a
   * redrawn interface is not evidence of anything. Seeding on a timer makes it
   * the app's own behaviour, filmed.
   *
   * Zero or unset keeps the instant board, so nothing about the demo changes
   * for anyone not pointing a camera at it.
   */
  const revealMs = Number(env['HARNES_SMOKE_REVEAL_MS'] ?? 0)
  // THE TRAILER SCENE (main/demoTrailer): an ordinary board, no split. Opt-in;
  // without it everything below runs on the booklet's board exactly as before.
  const trailer = env['HARNES_DEMO_SCENE'] === TRAILER_SCENE
  const PARTY = trailer ? TRAILER_PANES : env['HARNES_DEMO_SCENE'] === QUESTS_SCENE ? questStatePanes(DEMO_PANES) : DEMO_PANES

  const seed = (d: DemoPane, i: number) => {
    const id = `demo-${i + 1}`
    panes.set(id, newPane({
      id,
      cwd: d.cwd,
      slot: i + 1,
      account: d.account ?? null,
      configDir: null,
      kind: 'agent',
      model: null,
      demo: d,
      agentId: d.agentId ?? DEFAULT_AGENT_ID,
      lastPromptAt: d.typedHoursAgo === undefined ? null : Date.now() - d.typedHoursAgo * 3_600_000,
    }))
    // A start that failed, as the launch's exit would report it. Stated, like the rest.
    const pane = panes.get(id)
    if (pane && d.needsHoursAgo !== undefined) pane.statusSince = hoursAgo(d.needsHoursAgo)
    if (d.startFailed && pane) noteExit({ ...pane, launched: { line: d.startFailed.line, at: Date.now() }, bootText: d.startFailed.text }, d.startFailed.code)
  }

  if (revealMs > 0) {
    PARTY.forEach((d, i) => {
      setTimeout(() => {
        seed(d, i)
        const pane = panes.get(`demo-${i + 1}`)
        if (pane) {
          if (i === 0) board.stage = stageSetActive(board.stage, pane.id)
          // A BEAT BEFORE PAINTING. The renderer creates a pane's terminal when
          // the snapshot naming it arrives, so writing its screen in the same
          // tick writes into a terminal that does not exist yet - which is how
          // the first take of the fill came back with twelve sessions and an
          // empty stage.
          setTimeout(() => paint(pane), 260)
        }
        push()
      }, i * revealMs)
    })
    log.info('demo-party-reveal', { panes: PARTY.length, everyMs: revealMs })
    return
  }

  PARTY.forEach(seed)
  const first = [...panes.keys()][0]
  if (first) board.stage = stageSetActive(board.stage, first)
  // The second pane held on the stage, so a split board can be looked at, and
  // whatever the features state about these panes.
  deps.features(Date.now())
  if (!trailer) board.stage = stagePin(board.stage, 'demo-2')
  log.info('demo-party', { panes: panes.size })
  // The window has to exist before its terminal can be painted.
  setTimeout(() => {
    for (const pane of panes.values()) if (pane.demo) paint(pane)
    push()
  }, 1_200)
  push()
}
