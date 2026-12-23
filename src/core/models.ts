/**
 * Which models and effort levels an agent can be launched on - ASKED OF THE
 * AGENT, never written down here.
 *
 * The lists used to be constants in each adapter, and a constant is out of date
 * the day a model ships: Codex offered `gpt-5-codex, gpt-5, o3` long after the
 * CLI itself had moved on to the GPT-6 line. So the lists come from the agents:
 *
 * - CODEX publishes its catalogue through the app server's `model/list` - the
 *   same list its own `/model` picker shows, with the effort levels each model
 *   takes. main/models asks it; this file reads the answer.
 * - CLAUDE CODE publishes no list, but it does not need one: its model names
 *   are ALIASES (`opus`, `sonnet`, ...) that always mean the newest model in
 *   that family, so the adapter's short list never goes stale. Its effort
 *   levels are printed by `claude --help`, and read from there.
 *
 * Pure: everything here takes text or parsed JSON. Spawning the agents is
 * main/models; this is what makes their answers safe to show and to launch on.
 */

/** "Let the agent decide" - passes no flag, so the agent's own config applies. */
export const AUTO = 'auto'

export interface ModelOption {
  /** What the CLI is launched with: `--model <id>` / `-m <id>`. */
  id: string
  /** The agent's own name for it, for a tooltip. */
  label: string
  /** The effort levels this model takes. Empty when the agent did not say. */
  efforts: string[]
  /** What the agent picks for this model when told nothing. */
  defaultEffort: string | null
}

export interface AgentModels {
  models: ModelOption[]
  /** Effort levels for a model that does not list its own (all of Claude's). */
  efforts: string[]
  /**
   * WHAT AUTO MEANS RIGHT NOW: the model and effort the agent's own config
   * will pick. Shown beside AUTO, because "auto" alone hides the one fact
   * worth knowing - a Codex config that says `low` makes every Codex reviewer
   * a low-effort one, and nothing on screen said so.
   */
  auto: { model: string | null; effort: string | null }
  /** Answered by the agent this run, rather than the adapter's fallback. */
  live: boolean
}

/** Per agent id. An agent missing from it falls back to its adapter's list. */
export type ModelCatalog = Record<string, AgentModels>

/**
 * A model or effort name safe to put on a command line.
 *
 * Every name either agent uses is a short token - `gpt-6.1-sol`, `opus[1m]`,
 * `xhigh` - and anything else is refused rather than escaped: an effort is
 * spliced into a Codex `-c key="value"` override, where a quote would be
 * config injection rather than a typo.
 */
export function isToken(v: unknown): v is string {
  return typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:[\]-]{0,63}$/.test(v)
}

/**
 * Codex's `model/list` answer, as options.
 *
 * Hidden models are dropped - Codex hides them from its own picker - and
 * anything malformed is skipped rather than failing the whole list, because
 * one odd entry is no reason to lose the other six.
 */
export function codexModels(result: unknown): ModelOption[] {
  const data = (result as { data?: unknown } | null)?.data
  if (!Array.isArray(data)) return []
  const out: ModelOption[] = []
  for (const raw of data) {
    const m = raw as Record<string, unknown>
    if (!m || m['hidden'] === true) continue
    const id = m['model'] ?? m['id']
    if (!isToken(id) || out.some((o) => o.id === id)) continue
    const efforts = Array.isArray(m['supportedReasoningEfforts'])
      ? (m['supportedReasoningEfforts'] as unknown[])
          .map((e) => (e as { reasoningEffort?: unknown } | null)?.reasoningEffort)
          .filter(isToken)
      : []
    const label = typeof m['displayName'] === 'string' && m['displayName'] ? (m['displayName'] as string) : id
    const dflt = m['defaultReasoningEffort']
    out.push({ id, label, efforts, defaultEffort: isToken(dflt) ? dflt : null })
  }
  return out
}

/**
 * The model Codex marks as its default, for AUTO's label when config.toml does
 * not name one. Hidden or not: it is what Codex launches on either way.
 */
