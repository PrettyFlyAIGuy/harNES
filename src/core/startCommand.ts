/**
 * THE START COMMAND: what harNES runs when it starts an agent.
 *
 * CONFIG ▸ SESSIONS has a row per agent, CLAUDE START and CODEX START, holding
 * the command line typed the way you would type it in a terminal:
 * `claude --dangerously-skip-permissions`. harNES still adds what it needs
 * (the session id, resume, the model, a summon's capabilities), and where your
 * flags and its own would collide, its own win and the row says which of
 * yours was left out.
 *
 * NEVER A SHELL. The line is split into words here (quotes honoured), and the
 * words are handed to the process directly, so `|`, `;`, `&&`, `>` and `$VAR`
 * cannot work; a line that uses them is refused rather than half-run.
 *
 * Pure: main decides whether the binary is on PATH (see main/startCheck) and
 * the adapters say which flags are theirs (agents/types StartRules).
 */

/** One flag (by any of its names), whether it takes a value, and why harNES keeps it. */
export interface FlagRule {
  names: readonly string[]
  value: boolean
  why: string
  /** Only when its value starts with this: Codex's `-c model_reasoning_effort=…`, not every `-c`. */
  valuePrefix?: string
  /** Only with one of these values: Claude's `--permission-mode auto`, not `plan`. */
  values?: readonly string[]
  /** Takes every word up to the next flag: `--allowedTools Bash Edit`. */
  many?: boolean
}

/** What an adapter says about its own command line. */
export interface StartRules {
  /** The binary harNES runs when nothing else is set. */
  binary: string
  /**
   * Flags harNES always decides. `value`: the flag takes the next word (or
   * `=value`). `why`: the row's note, short ("harNES names the session").
   */
  owned: ReadonlyArray<FlagRule>
  /**
   * Flags harNES decides only on a launch that sets them (a model chosen in
   * CONFIG, a summon's read-only): yours stand otherwise.
   */
  sometimes: ReadonlyArray<FlagRule>
  /**
   * Flags of yours that turn approvals or the sandbox off, dropped from a launch
   * that must be read-only (a summon's reviewer): a flag typed for your own
   * panes must not undo the promise the SUMMON window makes. Any
   * `--dangerously-…` flag is dropped there without being listed.
   */
  unsafe?: ReadonlyArray<FlagRule>
  /**
   * HOW TO ASK THE AGENT WHETHER A LINE WILL START, without starting it: the
   * words that go before and after your flags so that its own parser reads
   * them all and then prints help or a version instead of opening a session.
   * Where the word goes matters: Claude's `--help` first can never be taken
   * as a flag's value, and Codex reads `--version` the moment it meets it, so
   * it goes last. See core/startFlags and main/startProbe.
   */
  probe?: { before: readonly string[]; after: readonly string[] }
  /** For the row's lines: "Claude", "Codex". */
  name: string
  /** What the user installs: "Claude Code". Absent: the name. */
  product?: string
}

/**
 * THE AGENT ITSELF IS NOT ON THIS MAC, as far as harNES can find: which one, and
 * what to do. `pending`: the user's shell has not finished starting, so it may
 * only be missing so far.
 */
export function missingAgentText(rules: Pick<StartRules, 'binary' | 'name' | 'product'>, pending: boolean): string {
  const product = rules.product ?? rules.name
  return pending
    ? `Your shell is still starting, so harNES has not found ${product} yet. Try again in a few\u00a0seconds.`
    : `${product} was not found. Install it, or put its full path in CONFIG \u25b8 SESSIONS \u25b8 ${rules.binary.toUpperCase()}\u00a0COMMAND.`
}

/**
 * A pane whose named login has no usable folder is not started: on any other
 * login it would work with another account and its permissions. `code` is the
 * system's word for what went wrong.
 */
