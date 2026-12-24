/**
 * STANDBY: a console that is on the board but whose process has not started.
 *
 * Restore used to start every saved console at once. A board of twenty-one
 * came back as twenty-one Claude Code processes, each with its own MCP
 * servers - about 320 MB of footprint apiece before any of them had grown - and
 * macOS charges every one of them to harNES. A day of that ended in the system's
 * "out of application memory" window with harNES named at almost 9 GB, for
 * sessions most of which nobody had opened since launch.
 *
 * A restored conversation is idle by construction - resuming one does not start
 * a turn - so a card that is drawn from its transcript and started only when you
 * open it shows exactly what the running one would have, at none of the cost.
 *
 * Pure: the start functions are the caller's, and nothing here touches a
 * process. Main holds one of these; see main/index.ts wake.
 */

export type RestoreMode = 'demand' | 'all' | 'off'
export const RESTORE_MODES: RestoreMode[] = ['demand', 'all', 'off']

/**
 * Does a restored pane come back on standby?
 *
 * A SUMMONS MEMBER NEVER DOES. The relay types into its partner and waits for it
 * to be ready, and a partner with no process can never become ready - the duo
 * would sit there for ever looking like it was thinking.
 */
export function restoresOnStandby(mode: RestoreMode, inGroup: boolean): boolean {
  return mode === 'demand' && !inGroup
}

/**
 * A PANE WHOSE CHAT IS GONE COMES BACK ALL THE SAME, and starts a
 * new one. What it says of that, until the owner writes in it. `model`: the
 * first model it was seen on, which is only ever read out of the chat's own
 * file, so there was one. `prompted`: Enter was pressed in it, which may have
 * answered a question before any chat began. Neither: nothing was lost.
 */
export function lostChatSay(was: { model?: string | null; prompted?: number | null }): string | null {
  if (was.model) return 'New chat. Claude Code no longer has the old one.'
  return was.prompted ? 'New chat. No earlier one was found.' : null
}

/** AN AGENT TYPED INTO A TERMINAL, its chat not known: it comes back in its seat, and this says how to get the chat. */
export const untoldChatSay = (was: { model?: string | null; prompted?: number | null }): string | null =>
  was.model || was.prompted ? "New chat. harNES couldn't find the one open here. If there was one, type /resume to pick it." : null

/** A CODEX PANE STARTS A NEW CHAT AFTER EVERY RESTART, however it was opened. Nothing to say where nobody ever wrote. */
export const codexChatSay = (was: { model?: string | null; prompted?: number | null }): string | null =>
  was.model || was.prompted ? 'New chat. To go on with your last one, type /resume.' : null

export type Start = () => Promise<void>

export class Standby {
  private readonly held = new Map<string, Start>()

  /** Park a pane: `start` is what launching it would have done. */
  hold(id: string, start: Start): void {
    this.held.set(id, start)
  }

  has(id: string): boolean {
    return this.held.has(id)
  }

  ids(): string[] {
    return [...this.held.keys()]
  }

  get size(): number {
    return this.held.size
  }

  /**
   * Hand back a pane's start function, ONCE.
   *
   * Removed before the caller runs it, so a second wake arriving while the
   * first is still spawning finds nothing to start - two processes on one pane
   * is the failure the PTY layer already spends a whole file defending against.
   */
  take(id: string): Start | null {
    const start = this.held.get(id) ?? null
    this.held.delete(id)
    return start
  }

  /** The pane was closed while parked: there is nothing left to start. */
  forget(id: string): void {
    this.held.delete(id)
  }
}

/** The parked panes that are now on the stage, and so have to be started. */
export function dueToWake(ids: readonly string[], visible: (id: string) => boolean): string[] {
  return ids.filter(visible)
}
