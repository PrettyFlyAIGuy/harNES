/**
 * WHAT AN AGENT IS RUNNING ON: its model and its effort, as one short line.
 *
 * The owner had to ask the agent in a terminal whether its helpers were all on
 * Opus, because the only place a model showed was inside an opened report. So
 * every row in the quest log, and the pane itself, now says it - read from the
 * agent's own record, never from what harNES asked for.
 *
 * NAMES ARE NOT ASSUMED. People point these tools at their own endpoints, and
 * Claude Code records whatever name the endpoint answers with (`qwen3-coder-
 * local`, `glm-4.6`). The two makers' own names are tidied: `claude-opus-5-5-
 * 20260101` reads OPUS 5.5 and `gpt-6.2-astra` reads ASTRA 6.2 (the owner's
 * call, 2026-12-21; the chip already said ASTRA). Only names of exactly those
 * shapes: every other one is shown as recorded. DISPLAY ONLY: what is saved,
 * compared or sent stays the recorded id.
 */

import { GAP } from './gap'

/** Recorded values that mean "nobody said": a subagent told to inherit, a synthetic turn. */
const UNKNOWN = new Set(['', 'inherit', '<synthetic>'])

/** The aliases a subagent's meta can ask for before any turn says what answered. */
const CLAUDE_ALIAS = /^(?:opus|sonnet|haiku|fable)$/i

const known = (raw: string | null | undefined): string | null => {
  const s = typeof raw === 'string' ? raw.trim() : ''
  return UNKNOWN.has(s.toLowerCase()) ? null : s
}

/** Claude's own name tidied (`opus 5.5`), or null when it is not one of Claude's. */
function claudeName(s: string): string | null {
  if (CLAUDE_ALIAS.test(s)) return s.toLowerCase()
  if (!/^claude-/i.test(s)) return null
  return s
    .replace(/^claude-/i, '')
    .replace(/-\d{8}$/, '')
    .replace(/(\d)-(?=\d)/g, '$1.')
    .replace(/-/g, ' ')
    .toLowerCase()
}

/** Codex's own name tidied (`gpt-6.2-sol` is `sol 6.2`, `gpt-6.2` is `gpt 6.2`), or null when it has any other shape. */
function codexName(s: string): string | null {
  const m = /^gpt-(\d+(?:\.\d+)*)(?:-(astra|sol|terra|luna))?(?:-\d{8})?$/i.exec(s)
  return m ? `${(m[2] ?? 'gpt').toLowerCase()} ${m[1]}` : null
}

const makersName = (s: string): string | null => claudeName(s) ?? codexName(s)

/**
 * A model's name for people. Claude's and Codex's own names lose their prefix
 * and date and get their version back (`claude-opus-5-5` is `opus 5.5`); any
 * other name comes back as recorded. Null when nothing is known.
 */
export function modelName(raw: string | null | undefined): string | null {
  const s = known(raw)
  if (!s) return null
  return makersName(s) ?? s
}

/**
 * What a VIEW filter is kept and compared by: a Codex model under its recorded
 * id, never the name printed for it, so a filter means the same model it
 * always did. Print it with modelWords.
 */
export function modelKey(raw: string | null | undefined): string | null {
  const s = known(raw)
  return s ? (claudeName(s) ?? s) : null
}

/** The same as harNES prints it: a maker's name in capitals (OPUS 5.6, ASTRA 6.2), any other in its own spelling. */
export function modelWords(raw: string | null | undefined): string | null {
  const s = known(raw)
  return s ? (makersName(s)?.toUpperCase() ?? s) : null
}

const EFFORT: Record<string, string> = { low: 'LOW', medium: 'MED', high: 'HIGH', xhigh: 'XHIGH', max: 'MAX' }

/** An effort level for the row: `medium` is MED. An unfamiliar one is shown as recorded. */
export function effortName(raw: string | null | undefined): string | null {
  const s = known(raw)
  if (!s) return null
  return EFFORT[s.toLowerCase()] ?? s
}

export interface RunsOn {
  model?: string | null
  effort?: string | null
  /** Who serves the model, when that is worth saying (not the tool's own). */
  provider?: string | null
}

/**
 * The parts of the line, apart, because the row treats them differently: the
 * model may be cut short, the effort never. `model` already carries the
 * provider in front of it; `full` is everything as recorded, for a tooltip.
 */
export function runsOnParts(r: RunsOn): { model: string | null; full: string | null; effort: string | null } {
  const raw = known(r.model)
  const name = modelWords(raw)
  const provider = known(r.provider)
  const model = [provider, name].filter(Boolean).join(GAP) || null
  const full = [provider, raw].filter(Boolean).join(GAP) || null
  return { model, full, effort: effortName(r.effort) }
}

