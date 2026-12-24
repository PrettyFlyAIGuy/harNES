/**
 * WHAT A START LINE DID, AND WHETHER IT WILL START AT ALL.
 *
 * The CLAUDE START and CODEX START rows used to keep a hand-written list of the
 * flags that turn permission prompts off, and warned in the danger colour when
 * one was typed. Both halves went wrong for the owner: `codex -yolo` (one dash)
 * matched nothing and said nothing, though Codex refuses to start on it, and
 * `--yolo` drew a red line that read as an error. The agents change their flags
 * every few weeks, so any list written here is wrong by the next release.
 *
 * So nothing here knows a flag. Three things replace the list:
 *
 *  - OBSERVED, after the fact. Each agent writes the permission mode it is
 *    running in to its own session record (Claude: a `permission-mode` line;
 *    Codex: `approval_policy` and `sandbox_policy` on every `turn_context`).
 *    harNES reads that for the pane and says what it saw. It says "observed",
 *    never "applied" or "had no effect": the record shows the mode, not which
 *    flag or setting produced it.
 *  - THE CLI'S OWN PARSER, before launch. main runs the agent with the line's
 *    flags and `--help` or `--version`, which parses everything and starts
 *    nothing, and quotes the agent's error when it refuses. A probe that passes
 *    proves little (Claude accepts flags it has never heard of), so a pass says
 *    only that: "accepts this line", never "works", until a pane reports.
 *  - THE HELP TEXT, as advice only: "did you mean" candidates, and an amber
 *    "not listed" for an agent that would not have said so itself. Hidden
 *    aliases (`--yolo` is not in `codex --help`) are why it never blocks.
 *
 * Pure: main runs the processes (main/startProbe) and reads the records.
 */

/* ------------------------------------------------------------------------ *
 * OBSERVED ACCESS
 * ------------------------------------------------------------------------ */

/**
 * The permission mode an agent recorded for its session, in its own words.
 * Claude fills `mode`; Codex fills `approval` and `sandbox`, kept apart because
 * they vary apart (`danger-full-access` with `on-request` is real).
 */
export interface AccessReading {
  mode?: string | null
  approval?: string | null
  sandbox?: string | null
}

export interface AccessView {
  /** Plain words, lower case, for a sentence: "permission prompts off, sandbox off". */
  text: string
  /** More access than the agent's own default: amber in CONFIG, a badge on the card. */
  elevated: boolean
  /** The card's word for it, or null when nothing is worth a badge. */
  badge: string | null
  /** What new panes do, to follow "new Codex panes": "run with permission prompts and sandbox off". */
  phrase: string
}

/** Each mode: its words in a list, and what panes do in it. */
const CLAUDE_MODES: Record<string, [string, string]> = {
  bypassPermissions: ['permission prompts off', 'run with permission prompts off'],
  acceptEdits: ['file edits accepted without asking', 'accept file edits without asking'],
  auto: ['auto mode', 'run in auto mode'],
  plan: ['plan mode', 'start in plan mode'],
  dontAsk: ['no prompts, anything not allowed is refused', 'refuse anything not allowed, without asking'],
  default: ['asks before acting', 'ask before acting'],
  manual: ['asks before acting', 'ask before acting'],
}

const CODEX_APPROVALS: Record<string, [string, string]> = {
  never: ['permission prompts off', 'run with permission prompts off'],
  'on-request': ['asks for permission when needed', 'ask for permission when needed'],
  untrusted: ['asks before untrusted commands', 'ask before untrusted commands'],
  'on-failure': ['asks when a command fails', 'ask when a command fails'],
}

const CODEX_SANDBOXES: Record<string, [string, string]> = {
  'danger-full-access': ['sandbox off', 'run with the sandbox off'],
  'workspace-write': ['sandboxed to the workspace', 'are sandboxed to the workspace'],
  'read-only': ['read-only sandbox', 'run in a read-only sandbox'],
}

