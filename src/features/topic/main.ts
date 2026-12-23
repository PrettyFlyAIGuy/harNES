/**
 * The focus line, kept up in main. See core.ts for why it exists.
 *
 * THE CALL IS THE ONE THING THAT COSTS. It runs Claude Code headless, on the
 * user's own login, in the one shape that was measured to fire none of their
 * hooks, save no session and send about a thousand tokens:
 *
 *   claude -p … --model haiku --safe-mode --no-session-persistence --tools ""
 *
 * The same call without those flags sent 34,000 tokens and fired five hooks;
 * one other variant sent 144,000. So every reply's own token count is checked,
 * and a single call past TOKEN_GUARD switches the feature off for the run.
 * One call at a time, never while the machine is overloaded, never twice on the
 * same requests, and under a daily ceiling.
 */

import { steadyNow } from '@core/steadyClock'
import { execFile } from 'node:child_process'
import { getAdapter } from '../../agents'
import { agentBinary } from '../../main/startCheck'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { parseJsonl } from '@core/transcript'
import { contestedPanes } from '@core/projects'
import type { FeatureHandle, MainFeature, MainHost } from '../../main/host'
import { log } from '../../main/log'
import { harnesHome } from '../../main/profiles'
import { readTail } from '../../main/watcher'
import {
  CALL_TIMEOUT_MS, INSTRUCTION, TOKEN_GUARD, TOPIC_KEY, buildInput, cleanLabel, dayOf, fingerprint, mayAsk,
  saysSomething, topicDailyCap, topicScope, typedRequests, type PaneTopic, type TopicView,
} from './core'

export interface AskResult {
  text: string
  inputTokens: number
}

export interface TopicDeps {
  now(): number
  loadPerCore(): number
  /** The pane's own requests, read from its record. */
  entries(transcriptPath: string): Promise<Record<string, unknown>[]>
  /** One labelling call. Null when it failed or timed out. */
  ask(input: string): Promise<AskResult | null>
}

/** The folder the call runs in, so its leftovers are harNES's to clear. */
function workDir(): string {
  return path.join(harnesHome(), 'topic')
}

/** Claude Code leaves `/tmp/claude-<uid>/<cwd slug>/<session>/` per call; remove ours. */
async function sweepTemp(): Promise<void> {
  const uid = typeof process.getuid === 'function' ? process.getuid() : null
  if (uid === null) return
  const slug = path.resolve(workDir()).replace(/[^A-Za-z0-9]/g, '-')
  for (const base of [`/tmp/claude-${uid}`, `/private/tmp/claude-${uid}`]) {
    await fsp.rm(path.join(base, slug), { recursive: true, force: true }).catch(() => {})
  }
}

export function realDeps(env: () => Promise<NodeJS.ProcessEnv>, bin: () => string = () => 'claude'): TopicDeps {
  return {
    now: steadyNow,
    loadPerCore: () => (os.loadavg()[1] ?? 0) / Math.max(1, os.cpus().length),
    entries: async (file) => parseJsonl(await readTail(file)) as unknown as Record<string, unknown>[],
    ask: async (input) => {
      const base = await env()
      // Nothing of the pane it is asked about, and nothing that would make it a
      // child of some other session.
      const callEnv: NodeJS.ProcessEnv = {}
      for (const [k, v] of Object.entries(base)) if (!k.startsWith('CLAUDE')) callEnv[k] = v
      await fsp.mkdir(workDir(), { recursive: true })
      const args = [
        '-p', input, '--model', 'haiku', '--safe-mode', '--no-session-persistence', '--tools', '',
        '--system-prompt', INSTRUCTION, '--output-format', 'json',
      ]
      const out = await new Promise<string | null>((resolve) => {
        try {
          const child = execFile(bin(), args, { env: callEnv, cwd: workDir(), timeout: CALL_TIMEOUT_MS, maxBuffer: 1 << 20 }, (err, stdout) =>
            resolve(err ? null : String(stdout)))
          child.stdin?.end()
        } catch {
          resolve(null)
        }
      })
      await sweepTemp()
      if (!out) return null
      try {
        const o = JSON.parse(out) as { result?: unknown; is_error?: unknown; usage?: Record<string, unknown> }
        if (o.is_error === true || typeof o.result !== 'string') return null
        const u = o.usage ?? {}
        const n = (k: string) => (typeof u[k] === 'number' ? (u[k] as number) : 0)
        return { text: o.result, inputTokens: n('input_tokens') + n('cache_creation_input_tokens') + n('cache_read_input_tokens') }
      } catch {
        return null
      }
    },
  }
}

/**
 * ONLY PANES ON THE DEFAULT LOGIN. The call runs on it, and a named login is
 * there to keep that work apart: its prompts never go through another account,
 * so its panes are never read here and carry no label.
 */
function onDefaultLogin(p: { account?: string | null; configDir?: string | null }): boolean {
  return !p.account && !p.configDir
}

