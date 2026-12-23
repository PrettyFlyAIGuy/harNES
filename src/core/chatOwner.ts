/**
 * WHOSE A CHAT IS, for an agent that names its own (Codex). Its record says the
 * folder and when it began, and nothing about the terminal it runs in, so two
 * panes in one folder used to be given the same one.
 *
 * PROVEN BEFORE GUESSED. Codex holds a lock file per open chat from the moment
 * the chat begins. Held by a process in a pane's tree, the chat is that pane's.
 * Held by the daemon several terminals share, or by nobody any more, it is given
 * to a pane only when no other pane of its folder was there to open it.
 *
 * What cannot be told is said to be so: never a chat for two panes, never one
 * for a pane that may not be its own.
 *
 * Pure.
 */

/** Who holds a chat's lock. */
export type Holder =
  /** A process inside this pane's tree. */
  | { by: 'pane'; paneId: string }
  /** The agent's shared server: which terminal it serves is not said. */
  | { by: 'server' }
  /** Some other terminal's agent. */
  | { by: 'other' }
  /** Nobody that the look could name, or the agent keeps no locks: no proof either way. */
  | { by: 'nobody' }
  /** Not looked yet, or the look failed. */
  | { by: 'unknown' }

/** How a pane's chat is known to be its own. `held` and `named` are proof. */
export type ChatProof = 'held' | 'named' | 'only'
export const isProof = (p: ChatProof | null | undefined): boolean => p === 'held' || p === 'named'

export interface ChatFacts {
  id: string | null
  /** The folder it was begun in. */
  cwd: string
  beganAt: number
  /** The record's last write. */
  movedAt: number
  /** When its lock was last taken: it was opened then. Null: no lock seen. */
  lockedAt: number | null
}

export interface PaneFacts {
  id: string
  /** Its folder, and the same with links followed. */
  folders: readonly string[]
  startedAt: number
  /** Null while it is open. */
  closedAt: number | null
  /** How long before `startedAt` its agent may have begun (a terminal's is noticed late). */
  slackMs: number
  /** It holds a lock itself, so no server runs its chats. */
  holdsOwn: boolean
  /** The chat it was told to open. */
  opened: string | null
  /** It has a chat now. */
  hasChat: boolean
}

export type Verdict =
  | { is: 'owned'; paneId: string; proof: ChatProof }
  /** One of these panes'. */
  | { is: 'unsure'; paneIds: string[] }
  /** Nobody's on this board. */
  | { is: 'none' }
  /** Ask again: who holds it is still being looked up. It could be these panes'. */
  | { is: 'wait'; paneIds: string[] }

/** Two programs' clocks and roundings. */
const EARLY_MS = 1_500

/** When the chat was opened where it runs now: its lock, else its beginning. */
const openedAt = (c: ChatFacts): number => Math.max(c.beganAt, c.lockedAt ?? -Infinity)

export function ownerOfChat(c: ChatFacts, holder: Holder, panes: readonly PaneFacts[]): Verdict {
  if (holder.by === 'pane') return { is: 'owned', paneId: holder.paneId, proof: 'held' }
  const named = c.id ? panes.filter((p) => p.closedAt === null && p.opened === c.id) : []
  if (named.length === 1) return { is: 'owned', paneId: named[0]!.id, proof: 'named' }
  if (holder.by === 'other') return { is: 'none' }

  const here = panes.filter((p) => p.folders.includes(c.cwd.normalize('NFC')))
  const at = openedAt(c)
  const there = (p: PaneFacts, t: number): boolean => t >= p.startedAt - p.slackMs && (p.closedAt === null || t <= p.closedAt + EARLY_MS)
  // AN OLDER CHAT OPENED AGAIN by an agent that keeps no locks says so only by going on. One that has a chat
  // already may have opened it, which being the only one does not settle.
  const again = holder.by !== 'server' && c.lockedAt === null
    ? here.filter((p) => !there(p, at) && c.beganAt < p.startedAt && c.movedAt >= p.startedAt && p.closedAt === null)
    : []
  const could = [...here.filter((p) => there(p, at)), ...again]
  if (could.length === 0) return { is: 'none' }
  if (holder.by === 'unknown') return { is: 'wait', paneIds: [...new Set(could.map((p) => p.id))] }
  // A pane that holds its own locks has no chat with the server.
  const left = holder.by === 'server' ? could.filter((p) => !p.holdsOwn) : could
  // BY PANE, NOT BY LAUNCH: one opened again is there twice, and is still one pane.
  const ids = (list: readonly PaneFacts[]): string[] => [...new Set(list.map((p) => p.id))]
  if (ids(left).length === 1 && !left.every((p) => again.includes(p) && p.hasChat)) return { is: 'owned', paneId: left[0]!.id, proof: 'only' }

  return { is: 'unsure', paneIds: ids(left.length ? left : could) }
}

/** WHICH OF ITS OWN CHATS A PANE IS IN: the one opened last. */
export function chatOnScreen<T extends { openedAt: number }>(own: readonly T[]): T | null {
  return own.reduce<T | null>((best, c) => (!best || c.openedAt > best.openedAt ? c : best), null)
}
