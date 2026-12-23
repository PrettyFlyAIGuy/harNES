/**
 * Keeping caches warm, in main: look at the panes every CHECK_MS, and send a
 * keep-alive where core.ts says to. See core.ts for why.
 *
 * HOW A KEEP-ALIVE GOES IN. A pane launched to accept messages from outside
 * (a Summons pane: `crossSessionInbound: accept`) is posted to through its
 * session inbox, which never touches its prompt box. Every other pane is typed
 * to, as a paste and an Enter (main/typeLine, which looks before each), which is
 * why an unsent draft in its box stops the ping: the inbox is not used for those panes because a pane not launched
 * to accept HOLDS an outside message for the owner's approval, which would be
 * asking them something, the one thing a keep-alive must never do.
 *
 * HOW ITS TURN STAYS QUIET. Just before sending, the pane's screen tracker is
 * told the next movement is a keep-alive's (`settle.caused('keepalive')`, see
 * core/status ScreenCause). For two minutes after, a moving screen is not work,
 * so the card does not turn WORKING, and a turn that never started cannot end
 * as DONE or notify. Nothing calls `markPrompt`: the card's age, the walk-away
 * timer and the "you last typed" clock stay where the owner left them.
 */

import { steadyNow } from '@core/steadyClock'
import { menuOpen, looksWaiting } from '@core/status'
import { getAdapter } from '../../agents'
import type { FeatureHandle, MainFeature, MainHost } from '../../main/host'
import { sendSocket } from '../../main/inbox'
import { log } from '../../main/log'
import type { Pane } from '../../main/panes'
import type { PaneGroup } from '@core/groups'
import { ptyPid, writePty } from '../../main/pty'
import { typeLine, type LineResult } from '../../main/typeLine'
import {
  CHECK_MS, NO_PINGS, PING_TEXT, STAND_DOWNS, WARM_KEY, afterRealTurn, awayMinutes, decide, inboxRoute, paired, pinged, warmMode,
  type WarmMemory, type WarmPane, type WarmReason, type WarmSkip, type WarmView,
} from './core'

export interface WarmDeps {
  /** The wall clock: what it decides compares with the transcripts' own times. */
  now(): number
  /** For "is it time to look again" (core/steadyClock). Absent: `now`. */
  steady?(): number
  /** Whether the pane has a process: a parked pane does not. */
  live(paneId: string): boolean
  /** The pane takes posted messages (it was launched to accept them). */
  hasInbox(pane: Pane): boolean
  /** Post through its inbox. False when that failed. */
  post(pane: Pane, text: string): Promise<boolean>
  /** Type the line into its box, and Enter if nothing has come up by then. `begins`: just before the first key. */
  type(pane: Pane, text: string, begins: () => void): Promise<LineResult>
}

export function realDeps(host: Pick<MainHost, 'groups' | 'panes' | 'screenCurrent' | 'screenLive' | 'boxNobodys' | 'typeOwn'>): WarmDeps {
  const groups = (): readonly PaneGroup[] => host.groups()
  return {
    now: () => Date.now(),
    steady: steadyNow,
    live: (id) => ptyPid(id) !== null,
    // Launched to accept posted messages AND paired now: a pane whose pair is
    // gone (saved caps outliving it) is typed to, never posted to.
    hasInbox: (pane) => inboxRoute(pane.caps, typeof getAdapter(pane.agentId).inbox === 'function', paired(groups(), pane.id)),
    post: async (pane, text) => {
      const pid = ptyPid(pane.id)
      let inbox = null
      try {
        inbox = getAdapter(pane.agentId).inbox?.({ pid, sessionId: pane.adoptedId ?? pane.id, cwd: pane.cwd, recordHead: null }, text) ?? null
      } catch {
        return false
      }
      return inbox?.kind === 'socket' ? sendSocket(inbox.path, inbox.lines) : false
    },
    type: ({ id }, text, begins) => typeLine({
      pane: () => {
        const p = host.panes.get(id)
        return p ? {
          agentId: p.agentId, screen: p.buffer, help: p.agent.status === 'needs-you' && p.agent.needsReason === 'asked',
          draft: p.draftAt !== null && p.draftAt !== undefined, keys: `${p.ownerInputs ?? 0}/${p.lastPromptAt ?? ''}`,
        } : null
      },
      current: () => host.screenCurrent?.(id) ?? host.screenLive?.(id) ?? true,
      nobodys: () => host.boxNobodys?.(id) === true,
      write: (data) => (host.typeOwn ?? writePty)(id, data),
      begins,
    }, text),
  }
}

