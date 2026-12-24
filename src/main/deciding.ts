/**
 * WHAT DECIDES A QUEST FROM BEFORE harNES STARTED (2026-12-23): the chats that say whether its agent was told, its
 * launcher's own record above all. Until they are read nobody can say, so nobody is asked (main/askBook).
 *
 * Judged for each quest alone. Bytes taken from exactly those files are progress, nothing else: no retry, no other
 * chat, no neighbour that grows. The chats are read one after another, so while its files wait for their turn it is
 * the reader's way through the old chats before them that counts.
 */
export interface Deciding {
  /** `blocked`: one of them is there and cannot be read. */
  state: 'reading' | 'blocked'
  /** How far it is. The same words mean it got nowhere. */
  at: string
}

/** What a feature says of one of its quests. `lead`: a helper ran it, and this session's chat says whether its lead stopped the helper, and it with it. */
export interface DecidedBy {
  files: Deciding | null
  lead: string | null
}

/** No new byte for this long, and nobody waits any longer. An honest read of a big chat may take as long as it likes. */
export const STALLED_MS = 10 * 60_000
/** A file that cannot be read is given this long: at a start, or with every file handle in use, one read can fail and the next work. */
export const BLOCKED_MS = 10_000

/** The longest one look counts for: time nobody looked (the Mac slept) is no time the reader got nowhere. */
export const LOOK_MS = 30_000

/** Several files, one answer. Null: every one of them is read. */
export function decidingAll(list: ReadonlyArray<Deciding | null>): Deciding | null {
  const left = list.filter((d): d is Deciding => d !== null)
  if (left.length === 0) return null
  return { state: left.some((d) => d.state === 'blocked') ? 'blocked' : 'reading', at: left.map((d) => d.at).join(' ') }
}

/** Is a quest still to be waited for? Kept per quest, on a clock nobody can set back (core/steadyClock). */
export class DecidingPace {
  private readonly of = new Map<string, { at: string; since: number; bad: number | null; last: number }>()
  /** Waited for long enough in this run: these are never quiet again until harNES quits. */
  private readonly over = new Set<string>()
  /** Of those, the ones whose chat cannot be read. */
  readonly blocked = new Set<string>()

  holds(key: string, d: Deciding, now: number): boolean {
    if (this.over.has(key)) return false
    const was = this.of.get(key)
    const p = was ?? { at: d.at, since: now, bad: null, last: now }
    if (!was) this.of.set(key, p)
    const away = Math.max(0, now - p.last - LOOK_MS)
    p.since += away
    if (p.bad !== null) p.bad += away
    p.last = now
    if (p.at !== d.at) Object.assign(p, { at: d.at, since: now })
    p.bad = d.state === 'blocked' ? p.bad ?? now : null
    const blocked = p.bad !== null && now - p.bad >= BLOCKED_MS
    if (!blocked && now - p.since < STALLED_MS) return true
    this.over.add(key)
    this.of.delete(key)
    if (blocked) this.blocked.add(key)
    return false
  }

  /** Read, or gone. */
  forget(key: string): void {
    this.of.delete(key)
    this.blocked.delete(key)
  }
}
