/**
 * Context HP.
 *
 * Two sources, in order of trust:
 *
 *   1. A statusline running in harNES's own per-pane config dir reports
 *      `context_window_size` and `used_percentage` directly. Exact; nothing here
 *      has to guess.
 *   2. Otherwise the numbers come off the transcript. The NUMERATOR is exact -
 *      the prompt size of the newest assistant turn IS the context occupied. Only
 *      the DENOMINATOR is inferred, and it self-corrects (see `ContextTracker`).
 */

import type { ContextHp, HpTier } from '@shared/types'

/** The context window tiers Claude Code actually ships, smallest first. */
export const WINDOW_TIERS = [200_000, 1_000_000] as const

export const DEFAULT_WINDOW = WINDOW_TIERS[0]

/** HP bar geometry + thresholds: gold under 50%, red under 20%. */
export const SEGMENT_COUNT = 10
export const WARN_BELOW_PCT = 50
export const LOW_BELOW_PCT = 20

/** The `usage` object on a transcript assistant entry. All fields optional in the wild. */
export interface Usage {
  input_tokens?: number
  cache_creation_input_tokens?: number
  cache_read_input_tokens?: number
  output_tokens?: number
  /**
   * The cache write split by lifetime. Claude Code writes on the one-hour TTL;
   * in usage overage it drops to five minutes, which is when keeping a cache
   * warm stops making sense. See the keep-alive feature.
   */
  cache_creation?: {
    ephemeral_5m_input_tokens?: number
    ephemeral_1h_input_tokens?: number
  }
}

/**
 * Tokens currently occupying the context window.
 *
 * This is the size of the prompt that was sent, which is precisely what is in
 * context: fresh input + newly cached + cache read. `output_tokens` is
 * deliberately excluded - it is what came back, not what was sent, and it is
 * already counted in the next turn's input.
 *
 * Returns null when the entry carries no usable usage, so callers can keep the
 * previous reading rather than render a spurious zero.
 */
export function contextTokensFromUsage(usage: Usage | null | undefined): number | null {
  if (!usage || typeof usage !== 'object') return null
  const parts = [
    usage.input_tokens,
    usage.cache_creation_input_tokens,
    usage.cache_read_input_tokens,
  ]
  let total = 0
  let sawOne = false
  for (const p of parts) {
    if (typeof p === 'number' && Number.isFinite(p) && p >= 0) {
      total += p
      sawOne = true
    }
  }
  return sawOne ? total : null
}

/**
 * Best guess at the window from a model id.
 *
 * Only the explicit `[1m]` suffix proves the large window. Transcripts normally
 * record the RESOLVED model id with no suffix even in 1M sessions, so a bare
 * `claude-opus-5` tells us nothing and must fall back to the default tier - the
 * ratchet below is what corrects it.
 */
export function windowFromModel(model: string | null | undefined): number {
  if (typeof model !== 'string') return DEFAULT_WINDOW
  return /\[1m\]/i.test(model) ? 1_000_000 : DEFAULT_WINDOW
}

/**
 * Promote the assumed window when reality contradicts it.
 *
 * Context can never exceed its own window, so an observation above the assumed
 * window proves the assumption too small. This is sound in ONE direction only:
 * we never ratchet down, because a small reading just means the session is young.
 */
export function ratchetWindow(assumed: number, observedTokens: number): number {
  if (!Number.isFinite(observedTokens) || observedTokens <= assumed) return assumed
  for (const tier of WINDOW_TIERS) {
    if (tier >= observedTokens) return Math.max(assumed, tier)
  }
  // Beyond every known tier: trust the observation itself.
  return Math.max(assumed, observedTokens)
}

export interface CompactMetadata {
  trigger?: string
  preTokens?: number
  /** What the conversation weighs after compaction - the exact new reading. */
  postTokens?: number
}

/**
 * The exact ceiling for a session, learned from an auto-compact.
 *
 * An `auto` compact fires when the context is genuinely full, so its `preTokens`
 * is that session's empirical ceiling. A `manual` compact proves nothing - the
 * user can run /compact at any depth - so it is ignored.
 */
export function windowFromCompactBoundary(meta: CompactMetadata | null | undefined): number | null {
  if (!meta || meta.trigger !== 'auto') return null
  const pre = meta.preTokens
  if (typeof pre !== 'number' || !Number.isFinite(pre) || pre <= 0) return null
  return pre
}