export function loginStopText(login: string, code: string | undefined): string {
  const why: Record<string, string> = {
    ENOSPC: 'the disk is full', EDQUOT: 'the disk is full', EACCES: 'harNES has no access to it', EPERM: 'harNES has no access to it',
    EROFS: 'its disk can only be read', EEXIST: 'something else is in its place', ENOTDIR: 'something else is in its place', ENOENT: 'it leads to a folder that is not there',
  }
  return `The folder of the login ${login.toUpperCase()} can't be used: ${why[code ?? ''] ?? `macOS says ${code ?? 'no more than that'}`}. Nothing was started, and no other login was used\u00a0instead.`
}

export interface ParsedStart {
  /** The binary to run. */
  binary: string
  /** Your flags, harNES's always-owned ones and any leading subcommand removed. */
  flags: string[]
  /** Why words were left out, one line each, for the row. */
  ignored: string[]
  /** Problems that stop the line being used at all; harNES falls back to its default. */
  errors: string[]
}

const SHELL_ONLY = /^(?:\||\|\||&&?|;|>>?|<<?|2>&1|&>)$/

/**
 * A command line split into words, as a POSIX shell would split it, without
 * running anything: whitespace separates, 'single quotes' are literal, "double
 * quotes" keep backslash escapes for \" \\ \$ \`, and a backslash outside quotes
 * escapes the next character. An unclosed quote is an error.
 */
export function shellWords(line: string): { words: string[]; error: string | null; operators: string[]; vars: boolean } {
  const words: string[] = []
  const operators: string[] = []
  let vars = false
  let cur = ''
  let inWord = false
  let quoted = false
  let i = 0
  const push = () => {
    if (inWord) {
      if (!quoted && SHELL_ONLY.test(cur)) operators.push(cur)
      words.push(cur)
    }
    cur = ''
    inWord = false
    quoted = false
  }
  while (i < line.length) {
    const c = line[i]!
    if (c === "'") {
      const end = line.indexOf("'", i + 1)
      if (end < 0) return { words, error: 'A single quote is not closed.', operators, vars }
      cur += line.slice(i + 1, end)
      inWord = true
      quoted = true
      i = end + 1
      continue
    }
    if (c === '"') {
      let j = i + 1
      let s = ''
      for (; j < line.length && line[j] !== '"'; j++) {
        if (line[j] === '\\' && j + 1 < line.length && '"\\$`'.includes(line[j + 1]!)) {
          s += line[++j]
          continue
        }
        if (line[j] === '$') vars = true
        s += line[j]
      }
      if (j >= line.length) return { words, error: 'A double quote is not closed.', operators, vars }
      cur += s
      inWord = true
      quoted = true
      i = j + 1
      continue
    }
    if (c === '\\' && i + 1 < line.length) {
      cur += line[i + 1]
      inWord = true
      i += 2
      continue
    }
    if (/\s/.test(c)) {
      push()
      i++
      continue
    }
    if (c === '$' || c === '`') vars = true
    cur += c
    inWord = true
    i++
  }
  push()
  return { words, error: null, operators, vars }
}

const matches = (word: string, names: readonly string[]): string | null => {
  for (const n of names) if (word === n || word.startsWith(`${n}=`)) return n
  return null
}

/**
 * The rule `words[i]` is an instance of, and how many words it spans (the
 * flag, and its value when that is the next word). Null when it is not.
 */
function flagAt(words: readonly string[], i: number, rule: FlagRule, glued = false): { name: string; width: number } | null {
  const w = words[i]!
  // `glued`: a short flag with its value stuck to it, `-anever`, which Codex takes.
  const stuck = glued && rule.value ? rule.names.find((n) => /^-[A-Za-z]$/.test(n) && w.startsWith(n) && w.length > 2 && w[2] !== '=') : undefined
  const name = stuck ?? matches(w, rule.names)
  if (!name) return null
  const joined = w.length > name.length
  const value = joined ? w.slice(name.length + (stuck ? 0 : 1)) : rule.value ? words[i + 1] ?? '' : ''
  if (rule.valuePrefix && !value.startsWith(rule.valuePrefix)) return null
  if (rule.values && !rule.values.includes(value)) return null
  let width = rule.value && !joined && i + 1 < words.length ? 2 : 1
  if (rule.many) while (i + width < words.length && !words[i + width]!.startsWith('-')) width++
  return { name, width }
}

