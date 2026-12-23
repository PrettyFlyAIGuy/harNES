/**
 * THE BOARD GOING OUT: to the window, and to disk. The two share this path, so
 * the rule that matters most lives in one place: nothing is saved until the
 * restore has settled, because a save before then writes an empty board over the
 * one you had. See main/restore.
 */

export interface PublishDeps<Input> {
  hasWindow(): boolean
  /** Start anything parked that is now on stage. */
  wake(): void
  send(): void
  layoutInput(): Input
  /** Keep the frame in case the window cannot report one at the next save. */
  noted(input: Input): void
  settled(): boolean
  save(input: Input): void
  /**
   * Before the restore settles, in place of the save: only the owner's CLEAR
   * and seen marks go into the saved layout, the board itself untouched.
   */
  unsettled?(): void
}

export interface Publisher {
  push(urgent?: boolean): void
  /**
   * NOTHING GOES OUT AFTER THIS. For quit, once the last save is done: panes exiting as
   * the app goes down would otherwise each save a board with fewer panes on it, and the
   * file would end up empty.
   */
  stop(): void
}

export const PUSH_DELAY_MS = 50

export function createPublisher<Input>(deps: PublishDeps<Input>): Publisher {
  let timer: ReturnType<typeof setTimeout> | null = null
  let stopped = false

  function flush(): void {
    timer = null
    // EVERY STAGE CHANGE ENDS HERE, so this is the one place that has to ask
    // whether a parked pane just came on stage. Taken before the snapshot is
    // built, so the card stops saying STANDBY in the same frame it opens.
    deps.wake()
    deps.send()
    // Saved continuously rather than only on quit, so a crash costs the layout
    // nothing. saveLayout is a no-op when nothing has actually moved.
    const input = deps.layoutInput()
    deps.noted(input)
    if (deps.settled()) deps.save(input)
    else deps.unsettled?.()
  }

  return {
    /**
     * Send the board to the window.
     *
     * COALESCED, because many watcher events can land in one tick and each would
     * otherwise rebuild and resend the whole board. URGENT skips the wait: a
     * switch you clicked is waiting on this snapshot to draw, and the 50ms that
     * batches background chatter was most of the time between the click and the
     * pane on screen - measured, see core/switching. An urgent push also takes
     * any coalesced one with it, since it sends the same board.
     */
    push(urgent = false) {
      if (stopped || !deps.hasWindow()) return
      if (urgent) {
        if (timer) clearTimeout(timer)
        flush()
        return
      }
      if (timer) return
      timer = setTimeout(flush, PUSH_DELAY_MS)
    },

    stop() {
      stopped = true
      if (timer) clearTimeout(timer)
      timer = null
    },
  }
}

/**
 * THE OWNER'S MARKS INTO THE SAVED LAYOUT, BEFORE THE RESTORE SETTLES (round
 * 9, round 10): the saved layout AS IT IS ON DISK NOW (`read`), with only the
 * features' data replaced by `marks` (each feature's saved data with this
 * run's CLEAR and seen marks; FeatureHandle.ownerMarks). The panes, stage,
 * settings and everything else are written back exactly as read, so a change
 * another writer made since launch is kept. A file that cannot be read now
 * gets nothing: the marks stay in memory for the settled save. Nothing once
 * settled (the whole board is saved then), nothing when no mark is new; a
 * refused save is tried again at the next call.
 *
 * CHEAP WHEN NOTHING MOVED: the file is read again only when a mark is new
 * against the last layout read or written, or the file's stamp (`stamp`:
 * size, time, inode) is not the one last seen.
 */
export function createMarksSaver<L extends { features: Record<string, unknown> }>(deps: {
  settled(): boolean
  /** The saved layout as it is now; null when it cannot be read (or is not there). */
  read(): L | null
  /** The file's identity now (size, mtime, inode); null when it cannot be told. */
  stamp(): string | null
  marks(saved: L['features']): { data: L['features']; print: string }
  save(layout: L): boolean
}): () => boolean {
  let last: L | null = null
  let lastStamp: string | null = null
  return () => {
    if (deps.settled()) return false
    const stamp = deps.stamp()
    if (last && stamp !== null && stamp === lastStamp && !deps.marks(last.features).print) return false
    const now = deps.read()
    if (!now) return false
    const { data, print } = deps.marks(now.features)
    if (!print) {
      last = now
      lastStamp = stamp
      return false
    }
    const next = { ...now, features: data }
    if (!deps.save(next)) return false
    last = next
    lastStamp = deps.stamp()
    return true
  }
}