/** Snap an empirical ceiling to the nearest known tier at or above it. */
export function tierForObserved(observedCeiling: number): number {
  for (const tier of WINDOW_TIERS) {
    if (tier >= observedCeiling) return tier
  }
  return observedCeiling
}

/**
 * Turn a raw (used, window) pair into everything the HP bar renders.
 *
 * The bar shows HP REMAINING, not consumption - it depletes like hit points.
 * A statusline reports `used_percentage`, so callers converting from it must
 * invert; `hpFromStatusline` does that for them.
 */
export function hpFromContext(used: number, window: number, inferred = true): ContextHp {
  const safeWindow = Number.isFinite(window) && window > 0 ? window : DEFAULT_WINDOW
  const safeUsed = Number.isFinite(used) && used > 0 ? used : 0
  const clampedUsed = Math.min(safeUsed, safeWindow)
  const remainingPct = Math.round(((safeWindow - clampedUsed) / safeWindow) * 100)

  return {
    used: safeUsed,
    window: safeWindow,
    remainingPct,
    segments: segmentsForPct(remainingPct),
    segmentCount: SEGMENT_COUNT,
    tier: tierForPct(remainingPct),
    inferred,
  }
}

/** Build HP straight from the statusline payload, which reports percent USED. */
export function hpFromStatusline(usedPercentage: number, windowSize: number): ContextHp {
  const safeWindow = Number.isFinite(windowSize) && windowSize > 0 ? windowSize : DEFAULT_WINDOW
  const pct = Number.isFinite(usedPercentage) ? Math.min(Math.max(usedPercentage, 0), 100) : 0
  const used = Math.round((pct / 100) * safeWindow)
  return hpFromContext(used, safeWindow, false)
}

export function tierForPct(remainingPct: number): HpTier {
  if (remainingPct < LOW_BELOW_PCT) return 'low'
  if (remainingPct < WARN_BELOW_PCT) return 'warn'
  return 'ok'
}

/**
 * Filled segments for a remaining-percentage.
 *
 * Rounds to nearest, but never shows an EMPTY bar while any context remains and
 * never shows a FULL bar once any has been spent - a bar that lies at the
 * extremes is worse than one that is a segment off in the middle.
 */
export function segmentsForPct(remainingPct: number): number {
  const pct = Math.min(Math.max(remainingPct, 0), 100)
  if (pct <= 0) return 0
  if (pct >= 100) return SEGMENT_COUNT
  const raw = Math.round((pct / 100) * SEGMENT_COUNT)
  return Math.min(Math.max(raw, 1), SEGMENT_COUNT - 1)
}

/**
 * The agent's OWN context figure, read off the bottom of its screen.
 *
 * WHY THIS EXISTS. harNES gets an exact reading from a statusline it installs
 * into a config dir it owns - and it only owns one when the pane runs under an
 * auth profile. Every ordinary pane therefore fell back to inferring the
 * number from the transcript, which says nothing at all until the first
 * assistant turn. So a console you had just opened showed `--` while Claude
 * Code was printing `Ctx: 0%` two inches below it, on a screen harNES already
 * holds for the status scan.
 *
 * The agent's own figure is also the RIGHT number: it is what the terminal
 * says, and a rail that disagreed with the terminal underneath it would be
 * the difference this app exists to remove.
 *
 * TWO SPELLINGS, because Claude Code has shipped both and people write their
 * own status lines: `Ctx: 12%` counts UP, and `Context left …: 88%` counts
 * DOWN. They are the same fact inverted, and reading one as the other would
 * put a full bar on an empty session. Returns percent USED, always.
 *
 * FROM THE BOTTOM UP, A LINE AT A TIME, and the lowest match wins.
 *
 * This used to read the last SIX lines as one blob, on the reasoning that a
 * status line lives at the foot of the screen. It does not, reliably: Claude
 * Code prints its running agents UNDER its own footer, one row each, and a
 * session with four of them buries the status line seven lines deep. The read
 * missed, the rail fell back to inferring, and the card wore an estimate that
 * was two points off the number printed an inch below it.
 *
 * A whole screen is forty-odd lines and this runs once a second on a string
 * main already holds, so scanning all of it costs nothing. Scanning UPWARD is
 * what keeps the old rule's protection: prose that happens to mention a
 * percentage is above the status line, never below it, so the first match
 * found from the bottom is the status line whenever there is one.
 */
