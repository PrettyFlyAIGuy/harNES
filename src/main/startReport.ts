/**
 * WHAT THE START LINES DID, for CONFIG and the party: the newest pane of each
 * agent that harNES can tie to its own record, and the newest launch whose
 * agent quit as it started. The words are core/startFlags'; this holds what
 * only main knows, the panes and what their processes printed.
 *
 * Kept for the life of the run, so closing the pane does not take the answer
 * with it. What the newest line was seen to do is saved with the board
 * (startSeen), so a restart or an update does not forget it.
 */

import { cleanStartSeen, describeAccess, plainLines, sameLine, usualOf, type AccessReading, type StartFailure, type StartObservation, type StartSeen } from '@core/startFlags'
import { lastLines, signalText } from '@core/agentEnd'
import { isProof } from '@core/chatOwner'
import { getAdapter } from '../agents'
import type { Pane } from './panes'

/** An agent that exits this soon after it was started, with an error code, failed to start. */
export const BOOT_MS = 20_000
/** How much of its first output is kept to say why. */
export const BOOT_BYTES = 8_000

/** By agent, then by pane and launch time. */
const remembered = new Map<string, Map<string, StartObservation>>()
const failures = new Map<string, StartFailure>()
/** By agent: the newest line a pane reported on, and what panes on it ran with. From the saved board until one reports in this run. */
let seen: StartSeen = {}
export const startSeen = (): StartSeen => seen
export const loadStartSeen = (saved: StartSeen | undefined): void => { seen = { ...cleanStartSeen(saved), ...seen } }

/**
 * Does its record say what THIS start ran with? A conversation opened again
 * still shows the mode of its last run until a turn has begun in this one, and
 * a read-only partner runs read-only whatever the line says.
 */
function ofThisStart(p: Pane): boolean {
  if (!p.launched || p.caps?.readOnly) return false
  const at = p.lastReading?.accessAt ?? p.lastReading?.turn?.at ?? 0
  return !p.launched.resumed || at >= p.launched.at
}

/** The pane's agent label, as CONFIG names it: "CODEX", "CLAUDE". */
function labelOf(agentId: string): string {
  return agentId === 'claude' ? 'CLAUDE' : getAdapter(agentId).label
}

/**
 * Can this pane's record be trusted to be its own? An agent harNES names the
 * session for (Claude) always; one whose record is found by folder and time
 * (Codex) when its own process holds it (core/chatOwner), or while no other
 * pane of it shares the folder.
 */
export function certainRecord(pane: Pick<Pane, 'id' | 'agentId' | 'cwd' | 'chat'>, all: Iterable<Pick<Pane, 'id' | 'agentId' | 'cwd' | 'kind' | 'running'>>): boolean {
  if (getAdapter(pane.agentId).identity === 'assign' || isProof(pane.chat?.proof)) return true
  for (const p of all) {
    if (p.id === pane.id) continue
    const agent = p.kind === 'shell' ? p.running : p.agentId
    if (agent === pane.agentId && p.cwd === pane.cwd) return false
  }
  return true
}

/** The card's badge for a pane, or null: only elevated access, only on a record that is certainly its own. */
export function accessBadge(pane: Pane, all: Iterable<Pane>): { word: string; text: string } | null {
  const view = describeAccess(pane.lastReading?.access ?? null)
  if (!view?.elevated || !view.badge || !certainRecord(pane, all)) return null
  return { word: view.badge, text: `Observed in its session record: ${view.text}.` }
}

/** How many reported launches per agent are kept once their panes are gone. */
export const KEEP_OBSERVED = 30

/**
 * Every launch per agent that has reported a mode, newest first: the panes
 * open now that are certainly their own record's, and the run's memory of
 * closed ones. CONFIG keeps those started on the line as it stands now; see
 * core/startFlags observedLine.
 */
export function startObservations(panes: Iterable<Pane>): Record<string, StartObservation[]> {
  const all = [...panes]
  const out: Record<string, StartObservation[]> = {}
  for (const id of ['claude', 'codex']) {
    const held = remembered.get(id) ?? new Map<string, StartObservation>()
    remembered.set(id, held)
    const live = new Set<string>()
    for (const p of all) {
      if (p.kind !== 'agent' || p.agentId !== id || !p.launched || p.demo || !ofThisStart(p)) continue
      const access: AccessReading | null = p.lastReading?.access ?? null
      if (!access) continue
      const key = `${p.id}:${p.launched.at}`
      // Not certainly its own any more (another Codex pane joined the folder): forget it.
      if (!certainRecord(p, all)) {
        held.delete(key)
        continue
      }
      live.add(key)
      held.set(key, { slot: p.slot, agentLabel: labelOf(id), launchedAt: p.launched.at, line: p.launched.line, access })
    }
    const list = [...held.values()].sort((a, b) => b.launchedAt - a.launchedAt)
    for (const o of list.slice(KEEP_OBSERVED)) for (const [k, v] of held) if (v === o) held.delete(k)
    out[id] = list.slice(0, KEEP_OBSERVED)
    // A newer pane that got as far as its first turn started fine: the failure is old news.
    const f = failures.get(id)
    if (f && list[0] && list[0].launchedAt > f.launchedAt) failures.delete(id)
    const newest = list[0]
    if (newest?.access) seen = { ...seen, [id]: { line: newest.line, access: usualOf(list.filter((o) => sameLine(o.line, newest.line)))!.access! } }
    // From an earlier run, and only while no pane of this one has reported on that line.
    const was = seen[id]
    if (was && !out[id]!.some((o) => sameLine(o.line, was.line))) out[id]!.push({ slot: 0, agentLabel: labelOf(id), launchedAt: 0, before: true, ...was })
  }
  return out
}

