/**
 * HOW MANY FILES ARE OPEN ON THE MAC, and who holds them. Pure: main reads
 * `sysctl`, `ps` and `lsof`; everything here works on what they return.
 *
 * WHY THIS EXISTS. One day a Mac hit its system-wide open-file
 * limit (ENFILE, kern.maxfiles 491,520) and froze: harNES, imagent and Siri all
 * logged errno 23 in the same second. harNES itself held about 165. The lead
 * suspect is a browser or media job an agent started (Playwright, headless
 * Chrome, ffmpeg) that crashed or was left running. macOS keeps no history of
 * the count, so nothing could say who filled the table. The MAC tile is the
 * early signal (FILES FILLING UP), its panel says which pane holds them, and a
 * small log under ~/.harnes/ says what climbed after a freeze.
 *
 * THREE STATES, by the share of kern.maxfiles open: NORMAL, WARN from 50%
 * (amber), OVER from 75% (red). A banner
 * goes up once on crossing 75% and once more at 90%, and they re-arm only after
 * the count is back under 50%, so a Mac sitting at the line is told twice, not
 * at every reading.
 *
 * A PANE IS CLIMBING (its card turns red) when its open files rose on each of
 * the last three samples by a fifth in all and stand at 2,000 or more; or it
 * holds 50,000 or more (a tenth of the whole Mac's limit) whatever the trend;
 * or it runs 40 processes or more and three times the fewest it has run.
 */

export const FILES_KEY = 'files'

/** Amber from this share of kern.maxfiles, in percent... */
export const WARN_PCT = 50
/** ...red, and a banner goes up... */
export const OVER_PCT = 75
/** ...and a second banner. */
export const SEVERE_PCT = 90

/** The system count is read this often (one sysctl, shared with the MAC tile: kernel.ts)... */
export const SAMPLE_MS = 60_000
/** ...and this often from WARN up, when minutes matter. */
export const SAMPLE_FAST_MS = 15_000
/** Each pane's processes and files are counted this often (one ps, one lsof)... */
export const SCAN_MS = 60_000
/** ...and this often while the Mac is at WARN or worse. */
export const SCAN_FAST_MS = 15_000
/** A line is added to the log this often. */
export const LOG_MS = 60_000
/** The trend keeps this much, one point per TREND_STEP_MS. */
export const TREND_MS = 6 * 60 * 60_000
export const TREND_STEP_MS = 60_000
/** The log is cut over to `.1` past this many bytes, so the two never pass twice it. */
export const LOG_CAP_BYTES = 256 * 1024

/** Climbing: this many rises in a row... */
export const CLIMB_RISES = 3
/** ...by this much in all... */
export const CLIMB_GROWTH = 1.2
/** ...to at least this many files. */
export const CLIMB_FLOOR = 2_000
/** Climbing whatever the trend from here: a tenth of a stock Mac's limit. */
export const FILES_HIGH = 50_000
/** Climbing on processes: at least this many... */
export const PROCS_FLOOR = 40
/** ...and this many times the fewest the pane has run. */
export const PROCS_FACTOR = 3
/** A pane's samples kept for climbing. */
export const HISTORY_N = 60

export type FilesLevel = 'normal' | 'warn' | 'over'

export function filesLevel(pct: number): FilesLevel {
  if (!Number.isFinite(pct)) return 'normal'
  if (pct >= OVER_PCT) return 'over'
  if (pct >= WARN_PCT) return 'warn'
  return 'normal'
}

export function percent(open: number, max: number): number {
  return max > 0 ? (open / max) * 100 : 0
}

// --- the banners -------------------------------------------------------------

export interface BannerState {
  fired75: boolean
  fired90: boolean
}

export const BANNERS_ARMED: BannerState = { fired75: false, fired90: false }

/**
 * Whether a banner goes up for this reading, and which. Each fires once; both
 * re-arm only once the count is back under WARN_PCT. A jump straight past 90%
 * fires the 90% banner alone: the 75% one would say less, a second later.
 */
export function bannerStep(s: BannerState, pct: number): { next: BannerState; fire: 75 | 90 | null } {
  if (!Number.isFinite(pct)) return { next: s, fire: null }
  if (pct < WARN_PCT) return { next: BANNERS_ARMED, fire: null }
  if (pct >= SEVERE_PCT && !s.fired90) return { next: { fired75: true, fired90: true }, fire: 90 }
  if (pct >= OVER_PCT && !s.fired75) return { next: { ...s, fired75: true }, fire: 75 }
  return { next: s, fire: null }
}