const CTX_LEFT = /context\s+left[^%\d]*(\d{1,3})\s*%/i
const CTX_USED = /\bctx\b\s*:?\s*(\d{1,3})\s*%/i

/**
 * A STATUS LINE IS A ROW OF FIELDS, and that is what tells it from prose.
 *
 * Scanning whole lines instead of a six-line tail gave back the figure that was
 * buried under an agent list, and gave up the tail's one protection: a sentence
 * like "the build was Ctx: 90% faster" would have become a gauge. So the match
 * has to sit at a field boundary - start of line, or after a separator or a run
 * of spaces, and ending the same way. `… @you │ Ctx: 10% │ Usage: 4%` passes;
 * the sentence does not, because "was " is one space after a word and " faster"
 * is a word after the number.
 */
const BOUNDARY_BEFORE = /(^|[|│·•—-]|\s{2,})\s*$/
const BOUNDARY_AFTER = /^\s*([|│·•—-]|$)/

const fieldPct = (row: string, re: RegExp, invert: boolean): number | null => {
  const m = re.exec(row)
  if (!m) return null
  const before = row.slice(0, m.index)
  const after = row.slice(m.index + m[0].length)
  if (before && !BOUNDARY_BEFORE.test(before)) return null
  if (after && !BOUNDARY_AFTER.test(after)) return null
  const n = Number(m[1])
  if (!Number.isFinite(n) || n < 0 || n > 100) return null
  return invert ? 100 - n : n
}

export function contextPercentFromScreen(buffer: string | null | undefined, lines = 40): number | null {
  if (typeof buffer !== 'string' || buffer.length === 0) return null
  const rows = buffer
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
    .slice(-lines)
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i]!
    // The remaining form is checked first on each line: it is the more
    // specific phrase, and it contains the word the other pattern looks for.
    const left = fieldPct(row, CTX_LEFT, true)
    if (left !== null) return left
    const used = fieldPct(row, CTX_USED, false)
    if (used !== null) return used
  }
  return null
}

/**
 * Per-session context state that gets more accurate the longer it runs.
 *
 * Feed it whatever arrives - statusline payloads, assistant usage, compact
 * boundaries - in any order. A statusline reading always wins and permanently
 * pins the window; short of that the window ratchets up and is calibrated by
 * the first auto-compact.
 */
/**
 * WHAT A SESSION HAS PROVED ABOUT ITS WINDOW, kept across a restart: the
 * largest context its transcript ever reported, and the window when something
 * measured it (a statusline, an auto-compact, a `[1m]` model). One pane ran to about
 * 868K: that rules 200K out, but proves no capacity, so a restored tail read
 * after a compact must neither fall back to 200K nor claim 1M.
 */
export interface WindowEvidence {
  maxObserved: number
  /** The measured window; null when nothing measured it. */
  window: number | null
}

export function isWindowEvidence(x: unknown): x is WindowEvidence {
  if (!x || typeof x !== 'object') return false
  const o = x as Record<string, unknown>
  return typeof o['maxObserved'] === 'number' && Number.isFinite(o['maxObserved']) && o['maxObserved'] >= 0
    && (o['window'] === null || (typeof o['window'] === 'number' && Number.isFinite(o['window']) && o['window'] > 0))
}

export class ContextTracker {
  private window: number
  private used = 0
  /** The largest context the transcript has reported, this run or (seeded) before. */
  private maxObserved = 0
  /** The model id carried the `[1m]` suffix, which proves the large window. */
  private modelProves = false
  /** True once a statusline (or a compact boundary) settled the window for real. */
  private windowKnown = false
  private everSaw = false
  /**
   * The percentage the agent itself last printed, or null.
   *
   * Kept as a PERCENTAGE rather than as tokens, because that is what was
   * actually observed: the window may still be a guess, and a percentage of a
   * guessed window is exactly as right as the percentage was.
   */
  private screenPct: number | null = null

  constructor(model?: string | null) {
    this.window = windowFromModel(model)
    this.modelProves = this.window > DEFAULT_WINDOW
  }

  /** A model switch mid-session can only ever widen what we assume. */
  observeModel(model: string | null | undefined): void {
    if (this.windowKnown) return
    const w = windowFromModel(model)
    if (w > DEFAULT_WINDOW) this.modelProves = true
    this.window = Math.max(this.window, w)
  }