/**
 * READ A START LINE. Empty or blank is the default binary with no flags. The
 * binary keeps whatever was typed (a path, another name); whether it can be
 * found is main's question.
 */
export function parseStart(line: string | null | undefined, rules: StartRules): ParsedStart {
  const out: ParsedStart = { binary: rules.binary, flags: [], ignored: [], errors: [] }
  const text = (line ?? '').trim()
  if (!text) return out
  const split = shellWords(text)
  if (split.error) return { ...out, errors: [split.error] }
  if (split.operators.length) {
    return { ...out, errors: [`harNES runs the command directly, not through a shell, so ${[...new Set(split.operators)].join(' ')} cannot work.`] }
  }
  if (split.vars) return { ...out, errors: ['harNES runs the command directly, not through a shell, so $ and ` are not expanded.'] }
  const [binary, ...rest] = split.words
  if (!binary) return out
  out.binary = binary
  let words = rest
  // A leading word that is not a flag is a subcommand (`codex exec`) or a
  // prompt; either way it is not the interactive agent harNES starts.
  if (words[0] !== undefined && !words[0].startsWith('-')) {
    out.ignored.push(`${words[0]}: harNES starts the agent itself, with no subcommand or prompt.`)
    words = words.slice(1)
  }
  for (let i = 0; i < words.length; i++) {
    const hit = rules.owned.map((o) => ({ o, at: flagAt(words, i, o) })).find((x) => x.at)
    if (hit) {
      out.ignored.push(`${hit.at!.name}: ${hit.o.why}`)
      i += hit.at!.width - 1
      continue
    }
    out.flags.push(words[i]!)
  }
  return out
}

/**
 * YOUR FLAGS AND harNES'S, ONE LIST. harNES's own args go last and win: a
 * flag of yours that names one harNES set on this launch (from `sometimes`) is
 * dropped, value and all. So, on a `readOnly` launch, is any that turns
 * approvals or the sandbox off. Returns what to run and what was dropped.
 */
export function mergeStart(start: ParsedStart, harnesArgs: readonly string[], rules: StartRules, readOnly = false): { args: string[]; dropped: string[] } {
  // The rules harNES's own args use on this launch.
  const used = rules.sometimes.filter((r) => harnesArgs.some((_, i) => flagAt(harnesArgs, i, r)))
  const args: string[] = []
  const dropped: string[] = []
  for (let i = 0; i < start.flags.length; i++) {
    const w = start.flags[i]!
    const hit = used.map((r) => flagAt(start.flags, i, r, readOnly)).find(Boolean)
      ?? (readOnly
        ? (rules.unsafe ?? []).map((r) => flagAt(start.flags, i, r, true)).find(Boolean)
          ?? (/^--(?:allow-)?dangerously-/.test(w) ? { name: w.split('=')[0]!, width: 1 } : null)
        : null)
    if (hit) {
      dropped.push(hit.name)
      i += hit.width - 1
      continue
    }
    args.push(start.flags[i]!)
  }
  return { args: [...args, ...harnesArgs], dropped }
}

/**
 * The row's lines under a start command: what was left out. What the agent
 * thinks of the line, and what a pane ran with, are core/startFlags'.
 */
export function startNotes(start: ParsedStart, rules: StartRules, found: boolean | null, missing = false): string[] {
  const notes: string[] = []
  for (const e of start.errors) notes.push(`${e} harNES starts plain ${rules.binary}.`)
  if (found === false && !missing && start.errors.length === 0 && start.binary !== rules.binary) {
    // A path is not looked up on the PATH: nothing is there.
    notes.push(`${start.binary.includes('/') ? `There is no program at ${start.binary}` : `${start.binary} is not on your PATH`}, so harNES starts ${rules.binary}.`)
  }
  for (const i of start.ignored) notes.push(`Left out ${i}`)
  for (const r of rules.sometimes) {
    const hit = start.flags.map((_, i) => flagAt(start.flags, i, r)).find(Boolean)
    if (hit) notes.push(`${hit.name}: ${r.why}`)
  }
  return notes
}
