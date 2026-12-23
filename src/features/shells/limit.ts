/**
 * A COMMAND'S OWN TIME LIMIT: the outer `timeout N` a command is wrapped in,
 * when that wrapper is what decides the command's final exit status.
 *
 * `timeout` exits 124 when its limit fires. A background shell that exits 124
 * about N after it started, under an outer `timeout N`, ended as planned (`timeout 8h python3 -m
 * http.server`, 124 after eight hours). It is not a failure, and the window says TIME LIMIT
 * instead.
 *
 * Only a wrapper this file can see is taken, never a guess:
 *  - The wrapper must be a plain command in the LAST statement, as one of the
 *    links of an `&&` chain (whose failing link sets the status). A pipeline,
 *    an `||`, a subshell, a group, or a trailing `&` gives up: the status may
 *    come from somewhere else.
 *  - Inside quotes it is not a command (`bash -c "timeout 5m x"`), so it is
 *    not taken.
 *  - Nested wrappers (`timeout 1h timeout 5m x`) fire at the smallest limit.
 *  - `--preserve-status` hands the command's own status on: not taken.
 *  - Two wrappers in one chain: not taken, the 124 could be either's.
 */

export interface TimeLimit {
  /** The limit, in seconds. */
  seconds: number
  /** `-k`: how long after the limit a KILL may follow. */
  killAfter: number
  /** As written: "timeout 8h". */
  text: string
  /**
   * The command this wrapper (the one that fires first) signals when it
   * fires, as written in the call: its first word after the limit
   * (`python3` in `timeout 8h python3 -m http.server`; `timeout` for the
   * outer one of `timeout 5m timeout 1h x`). GNU `timeout -v` names it.
   */
  target: string
}

type Tok = { op: string } | { word: string; plain: boolean }

/** Words and operators at the top level. Null when the command cannot be split with confidence. */
function tokens(cmd: string): Tok[] | null {
  const out: Tok[] = []
  let i = 0
  let word = ''
  let inWord = false
  let plain = true
  const flush = () => {
    if (inWord) out.push({ word, plain })
    word = ''
    inWord = false
    plain = true
  }
  while (i < cmd.length) {
    const c = cmd[i]!
    if (c === '\\') {
      if (cmd[i + 1] === '\n') {
        i += 2
        continue
      }
      word += cmd[i + 1] ?? ''
      inWord = true
      plain = false
      i += 2
      continue
    }
    if (c === "'") {
      const end = cmd.indexOf("'", i + 1)
      if (end < 0) return null
      word += cmd.slice(i + 1, end)
      inWord = true
      plain = false
      i = end + 1
      continue
    }
    if (c === '"') {
      let j = i + 1
      let s = ''
      while (j < cmd.length && cmd[j] !== '"') {
        if (cmd[j] === '\\' && j + 1 < cmd.length) {
          s += cmd[j + 1]
          j += 2
        } else {
          s += cmd[j]
          j += 1
        }
      }
      if (j >= cmd.length) return null
      word += s
      inWord = true
      plain = false
      i = j + 1
      continue
    }
    if (c === '$' && (cmd[i + 1] === '(' || cmd[i + 1] === '{')) {
      // A substitution is part of the word it is in; its insides are not this command's.
      const open = cmd[i + 1]!
      const close = open === '(' ? ')' : '}'
      let depth = 0
      let j = i + 1
      for (; j < cmd.length; j++) {
        if (cmd[j] === open) depth += 1
        else if (cmd[j] === close && --depth === 0) break
      }
      if (j >= cmd.length) return null
      word += cmd.slice(i, j + 1)
      inWord = true
      plain = false
      i = j + 1
      continue
    }
    if (c === '`') {
      const end = cmd.indexOf('`', i + 1)
      if (end < 0) return null
      word += cmd.slice(i, end + 1)
      inWord = true
      plain = false
      i = end + 1
      continue
    }
    if (c === '#' && !inWord) {
      const nl = cmd.indexOf('\n', i)
      i = nl < 0 ? cmd.length : nl
      continue
    }
    if (c === ' ' || c === '\t') {
      flush()
      i += 1
      continue
    }
    // `2>&1`, `&>log`, `>&2`: a redirection, not a background or a link.
    if (c === '&' && (cmd[i - 1] === '>' || cmd[i - 1] === '<' || (cmd[i + 1] === '>' && cmd[i + 2] !== '&'))) {
      word += c
      inWord = true
      i += 1
      continue
    }
    const two = cmd.slice(i, i + 2)
    if (two === '&&' || two === '||' || two === '|&' || two === ';;') {
      flush()
      out.push({ op: two })
      i += 2
      continue
    }
    if (c === ';' || c === '|' || c === '&' || c === '\n' || c === '(' || c === ')' || c === '{' || c === '}') {
      // Braces only as their own word: `{a,b}` inside a word is brace expansion.
      if ((c === '{' || c === '}') && inWord) {
        word += c
        i += 1
        continue
      }
      flush()
      out.push({ op: c })
      i += 1
      continue
    }
    // Redirections stay words of their own; they do not change whose status it is.
    word += c
    inWord = true
    i += 1
  }
  flush()
  return out
}