export function startWarm(host: MainHost, deps: WarmDeps): FeatureHandle {
  const memory = new Map<string, WarmMemory>()
  /** The last skip logged per pane, so a spell of one is one line. */
  const lastSkip = new Map<string, WarmSkip | null>()
  let checkedAt = -Infinity
  let busy = false
  let demo = false

  const read = (pane: Pane, viaInbox: boolean): WarmPane => {
    const r = pane.lastReading
    return {
      agentId: pane.agentId,
      demo: Boolean(pane.demo),
      // A shell pane only counts while an agent runs in it.
      live: (pane.kind !== 'shell' || Boolean(pane.running)) && pane.watcher !== null && deps.live(pane.id),
      // The AGENT's turn, not the pane's: a pane is WORKING while its jobs run,
      // and those are exactly the panes this keeps warm. See Pane.agent.
      status: pane.agent.status,
      needsReason: pane.agent.needsReason,
      // A screen main cannot see now may be asking (main/screens): never typed into.
      asking: menuOpen(pane.buffer) || looksWaiting(pane.buffer) || (!viaInbox && host.screenLive?.(pane.id) === false),
      draft: pane.draftAt !== null && pane.draftAt !== undefined,
      viaInbox,
      lastRequestAt: r?.lastRequestAt ?? null,
      fiveMinuteCache: r?.fiveMinuteCache === true,
      promptCache: r?.promptCache === true,
      contextTokens: r?.contextUsed ?? null,
      // The pane's one count (core/subagents mercWork), as its status reads it.
      jobs: host.work?.(pane.id).busy ?? 0,
      lastPromptAt: pane.lastPromptAt,
    }
  }

  const noteSkip = (pane: Pane, skip: WarmSkip | null, p: WarmPane, now: number): void => {
    if ((lastSkip.get(pane.id) ?? null) === skip) return
    lastSkip.set(pane.id, skip)
    if (!skip) return
    const ctx = {
      pane: pane.id, why: skip, idleMin: p.lastRequestAt === null ? null : Math.round((now - p.lastRequestAt) / 60_000),
      contextTokens: p.contextTokens, jobs: p.jobs, n: memory.get(pane.id)?.jobPings ?? 0,
    }
    if (STAND_DOWNS.has(skip)) log.warn('warm-stand-down', ctx)
    else log.info('warm-skip', ctx)
  }

  const send = async (pane: Pane, reason: WarmReason, p: WarmPane, viaInbox: boolean, now: number): Promise<void> => {
    const text = PING_TEXT[reason]
    const mem = memory.get(pane.id) ?? NO_PINGS
    // Counted before the attempt, so a delivery that hangs cannot be retried
    // every check; PING_RETRY_MS spaces the next one.
    memory.set(pane.id, pinged(mem, reason, now))
    // Said BEFORE anything moves, so the first repaint is already explained.
    const begins = (): void => pane.settle.caused('keepalive', deps.steady?.() ?? now)
    let via: 'inbox' | 'pty' | null = null
    if (viaInbox) begins()
    if (viaInbox && (await deps.post(pane, text))) via = 'inbox'
    else if (pane.draftAt === null || pane.draftAt === undefined) {
      const r = await deps.type(pane, text, begins)
      if (!r.sent) {
        // Not a ping. With its line in the box the next try keeps the usual distance; with nothing done it is the next look.
        memory.set(pane.id, r.left ? { ...mem, lastPingAt: now } : mem)
        if (r.left) log.warn('warm-not-sent', { pane: pane.id, why: r.why, note: 'the line is left unsent in the prompt box' })
        else noteSkip(pane, r.why === 'asking' ? 'asking' : r.why === 'draft' ? 'draft' : 'not-clear', p, now)
        return
      }
      via = 'pty'
    }
    if (!via) {
      // The inbox failed and there is a draft in the box: nothing was sent.
      memory.set(pane.id, mem)
      noteSkip(pane, 'draft', p, now)
      return
    }
    lastSkip.set(pane.id, null)
    log.info('warm-ping', {
      pane: pane.id, reason, via,
      idleMin: p.lastRequestAt === null ? null : Math.round((now - p.lastRequestAt) / 60_000),
      contextTokens: p.contextTokens, jobs: p.jobs, n: memory.get(pane.id)!.pings,
    })
    host.push()
  }

  const pass = async (): Promise<void> => {
    const settings = host.settings?.()
    if (!settings) return
    const opts = { mode: warmMode(settings), awayMin: awayMinutes(settings) }
    const now = deps.now()
    for (const id of [...memory.keys()]) if (!host.panes.has(id)) memory.delete(id)
    for (const id of [...lastSkip.keys()]) if (!host.panes.has(id)) lastSkip.delete(id)
    let moved = false
    for (const pane of host.panes.values()) {
      const before = memory.get(pane.id)
      if (before) {
        const after = afterRealTurn(before, pane.lastReading?.lastWakeAt ?? null, pane.lastPromptAt)
        if (after !== before) {
          memory.delete(pane.id)
          moved = true
        }
      }
      const viaInbox = deps.hasInbox(pane)
      const p = read(pane, viaInbox)
      const d = decide(p, memory.get(pane.id) ?? NO_PINGS, opts, now)
      if ('ping' in d) await send(pane, d.ping, p, viaInbox, now)
      else noteSkip(pane, d.skip, p, now)
    }
    if (moved) host.push()
  }

  const view = (): WarmView | null => {
    if (demo) return null
    const out: WarmView = {}
    for (const [id, m] of memory) if (m.pings > 0 && host.panes.has(id)) out[id] = m.pings
    return out
  }

  return {
    snapshot: view,
    demo: () => { demo = true },
    // NOT AWAITED BY THE HOST. A delivery waits on a socket or a pause before
    // its Enter, and the reading pass must not wait with it.
    tick: () => {
      const at = deps.steady?.() ?? deps.now()
      if (busy || demo || at - checkedAt < CHECK_MS) return
      checkedAt = at
      busy = true
      void pass()
        .catch((err) => log.once('warn', 'warm-pass', 'warm-pass-failed', { err: String(err) }))
        .finally(() => { busy = false })
    },
  }
}

export const warmMain: MainFeature = {
  key: WARM_KEY,
  start: (host) => startWarm(host, realDeps(host)),
}
