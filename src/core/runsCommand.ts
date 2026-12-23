/**
 * WHICH PROCESS RUNS A COMMAND CLAUDE CODE LAUNCHED, by the process's own command line and birth. Used for monitors, and
 * for what is too young for its process to have been found by the file it writes. Pure.
 */

/**
 * A command as `ps -axww -o command=` shows it inside Claude Code's
 * `eval '<command>'`: each single quote written `'\''` (or `'"'"'`, as some
 * Claude Code builds write it: seen on this machine 2026-12-11), and each
 * control character (a newline, a tab) as a backslash and three octal digits
 * (as ps prints them, 2026-12-11). Bytes past ASCII as they are, or as octal.
 */
function psForms(command: string): string[] {
  const ctl = (c: string) => '\\' + c.charCodeAt(0).toString(8).padStart(3, '0')
  const out = new Set<string>()
  for (const q of ["'\\''", `'"'"'`]) {
    const plain = command.replace(/'/g, q).replace(/[\x00-\x1f\x7f]/g, ctl)
    const octal = [...new TextEncoder().encode(plain)].map((b) => (b >= 0x80 ? '\\' + b.toString(8).padStart(3, '0') : String.fromCharCode(b))).join('')
    out.add(plain)
    out.add(octal)
  }
  return [...out]
}

/**
 * A SIMPLE COMMAND'S ARGUMENTS, as the shell would split it: words split on
 * blanks, single and double quotes and backslashes removed. Null for anything
 * whose arguments the shell would make otherwise (an operator, a redirect, an
 * expansion, a glob, a subshell, a newline): such a command never runs as one
 * process's own arguments, only inside its shell.
 */
export function simpleArgs(command: string): string[] | null {
  const out: string[] = []
  let word: string | null = null
  let i = 0
  const s = command.trim()
  while (i < s.length) {
    const c = s[i]!
    if (c === ' ' || c === '\t') {
      if (word !== null) out.push(word)
      word = null
      i++
    } else if (c === "'") {
      const j = s.indexOf("'", i + 1)
      if (j < 0) return null
      word = (word ?? '') + s.slice(i + 1, j)
      i = j + 1
    } else if (c === '"') {
      let w = ''
      i++
      for (;;) {
        if (i >= s.length) return null
        const d = s[i]!
        if (d === '"') break
        if (d === '$' || d === '`') return null
        if (d === '\\' && i + 1 < s.length && '"\\$`'.includes(s[i + 1]!)) {
          w += s[i + 1]
          i += 2
          continue
        }
        if (d === '\\' && s[i + 1] === '\n') return null
        w += d
        i++
      }
      word = (word ?? '') + w
      i++
    } else if (c === '\\') {
      if (i + 1 >= s.length || s[i + 1] === '\n') return null
      word = (word ?? '') + s[i + 1]
      i += 2
    } else if ('|&;<>()$`*?[]{}!\n\r'.includes(c) || (c === '~' && word === null) || (c === '#' && word === null) || (c === '=' && word !== null && out.length === 0 && /^[A-Za-z_][A-Za-z0-9_]*$/.test(word))) {
      return null
    } else {
      word = (word ?? '') + c
      i++
    }
  }
  if (word !== null) out.push(word)
  return out.length ? out : null
}

/**
 * THIS PROCESS RUNS THIS COMMAND, matched AT ARGUMENT BOUNDARIES (round 6:
 * never a substring, so `sleep 10` is not `sleep 100`). Either
 *  - the process is the shell Claude Code gave the whole command, as
 *    `zsh -c ... && eval '<command>' < /dev/null && pwd -P >| <file>`: the
 *    quoted string compared WHOLE (psForms), in a shell given `-c`, at the
 *    place Claude Code puts it (evalWrapper, round 8); or
 *  - the command is a simple one (simpleArgs) and the process's own
 *    argument list is it: its executable first, then the command's other
 *    arguments whole and in order to the end (ownArgs; ps joins arguments
 *    with blanks, so an argument with a blank in it is compared as its words).
 * A command too short to tell one process from another (under 4 characters)
 * binds nothing. A birth window alone never binds a process to a task.
 */
export function runsCommand(procCommand: string | null | undefined, command: string): boolean {
  if (!procCommand || command.trim().length < 4) return false
  for (const f of psForms(command)) if (evalWrapper(procCommand, f)) return true
  const args = simpleArgs(command)
  if (!args || args.some((a) => a.length === 0 || /[\x00-\x1f\x7f]/.test(a))) return false
  return ownArgs(procCommand, args)
}

/**
 * CLAUDE CODE'S OWN WRAPPER FOR THIS COMMAND, never a process that
 * merely mentions it (`tail -f "eval 'sleep 10'"`, `echo eval 'sleep 10'`, a
 * grep for it). As `ps -axww` shows it (seen on this machine 2026-12-11):
 *   /bin/zsh -c source <snapshot> 2>/dev/null || true && ... && eval '<command>' < /dev/null && pwd -P >| /tmp/claude-XXXX-cwd
 * The executable is a shell by basename (zsh, bash, sh) with no blank in its
 * path; then its options, each a dash and letters, one of them holding `c`
 * (`-c`, `-c -l`, `-lc`); then the command string, which is the eval form,
 * or ends with ` && ` and the eval form, followed by nothing or by Claude
 * Code's own tail (` < /dev/null`, then ` && pwd -P >| <file>`) to the end of
 * the line. Anything else, a line cut short inside the command included, is
 * no match: the monitor stays unconfirmed rather than bound to a guess.
 */
function evalWrapper(procCommand: string, f: string): boolean {
  const line = procCommand.trim()
  const words = line.split(' ')
  const exe = words[0]!
  if (!/^(zsh|bash|sh)$/.test(exe.slice(exe.lastIndexOf('/') + 1))) return false
  let i = 1
  let c = false
  for (; i < words.length && /^-[A-Za-z]+$/.test(words[i]!); i++) if (words[i]!.includes('c')) c = true
  if (!c || i >= words.length) return false
  const body = words.slice(i).join(' ')
  const whole = `eval '${f}'`
  for (let at = body.indexOf(whole); at >= 0; at = body.indexOf(whole, at + 1)) {
    if (at !== 0 && !body.slice(0, at).endsWith(' && ')) continue
    const tail = body.slice(at + whole.length)
    if (/^(?: < \/dev\/null)?(?: && pwd -PW? (?:2>\/dev\/null )?>\| \S+)?$/.test(tail)) return true
  }
  return false
}

/**
 * THE PROCESS'S OWN ARGUMENT LIST IS THIS SIMPLE COMMAND: its first
 * argument is the command's executable (the same word, or by basename when
 * the command names it bare: `/bin/sleep` runs `sleep`), and the rest are
 * the command's other arguments, whole and in order, to the end of the
 * process's list. Arguments found anywhere else in it bind nothing: `tail -f
 * sleep 10` watches two files named `sleep` and `10`, `echo sleep 10` prints
 * them, `sleep 10 20` is another sleep. ps joins arguments with blanks, so the
 * executable's own path must have none (one that does binds nothing).
 */
function ownArgs(procCommand: string, args: readonly string[]): boolean {
  const line = procCommand.trim()
  const rest = args.slice(1).join(' ')
  let exe: string
  if (rest === '') exe = line
  else {
    if (!line.endsWith(rest) || line.length <= rest.length || !/\s/.test(line[line.length - rest.length - 1]!)) return false
    exe = line.slice(0, line.length - rest.length).trimEnd()
  }
  if (exe === '' || /\s/.test(exe)) return false
  const want = args[0]!
  if (exe === want) return true
  const base = (p: string) => p.slice(p.lastIndexOf('/') + 1)
  // Named bare: any path to that executable. Named by path: that path (a leading `./` resolved anywhere).
  if (!want.includes('/')) return base(exe) === want
  return want.startsWith('./') && exe.endsWith(want.slice(1))
}

/** A process as a list names it. */
export interface Seen { pid: number; birth: number }
/** The processes of one launch as the lists showed them, and when the last list that had one began (wall clock). */
export interface SeenRun { procs: Seen[]; at: number }
type Rows = ReadonlyMap<number, { ppid: number; birth: number | null; command: string }>

/** How long before and after its call was written a launch's shell may be born: the row's time, a permission given late not counted. */
const BORN_BEFORE_MS = 2_000
const BORN_AFTER_MS = 60_000

/**
 * WHAT THIS LIST SHOWS OF A LAUNCH: its own shell (runsCommand, born at the call), and whatever that shell or any of it
 * started. `had`: what earlier lists showed. Null: never shown yet. Two launches of the same words at once take both
 * shells for theirs, so neither is called gone while one is there.
 */
export function seeRun(had: SeenRun | null, rows: Rows, wall: number, launch: { command: string; at: number }): SeenRun | null {
  const known = new Map((had?.procs ?? []).map((p) => [p.pid, p]))
  const there = (p: Seen): boolean => { const r = rows.get(p.pid); return !!r && (r.birth === null || Math.abs(r.birth - p.birth) < 1_000) }
  if (!had) {
    for (const [pid, r] of rows) {
      if (r.birth !== null && r.birth >= launch.at - BORN_BEFORE_MS && r.birth <= launch.at + BORN_AFTER_MS && runsCommand(r.command, launch.command)) known.set(pid, { pid, birth: r.birth })
    }
    if (known.size === 0) return null
  }
  // Its descendants, to any depth, however the table is ordered.
  for (let grew = true; grew;) {
    grew = false
    for (const [pid, r] of rows) {
      const parent = known.get(r.ppid)
      if (r.birth === null || known.has(pid) || !parent || !there(parent) || r.birth < parent.birth - 1_000) continue
      known.set(pid, { pid, birth: r.birth })
      grew = true
    }
  }
  const procs = [...known.values()]
  return { procs, at: procs.some(there) ? wall : had!.at }
}
