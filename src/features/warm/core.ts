/**
 * KEEPING A PANE'S PROMPT CACHE WARM while its agent waits on work.
 *
 * Claude Code caches the conversation so far, and each request reads it back
 * at about a tenth of the input price. The cache lives ONE HOUR from the last
 * request (measured on real transcripts: every cache write was on the one-hour lifetime). An
 * agent that hands work to subagents, Codex jobs or a background command and
 * then sits idle for more than an hour comes back to an empty cache, and its
 * next request writes the whole conversation again at about twice the price.
 * Measured on real transcripts, nearly every wake-up after 55 idle minutes
 * missed, and sessions that happened to make a request about every hour
 * nearly always hit.
 *
 * So harNES sends an idle pane a small message before the hour is up, while
 * there is a reason to: its jobs still run, or KEEP WARM AFTER is set
 * and its minutes are not up. Each one is a real, short turn in the pane's
 * conversation, which the owner accepted. Pure here; the sending is in main.ts.
 */

import { GAP, NBSP } from '@core/gap'
import { settingValue, type SettingContribution, type Settings } from '@core/settings'
import { KEEP_ALIVE_PREFIX } from '@core/transcript'
import type { NeedsReason, SessionStatus } from '@shared/types'

export const WARM_KEY = 'warm'

/**
 * Ping once the agent's last request is this old. Not 60: a request's entry is
 * written when its answer is, a little after the request itself, and a check
 * runs every CHECK_MS. Real sessions that happened to make a request every hour still missed
 * sometimes; fifty leaves ten minutes of room.
 */
export const WARM_AFTER_MS = 50 * 60_000
/**
 * The cache's lifetime. Past it there is nothing left to save, and a ping
 * would only buy a full re-write the next real turn would have paid anyway.
 */
export const CACHE_TTL_MS = 60 * 60_000
/**
 * BELOW THIS, NOT WORTH A MESSAGE IN THE PANE. Claude Code's own system prompt
 * and tools are most of 30K tokens before a conversation says anything, so a
 * pane this small has little of its own to lose, and re-writing it costs
 * about what a few pings do. Above it the saving grows with every token.
 */
export const MIN_CONTEXT_TOKENS = 30_000
/**
 * At most this many pings in a row for running jobs with no real turn between
 * them: about ten hours at one every fifty minutes. A job still "running"
 * after that is more often one whose end was never recorded (a lost notice, a
 * stalled process) than real work, and every ping costs a cache read of the
 * whole conversation. The walk-away reason is bounded by its own minutes.
 */
export const WARM_MAX_PINGS = 12
/**
 * After a ping, none again for this long, answered or not. The answer moves
 * the agent's last request and so restarts the fifty minutes; one that never
 * arrives must not become a ping every check until the hour runs out.
 */
export const PING_RETRY_MS = 5 * 60_000
/** How often panes are looked at. Ten minutes of window, so twenty looks at it. */
export const CHECK_MS = 30_000
/** The walk-away timer's ceiling: twelve hours. */
export const MAX_AWAY_MIN = 720

/** The two messages. One line each, opening with the mark core/transcript knows. */
export const PING_TEXT: Record<WarmReason, string> = {
  jobs: `${KEEP_ALIVE_PREFIX} your background jobs are still running. Reply "ok" and do nothing else.`,
  away: `${KEEP_ALIVE_PREFIX} holding this conversation's cache. Reply "ok" and do nothing else.`,
}

/** KEEP CACHE WARM: while a pane's jobs run, or not for them (the default). */
export type WarmMode = 'jobs' | 'off'
export const WARM_MODES: WarmMode[] = ['jobs', 'off']