export function startTopic(host: MainHost, deps: TopicDeps): FeatureHandle {
  const topics = new Map<string, PaneTopic>()
  let busy = false
  let off = false
  let demo = false
  let day = ''
  let calls = 0

  /** The labels kept: a pane still here, on the default login. None once the setting is OFF. */
  const labels = (): TopicView => {
    const settings = host.settings?.()
    // OFF TAKES THEM AWAY, at once and for good: turned on again, each is written anew.
    if (settings && topicScope(settings) === 'off') topics.clear()
    const out: TopicView = {}
    for (const [id, t] of topics) {
      const pane = host.panes.get(id)
      if (t.label && pane && onDefaultLogin(pane)) out[id] = t.label
    }
    return out
  }
  /**
   * The labels on show. Under SHARED, only while the pane shares its project:
   * hidden rather than forgotten, because at launch the panes come back one by
   * one and the first of a pair is alone for a moment.
   */
  const view = (): TopicView | null => {
    if (demo || off) return null
    const kept = labels()
    const settings = host.settings?.()
    if (!settings || topicScope(settings) !== 'shared') return kept
    const shared = contestedPanes([...host.panes.values()].filter((p) => p.kind !== 'shell').map((p) => ({ id: p.id, cwd: p.cwd })))
    return Object.fromEntries(Object.entries(kept).filter(([id]) => shared.has(id)))
  }

  const tick = async (): Promise<void> => {
    if (busy || off || demo) return
    busy = true
    try {
      await pass()
    } finally {
      busy = false
    }
  }

  const pass = async (): Promise<void> => {
    const settings = host.settings?.()
    const scope = settings ? topicScope(settings) : 'off'
    if (scope === 'off') return
    const now = deps.now()
    if (dayOf(now) !== day) {
      day = dayOf(now)
      calls = 0
    }
    if (settings && calls >= topicDailyCap(settings)) return
    const load = deps.loadPerCore()

    const agents = [...host.panes.values()].filter((p) => p.kind !== 'shell' && p.watcher && !p.demo)
    const shared = contestedPanes(agents.map((p) => ({ id: p.id, cwd: p.cwd })))
    for (const pane of agents) {
      if (!onDefaultLogin(pane)) continue
      if (scope === 'shared' && !shared.has(pane.id)) continue
      // AT THE END OF A TURN: never while the pane is working.
      // The agent's own turn (Pane.agent): its helpers running do not matter here.
      if (pane.agent.status === 'working') continue
      const entries = await deps.entries(pane.watcher!.transcriptPath)
      const requests = typedRequests(entries).filter((r) => saysSomething(r.text)).map((r) => r.text)
      if (requests.length === 0) continue
      const state = topics.get(pane.id)
      const current = state?.label ?? pane.lastReading?.title ?? null
      const input = buildInput(current, requests)
      if (!mayAsk(state, input, now, load)) continue

      calls += 1
      topics.set(pane.id, { label: state?.label ?? null, asked: fingerprint(input), askedAt: now })
      try {
        const res = await deps.ask(input)
        if (!res) {
          log.info('topic-failed', { pane: pane.id })
          return
        }
        if (res.inputTokens > TOKEN_GUARD) {
          off = true
          log.warn('topic-off', { pane: pane.id, inputTokens: res.inputTokens, guard: TOKEN_GUARD })
          host.push()
          return
        }
        // Turned OFF while it was being written: not drawn after all.
        if (host.settings && topicScope(host.settings()) === 'off') return
        const label = cleanLabel(res.text)
        const was = state?.label ?? null
        if (label && label !== was) {
          topics.set(pane.id, { label, asked: fingerprint(input), askedAt: now })
          log.info('topic', { pane: pane.id, label, was, inputTokens: res.inputTokens })
          host.push()
        } else {
          log.info('topic-kept', { pane: pane.id, inputTokens: res.inputTokens })
        }
      } catch (err) {
        log.info('topic-failed', { pane: pane.id, err: String(err) })
      }
      // ONE CALL PER PASS, so a board of panes is labelled over a few passes,
      // not in a burst.
      return
    }
  }

  return {
    snapshot: view,
    persist: labels,
    restore: (saved) => {
      if (!saved || typeof saved !== 'object') return
      for (const [id, label] of Object.entries(saved as Record<string, unknown>)) {
        if (typeof label === 'string' && cleanLabel(label)) topics.set(id, { label, asked: null, askedAt: 0 })
      }
    },
    demo: () => { demo = true },
    // NEVER AWAITED BY THE HOST. The host waits on every feature's tick before
    // the board moves on, and a call can take twenty seconds; the work runs on
    // its own, guarded by `busy`, and the pass goes on without it.
    tick: () => {
      if (busy) return
      void tick().catch((err) => {
        log.once('warn', 'topic-tick', 'topic-tick-failed', { err: String(err) })
      })
    },
  }
}

export const topicMain: MainFeature = {
  key: TOPIC_KEY,
  // The binary CLAUDE START names, without its flags: this call brings its own.
  start: (host) => startTopic(host, realDeps(host.env ?? (async () => process.env), () => agentBinary(getAdapter('claude'), host.settings?.()))),
}
