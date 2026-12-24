/**
 * ONE QUIT AT A TIME, AND NEVER STUCK (2026-12-23). A second ⌘Q while the first is being asked about is the same one. But
 * when anything threw while that question was prepared, the first was never over, and every later ⌘Q and log-out was
 * ignored: harNES could only be killed. Now a fault asks the plain question instead, and one that cannot be asked quits.
 */
export interface QuitGateDeps {
  /** Asks what there is to ask; `closed` aborts when the Mac itself is ending. True: quit. */
  ask(closed: AbortSignal): Promise<boolean>
  /** "Quit harNES?", with nothing to prepare. */
  plain(closed: AbortSignal): Promise<boolean>
  quit(): void
  failed(step: 'ask' | 'plain' | 'quit', err: unknown): void
}

export interface QuitGate {
  /** ⌘Q, the menu, the Dock, or the Mac logging out. */
  request(): void
  /** The Mac is logging out or shutting down: a question still open from before would hold it up unseen. It closes as a no, and the Mac's own request is heard after it. */
  macEnds(): void
}

export function createQuitGate(deps: QuitGateDeps): QuitGate {
  let open: AbortController | null = null
  let again = false

  const answer = async (closed: AbortSignal): Promise<boolean> => {
    try {
      return await deps.ask(closed)
    } catch (err) {
      deps.failed('ask', err)
    }
    if (closed.aborted) return false
    try {
      return await deps.plain(closed)
    } catch (err) {
      deps.failed('plain', err)
      return true
    }
  }

  const request = (): void => {
    if (open) {
      if (open.signal.aborted) again = true
      return
    }
    const mine = (open = new AbortController())
    void answer(mine.signal).then((go) => {
      if (go && !mine.signal.aborted) {
        try {
          // On its way: whatever is asked from here on is the same quit.
          return deps.quit()
        } catch (err) {
          deps.failed('quit', err)
        }
      }
      open = null
      if (!again) return
      again = false
      request()
    })
  }

  return { request, macEnds: () => open?.abort() }
}
