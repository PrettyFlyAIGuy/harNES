/**
 * SUMMONS IN THE MAIN PROCESS: the relay manager, given what it needs from the
 * host, and what the host gets back. Everything the relay touches goes through
 * this file, and nothing on a pane changes for it: the party record lives in the
 * manager, keyed by pane id.
 */

import { steadyNow } from '@core/steadyClock'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { menuOpen } from '@core/status'
import { turnKeyOf } from '@core/turn'
import { stoppedAtLimit } from '@core/turnFailure'
import { AUTO } from '@core/models'
import { questQuitReasons, savedMember, summonCaps, summonGroups, summonsOn, SUMMONS_KEY, type SummonView } from './core'
import { createLinkHookStore, linkRoot } from './linkhook'
import { ADAPTERS, getAdapter } from '../../agents'
import { sendExec } from '../../main/inbox'
import { agentBinary } from '../../main/startCheck'
import { runCheckCommand } from '../../main/check'
import type { MainFeature } from '../../main/host'
import { log } from '../../main/log'
import { recordFileFor } from '../../main/panes'
import { harnesHome } from '../../main/profiles'
import { ptyPid, shellCwds, writePty } from '../../main/pty'
import { createSummonManager, registerSummonIpc } from './manager'
import { atQuestion } from '@core/cast'
import { boxHoldsOnly, composerState } from './composer'
import { describeDelta, dirtyPaths, readRecordFrom, takeSnapshot } from './workspace'
import { readHead, readTail } from '../../main/watcher'
import { SUMMON_CH } from './ipc'
import { demoParties } from './demo'