/** "8h" in seconds, or null. 0 means no limit: null. */
function duration(s: string): number | null {
  const m = /^(\d+(?:\.\d+)?)([smhd]?)$/.exec(s)
  if (!m) return null
  const n = Number(m[1]) * ({ '': 1, s: 1, m: 60, h: 3600, d: 86400 } as Record<string, number>)[m[2]!]!
  return n > 0 ? n : null
}

const ASSIGN = /^[A-Za-z_][A-Za-z0-9_]*=/

/** The limit of `timeout … cmd` from its words, or null. Nested wrappers take the smallest. */
function wrapper(words: Array<{ word: string; plain: boolean }>): TimeLimit | null {
  let k = 0
  while (k < words.length && words[k]!.plain && ASSIGN.test(words[k]!.word)) k += 1
  while (k < words.length && words[k]!.plain && (words[k]!.word === 'exec' || words[k]!.word === 'nohup')) k += 1
  const head = words[k]
  if (!head || !head.plain || (head.word !== 'timeout' && head.word !== 'gtimeout')) return null
  k += 1
  let killAfter = 0
  for (; k < words.length; k++) {
    const w = words[k]!.word
    if (w === '--') {
      k += 1
      break
    }
    if (!w.startsWith('-') || w === '-') break
    if (w === '--preserve-status') return null
    if (w === '--foreground' || w === '-v' || w === '--verbose') continue
    if (w === '-s' || w === '--signal') {
      k += 1
      continue
    }
    if (w.startsWith('--signal=') || /^-s.+/.test(w)) continue
    if (w === '-k' || w === '--kill-after') {
      killAfter = duration(words[k + 1]?.word ?? '') ?? 0
      k += 1
      continue
    }
    const ka = /^(?:--kill-after=|-k)(.+)$/.exec(w)
    if (ka) {
      killAfter = duration(ka[1]!) ?? 0
      continue
    }
    return null // An option not known here: not a wrapper read with confidence.
  }
  const limitWord = words[k]
  const seconds = limitWord ? duration(limitWord.word) : null
  if (seconds === null || k + 1 >= words.length) return null
  const text = `timeout ${limitWord!.word}`
  const inner = wrapper(words.slice(k + 1))
  if (inner && inner.seconds < seconds) return { ...inner, killAfter: Math.max(inner.killAfter, killAfter) }
  return { seconds, killAfter, text, target: words[k + 1]!.word }
}

/** The outer `timeout` that decides this command's exit status, or null. */
export function timeLimitOf(command: string): TimeLimit | null {
  if (!command.includes('timeout')) return null
  const toks = tokens(command)
  if (!toks) return null
  // Statements, split on ; and newlines. A trailing & backgrounds the last one: give up.
  const statements: Tok[][] = [[]]
  for (const t of toks) {
    if ('op' in t && (t.op === ';' || t.op === '\n' || t.op === '&')) {
      if (t.op === '&') statements.push([{ op: '&' }])
      statements.push([])
    } else statements[statements.length - 1]!.push(t)
  }
  while (statements.length && statements[statements.length - 1]!.length === 0) statements.pop()
  const last = statements[statements.length - 1]
  if (!last || last.length === 0 || last.some((t) => 'op' in t && t.op === '&')) return null
  // Its && links. Anything else at this level means the status may come from elsewhere.
  const links: Array<Array<{ word: string; plain: boolean }>> = [[]]
  for (const t of last) {
    if ('op' in t) {
      if (t.op !== '&&') return null
      links.push([])
    } else links[links.length - 1]!.push(t)
  }
  const limits = links.map(wrapper)
  const found = limits.filter((l): l is TimeLimit => l !== null)
  return found.length === 1 ? found[0]! : null
}

/**
 * THE OUTER WRAPPER'S OWN `timeout -v` LINE, LAST IN THE OUTPUT:
 * the output's last lines before Claude Code's end mark are GNU timeout's
 * "sending signal ... to command 'X'" (one, or TERM then KILL), each naming
 * the command this wrapper signals (limit.target; quoted 'X' or ‘X’ by the locale). A line naming
 * another command is some inner wrapper's (`timeout 1h ./check` whose
 * `./check` runs `timeout -v 1 sleep 5`: the line names `sleep`), and a line
 * with more output after it was not the output's final write, so its time is
 * not known here: neither counts (the final-write rule decides, core
 * limitProof). Being last makes the file's final write that line's time,
 * which core then requires at or after the limit fell due.
 */