/** What a recorded mode means, or null when nothing was recorded. */
export function describeAccess(a: AccessReading | null | undefined): AccessView | null {
  if (!a) return null
  if (a.mode) {
    const elevated = a.mode === 'bypassPermissions'
    const [text, phrase] = CLAUDE_MODES[a.mode] ?? [`permission mode ${a.mode}`, `run in permission mode ${a.mode}`]
    return { text, phrase, elevated, badge: elevated ? 'NO PROMPTS' : null }
  }
  if (!a.approval && !a.sandbox) return null
  const ap = a.approval ? CODEX_APPROVALS[a.approval] ?? [`permission prompts ${a.approval}`, `run with permission prompts ${a.approval}`] : null
  const sb = a.sandbox ? CODEX_SANDBOXES[a.sandbox] ?? [`sandbox ${a.sandbox}`, `run with sandbox ${a.sandbox}`] : null
  const noPrompts = a.approval === 'never' && a.sandbox !== 'read-only'
  const noSandbox = a.sandbox === 'danger-full-access'
  const text = [ap?.[0], sb?.[0]].filter(Boolean).join(', ')
  // WHAT IS OFF IS WHAT IS SAID, in the words Claude's line has. What is still on
  // (a sandbox under no prompts) is in `text`, for the card.
  const phrase = noPrompts && noSandbox ? 'run with permission prompts and sandbox off'
    : noPrompts ? CODEX_APPROVALS['never']![1]
    : noSandbox ? CODEX_SANDBOXES['danger-full-access']![1]
    : [ap?.[1], sb?.[1]].filter(Boolean).join(' and ')
  return { text, phrase, elevated: noPrompts || noSandbox, badge: noPrompts ? 'NO PROMPTS' : noSandbox ? 'NO SANDBOX' : null }
}

/** Claude's mode, from transcript lines: the newest `permission-mode` record. */
export function claudeAccess(lines: Iterable<string>): AccessReading | null {
  let mode: string | null = null
  for (const line of lines) {
    if (!line.includes('"permission-mode"')) continue
    try {
      const d = JSON.parse(line) as { type?: unknown; permissionMode?: unknown }
      if (d.type === 'permission-mode' && typeof d.permissionMode === 'string' && d.permissionMode) mode = d.permissionMode
    } catch {
      // A half-written line at the end of a live file.
    }
  }
  return mode ? { mode } : null
}

/** Codex's mode, from one `turn_context` payload. */
export function codexAccess(payload: Record<string, unknown>): AccessReading | null {
  const approval = typeof payload['approval_policy'] === 'string' ? (payload['approval_policy'] as string) : null
  const sp = payload['sandbox_policy']
  const sandbox = sp && typeof sp === 'object' && typeof (sp as { type?: unknown }).type === 'string'
    ? ((sp as { type: string }).type)
    : typeof sp === 'string' ? sp : null
  return approval || sandbox ? { approval, sandbox } : null
}

/* ------------------------------------------------------------------------ *
 * THE CONFIG ROW'S LINES
 * ------------------------------------------------------------------------ */

/** A launch harNES can tie to its own record, and the mode that record shows. */
export interface StartObservation {
  slot: number
  /** "CODEX", "CLAUDE CODE". */
  agentLabel: string
  /** When the pane's process was started. */
  launchedAt: number
  /** The START line as it was then. */
  line: string
  /** What its record says. Only launches that have reported one are sent. */
  access: AccessReading | null
  /** Seen in an earlier run of harNES, and by no pane of this one yet. */
  before?: boolean
}

/** A launch whose agent quit as it started. */
export interface StartFailure {
  slot: number
  agentLabel: string
  launchedAt: number
  line: string
  /** The exit code, or null for a signal. */
  code: number | null
  /** The first lines it printed, control sequences gone. */
  lines: string[]
  /** Never started: the agent was not found. `lines` says what to do. */
  missing?: boolean
  /** Its pane is still there and says so itself (Session.notStarted): for CONFIG only. */
  kept?: boolean
  /** Never started: its named login could not be prepared. One entry for each login, with every pane it kept from starting. */
  login?: { file: string; slots: number[]; panes: string[] }
}

