/**
 * ASK THE AGENT WHETHER A START LINE WILL START, without starting it.
 *
 * The agent's own parser is the only thing that knows its flags this week, so
 * harNES hands it the line's flags with `--help` or `--version` (the adapter
 * says which, and where: StartRules.probe), which makes it read every word and
 * then print instead of opening a session. A refusal is quoted back. Run with
 * no shell, no input, and a short timeout; cached by the resolved binary, its
 * version and the flags, so typing in CONFIG costs one run per new line.
 *
 * The help text is read too, for advice only (see core/startFlags): "did you
 * mean", and "not listed" for an agent that accepts flags it has never heard
 * of, which is found out by asking it about one.
 */

import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import { parseStart } from '@core/startCommand'
import { flagNames, parseHelp, plainLines, readProbe, suggestFlag, unlisted, type HelpFlag, type StartCheck } from '@core/startFlags'
import { getAdapter } from '../agents'
import { agentStart, resolveBinary, startKey } from './startCheck'

export const PROBE_TIMEOUT_MS = 8_000
const OUTPUT_CAP = 64 * 1024
/** A flag no agent has: an agent that accepts it accepts anything. */
export const NONSENSE_FLAG = '--harnes-probe-no-such-flag'

export interface RunResult {
  code: number | null
  stdout: string
  stderr: string
}

export interface ProbeDeps {
  run(command: string, args: string[]): Promise<RunResult>
  /** The login shell's PATH. */
  path(): Promise<string | null>
  /** A file's mtime, for the version cache. */
  mtime(file: string): number | null
}

/** One process, no shell, no stdin, killed when it takes too long. */
export function runProcess(command: string, args: string[], env: NodeJS.ProcessEnv, timeoutMs = PROBE_TIMEOUT_MS): Promise<RunResult> {
  return new Promise((resolve) => {
    let stdout = ''
    let stderr = ''
    let done = false
    const finish = (r: RunResult) => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve(r)
    }
    let child: ReturnType<typeof spawn>
    try {
      child = spawn(command, args, { cwd: os.homedir(), env, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (err) {
      resolve({ code: -1, stdout: '', stderr: String(err) })
      return
    }
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      finish({ code: null, stdout, stderr })
    }, timeoutMs)
    child.stdout?.on('data', (b: Buffer) => { if (stdout.length < OUTPUT_CAP) stdout += b.toString('utf8') })
    child.stderr?.on('data', (b: Buffer) => { if (stderr.length < OUTPUT_CAP) stderr += b.toString('utf8') })
    child.on('error', (err) => finish({ code: -1, stdout, stderr: stderr || String(err) }))
    child.on('close', (code) => finish({ code, stdout, stderr }))
  })
}

export function nodeProbeDeps(path: () => Promise<string | null>): ProbeDeps {
  return {
    run: async (command, args) => runProcess(command, args, { ...process.env, PATH: (await path()) ?? process.env['PATH'] ?? '' }),
    path,
    mtime: (file) => {
      try {
        return fs.statSync(file).mtimeMs
      } catch {
        return null
      }
    },
  }
}

const empty = (line: string): StartCheck => ({ line, error: null, suggestion: null, notes: [] })

export function createStartProbe(deps: ProbeDeps) {
  const cache = new Map<string, Promise<unknown>>()
  /** One answer per key, shared by every caller asking while it runs. */
  const once = <T>(key: string, fn: () => Promise<T>): Promise<T> => {
    let p = cache.get(key) as Promise<T> | undefined
    if (!p) {
      p = fn()
      cache.set(key, p)
      // Bounded: CONFIG is typed into, so keys arrive one per keystroke pause.
      if (cache.size > 300) cache.delete(cache.keys().next().value!)
    }
    return p
  }

  async function check(agentId: string, line: string): Promise<StartCheck> {
    const key = startKey(agentId)
    if (!key) return empty(line)
    const adapter = getAdapter(agentId)
    const rules = adapter.start
    if (!rules?.probe) return empty(line)
    const parsed = parseStart(line, rules)
    // A line harNES will not use: the row's own notes cover it.
    if (parsed.errors.length) return empty(line)
    const PATH = await deps.path()
    const { command, found } = agentStart(adapter, { claudeStart: '', codexStart: '', [key]: line }, PATH)
    const plain: StartCheck = { ...empty(line), ...(found === null ? {} : { found }) }
    const exe = resolveBinary(command, PATH)
    // No flags of yours to ask about, or nobody to ask.
    if (parsed.flags.length === 0 || !exe) return plain
    const stamp = deps.mtime(exe) ?? 0
    const version = await once(`v|${exe}|${stamp}`, async () => plainLines((await deps.run(exe, ['--version'])).stdout)[0] ?? '?')
    const base = `${exe}|${version}`
    const probe = rules.probe
    const ask = async (flags: string[]) => {
      const k = `p|${base}|${flags.join('\0')}`
      const res = await once(k, () => deps.run(exe, [...probe.before, ...flags, ...probe.after]))
      // A slow answer is asked again next time rather than remembered.
      if (res.code === null) cache.delete(k)
      return res
    }
    const help = await once(`h|${base}`, async (): Promise<HelpFlag[]> => parseHelp((await deps.run(exe, ['--help'])).stdout))
    const names = help.flatMap((f) => f.names)
    const bin = rules.binary

    const r = await ask(parsed.flags)
    // NOT AN ANSWER: it could not be run, or took too long. Never red for that.
    if (r.code === null) return { ...plain, notes: [`${bin} took too long to answer, so this line was not checked.`] }
    if (r.code === -1) return plain
    const verdict = readProbe(r.code, r.stdout, r.stderr)
    if (verdict.error) {
      let suggestion = verdict.tip
      // ONE DASH FOR TWO (`-yolo`): the agent reads it as short flags and names
      // the first. Ask it about the two-dash spelling, which also finds an alias
      // its help leaves out.
      if (!suggestion) {
        for (const w of parsed.flags) {
          if (!/^-[A-Za-z][\w-]+(?:=.*)?$/.test(w)) continue
          const fixed = `-${w}`
          if (names.includes(fixed.split('=')[0]!)) {
            suggestion = fixed.split('=')[0]!
            break
          }
          const again = await ask(parsed.flags.map((x) => (x === w ? fixed : x)))
          if (again.code === 0) {
            suggestion = fixed.split('=')[0]!
            break
          }
        }
      }
      if (!suggestion) {
        for (const n of flagNames(parsed.flags, help)) {
          if (names.includes(n)) continue
          suggestion = suggestFlag(n, names)
          if (suggestion) break
        }
      }
      return { ...plain, error: verdict.error, suggestion }
    }

    const notes: string[] = [...verdict.warnings]
    // Only an agent that says nothing about a flag it does not know needs telling.
    const lenient = await once(`l|${base}`, async () => (await deps.run(exe, [...probe.before, NONSENSE_FLAG, ...probe.after])).code === 0)
    if (lenient && help.length > 0) {
      for (const n of unlisted(flagNames(parsed.flags, help), help)) {
        const s = suggestFlag(n, names)
        notes.push(`${n} is not listed in ${bin} --help, and ${bin} does not check.${s ? ` Did you mean ${s}?` : ''}`)
      }
    }
    return { ...plain, notes, probed: true }
  }

  return { check }
}
