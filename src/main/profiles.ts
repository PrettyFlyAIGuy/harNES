/**
 * Per-pane config dirs and the context statusline.
 *
 * This is where the context-HP decision of 2026-08-26 lives. harNES declares a
 * statusline inside a config dir IT OWNS AND GENERATES, so it gets exact context
 * numbers from Claude Code without ever touching the user's global ~/.claude or
 * colliding with a statusline they already run.
 */

import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'
import { keychainSuffix } from '@core/env'
import { createFile, noteSettings, ownFile, pointStatusline, warn, type SettingsOutcome } from './loginSettings'

export function harnesHome(): string {
  return path.join(os.homedir(), '.harnes')
}

/**
 * ONLY THIS ACCOUNT READS harNES'S FOLDER. It holds the board, the logs, named
 * logins and pasted screenshots, and was made readable by every account on the
 * Mac. Set at each start, before anything is written, so older installs are
 * closed too.
 */
export function closeHome(dir: string = harnesHome()): boolean {
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    fs.chmodSync(dir, 0o700)
    return true
  } catch {
    return false
  }
}

export function profilesRoot(): string {
  return path.join(harnesHome(), 'profiles')
}

export function profileDir(account: string): string {
  return path.join(profilesRoot(), account)
}

/** Where a pane's statusline drops its context reading. */
export function contextFilePath(sessionId: string): string {
  return path.join(harnesHome(), 'ctx', `${sessionId}.json`)
}

export function sha256Hex(input: string): string {
  return crypto.createHash('sha256').update(input, 'utf8').digest('hex')
}

/** Must match the CLI's derivation exactly, or the pane silently asks for a re-login. */
export function keychainServiceSuffix(dir: string): string {
  return keychainSuffix(dir, sha256Hex)
}

/**
 * The statusline script harNES installs into its OWN profile dir.
 *
 * Claude Code pipes it a JSON blob carrying `context_window_size` and
 * `used_percentage` - exact figures, no inference needed. We write those to a file
 * keyed by session and print nothing, so the pane's status line stays empty rather
 * than fighting the user's own.
 *
 * IT USED TO TAKE THE PLAN LIMITS OUT OF THE SAME PAYLOAD, and the HUD drew them
 * as two gauges. That came out: `rate_limits` is a Claude Code field with no
 * Codex equivalent, on a bar that is otherwise agent-agnostic - and it could
 * never fire anyway, because this script is only ever installed for a pane
 * running a named auth profile, which the default login is not. Context is
 * different: when this file is absent the rail falls back to reading the figure
 * off the agent's own status line, so HP works everywhere and never depended on
 * any of it.
 */
export function statuslineScript(ctxDir: string): string {
  return `#!/bin/bash
# Written by harNES. Lives only inside a harNES-owned config dir; your global
# ~/.claude is never modified. Emits context data for the party rail's HP bars.
input=$(cat)
pct=$(printf '%s' "$input" | grep -o '"used_percentage":[0-9.]*' | head -1 | sed 's/.*://')
win=$(printf '%s' "$input" | grep -o '"context_window_size":[0-9]*' | head -1 | sed 's/.*://')
sid=$(printf '%s' "$input" | grep -o '"session_id":"[^"]*"' | head -1 | sed 's/.*:"//;s/"$//')
[ -z "$pct" ] && pct=0
[ -z "$win" ] && win=0
[ -z "$sid" ] && sid="unknown"
mkdir -p "${ctxDir}" 2>/dev/null
printf '{"used_percentage":%s,"context_window_size":%s,"ts":%s}' "$pct" "$win" "$(date +%s)" \\
  > "${ctxDir}/$sid.json" 2>/dev/null
# Print nothing: harNES renders context itself, in the rail.
exit 0
`
}

export interface ProfileOptions {
  account: string
  /** Global config dir to seed settings and CLAUDE.md from. */
  globalDir?: string
}

export interface Profile {
  account: string
  dir: string
  keychainSuffix: string
}

const LINKED_ENTRIES = ['plugins', 'agents', 'skills', 'commands']
const COPIED_ENTRIES = ['CLAUDE.md']

