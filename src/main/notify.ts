/**
 * Tell the system a pane needs you.
 *
 * The ONLY thing in this app that reaches outside its own window, so it is
 * deliberately narrow: one line naming the pane, a click that brings you to
 * it, and nothing else. A failure to notify is never worth a crash - the
 * platform can refuse, and the rail is still saying the same thing.
 */

import { alertText, doneText } from '@core/hud'
import { failureWords } from '@core/turnFailure'
import { fallbackTitle } from '@core/transcript'
import { log } from './log'
import { couldNotRun, type Pane } from './panes'

export interface NotifyDeps {
  supported(): boolean
  show(text: { title: string; body: string }, onClick: () => void): void
  /** Where you were going anyway: the window, on that pane. */
  focusPane(pane: Pane): void
}

/** Panes that finished with nobody looking, as one banner. One opens its pane; several open the list of what needs you. */
export function notifyDone(panes: readonly Pane[], deps: NotifyDeps & { showNeeds(): void }): void {
  try {
    if (panes.length === 0 || !deps.supported()) return
    const text = doneText(panes.map((p) => ({ slot: p.slot, title: fallbackTitle(p.cwd) })))
    deps.show(text, () => (panes.length === 1 ? deps.focusPane(panes[0]!) : deps.showNeeds()))
    log.info('notify', { panes: panes.map((p) => p.id), reason: 'done' })
  } catch (err) {
    log.warn('notify-failed', { err: String(err) })
  }
}

export function notifyPane(pane: Pane, deps: NotifyDeps): void {
  try {
    if (!deps.supported()) return
    const text = alertText({
      slot: pane.slot,
      // The PROJECT, so a notification says where to go rather than what the
      // conversation drifted into being called.
      title: fallbackTitle(pane.cwd),
      needsReason: pane.triaged.needsReason,
      why: couldNotRun(pane) ? pane.notStarted!.say.split(/\.(?: |$)/)[0]! : pane.failure ? failureWords(pane.failure, Date.now()) : null,
    })
    deps.show(text, () => deps.focusPane(pane))
    log.info('notify', { pane: pane.id, reason: pane.triaged.needsReason })
  } catch (err) {
    log.warn('notify-failed', { pane: pane.id, err: String(err) })
  }
}