// --- the trend ---------------------------------------------------------------

export interface TrendPoint {
  t: number
  n: number
}

/**
 * The trend with this reading in it: one point per TREND_STEP_MS (the newest
 * reading in a step replaces the one before it, keeping the step's highest),
 * nothing older than TREND_MS. Six hours is 360 points.
 */
export function addTrend(trend: readonly TrendPoint[], n: number, now: number): TrendPoint[] {
  const step = Math.floor(now / TREND_STEP_MS)
  const last = trend[trend.length - 1]
  const kept = trend.filter((p) => now - p.t <= TREND_MS)
  if (last && Math.floor(last.t / TREND_STEP_MS) === step) {
    kept[kept.length - 1] = { t: now, n: Math.max(n, last.n) }
    return kept
  }
  kept.push({ t: now, n })
  return kept
}

/** How much the count rose over the last `ms`, from the oldest point inside it; null with too little history. */
export function riseOver(trend: readonly TrendPoint[], now: number, ms: number): number | null {
  const last = trend[trend.length - 1]
  const first = trend.find((p) => now - p.t <= ms)
  if (!last || !first || first === last) return null
  return last.n - first.n
}

// --- counting ----------------------------------------------------------------

/**
 * Open file descriptors per process, from `lsof -F f` lines: a `p<pid>` line,
 * then one `f<fd>` line per file. Only numbered descriptors count; `cwd`,
 * `txt` and the mapped libraries lsof also lists are not open files.
 */
export function parseLsof(lines: readonly string[]): Map<number, number> {
  const out = new Map<number, number>()
  let pid = -1
  for (const line of lines) {
    if (line.startsWith('p')) {
      pid = Number(line.slice(1))
      if (Number.isInteger(pid) && !out.has(pid)) out.set(pid, 0)
    } else if (pid > 0 && /^f\d/.test(line)) {
      out.set(pid, (out.get(pid) ?? 0) + 1)
    }
  }
  return out
}

/** A count in four characters or so: 950, 8.8K, 291K, 1.2M. */
export function formatCount(n: number): string {
  if (!Number.isFinite(n) || n < 0) return '0'
  if (n < 1_000) return String(Math.round(n))
  if (n < 9_950) return `${(n / 1_000).toFixed(1)}K`
  if (n < 999_500) return `${Math.round(n / 1_000)}K`
  return `${(n / 1_000_000).toFixed(1)}M`
}

/** A count with its thousands marked: 491,520. */
export function formatFull(n: number): string {
  return Math.round(n).toLocaleString('en-US')
}

// --- climbing ----------------------------------------------------------------

export interface PaneSample {
  procs: number
  /** Null when lsof did not answer for it. */
  fds: number | null
}

/**
 * Why a pane is flagged, or null. See the head of this file. `high`: it holds
 * FILES_HIGH or more; `rising`: its files rose sample after sample; `procs`:
 * it runs far more processes than it did.
 */
export type ClimbWhy = 'high' | 'rising' | 'procs'

export function climbing(history: readonly PaneSample[]): ClimbWhy | null {
  const last = history[history.length - 1]
  if (!last) return null
  if (last.fds !== null && last.fds >= FILES_HIGH) return 'high'
  const recent = history.slice(-(CLIMB_RISES + 1)).map((s) => s.fds)
  if (
    recent.length === CLIMB_RISES + 1 &&
    recent.every((n): n is number => n !== null) &&
    recent.every((n, i) => i === 0 || n > recent[i - 1]!) &&
    recent[recent.length - 1]! >= CLIMB_FLOOR &&
    recent[recent.length - 1]! >= recent[0]! * CLIMB_GROWTH
  ) {
    return 'rising'
  }
  if (history.length >= 3 && last.procs >= PROCS_FLOOR) {
    const fewest = Math.max(1, Math.min(...history.map((s) => s.procs)))
    if (last.procs >= PROCS_FACTOR * fewest) return 'procs'
  }
  return null
}

/** A pane's history with this sample in it, at most HISTORY_N long. */
export function addSample(history: readonly PaneSample[], s: PaneSample): PaneSample[] {
  const next = [...history, s]
  return next.length > HISTORY_N ? next.slice(next.length - HISTORY_N) : next
}

// --- what the window reads -------------------------------------------------

export interface NameCount {
  name: string
  count: number
}