export function codexDefaultModel(result: unknown): string | null {
  const data = (result as { data?: unknown } | null)?.data
  if (!Array.isArray(data)) return null
  const m = data.find((x) => (x as Record<string, unknown> | null)?.['isDefault'] === true) as Record<string, unknown> | undefined
  const id = m?.['model'] ?? m?.['id']
  return isToken(id) ? id : null
}

/**
 * The effort levels `claude --help` lists for `--effort`.
 *
 * Read from the installed CLI's own help so a level added in a later release
 * turns up here without anyone editing this file. Empty when the flag is not
 * there at all - an older CLI - which hides the EFFORT choice rather than
 * offering a flag that would stop the console starting.
 */
export function claudeEfforts(help: string): string[] {
  const m = /--effort\b[^\n]*(?:\n(?!\s*-)[^\n]*)*/.exec(help ?? '')
  if (!m) return []
  const list = /\(([^)]*)\)/.exec(m[0])
  if (!list) return []
  return list[1]!
    .split(',')
    .map((s) => s.trim())
    .filter(isToken)
}

/**
 * A top-level string from a TOML file - enough to read `model` and
 * `model_reasoning_effort` out of Codex's config.toml.
 *
 * Not a TOML parser, deliberately: only keys before the first [table] are
 * top-level, and those two are plain strings. A key set inside a profile table
 * is a different setting and is not read.
 */
export function tomlTopString(toml: string, key: string): string | null {
  for (const line of (toml ?? '').split('\n')) {
    const t = line.trim()
    if (t.startsWith('[')) return null
    const m = /^([A-Za-z0-9_.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')\s*(?:#.*)?$/.exec(t)
    if (m && m[1] === key) return m[2] ?? m[3] ?? null
  }
  return null
}

/** AUTO first, then what this agent offers: the live list, or the adapter's. */
export function modelChoices(catalog: ModelCatalog | null | undefined, agentId: string, fallback: readonly string[]): string[] {
  const live = catalog?.[agentId]
  const ids = live && live.models.length > 0 ? live.models.map((m) => m.id) : [...fallback]
  return [AUTO, ...ids.filter((id) => id !== AUTO)]
}

/**
 * AUTO first, then the effort levels this model takes.
 *
 * A model that lists its own levels is the authority - Codex's models differ,
 * some stopping at `max` and some going on to `ultra`. AUTO as the model asks
 * about the model AUTO resolves to, when that is known.
 */
export function effortChoices(catalog: ModelCatalog | null | undefined, agentId: string, model: string): string[] {
  const live = catalog?.[agentId]
  if (!live) return [AUTO]
  const resolved = model === AUTO ? live.auto.model : model
  const own = live.models.find((m) => m.id === resolved)?.efforts ?? []
  return [AUTO, ...(own.length > 0 ? own : live.efforts)]
}

/**
 * What a remembered or offered choice launches as: a token, or null for AUTO.
 *
 * Unknown-but-well-formed names are KEPT. A list that failed to load this run
 * is not evidence that a model stopped existing, and launching on the name you
 * chose is better than quietly launching on something else.
 */
export function launchChoice(v: unknown): string | null {
  return isToken(v) && v !== AUTO ? v : null
}

/** A summon's remembered MODEL and EFFORT for one agent. */
export interface PartnerChoice {
  model: string
  effort: string
}

/** The remembered choices, cleaned: AUTO for anything unusable. */
export function cleanPartnerChoices(v: unknown): Record<string, PartnerChoice> {
  const out: Record<string, PartnerChoice> = {}
  if (!v || typeof v !== 'object' || Array.isArray(v)) return out
  for (const [agentId, raw] of Object.entries(v as Record<string, unknown>)) {
    if (!isToken(agentId) || !raw || typeof raw !== 'object') continue
    const c = raw as Record<string, unknown>
    out[agentId] = {
      model: isToken(c['model']) ? (c['model'] as string) : AUTO,
      effort: isToken(c['effort']) ? (c['effort'] as string) : AUTO,
    }
  }
  return out
}