export type NoteTone = 'neutral' | 'amber' | 'red'
export interface StartLine {
  text: string
  tone: NoteTone
}

/** Two spellings of one line: the same words, whatever the spacing. */
export const sameLine = (a: string, b: string) => a.trim().replace(/\s+/g, ' ') === b.trim().replace(/\s+/g, ' ')

/** Of these launches (newest first), one in the mode most of them ran with; on a tie, the newest. */
export function usualOf(list: readonly StartObservation[]): StartObservation | null {
  const text = (o: StartObservation): string => describeAccess(o.access)?.text ?? ''
  const count = new Map<string, number>()
  for (const o of list) count.set(text(o), (count.get(text(o)) ?? 0) + 1)
  return list.reduce<StartObservation | null>((best, o) => (!best || count.get(text(o))! > count.get(text(best))! ? o : best), null)
}

/** By agent: a line, and what a pane started on it was seen to run with. Saved with the board. */
export type StartSeen = Record<string, { line: string; access: AccessReading }>

/** What a saved board says of it: anything unclear is left out, never guessed. */
export function cleanStartSeen(v: unknown): StartSeen {
  const obj = (x: unknown): Record<string, unknown> | null => (x && typeof x === 'object' && !Array.isArray(x) ? (x as Record<string, unknown>) : null)
  const word = (x: unknown): string | null => (typeof x === 'string' && /^[\w-]{1,40}$/.test(x) ? x : null)
  const out: StartSeen = {}
  for (const id of ['claude', 'codex']) {
    const e = obj(obj(v)?.[id])
    const a = obj(e?.['access'])
    const line = e?.['line']
    if (!a || typeof line !== 'string' || line.length > 1000) continue
    const access: AccessReading = {}
    for (const k of ['mode', 'approval', 'sandbox'] as const) {
      const w = word(a[k])
      if (w) access[k] = w
    }
    if (describeAccess(access)) out[id] = { line, access }
  }
  return out
}

/**
 * IS MY START LINE WORKING? One line, for the row, from the panes started on
 * the line as it stands now (newest first) that have reported a mode. No pane
 * and no time while they agree: with thirty panes on the board those only
 * confuse. A pane is named only when it recorded a different mode from the
 * rest, since the line alone does not explain that. Panes started on an
 * earlier line do not count: the question is about this one. Null while no
 * pane on this line has reported: the probe's line speaks until then.
 */
export function observedLine(list: readonly StartObservation[] | null | undefined, current: string, agent: string): StartLine | null {
  const seen = (list ?? [])
    .filter((o) => sameLine(o.line, current))
    .map((o) => ({ o, view: describeAccess(o.access) }))
    .filter((x): x is { o: StartObservation; view: AccessView } => x.view !== null)
  if (seen.length === 0) return null
  const usualO = usualOf(seen.map((x) => x.o))!
  const usual = seen.find((x) => x.o === usualO)!
  const odd = seen.find((x) => x.view.text !== usual.view.text)
  if (odd) {
    return { text: `P${odd.o.slot} ${odd.o.agentLabel} recorded a different mode (${odd.view.text}), which this line does not explain.`, tone: 'amber' }
  }
  // An earlier run's word is no more than that: the agent's own settings may have changed since.
  return { text: `\u2713 ${usual.o.before ? 'Worked last time' : 'Working'}: new ${agent} panes ${usual.view.phrase}.`, tone: usual.view.elevated ? 'amber' : 'neutral' }
}

/** The startup error, for the row. Red: the agent refused to start. */
export function failureLine(f: StartFailure, current: string): StartLine {
  const earlier = sameLine(f.line, current) ? '' : ' (the earlier line)'
  const said = f.lines[0] ? `: ${f.lines[0]}` : '.'
  const code = f.code === null ? '' : ` with code ${f.code}`
  return { text: `${`P${f.slot} ${f.agentLabel}`} quit as it started${code}${earlier}${said}`, tone: 'red' }
}