/** `OPUS 5.5 · MED`, `ollama · qwen3-coder · MED`; whatever is unknown is left out, null when all is. */
export function runsOnLine(r: RunsOn): string | null {
  const p = runsOnParts(r)
  return [p.model, p.effort].filter(Boolean).join(GAP) || null
}

/**
 * THE TIER A MODEL BELONGS TO, by the vendor's own word for it: FABLE, OPUS,
 * SONNET, HAIKU for Claude; ASTRA, SOL, TERRA, LUNA for Codex. The card's
 * model chip prints this and nothing longer - the full id is in its tooltip.
 *
 * NO GUESSING. archetypes.familyFor hashes a name it does not know into some
 * family, because a sprite must have a body; a chip must not, because a word
 * printed under the character is a claim about what is running. An unknown or
 * custom model (`qwen3-coder-local`) has no tier and the chip stays blank.
 *
 * Built in, not read from FAMILY_RULES: that table is open to forks
 * (registerFamilyRule), and a fork's rule says how to DRAW a model, not what
 * its vendor calls it. The patterns are the same ones: Claude's names carry the
 * tier as a word, Codex's as a whole trailing `-astra` / `-sol` / `-terra` /
 * `-luna` segment, so `console` can never claim SOL.
 */
export type ModelTier = 'FABLE' | 'OPUS' | 'SONNET' | 'HAIKU' | 'ASTRA' | 'SOL' | 'TERRA' | 'LUNA'

const TIER_RULES: ReadonlyArray<{ match: RegExp; tier: ModelTier }> = [
  { match: /(?:^|[^a-z])fable(?![a-z])/, tier: 'FABLE' },
  { match: /(?:^|[^a-z])opus(?![a-z])/, tier: 'OPUS' },
  { match: /(?:^|[^a-z])sonnet(?![a-z])/, tier: 'SONNET' },
  { match: /(?:^|[^a-z])haiku(?![a-z])/, tier: 'HAIKU' },
  { match: /-astra(?![a-z0-9])/, tier: 'ASTRA' },
  { match: /-sol(?![a-z0-9])/, tier: 'SOL' },
  { match: /-terra(?![a-z0-9])/, tier: 'TERRA' },
  { match: /-luna(?![a-z0-9])/, tier: 'LUNA' },
]

/** FABLE, SOL, ...; null for an unknown, custom or unrecorded model. */
export function modelTier(raw: string | null | undefined): ModelTier | null {
  const s = known(raw)?.toLowerCase()
  if (!s) return null
  for (const r of TIER_RULES) if (r.match.test(s)) return r.tier
  return null
}

/** What a launch choice of "the agent's own default" is recorded as. */
const AUTO = new Set(['auto', 'default'])

/**
 * THE MODEL A PANE STARTED ON: what it was launched with, or - when it was
 * launched on AUTO, which says nothing - the first model its session reported.
 * The class (BY MODEL) and the model chip's "original" both read this, so a
 * pane switched mid-session keeps its character and says it was switched.
 */
export function originalModel(launch: string | null | undefined, firstSeen: string | null | undefined): string | null {
  const l = known(launch)
  const f = known(firstSeen)
  // A launch alias (`opus`) names a tier, not a model: the first id the session
  // reports in that tier is what the alias resolved to, so that is the start.
  if (l && isAlias(l) && f && modelTier(f) === modelTier(l)) return f
  if (l && !AUTO.has(l.toLowerCase())) return l
  return f
}

/**
 * The id as a model, not as spelled: lower case, without a context-size tag
 * (`[1m]`) or a trailing date stamp (`-20260101`), which name the same model.
 */
function modelId(raw: string): string {
  return raw.trim().toLowerCase().replace(/\[[^\]]*\]$/, '').replace(/-\d{8}$/, '')
}

/** A bare tier word (`opus`, `sonnet`): an alias the agent resolves to whichever model of that tier is current. */
function isAlias(raw: string): boolean {
  const id = modelId(raw)
  return modelTier(id) !== null && /^[a-z]+$/.test(id)
}

/**
 * Is the pane still on the model it started on? ANY change of model id is a
 * switch, inside a tier too (one Opus version to another). Ids are compared as
 * models (see modelId); only a bare alias (`opus`), which names no version, is
 * matched by tier. True when either side is unknown: nothing is known to have
 * changed.
 */
export function sameModel(current: string | null | undefined, original: string | null | undefined): boolean {
  const c = known(current)
  const o = known(original)
  if (!c || !o) return true
  if (isAlias(c) || isAlias(o)) return modelTier(c) === modelTier(o)
  return modelId(c) === modelId(o)
}

/** A recorded model worth keeping as the first one seen: not empty, not `inherit`, not synthetic. */
export function knownModel(raw: string | null | undefined): string | null {
  return known(raw)
}
