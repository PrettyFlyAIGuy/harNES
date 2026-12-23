/**
 * WHICH SESSION A PANE IS, and how harNES knows.
 *
 * A pane harNES launched named its session itself. Anything else - the
 * session a /clear rotated it to, the session a hand-started agent in a
 * terminal began - is taken only from the agent's own session record
 * (`<config>/sessions/<pid>.json`), and only when that record's process is
 * provably the one running in the pane: inside the pane's process tree, and
 * started when the record says it was (a reused PID is a different process).
 * Folder and timing are not proof: two panes in one folder share both.
 *
 * Pure.
 */

import { psStartMs, startedExactly } from './procStart'
import type { OwnerProof } from './quests'

export interface PaneBinding {
  /** The session whose transcript the pane's watcher follows. Null: none yet. */
  sessionId: string | null
  /** Goes up by one each time the pane is bound to a different session. */
  generation: number
  proof: OwnerProof
  /** When this binding began, when known. */
  since: number | null
}

/** What one live session record says, with the fields the check needs. */
export interface SessionRecordSample {
  pid: number
  sessionId: string
  /** `interactive` for a session in a terminal; `bg` for a background job. Null: not stated. */
  kind: string | null
  cwd: string | null
  /** The process start the record states, in `ps -o lstart` form. Null: not stated. */
  procStart: string | null
}

export interface VerifyCheck {
  /** Is this pid inside the pane's process tree? Null: could not look. */
  inPane: boolean | null
  /** When the live process with this pid started, `ps -o lstart` under PS_UTC (main/pty processStarts). Null: could not look. */
  liveStart: string | null
  /** The pane's directory. */
  paneCwd: string
  /** Session ids other panes are bound to. */
  claimed: ReadonlySet<string>
}

export type Verdict = { ok: true } | { ok: false; why: string }

/**
 * Two `lstart` strings for the same start, whatever the spacing: both written by
 * the same program, in the same zone (two records of one process). A record
 * against what `ps` says goes through core/procStart startedExactly.
 */
export function sameStart(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false
  const norm = (s: string) => s.trim().replace(/\s+/g, ' ')
  return norm(a) === norm(b)
}

/**
 * IS THIS RECORD THE PANE'S OWN PROCESS? Every condition must hold; the first
 * that fails is the reason, for the log.
 */
export function verifySessionRecord(s: SessionRecordSample, c: VerifyCheck): Verdict {
  if (s.kind !== null && s.kind !== 'interactive') return { ok: false, why: `kind ${s.kind}` }
  if (c.inPane !== true) return { ok: false, why: c.inPane === null ? 'process tree unknown' : 'process outside the pane' }
  if (!s.procStart) return { ok: false, why: 'record states no start' }
  if (c.liveStart === null) return { ok: false, why: 'process start unknown' }
  const born = psStartMs(c.liveStart)
  if (born === null ? !sameStart(s.procStart, c.liveStart) : !startedExactly(s.procStart, born)) return { ok: false, why: 'pid reused' }
  if (s.cwd !== null && s.cwd !== c.paneCwd) return { ok: false, why: 'another folder' }
  if (c.claimed.has(s.sessionId)) return { ok: false, why: 'another pane holds it' }
  return { ok: true }
}

export function launchedBinding(sessionId: string, now: number | null = null): PaneBinding {
  return { sessionId, generation: 0, proof: 'launched', since: now }
}

/** A shell pane before an agent has been found in it. */
export const UNBOUND: PaneBinding = { sessionId: null, generation: 0, proof: null, since: null }

/** The pane is now a different session: the generation moves on. */
export function rotateBinding(b: PaneBinding, sessionId: string, proof: OwnerProof, now: number): PaneBinding {
  if (b.sessionId === sessionId) return b
  return { sessionId, generation: b.generation + 1, proof, since: now }
}

/**
 * A restored pane's binding: it comes back on `sessionId`. The saved generation
 * carries on; if the saved binding had moved to another session, coming back on
 * this one is a move too.
 */
export function restoredBinding(sessionId: string, saved: { sessionId?: unknown; generation?: unknown } | null | undefined, proof: OwnerProof = 'launched'): PaneBinding {
  const g = saved && typeof saved.generation === 'number' && Number.isInteger(saved.generation) && saved.generation >= 0 ? saved.generation : 0
  const moved = saved && typeof saved.sessionId === 'string' && saved.sessionId !== sessionId
  return { sessionId, generation: moved ? g + 1 : g, proof, since: null }
}

/** The binding as layout.json keeps it. */
export function cleanSavedBinding(v: unknown): { sessionId: string; generation: number } | undefined {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined
  const o = v as Record<string, unknown>
  const sessionId = o['sessionId']
  const generation = o['generation']
  if (typeof sessionId !== 'string' || !sessionId) return undefined
  if (typeof generation !== 'number' || !Number.isInteger(generation) || generation < 0) return undefined
  return { sessionId, generation }
}