/** The pane's first output, kept while it is young. */
export function noteBoot(pane: Pane, chunk: string, now = Date.now()): void {
  if (!pane.launched || now - pane.launched.at > BOOT_MS) return
  const held = pane.bootText ?? ''
  if (held.length >= BOOT_BYTES) return
  pane.bootText = (held + chunk).slice(0, BOOT_BYTES)
}

/**
 * Its process ended. Quitting with an error code inside BOOT_MS is a start that
 * failed: kept, with the first lines it printed, until a later pane of the same
 * agent gets going or you dismiss it. Returns it when it was one.
 */
export function noteExit(pane: Pane, code: number | null, now = Date.now(), more: { signal?: number | null; kept?: boolean } = {}): StartFailure | null {
  // An eject removes the pane before its process ends, so it never reaches here.
  if (!pane.launched || pane.kind !== 'agent' || (!code && !more.signal) || now - pane.launched.at > BOOT_MS) return null
  const lines = plainLines(pane.bootText ?? '')
  // The error line first when there is one, then whatever followed it. Without
  // one, the last line with words in it: the first is the agent's logo. A signal
  // printed no reason, so its cause is said.
  const at = lines.findIndex((l) => /^error\b/i.test(l))
  const shown = more.signal ? [signalText(more.signal)] : at >= 0 ? lines.slice(at, at + 4) : lastLines(plainLines(pane.lastOut || pane.bootText || '').join('\n'), 1)
  const f: StartFailure = { slot: pane.slot, agentLabel: labelOf(pane.agentId), launchedAt: pane.launched.at, line: pane.launched.line, code: more.signal ? null : code, lines: shown, ...(more.kept ? { kept: true } : {}) }
  // A pane that stays says it itself: it never takes the place of the notice of one that is gone.
  const told = failures.get(pane.agentId)
  if (!f.kept || !told || told.kept) failures.set(pane.agentId, f)
  return f
}

/** The agent was not found, so nothing was started: said like a failed start, with what to do. */
export function noteMissing(pane: Pane, text: string, now = Date.now()): void {
  failures.set(pane.agentId, {
    slot: pane.slot, agentLabel: labelOf(pane.agentId), launchedAt: now, line: pane.launched?.line ?? '', code: null, lines: [text], missing: true,
  })
}

const loginKey = (login: string): string => `login:${login}`
/** This pane was not started: its login could not be prepared. `kept`: it is on the board, to be tried again. */
export function noteLoginStop(pane: Pane, login: string, file: string, text: string, kept: boolean, now = Date.now()): void {
  const was = failures.get(loginKey(login))?.login
  failures.set(loginKey(login), {
    slot: pane.slot, agentLabel: labelOf(pane.agentId), launchedAt: now, line: '', code: null, lines: [text],
    login: {
      file,
      slots: [...new Set([...(was?.slots ?? []), pane.slot])].sort((a, b) => a - b),
      panes: kept ? [...new Set([...(was?.panes ?? []), pane.id])] : (was?.panes ?? []),
    },
  })
}

/** This pane started, or is gone: it is no longer one of those, and the last one takes the notice with it. */
export function noteLoginDone(pane: Pick<Pane, 'id' | 'slot'>): void {
  for (const [key, f] of failures) {
    if (!f.login?.panes.includes(pane.id)) continue
    const panes = f.login.panes.filter((id) => id !== pane.id)
    if (panes.length === 0) failures.delete(key)
    else failures.set(key, { ...f, login: { ...f.login, panes, slots: f.login.slots.filter((s) => s !== pane.slot) } })
  }
}

/** Found after all: a notice saying it was not is over. */
export function noteFound(agentId: string): void {
  if (failures.get(agentId)?.missing) failures.delete(agentId)
}

export function startFailures(): Record<string, StartFailure> {
  return Object.fromEntries(failures)
}

export function dismissFailure(agentId: string): void {
  failures.delete(agentId)
}

/** Tests only. */
export function resetStartReport(): void {
  remembered.clear()
  seen = {}
  failures.clear()
}