/* ------------------------------------------------------------------------ *
 * THE HELP TEXT
 * ------------------------------------------------------------------------ */

export interface HelpFlag {
  /** Every spelling on its line: `-c`, `--config`. */
  names: string[]
  /** `<V>` after it: takes the next word. `[V]`: may. */
  takes: 'none' | 'value' | 'optional'
}

const OPTION_LINE = /^ {1,6}(-{1,2}[A-Za-z0-9][\w-]*(?:, ?-{1,2}[A-Za-z0-9][\w-]*)*)(?:[ =]([<[]))?/

/**
 * The options a `--help` lists. Both CLIs' layouts: Claude's (commander,
 * comma-separated aliases, `[optional]`) and Codex's (clap, `-c, --config
 * <key=value>`, descriptions on the next line). Only the Options section, so a
 * subcommand list or a deeply indented description that starts with a dash is
 * never read as a flag.
 */
export function parseHelp(text: string): HelpFlag[] {
  const out: HelpFlag[] = []
  let inOptions = false
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\s+$/, '')
    if (/^\S.*:$/.test(line)) {
      inOptions = /^options:$/i.test(line)
      continue
    }
    if (!inOptions) continue
    const m = OPTION_LINE.exec(line)
    if (!m) continue
    const names = m[1]!.split(/, ?/)
    out.push({ names, takes: m[2] === '<' ? 'value' : m[2] === '[' ? 'optional' : 'none' })
  }
  return out
}

/**
 * The flag names in a line's words, without their values: `--x=1` is `--x`,
 * and the word after a flag the help says takes a value is skipped. Words that
 * do not start with a dash (values, a prompt) are not flags.
 */
export function flagNames(words: readonly string[], help: readonly HelpFlag[] = []): string[] {
  const takes = new Map<string, HelpFlag['takes']>()
  for (const f of help) for (const n of f.names) takes.set(n, f.takes)
  const out: string[] = []
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!
    if (!/^-{1,2}[A-Za-z]/.test(w)) continue
    const eq = w.indexOf('=')
    const name = eq > 0 ? w.slice(0, eq) : w
    out.push(name)
    if (eq < 0 && takes.get(name) === 'value') i++
  }
  return out
}

/** Flag names the help does not list. Advice only: hidden aliases are real. */
export function unlisted(names: readonly string[], help: readonly HelpFlag[]): string[] {
  const known = new Set(help.flatMap((f) => f.names))
  return [...new Set(names)].filter((n) => !known.has(n))
}

function distance(a: string, b: string): number {
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0]!
    prev[0] = i
    for (let j = 1; j <= b.length; j++) {
      const up = prev[j]!
      prev[j] = Math.min(up + 1, prev[j - 1]! + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1))
      diag = up
    }
  }
  return prev[b.length]!
}

/**
 * The listed flag a typed one most likely meant, or null. A long name with one
 * dash first (`-yolo` for `--yolo`), then the nearest spelling, close enough to
 * be a slip rather than a different flag.
 */
export function suggestFlag(name: string, candidates: Iterable<string>): string | null {
  const list = [...new Set(candidates)]
  if (/^-[A-Za-z][\w-]+$/.test(name) && list.includes(`-${name}`)) return `-${name}`
  const bare = name.replace(/^-+/, '')
  let best: { c: string; d: number } | null = null
  for (const c of list) {
    if (!c.startsWith('--')) continue
    const d = distance(bare, c.slice(2))
    if (!best || d < best.d) best = { c, d }
  }
  if (!best) return null
  const limit = bare.length <= 4 ? 1 : bare.length <= 10 ? 2 : 3
  return best.d > 0 && best.d <= limit ? best.c : null
}

/* ------------------------------------------------------------------------ *
 * THE PROBE
 * ------------------------------------------------------------------------ */