export const warmSettings: readonly SettingContribution[] = [
  {
    key: 'warmCache',
    // OFF for a new board since 1.0: it spends the owner's allowance.
    fallback: 'off',
    before: 'jobs',
    clean: (v) => (WARM_MODES.includes(v as WarmMode) ? v : 'off'),
    row: {
      after: 'stayAwake',
      tab: 'background',
      key: 'warmCache',
      label: 'KEEP CACHE WARM',
      detail:
        'While a Claude Code pane waits for its helpers, Codex jobs or background commands, harNES sends it a small message about every 50 minutes, so its conversation stays cached.',
      effect: 'These are real messages to your own Claude, and its answers use a little of your allowance. You see each one in the pane.',
      kind: 'choice',
      choices: WARM_MODES,
      labels: { jobs: 'WHILE JOBS RUN', off: 'OFF' },
    },
  },
  {
    key: 'warmAwayMin',
    fallback: 0,
    clean: (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(MAX_AWAY_MIN, Math.round(v))) : 0),
    row: {
      after: 'warmCache',
      tab: 'background',
      key: 'warmAwayMin',
      label: 'KEEP WARM AFTER',
      detail:
        'Minutes to keep a Claude Code pane cached after your last prompt in it, so coming back costs less. Type a number. 0 is off.',
      effect: 'Sends the same small message about every 50 minutes, and uses your allowance the same way, even with KEEP CACHE WARM off.',
      kind: 'number',
      min: 0,
      max: MAX_AWAY_MIN,
      step: 15,
      unit: 'MIN',
      labels: { '0': 'OFF' },
    },
  },
]

export function warmMode(settings: Settings): WarmMode {
  return settingValue(settings, 'warmCache', warmSettings) as WarmMode
}

export function awayMinutes(settings: Settings): number {
  return settingValue(settings, 'warmAwayMin', warmSettings) as number
}

/** What the decision needs to know about one pane, read by main. */
export interface WarmPane {
  /** The adapter. Only Claude Code's cache is understood. */
  agentId: string
  demo: boolean
  /** It has a process. A parked pane (STANDBY) has none and no cache worth keeping. */
  live: boolean
  status: SessionStatus
  needsReason: NeedsReason | null
  /** A menu, a permission prompt or a question is on its screen. */
  asking: boolean
  /** Keys typed into its box since the last send. See core/status composerDraft. */
  draft: boolean
  /** The message would be posted to its inbox, not typed into its box. */
  viaInbox: boolean
  /** Its agent's newest request. */
  lastRequestAt: number | null
  /** That request wrote its cache on the five-minute lifetime. */
  fiveMinuteCache: boolean
  /** That request read or wrote a prompt cache: false for an endpoint without one. */
  promptCache: boolean
  contextTokens: number | null
  /** Jobs still running for it: its own subagents, Codex jobs, background shells. */
  jobs: number
  /** The owner's last real prompt in it. Never moved by a keep-alive. */
  lastPromptAt: number | null
}

/** What harNES remembers of its own pings to one pane, since the last real turn. */
export interface WarmMemory {
  /** Pings for either reason: the card's "3 pings". */
  pings: number
  /** Pings for running jobs, which WARM_MAX_PINGS caps. */
  jobPings: number
  lastPingAt: number | null
}

export const NO_PINGS: WarmMemory = { pings: 0, jobPings: 0, lastPingAt: null }

export interface WarmOptions {
  mode: WarmMode
  awayMin: number
}

export type WarmReason = 'jobs' | 'away'

/**
 * Why a pane that had a reason was not pinged. The first group waits it out;
 * `five-minute-cache` and `cap` are stand-downs, logged as such.
 */
export type WarmSkip =
  | 'working'
  | 'needs-you'
  | 'asking'
  | 'draft'
  /** Its screen or its prompt box was not certainly free to type into. */
  | 'not-clear'
  | 'small-context'
  | 'no-cache'
  | 'expired'
  | 'five-minute-cache'
  | 'cap'

export const STAND_DOWNS: ReadonlySet<WarmSkip> = new Set<WarmSkip>(['five-minute-cache', 'cap'])

/**
 * `ping` with its reason, or `skip`: a reason worth a log line, or null when
 * there is simply nothing to do (no reason, not yet due, not a pane we serve).
 */
export type WarmDecision = { ping: WarmReason } | { skip: WarmSkip | null }

/**
 * WHETHER TO PING THIS PANE NOW.
 *
 * In order: only a live Claude Code pane with a reading; only inside the
 * window between WARM_AFTER_MS and the cache's end; only with a reason (jobs
 * running, or the walk-away timer); never twice inside PING_RETRY_MS; never
 * while it works, needs the owner, or shows a menu or a question (a ping would
 * answer it); never where the endpoint has no cache, on a five-minute cache, a small context, or past the cap
 * for jobs; and never typed over a draft in its box.
 */