/**
 * Create (or refresh) a per-pane profile.
 *
 * Preferences are COPIED so a pane can diverge; plugins/agents/skills are SYMLINKED
 * so they stay in sync with the user's global install rather than going stale.
 */
export async function ensureProfile(opts: ProfileOptions): Promise<Profile> {
  const dir = profileDir(opts.account)
  const globalDir = opts.globalDir ?? path.join(os.homedir(), '.claude')
  const ctxDir = path.join(harnesHome(), 'ctx')

  await fsp.mkdir(dir, { recursive: true })
  // There, and no use to anybody: the agent would find no login in it.
  await fsp.access(dir, fs.constants.R_OK | fs.constants.W_OK | fs.constants.X_OK)
  // harNES's own, for the context reading: without it a pane still starts.
  await fsp.mkdir(ctxDir, { recursive: true }).catch((err: NodeJS.ErrnoException) => warn('ctx-dir-failed', { err: err.code ?? 'unknown' }))

  for (const entry of COPIED_ENTRIES) {
    const src = path.join(globalDir, entry)
    const dest = path.join(dir, entry)
    try {
      // Never over one that came meanwhile (another pane starting on this login), and never half of it.
      if (fs.existsSync(src) && !fs.existsSync(dest)) await createFile(dest, await fsp.readFile(src, 'utf8'), (await fsp.stat(src)).mode & 0o777)
    } catch {
      // A missing global file is fine; the pane just starts without it.
    }
  }

  for (const entry of LINKED_ENTRIES) {
    const src = path.join(globalDir, entry)
    const dest = path.join(dir, entry)
    try {
      if (!fs.existsSync(src)) continue
      if (fs.existsSync(dest)) continue
      await fsp.symlink(src, dest, 'dir')
    } catch {
      // Symlink failures are non-fatal - the pane loses plugins, not its life.
    }
  }

  noteSettings(opts.account, path.join(dir, 'settings.json'), await installStatusline(dir, ctxDir, globalDir))

  return { account: opts.account, dir, keychainSuffix: keychainServiceSuffix(dir) }
}

/**
 * Write the statusline script and point this profile's settings.json at it.
 *
 * The script is harNES's own; settings.json is the person's, and main/loginSettings
 * says what may be done to it. The user's global settings.json is never written.
 */
export async function installStatusline(
  profileDirPath: string,
  ctxDir: string,
  globalDir: string,
): Promise<SettingsOutcome> {
  const scriptPath = path.join(profileDirPath, 'harnes-statusline.sh')
  try {
    await ownFile(scriptPath, statuslineScript(ctxDir), 0o755)
  } catch (err) {
    warn('statusline-not-written', { err: (err as NodeJS.ErrnoException).code ?? 'unknown' })
  }
  return pointStatusline(path.join(profileDirPath, 'settings.json'), globalDir, scriptPath)
}

export interface ContextReading {
  usedPercentage: number
  windowSize: number
  ts: number
  /** The rate-limit block, straight off the statusline payload. */
}

/** Read what a pane's statusline last wrote. Null when it has not run yet. */
export async function readContextFile(sessionId: string): Promise<ContextReading | null> {
  try {
    const raw: unknown = JSON.parse(await fsp.readFile(contextFilePath(sessionId), 'utf8'))
    if (!raw || typeof raw !== 'object') return null
    const d = raw as Record<string, unknown>
    const pct = d['used_percentage']
    const win = d['context_window_size']
    if (typeof pct !== 'number' || typeof win !== 'number' || win <= 0) return null
    return {
      usedPercentage: pct,
      windowSize: win,
      ts: typeof d['ts'] === 'number' ? d['ts'] : 0,
    }
  } catch {
    return null
  }
}

/** List profiles harNES has created, for the account picker: the folders, and links to one. What Finder leaves there (.DS_Store) is no login. */
export async function listProfiles(): Promise<string[]> {
  try {
    const root = profilesRoot()
    const names = (await fsp.readdir(root)).filter((n) => !n.startsWith('.'))
    const folders = await Promise.all(names.map((n) => fsp.stat(path.join(root, n)).then((s) => s.isDirectory(), () => false)))
    return names.filter((_, i) => folders[i])
  } catch {
    return []
  }
}