export const summonsMain: MainFeature = {
  key: SUMMONS_KEY,
  start(host) {
    const { panes } = host
    // THE LINK HOOK (linkhook.ts): made now, before any pane launches, which
    // also clears whatever a crashed run left behind.
    const hooks = createLinkHookStore(linkRoot(harnesHome()), log)
    const manager = createSummonManager({
      allowed: () => { const s = host.settings?.(); return !s || summonsOn(s) },
      linkHookLive: (id) => hooks.live(id),
      linkStatus: (id, status) => hooks.write(id, status),
      // `codex queue` is the same agent as the pane: the same binary as CODEX START.
      sendExec: (command, args) => {
        const a = ADAPTERS.find((x) => x.start?.binary === command)
        return sendExec(a ? agentBinary(a, host.settings?.()) : command, args)
      },
      pane: (id) => {
        const p = panes.get(id)
        // An agent that died is gone to its partner, though its pane stays to be opened again.
        if (!p || (p.kind === 'shell' && !p.running) || p.notStarted?.why === 'ended') return null
        // A demo pane has no PTY and no record: it can be linked and drawn, never heard from.
        const { turnKey, turnEnded } = p.demo
          ? { turnKey: '', turnEnded: false }
          : turnKeyOf(p.lastReading, getAdapter(p.agentId).identity === 'discover')
        return {
          id, cwd: p.cwd, account: p.account, agentId: p.agentId, slot: p.slot,
          pid: ptyPid(id), sessionId: p.adoptedId ?? p.id, turnKey, turnEnded,
          // The rendered screen, which every pane reports whether or not it is on
          // stage. A demo pane has no keyboard to protect.
          menuOpen: !p.demo && menuOpen(p.buffer),
          // What the prompt box shows, and whether you have keys sitting unsent
          // in it: a typed delivery goes only into a positively empty one.
          composer: p.demo ? 'none' : composerState(getAdapter(p.agentId).id, p.buffer),
          draft: p.draftAt !== null,
          blind: !p.demo && host.screenLive?.(id) === false,
          current: host.screenCurrent?.(id) ?? true,
          asks: atQuestion(p.buffer),
          limited: stoppedAtLimit(p, Date.now()),
          nobodys: host.boxNobodys?.(id) === true,
          keys: `${p.ownerInputs ?? 0}/${p.lastPromptAt ?? ''}`,
          holds: (text) => boxHoldsOnly(getAdapter(p.agentId).id, p.buffer, text),
          promptedAt: p.lastPromptAt,
          contextWindow: p.lastReading?.contextWindow ?? null,
          // Painted, and quiet since: the agent is up and not mid-output.
          ready: !p.demo && p.buffer.trim().length > 0 && p.rhythm.lastOutput !== null && p.rhythm.isQuiet(steadyNow()),
          contextUsed: p.demo ? Math.round(200_000 * (1 - p.demo.ctxPct / 100)) : (p.lastReading?.contextUsed ?? null),
          model: p.lastReading?.model ?? (p.model && p.model !== AUTO ? p.model : null),
        }
      },
      // An explicit AUTO is a choice, and beats the project's remembered model:
      // the summon window offered the agent's own default and that was taken.
      liveCwd: async (id) => {
        const p = panes.get(id)
        const pid = ptyPid(id)
        if (!p || !pid) return null
        const live = (await shellCwds([pid])).get(pid) ?? null
        // The record follows the folder, so the card, LOAD HERE and the next
        // summon all stop pointing at a path that is not there.
        if (live && live !== p.cwd && fs.existsSync(live)) {
          log.info('pane-cwd-moved', { pane: id, from: p.cwd, to: live })
          p.cwd = live
          host.push()
        }
        return live
      },
      folderExists: (dir) => {
        try {
          return fs.statSync(dir).isDirectory()
        } catch {
          return false
        }
      },
      summon: async (cwd, account, agentId, role, choice, from) => {
        const id = await host.createSession(cwd, account, {
          runningOrNothing: true,
          agentId, caps: summonCaps(role), model: choice?.model, effort: choice?.effort,
          // BESIDE, NOT INSTEAD. The pane that called keeps the stage and the
          // keyboard; the duo's group splits the partner in next to it (core/stage withCompanions).
          beside: true,
          // BORN BESIDE ITS SUMMONER. A favorite that summons gets a partner at
          // the top of the rail with it, not one filed in the middle.
          railPinned: from ? (panes.get(from)?.railPinned ?? false) : false,
        })
        // It could not be started, and the party list says why: there is nobody to link.
        if (!panes.has(id)) throw new Error('the partner was not started')
        return id
      },
      engaged: (ids) => { for (const id of ids) host.markPrompt(id) },
      // A DUO SHARED ONE CLOCK while linked (see core/stage engagementAt); the half
      // you never typed into keeps that clock when the link ends, rather than
      // falling back to "never" and vanishing from the review it belongs in.
      unlinking: (ids) => {
        let newest: number | null = null
        for (const id of ids) {
          const at = panes.get(id)?.lastPromptAt ?? null
          if (at !== null && (newest === null || at > newest)) newest = at
        }
        if (newest === null) return
        for (const id of ids) {
          const p = panes.get(id)
          if (p && (p.lastPromptAt === null || p.lastPromptAt < newest)) p.lastPromptAt = newest
        }
      },
      recordTail: async (id) => {
        const p = panes.get(id)
        if (!p) return null
        if (p.watcher) return readTail(p.watcher.transcriptPath)
        const file = recordFileFor(p)
        return file ? fsp.readFile(file, 'utf8').catch(() => null) : null
      },
      // WATCH reads each record in order from where it left off (workspace.ts).
      readRecord: async (id, cursor, recent) => {
        const p = panes.get(id)
        if (!p) return { cursor, text: '', fresh: false }
        return readRecordFrom(p.watcher ? p.watcher.transcriptPath : recordFileFor(p), cursor, recent)
      },
      dirtyPaths,
      snapshot: (cwd) => takeSnapshot(cwd, Date.now()),
      delta: (prev, cur) => describeDelta(prev, cur),
      recordHead: async (id) => {
        const p = panes.get(id)
        if (!p) return null
        const file = p.watcher ? p.watcher.transcriptPath : recordFileFor(p)
        return file ? readHead(file, 16_000) : null
      },
      writePty: (id, data) => { (host.typeOwn ?? writePty)(id, data) },
      placeAfter: (anchorId, newId) => {
        // EVERY PANE, terminals included: they hold rail seats now, so leaving them
        // out would renumber the party straight through the slots they occupy.
        const order = [...panes.values()].sort((a, b) => a.slot - b.slot).map((p) => p.id)
        const without = order.filter((id) => id !== newId)
        const at = without.indexOf(anchorId)
        if (at < 0) return
        without.splice(at + 1, 0, newId)
        without.forEach((id, i) => { const p = panes.get(id); if (p) p.slot = i + 1 })
      },
      runCheck: runCheckCommand,
      changed: () => host.push(),
      outcome: (record) => {
        // The reviewer's final verdict, said on the board (main/events `verdict`).
        if (typeof record['verdict'] === 'string') host.emit?.('verdict', { partyId: String(record['party']), verdict: record['verdict'] })
        try {
          fs.mkdirSync(harnesHome(), { recursive: true })
          fs.appendFileSync(path.join(harnesHome(), 'summon-outcomes.jsonl'), `${JSON.stringify(record)}\n`)
        } catch (err) {
          log.warn('summon-outcome-write-failed', { err: String(err) })
        }
      },
      log,
      now: Date.now,
    })

    return {
      groups: () => summonGroups(manager.views()),
      snapshot: () => manager.views(),
      // Never save an inferred request, focus, reply or auto-review findings
      // into the user's layout. Retain the verdict and counters for recovery.
      persist: () => manager.views().map(p => p.watch?.handoff
        ? { ...p, watch: { ...p.watch, handoff: undefined, task: '', open: [] } }
        : p),
      tick: () => manager.tick(),
      // A quest under way is work quitting would stop (main confirmQuit).
      quitReasons: () => questQuitReasons(manager.views()),
      member: savedMember,
      restore: (saved) => manager.restore((saved ?? []) as SummonView[]),
      // Stated, like every other demo value.
      // The trailer scene (main/demoTrailer) has no summons at all.
      demo: (now) => manager.restore(demoParties(now, process.env['HARNES_DEMO_SCENE'] === 'trailer' ? 'off' : process.env['HARNES_DEMO_SUMMON']), { keepPhase: true }),
      ipc: (ipc) => registerSummonIpc(ipc, SUMMON_CH, manager),
      // Every Claude pane launched while SUMMONS is on carries the dormant link
      // hook, because the pane that will summon is usually already running.
      launchArgs: ({ paneId, agentId }) => {
        const settings = host.settings?.()
        if (getAdapter(agentId).id !== 'claude' || (settings && !summonsOn(settings))) return []
        const dir = hooks.pluginDirFor(paneId)
        return dir ? ['--plugin-dir', dir] : []
      },
    }
  },
}
