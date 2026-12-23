/**
 * THE START COMMAND IN MAIN: which binary to run for an agent, and whether it
 * is there. The rules are core/startCommand's; this adds the one thing core
 * cannot know, the disk.
 *
 * A binary that is not the agent's own name (or a path) is used only when it
 * resolves on the login shell's PATH and is executable; otherwise harNES
 * starts the agent's own binary and the CONFIG row says why. Nothing here runs
 * a shell.
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parseStart, type ParsedStart, type StartRules } from '@core/startCommand'
import { AUTO_MODEL, type Settings } from '@core/settings'
import { ADAPTERS } from '../agents'
import type { AgentAdapter } from '../agents/types'

/** The last PATH the login shell gave, kept so a caller without it resolves the same way. */
let knownPath: string | null = null
export function notePath(p: string | null | undefined): void {
  if (p) knownPath = p
}

/** An executable file at `name` (a path) or on `pathEnv` (a bare name), or null. */
export function resolveBinary(name: string, pathEnv: string | null | undefined = knownPath ?? process.env['PATH']): string | null {
  const ok = (f: string) => {
    try {
      fs.accessSync(f, fs.constants.X_OK)
      return fs.statSync(f).isFile()
    } catch {
      return false
    }
  }
  if (name.includes('/')) return ok(name) ? name : null
  for (const dir of (pathEnv ?? '').split(':')) {
    if (!dir) continue
    const f = path.join(dir, name)
    if (ok(f)) return f
  }
  return null
}

/** The setting that holds an agent's start line. */
export function startKey(agentId: string): 'claudeStart' | 'codexStart' | null {
  return agentId === 'claude' ? 'claudeStart' : agentId === 'codex' ? 'codexStart' : null
}

export interface AgentStart {
  /** What to run. */
  command: string
  /** The line as read; empty flags when the agent has no start row. */
  parsed: ParsedStart
  /** The line's binary was found (null: it is the agent's own, not checked). */
  found: boolean | null
}

/**
 * HOW TO START THIS AGENT NOW. An unusable line (a shell operator, an unclosed
 * quote) falls back to the agent's own binary with no flags of yours, which is
 * today's behaviour; a binary that is not there falls back to the agent's own,
 * with your flags.
 */
export function agentStart(adapter: Pick<AgentAdapter, 'id' | 'start'>, settings: Pick<Settings, 'claudeStart' | 'codexStart'> | null | undefined, pathEnv?: string | null): AgentStart {
  const rules: StartRules | undefined = adapter.start
  const key = startKey(adapter.id)
  if (!rules || !key) return { command: adapter.id, parsed: { binary: adapter.id, flags: [], ignored: [], errors: [] }, found: null }
  const parsed = parseStart(settings?.[key] ?? rules.binary, rules)
  // No shell runs the line, so the one expansion everybody types is done here.
  if (parsed.binary.startsWith('~/')) parsed.binary = path.join(os.homedir(), parsed.binary.slice(2))
  if (parsed.errors.length) return { command: rules.binary, parsed: { ...parsed, flags: [] }, found: null }
  if (parsed.binary === rules.binary) return { command: rules.binary, parsed, found: null }
  const found = resolveBinary(parsed.binary, pathEnv ?? undefined) !== null
  // Not there: the agent's own binary, your flags kept.
  return { command: found ? parsed.binary : rules.binary, parsed, found }
}

/** Nothing harNES would run for this agent is on this Mac: neither its START line's binary nor its own. */
export function agentMissing(adapter: Pick<AgentAdapter, 'id' | 'start'>, settings: Pick<Settings, 'claudeStart' | 'codexStart'> | null | undefined, pathEnv?: string | null): boolean {
  return resolveBinary(agentStart(adapter, settings, pathEnv).command, pathEnv ?? undefined) === null
}

/**
 * WHAT A FOLDER WITH NO CHOICE OF ITS OWN OPENS WITH: the DEFAULT AGENT, and
 * while that was never set by hand, the one agent this Mac has when it has only
 * the other. Not while the shell is still starting (`pending`): an agent only
 * its PATH names would read as missing. The setting itself is not changed.
 */
export function defaultLaunch(
  settings: Settings,
  pathEnv: string | null | undefined,
  pending: boolean,
  missing: typeof agentMissing = agentMissing,
): { agentId: string; model: string } {
  const own = { agentId: settings.loadAgent, model: settings.loadModel }
  if (settings.agentChosen || pending) return own
  const adapter = ADAPTERS.find((a) => a.id === own.agentId)
  if (!adapter?.start || !missing(adapter, settings, pathEnv)) return own
  const other = ADAPTERS.find((a) => a !== adapter && a.start && !missing(a, settings, pathEnv))
  return other ? { agentId: other.id, model: settings.loadModels[other.id] ?? AUTO_MODEL } : own
}

/** Just the binary, for the helper calls that bring their own flags (a catalogue, a queue, a daemon). */
export function agentBinary(adapter: Pick<AgentAdapter, 'id' | 'start'>, settings: Pick<Settings, 'claudeStart' | 'codexStart'> | null | undefined): string {
  return agentStart(adapter, settings).command
}

/** Is this folder certainly not there? One macOS will not let harNES look at is not called missing. */
export function folderMissing(dir: string): boolean {
  try {
    return !fs.statSync(dir).isDirectory()
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    return code === 'ENOENT' || code === 'ENOTDIR'
  }
}