export function firedLast(tail: string, limit: TimeLimit | null): boolean {
  if (!limit) return false
  const body = tail.replace(/(?:^|\n)\[(?:exited with code -?\d+|killed|process exited while detached[^\]\n]*)\]\s*$/, '')
  const lines = body.split('\n').map((x) => x.replace(/\r$/, '')).filter((x) => x.trim() !== '')
  const quoted = [`'${limit.target}'`, `\u2018${limit.target}\u2019`, `"${limit.target}"`, limit.target]
  // The last lines, back to the first that is not a wrapper line (TERM, then KILL after `-k`): each names it.
  let named = false
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = /^g?timeout: sending signal [A-Z0-9]+ to command (.+?)\s*$/.exec(lines[i]!)
    if (!m) break
    if (!quoted.includes(m[1]!)) return false
    named = true
  }
  return named
}

/**
 * EXIT 124 AT ITS OWN LIMIT: the run reached the wrapper's limit. Needed for
 * TIME LIMIT, not enough alone (see LIMIT_FIRED). A 124 before the
 * limit is the command's own failure (`timeout 1s` and an immediate 124 is not
 * the wrapper's), and one long after it is not this wrapper's either.
 *
 * The span measured runs from the call to the notice, both outside the run
 * itself, so it is never shorter than the run: the early tolerance is only
 * for clock rounding, proportional to the limit and small (0.2%: 58 s of 8 h,
 * 2 ms of 1 s).
 */
export function endedAtLimit(limit: TimeLimit | null, exitCode: number | null, startedAt: number | null, endedAt: number | null): boolean {
  if (!limit || exitCode !== 124 || startedAt === null || endedAt === null) return false
  const ran = (endedAt - startedAt) / 1000
  const early = limit.seconds * 0.002
  const late = limit.killAfter + Math.max(120, limit.seconds * 0.02)
  return ran >= limit.seconds - early && ran <= limit.seconds + late
}

/**
 * THE CALL'S LAST COMMAND IS THE WRAPPER, started at once (round 4, owner's
 * rule for TIME LIMIT): `timeout`/`gtimeout` (after any variable
 * assignments, `exec` or `nohup`) is the last command, nothing follows it,
 * and everything before it is only `cd <path> &&`, `export VAR=value &&` or
 * plain `VAR=value` steps: instant, never 124, and a failed `cd` ends the
 * chain with its own code. Any other prefix (`npm i && timeout ...`, `;`, a
 * pipe, `||`, a subshell, `bash -c`, a script) leaves the limit's start
 * unknown: not taken.
 */
export function outerTimeLimitOf(command: string): TimeLimit | null {
  if (!command.includes('timeout')) return null
  const toks = tokens(command.trim())
  if (!toks || toks.length === 0) return null
  const links: Array<Array<{ word: string; plain: boolean }>> = [[]]
  for (const t of toks) {
    if ('op' in t) {
      if (t.op !== '&&') return null
      links.push([])
    } else links[links.length - 1]!.push(t)
  }
  const last = links.pop()!
  for (const l of links) if (!instantStep(l)) return null
  return wrapper(last)
}

/** `cd <path>`, `export VAR=value ...`, or `VAR=value ...`: a step that takes no time and never exits 124. */
function instantStep(words: Array<{ word: string; plain: boolean }>): boolean {
  if (words.length === 0) return false
  const head = words[0]!
  if (head.plain && head.word === 'cd') return words.length === 2
  const rest = head.plain && head.word === 'export' ? words.slice(1) : words
  return rest.length > 0 && rest.every((w) => ASSIGN.test(w.word) && !/[$`]/.test(w.word))
}

/** How long after the limit fell due (plus any `-k` grace) the producer's end may still be the wrapper's. */
export const LIMIT_LATE_MS = 60_000

/**
 * EXIT 124 AND THE RUN REACHED ITS LIMIT: the producer's own end time (its
 * notice, or the output's final write) is at or after the launch result +
 * D (the latest moment the limit can have fallen due: the process started
 * before its result was written) and no more than LIMIT_LATE_MS after the
 * launch call + D + the `-k` grace. An end before the limit fell due is the
 * command's own 124. Any time missing: not proven.
 */
export function reachedLimit(limit: TimeLimit | null, exitCode: number | null, calledAt: number | null, resultAt: number | null, endedAt: number | null): boolean {
  if (!limit || exitCode !== 124 || calledAt === null || resultAt === null || endedAt === null) return false
  const d = limit.seconds * 1000
  return endedAt >= resultAt + d && endedAt <= calledAt + d + limit.killAfter * 1000 + LIMIT_LATE_MS
}
