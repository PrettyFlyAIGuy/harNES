/**
 * THE LINK HOOK: link state as background context for the Claude panes harNES
 * launches, instead of a typed message the pane has to answer.
 *
 * Every Claude pane launched while SUMMONS is on gets `--plugin-dir` pointing
 * at a tiny plugin of its own under ~/.harnes/summon-link/<pane id>/. A plugin
 * rather than `--settings`: that flag is already taken by a duo pane's
 * `crossSessionInbound` and may be in your own start command, and Claude Code
 * keeps one; `--plugin-dir` is repeatable and adds to whatever else is loaded.
 *
 * The plugin is DORMANT. Its one script prints nothing unless harNES has
 * written a status for that pane, so a pane that never links never hears of
 * it. When it does link, the summons feature keeps three files current:
 *
 *   line.txt   one line, printed with every prompt (UserPromptSubmit)
 *   brief.txt  a transition briefing, printed once on the next prompt, then moved aside
 *   state.txt  the whole state, printed when a session starts, resumes, clears or compacts
 *
 * and the script touches `seen` whenever it runs, which is how harNES knows the
 * hook is live in that pane (not under --bare, hooks not disabled) and skips
 * the typed notices it would otherwise send.
 *
 * Scoped by PANE, not by session id: the directory is the pane's, so /clear,
 * a resume or a compaction cannot detach it. A subagent's own prompts (hook
 * input carrying an agent_id) are skipped. Every path fails silent.
 *
 * Removable with the feature: without it no pane gets the flag, and the
 * directory left behind is inert (cleared at the next start).
 */

import fs from 'node:fs'
import path from 'node:path'

export const PLUGIN_NAME = 'harnes-summon-link'

/** The root every pane's plugin lives under. */
export function linkRoot(harnesHome: string): string {
  return path.join(harnesHome, 'summon-link')
}

/** A pane id is a UUID; anything else is refused a directory. */
export function safePaneId(id: string): boolean {
  return /^[0-9A-Za-z-]{8,64}$/.test(id)
}

function shQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`
}

/**
 * The script, with the pane's directory written in. POSIX sh, no jq, no node:
 * the hook input is one line of JSON, and a quote inside a prompt arrives
 * escaped (\"), so the patterns below cannot be matched by prompt text.
 */
export function hookScript(dir: string): string {
  return [
    '#!/bin/sh',
    '# harNES Summon link: prints this pane\'s link state, or nothing. Written by harNES.',
    'in=$(cat)',
    'case "$in" in *\'"agent_id"\'*) exit 0;; esac',
    `d=${shQuote(dir)}`,
    // touch, not `: >`: a failed redirect on a special builtin exits sh with an error.
    'touch "$d/seen" 2>/dev/null',
    'case "$in" in',
    '  *\'"hook_event_name"\'*\'"SessionStart"\'*)',
    '    [ -f "$d/state.txt" ] && cat "$d/state.txt"',
    '    rm -f "$d/brief.txt" 2>/dev/null',
    '    exit 0;;',
    'esac',
    'if mv "$d/brief.txt" "$d/brief.shown" 2>/dev/null; then cat "$d/brief.shown"',
    'elif [ -f "$d/line.txt" ]; then cat "$d/line.txt"',
    'fi',
    'exit 0',
    '',
  ].join('\n')
}

export function pluginManifest(): string {
  return `${JSON.stringify({
    name: PLUGIN_NAME,
    version: '1.0.0',
    description: 'harNES: tells this session about its Summon link. Prints nothing unless harNES wrote a status for this pane.',
  }, null, 2)}\n`
}

export function hooksJson(): string {
  const run = [{ hooks: [{ type: 'command', command: 'sh "${CLAUDE_PLUGIN_ROOT}/link.sh"' }] }]
  return `${JSON.stringify({ hooks: { UserPromptSubmit: run, SessionStart: run } }, null, 2)}\n`
}

/** What a linked pane's hook prints: null removes that file. */
export interface LinkStatus {
  line: string | null
  state: string | null
  /** A one-shot briefing for the next prompt; undefined leaves any pending one alone. */
  brief?: string | null
}

export interface LinkHookStore {
  /** The flag for a pane being launched, writing its plugin first. Null: no hook for this pane. */
  pluginDirFor(paneId: string): string | null
  /** Has the pane's hook run since it launched? */
  live(paneId: string): boolean
  /** Write (or clear) what a pane's hook prints. */
  write(paneId: string, status: LinkStatus): void
  /** A pane is gone or no longer linked: say nothing more. */
  clear(paneId: string): void
}

function writeAtomic(file: string, text: string): void {
  const tmp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(tmp, text)
  fs.renameSync(tmp, file)
}

/**
 * The store, on disk. Created at the feature's start, which is before any pane
 * launches, so the stale state of a crashed run is cleared before anything reads it.
 */
export function createLinkHookStore(root: string, log?: { warn(msg: string, ctx?: Record<string, unknown>): void }): LinkHookStore {
  const warn = (msg: string, err: unknown) => log?.warn(msg, { err: String(err) })
  try {
    fs.rmSync(root, { recursive: true, force: true })
  } catch (err) {
    warn('summon-link-clear-failed', err)
  }
  const dirOf = (paneId: string): string | null => (safePaneId(paneId) ? path.join(root, paneId) : null)
  const last = new Map<string, string>()
  return {
    pluginDirFor(paneId) {
      const dir = dirOf(paneId)
      if (!dir) return null
      try {
        // A relaunch of the same pane starts unseen: the hook has to run again to count.
        fs.rmSync(path.join(dir, 'seen'), { force: true })
        fs.mkdirSync(path.join(dir, '.claude-plugin'), { recursive: true })
        fs.mkdirSync(path.join(dir, 'hooks'), { recursive: true })
        writeAtomic(path.join(dir, '.claude-plugin', 'plugin.json'), pluginManifest())
        writeAtomic(path.join(dir, 'hooks', 'hooks.json'), hooksJson())
        writeAtomic(path.join(dir, 'link.sh'), hookScript(dir))
        return dir
      } catch (err) {
        warn('summon-link-plugin-failed', err)
        return null
      }
    },
    live(paneId) {
      const dir = dirOf(paneId)
      return !!dir && fs.existsSync(path.join(dir, 'seen'))
    },
    write(paneId, status) {
      const dir = dirOf(paneId)
      if (!dir || !fs.existsSync(dir)) return
      const key = JSON.stringify(status)
      if (status.brief === undefined && last.get(paneId) === key) return
      last.set(paneId, key)
      try {
        for (const [name, text] of [['line.txt', status.line], ['state.txt', status.state], ['brief.txt', status.brief]] as const) {
          if (text === undefined) continue
          const file = path.join(dir, name)
          if (text === null) fs.rmSync(file, { force: true })
          else writeAtomic(file, `${text}\n`)
        }
      } catch (err) {
        warn('summon-link-status-failed', err)
      }
    },
    clear(paneId) {
      last.delete(paneId)
      const dir = dirOf(paneId)
      if (!dir) return
      for (const name of ['line.txt', 'state.txt', 'brief.txt', 'brief.shown']) {
        try {
          fs.rmSync(path.join(dir, name), { force: true })
        } catch {
          /* silent */
        }
      }
    },
  }
}