export function decide(p: WarmPane, mem: WarmMemory, opts: WarmOptions, now: number): WarmDecision {
  if (p.agentId !== 'claude' || p.demo || !p.live) return { skip: null }
  if (p.lastRequestAt === null) return { skip: null }
  const idle = now - p.lastRequestAt
  if (idle < WARM_AFTER_MS) return { skip: null }

  const jobsWanted = opts.mode === 'jobs' && p.jobs > 0
  const awayWanted = opts.awayMin > 0 && p.lastPromptAt !== null && now - p.lastPromptAt < opts.awayMin * 60_000
  if (!jobsWanted && !awayWanted) return { skip: null }
  // The walk-away timer takes over from capped jobs; jobs come first otherwise,
  // because the message says why.
  const capped = mem.jobPings >= WARM_MAX_PINGS
  const reason: WarmReason | null = jobsWanted && !capped ? 'jobs' : awayWanted ? 'away' : null

  if (idle >= CACHE_TTL_MS) return { skip: 'expired' }
  if (mem.lastPingAt !== null && mem.lastPingAt <= now && now - mem.lastPingAt < PING_RETRY_MS) return { skip: null }
  if (p.status === 'working') return { skip: 'working' }
  // Finished and waiting to be read is at rest; asked or failed is not.
  if (p.status === 'needs-you' && p.needsReason !== 'done') return { skip: 'needs-you' }
  if (p.asking) return { skip: 'asking' }
  // Another provider or a local model behind Claude Code: nothing to keep.
  if (!p.promptCache) return { skip: 'no-cache' }
  if (p.fiveMinuteCache) return { skip: 'five-minute-cache' }
  if (p.contextTokens === null || p.contextTokens < MIN_CONTEXT_TOKENS) return { skip: 'small-context' }
  if (!reason) return { skip: 'cap' }
  if (p.draft && !p.viaInbox) return { skip: 'draft' }
  return { ping: reason }
}

/**
 * A REAL TURN SINCE THE LAST PING clears the count: the owner prompted, or
 * something other than a keep-alive woke the agent (a job's notice). The cap
 * is on pings in a row, and the card's "N pings" means "since you last saw it
 * do anything".
 */
export function afterRealTurn(mem: WarmMemory, wakeAt: number | null, promptAt: number | null): WarmMemory {
  if (mem.lastPingAt === null) return mem
  const woke = (wakeAt !== null && wakeAt > mem.lastPingAt) || (promptAt !== null && promptAt > mem.lastPingAt)
  return woke ? NO_PINGS : mem
}

/** The memory after one ping. */
export function pinged(mem: WarmMemory, reason: WarmReason, now: number): WarmMemory {
  return { pings: mem.pings + 1, jobPings: mem.jobPings + (reason === 'jobs' ? 1 : 0), lastPingAt: now }
}

/** What the window reads: pings since each pane's last real turn, only where there were some. */
export type WarmView = Record<string, number>

/** The line on the card's tooltip. */
export function warmNote(pings: number | undefined): string | null {
  if (!pings || pings < 1) return null
  return `cache kept warm${GAP}${pings}${NBSP}${pings === 1 ? 'ping' : 'pings'}`
}

/**
 * THE INBOX ROUTE, only for a pane launched to take posted messages that is in
 * a pair now (a group sharing the stage): a saved capability whose pair is
 * gone must not route a ping into an inbox nobody set
 * up. Otherwise the ping is typed.
 */
export function inboxRoute(caps: { acceptInbound?: boolean } | null | undefined, adapterHasInbox: boolean, isPaired: boolean): boolean {
  return caps?.acceptInbound === true && adapterHasInbox && isPaired
}

/** The pane is in a group that shares the stage: a pair. */
export function paired(groups: ReadonlyArray<{ memberIds: readonly string[]; sharesStage?: boolean }>, paneId: string): boolean {
  return groups.some((g) => g.sharesStage === true && g.memberIds.includes(paneId))
}