  /**
   * Evidence kept from an earlier run (WindowEvidence). Only ever widens what
   * is known: a measured window pins it, a larger maximum rules smaller out.
   */
  seed(e: WindowEvidence | null | undefined): void {
    if (!e) return
    if (e.maxObserved > this.maxObserved) this.maxObserved = e.maxObserved
    if (e.window !== null && !this.windowKnown) {
      this.window = e.window
      this.windowKnown = true
    } else if (!this.windowKnown) {
      this.window = ratchetWindow(this.window, this.maxObserved)
    }
  }

  /** What to keep for the next run. */
  evidence(): WindowEvidence {
    return { maxObserved: this.maxObserved, window: this.windowKnown || this.modelProves ? this.window : null }
  }

  /**
   * THE WINDOW IS NOT KNOWN: the session has held more than the default window,
   * and nothing measured the one it has. Its bar cannot be drawn honestly, so
   * it says WINDOW UNKNOWN; the agent's own printed percentage, when there is
   * one, is exact without it.
   */
  get windowUnknown(): boolean {
    return !this.windowKnown && !this.modelProves && this.screenPct === null && this.maxObserved > DEFAULT_WINDOW
  }

  /** Exact reading from harNES's own statusline. Trumps everything. */
  observeStatusline(usedPercentage: number, windowSize: number): void {
    const hp = hpFromStatusline(usedPercentage, windowSize)
    this.window = hp.window
    this.used = hp.used
    this.windowKnown = true
    this.everSaw = true
    // This carries the real window as well as the percentage, so it supersedes
    // anything read off the screen.
    this.screenPct = null
  }

  /**
   * The figure the agent printed on its own status line. Exact as a
   * percentage, which is all the gauge draws.
   */
  observeScreenPercent(pct: number): void {
    if (!Number.isFinite(pct)) return
    this.screenPct = Math.min(100, Math.max(0, pct))
    this.everSaw = true
  }

  /** Usage off a transcript assistant entry. Exact numerator; ratchets the window. */
  observeUsage(usage: Usage | null | undefined): void {
    const tokens = contextTokensFromUsage(usage)
    if (tokens === null) return
    this.used = tokens
    if (tokens > this.maxObserved) this.maxObserved = tokens
    this.everSaw = true
    if (!this.windowKnown) this.window = ratchetWindow(this.window, tokens)
  }

  /**
   * A compact boundary: any kind empties the bar; an auto one also pins the window.
   *
   * TWO FACTS, and they were tangled. Whether a compaction says anything about
   * the CEILING depends on its trigger - only an auto compact fired at the real
   * limit. Whether it reclaimed the CONTEXT does not: /compact by hand drops the
   * conversation to a summary exactly as an auto one does. Returning early on
   * the first question skipped the second, so a manual compact left the card on
   * its pre-compact reading - 11 HP in the red beside a statusline saying 0% -
   * until the next assistant turn happened to correct it.
   */
  observeCompactBoundary(meta: CompactMetadata | null | undefined): void {
    if (!meta) return
    const ceiling = windowFromCompactBoundary(meta)
    if (ceiling !== null && !this.windowKnown) {
      this.window = tierForObserved(Math.max(ceiling, this.window))
      this.windowKnown = true
    }
    const pre = meta.preTokens
    if (typeof pre === 'number' && Number.isFinite(pre) && pre > this.maxObserved) this.maxObserved = pre
    // `postTokens` is the exact post-compact figure when the record carries one;
    // otherwise the next assistant entry supplies it, and until then the bar
    // must not keep showing a conversation that no longer exists.
    const post = meta.postTokens
    this.used = typeof post === 'number' && Number.isFinite(post) && post >= 0 ? post : 0
    this.everSaw = true
  }

  get contextWindow(): number {
    return this.window
  }

  get isWindowKnown(): boolean {
    return this.windowKnown
  }

  /** Null until anything has been observed, so the UI can show "--" not "100%". */
  snapshot(): ContextHp | null {
    if (!this.everSaw) return null
    // Recomputed rather than stored, so a window that ratchets after the
    // reading cannot leave the two disagreeing.
    const used = this.screenPct !== null ? Math.round((this.screenPct / 100) * this.window) : this.used
    // The agent's own figure is REPORTED, not inferred, whatever we think the
    // window is - so it does not wear the tilde.
    const hp = hpFromContext(used, this.window, !this.windowKnown && this.screenPct === null)
    return this.windowUnknown ? { ...hp, windowUnknown: true } : hp
  }
}
