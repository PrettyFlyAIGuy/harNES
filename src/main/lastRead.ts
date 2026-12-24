/**
 * THE LAST READ OF A SESSION. Whenever harNES stops following a
 * session's helpers, whatever the reason (its pane closed, its agent gone, its
 * host found gone), the session is read once more to its end, by a reader of
 * its own, with nothing running in it. A helper started a moment before is then
 * on record, and one that had finished keeps its own end.
 *
 * Commands and Codex jobs do the same in their own readers, which stay on a
 * session until one whole read that began after it was let go.
 */
import { SessionWatcher, type HelperOwner } from './watcher'
import type { WatcherFiles } from './recordFile'
import type { QuestStore } from './quests'

export interface LastSession {
  sessionId: string
  slug: string
  /** The projects folder it is read from. */
  root: string
  owner: HelperOwner
  /** Where its checkpoints are kept; null: nowhere. */
  noticeDir: string | null
  files?: WatcherFiles | undefined
}

/** A bound on a read that never comes whole (a folder that cannot be listed); each read is one page. */
const READS_MAX = 400

/** Read it to its end. False when it could not be read whole: what the records hold is then all there is. */
export async function readToEnd(s: LastSession, quests: QuestStore, changed: () => void = () => {}, at: (through: number) => void = () => {}): Promise<boolean> {
  const w = new SessionWatcher(s.sessionId, s.slug, changed, s.root, s.noticeDir, quests, s.files)
  try {
    w.setOwner(s.owner)
    w.setAgentRun(Number.POSITIVE_INFINITY)
    let through = -1
    let still = 0
    for (let i = 0; i < READS_MAX && still < 3; i++) {
      await w.read()
      if (w.helperCoverage() === 'complete') return true
      const now = w.parentReadThrough()
      still = now === through ? still + 1 : 0
      through = now
      at(now)
    }
    return false
  } catch {
    return false
  } finally {
    w.dispose()
  }
}