/** The program names that occur most in a list, most first: never a path, never arguments. */
export function topNames(names: readonly string[], n = 3): NameCount[] {
  const by = new Map<string, number>()
  for (const x of names) by.set(x, (by.get(x) ?? 0) + 1)
  return [...by.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
    .slice(0, n)
}

export interface PaneCounts {
  procs: number
  fds: number | null
  climbing: ClimbWhy | null
  /** Its most common programs, by name. */
  top: NameCount[]
}

/** Browsers and media jobs a pane started that outlived what started them. See leftovers.ts. */
export interface LeftoverGroup {
  paneId: string
  /** "P8 HARNES", as it was when they were seen: the pane may be gone. */
  paneLabel: string
  paneOpen: boolean
  count: number
  byName: NameCount[]
  /** The oldest one's start, ms. */
  oldest: number
  /** What started them, short, most common first. */
  starters: string[]
  /** Open files they hold, where lsof answered. */
  fds: number
  reasons: Array<'pane-closed' | 'reparented' | 'outlived'>
  list: Array<{ pid: number; name: string; started: number; fds: number | null }>
}

export interface FilesView {
  open: number
  max: number
  pct: number
  level: FilesLevel
  sampledAt: number
  /** How much the count rose over the last hour, or null with less history. */
  rise1h: number | null
  panes: Record<string, PaneCounts>
  /** harNES and its own helpers. */
  self: { procs: number; fds: number | null } | null
  /** The system count less the panes and harNES; lsof counts shared files once per holder, so this is approximate. */
  rest: number | null
  /** When the panes were last counted. */
  scannedAt: number | null
  /** What the last count cost, ms of wall time. */
  scanMs: number | null
  leftovers: LeftoverGroup[]
}

/** The pane holding the most open files, if any holds any. */
export function topPane(panes: Record<string, PaneCounts>): { id: string; fds: number } | null {
  let top: { id: string; fds: number } | null = null
  for (const [id, p] of Object.entries(panes)) if (p.fds !== null && p.fds > 0 && (!top || p.fds > top.fds)) top = { id, fds: p.fds }
  return top
}

/**
 * The card's reading for a flagged pane, named for what tripped it:
 * "OPEN FILES HIGH 250K", "OPEN FILES RISING 24K", "PROCESS COUNT UP 61".
 */
export function climbLine(p: Pick<PaneCounts, 'procs' | 'fds' | 'climbing'>): string {
  const files = p.fds === null ? '—' : formatCount(p.fds)
  if (p.climbing === 'procs') return `PROCESS COUNT UP ${p.procs}`
  if (p.climbing === 'rising') return `OPEN FILES RISING ${files}`
  return `OPEN FILES HIGH ${files}`
}

/** The other quantity, for the reading's tooltip. */
export function climbOther(p: Pick<PaneCounts, 'procs' | 'fds' | 'climbing'>): string {
  if (p.climbing === 'procs') return `${p.fds === null ? '—' : formatCount(p.fds)} open files`
  return `${p.procs} processes`
}

/**
 * THE PERCENTAGE AS SHOWN, never across a colour line the reading has not
 * crossed: 49.9 shows 49 (still faint), 74.9 shows 74 (still amber), 75 and up
 * at least 75. Everything that prints the share uses this.
 */
export function displayPct(pct: number): number {
  if (!Number.isFinite(pct) || pct < 0) return 0
  const n = Math.round(pct)
  const level = filesLevel(pct)
  if (level === 'normal') return Math.min(n, WARN_PCT - 1)
  if (level === 'warn') return Math.min(Math.max(n, WARN_PCT), OVER_PCT - 1)
  return Math.min(Math.max(n, OVER_PCT), 100)
}

/** "37M", "6H", "3D": how long ago something started. */
export function ageWords(since: number, now: number): string {
  const m = Math.max(0, Math.round((now - since) / 60_000))
  if (m < 60) return `${m}M`
  const h = Math.round(m / 60)
  if (h < 48) return `${h}H`
  return `${Math.round(h / 24)}D`
}

/** The banner's words. */
export function bannerText(at: 75 | 90, open: number, max: number, pane: string | null): { title: string; body: string } {
  const pct = Math.round(percent(open, max))
  return {
    title: at === 90 ? 'Files nearly out: the Mac may freeze' : 'Files running out',
    body:
      `${formatCount(open)} of ${formatCount(max)} open files in use (${pct}%).` +
      (pane ? ` ${pane} holds the most.` : '') +
      ' Open harNES and click MAC.',
  }
}
