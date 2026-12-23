/**
 * CAN THE MAC'S PROCESS LIST BE READ? What is at work, what ended
 * and which session a pane is on all rest on it, and a look that fails says
 * nothing, so a list that cannot be read made quests late, or missed them,
 * without a word. Failing for a minute, it is said in the window and the log.
 *
 * The readers, each its own run of failures: `shared`, the list every feature
 * uses (main/liveness), and `panes`, the short one that ties a session to its
 * pane (main/pty processParents), which gives up sooner. And `files:…`: which
 * program holds a command's or a Codex job's file open (`lsof`), by which one
 * that writes no ending is known to live. For display alone.
 */
import { atTime } from '@core/questPlain'
import { steadyNow } from '@core/steadyClock'
import { log } from './log'

/** `files:<kind>`: each kind of `lsof` call by itself, since one that answers says nothing of another that never does. */
export type ProcReader = 'shared' | 'panes' | `files:${string}`
const ofFiles = (k: ProcReader): boolean => k.startsWith('files:')

/** Failing this long is said. */
export const UNREAD_SAID_MS = 60_000
/** Not asked for this long (the Mac slept, no pane needs it), a run of failures is over: nothing is known of now. */
const UNASKED_MS = 3 * 60_000

interface Run { from: number; wall: number; last: number }

export function createProcHealth(deps: { wall(): number; mono(): number; changed(): void }) {
  const runs = new Map<ProcReader, Run>()
  /** What is said: since when it fails, on the wall clock, and whether it is the list of programs itself, which is worse than who holds which file. Null: nothing. */
  let said: { since: number; list: boolean } | null = null
  const settle = (tell: boolean): void => {
    const now = deps.mono()
    for (const [k, r] of runs) if (now - r.last > UNASKED_MS || now < r.last) runs.delete(k)
    const bad = [...runs].filter(([, r]) => r.last - r.from >= UNREAD_SAID_MS)
    const list = bad.some(([k]) => !ofFiles(k))
    if (bad.length ? said?.list === list : said === null) return
    if (bad.length) {
      // BY THE WORSE OF THEM, and since that one began: said again, in its own words, though the other was said or dismissed.
      const since = Math.min(...bad.filter(([k]) => ofFiles(k) !== list).map(([, r]) => r.wall))
      log.warn('process-list-unread', { readers: bad.map(([k]) => k), since })
      said = { since, list }
    } else {
      log.info('process-list-read-again', { since: said!.since })
      said = null
    }
    if (tell) deps.changed()
  }
  return {
    /** One read of the list: did it answer? `took`: how long it was at it, since a look can run most of a minute. */
    note(reader: ProcReader, ok: boolean, took = 0): void {
      const now = deps.mono()
      const r = runs.get(reader)
      if (ok) runs.delete(reader)
      else if (r && now >= r.last && now - r.last <= UNASKED_MS) r.last = now
      else runs.set(reader, { from: now - took, wall: deps.wall() - took, last: now })
      settle(true)
    },
    /** What the window says, or null. Asked at every push, so a run nobody continues is over by then. */
    view(): { since: number; list: boolean; message: string } | null {
      // Asked while a snapshot is built: nobody is told from here.
      settle(false)
      return said === null ? null : {
        ...said,
        message: `harNES could not ${said.list ? "read this Mac's list of running programs" : 'see which programs hold which files open'} since ${atTime(said.since, deps.wall()).replace(/^at /, '')}. Until it can, a quest may show late, show wrongly or be missed.`,
      }
    },
  }
}

let changed = (): void => {}
/** The app's one. */
export const procHealth = createProcHealth({ wall: () => Date.now(), mono: () => steadyNow(), changed: () => changed() })
/** Who is told when it starts or stops being said (main/index). */
export function onProcHealth(fn: () => void): void {
  changed = fn
}