/** A terminal's control sequences out of a CLI's output, and blank lines dropped. */
export function plainLines(text: string): string[] {
  return text
    // eslint-disable-next-line no-control-regex
    .replace(/\x1b\[[0-9;?<>=]*[A-Za-z@`]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[()#][0-9A-Za-z]|\x1b[=>78]/g, '')
    .split(/\r?\n|\r/)
    // eslint-disable-next-line no-control-regex
    .map((l) => l.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '').trim())
    .filter(Boolean)
}

export interface ProbeVerdict {
  /** The CLI refused the line: its own words, one line. */
  error: string | null
  /** The CLI's own "a similar argument exists" when it gave one. */
  tip: string | null
  /** Lines it printed as warnings while accepting the line (Claude's unknown --effort). */
  warnings: string[]
}

/** What a probe's exit and output say. Only a non-zero exit is an error. */
export function readProbe(code: number | null, stdout: string, stderr: string): ProbeVerdict {
  const lines = plainLines(`${stderr}\n${stdout}`)
  const tipLine = lines.map((l) => /similar (?:argument|value|option) exists: '([^']+)'/i.exec(l)).find(Boolean)
  const tip = tipLine ? tipLine[1]! : null
  if (code === 0) {
    return { error: null, tip: null, warnings: plainLines(stderr).filter((l) => /^warning\b/i.test(l)).slice(0, 2) }
  }
  const first = lines.find((l) => /^error\b/i.test(l)) ?? lines[0] ?? (code === null ? 'it did not answer in time' : `it exited with code ${code}`)
  return { error: first, tip, warnings: [] }
}

/** The result main sends for one line. */
export interface StartCheck {
  /** The line that was checked, so a stale answer is never shown against a new line. */
  line: string
  /** The agent refused the line (red), in its own words. */
  error: string | null
  /** "Did you mean --yolo?" for that error, or for an unlisted flag. */
  suggestion: string | null
  /** Advice (amber): flags the help does not list, warnings it printed. */
  notes: string[]
  /**
   * The agent's parser was run on the line and took it. False when nothing was
   * asked (no flags of yours, no binary found, no answer in time), so a line
   * that was never checked is never shown as accepted.
   */
  probed?: boolean
  /** The line's own program was found (main/startCheck agentStart). False: harNES starts the agent's own instead, and that is what was asked. */
  found?: boolean
}

/** The agent will not take this line now, whatever an earlier start on it showed. */
export const refuses = (check: StartCheck | null | undefined, current: string): boolean => !!check?.error && sameLine(check.line, current)

/** observedLine, unless the agent is gone or refuses the line now: what an earlier start showed says nothing then. `found` false: its program is not there, so what panes run with is said, with no tick. */
export function observedNow(list: readonly StartObservation[] | null | undefined, current: string, agent: string, now: { missing: boolean; check: StartCheck | null | undefined; found?: boolean | null }): StartLine | null {
  const seen = now.missing || refuses(now.check, current) ? null : observedLine(list, current, agent)
  return seen && now.found === false ? { ...seen, text: seen.text.replace(/^\u2713 [^:]+: new /, 'New ') } : seen
}

/**
 * The row's lines for a check. A pass reads "accepts this line" (not "works":
 * Claude accepts flags it has never heard of) until a pane started on it has
 * reported, when the observed line takes over (`observed`). None when the
 * line's program is not there: harNES starts another one than the line says.
 */
export function checkLines(check: StartCheck | null | undefined, current: string, agent: string, observed = false): StartLine[] {
  if (!check || !sameLine(check.line, current)) return []
  const out: StartLine[] = []
  if (check.error) {
    const hint = check.suggestion ? ` Did you mean ${check.suggestion}?` : ''
    const said = check.error.replace(/^error:\s*/i, '')
    out.push({ text: `${agent} will not start with this line: ${said}.${hint}`.replace(/\.\./g, '.'), tone: 'red' })
    return out
  }
  if (check.probed && !observed && check.found !== false) out.push({ text: `\u2713 ${agent} accepts this line. A new pane shows what it allows.`, tone: 'neutral' })
  for (const n of check.notes) out.push({ text: n, tone: 'amber' })
  return out
}
