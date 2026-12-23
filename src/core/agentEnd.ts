/**
 * AN AGENT THAT STOPPED WITHOUT BEING ASKED TO. Its pane stays, says so and
 * opens the same conversation again; a goodbye closes the pane.
 *
 * Told apart by how the process ended, measured on Claude Code 2.1.355 and
 * Codex 0.179.0: /exit, Ctrl-C twice and Ctrl-D twice all give 0
 * in both. A kill or a crash gives a signal, or 128 + the signal from Claude,
 * which catches SIGTERM (143) and SIGHUP (129).
 */

export const endedUnasked = (code: number | null, signal?: number | null): boolean => Boolean(signal) || (code !== null && code !== 0)

const SIGNALS: Record<number, string> = { 1: 'its terminal was closed', 2: 'something on this Mac ended it', 6: 'it crashed', 9: 'something on this Mac ended it', 10: 'it crashed', 11: 'it crashed', 15: 'something on this Mac ended it' }

/**
 * "NO, EXIT" TO THE TRUST QUESTION is a goodbye, though Claude Code ends it with
 * 1: it says so in its last line (2.1.355, 2026-12-22). Only of a pane that
 * never had a turn; the same words in a chat are talk.
 */
export const declinedTrust = (code: number | null, said: string, hadTurn: boolean): boolean =>
  code === 1 && !hadTurn && /didn['\u2019]t start because this folder isn['\u2019]t trusted/.test(said.replace(/\s+/g, ' '))

/** A signal's cause as a sentence of its own: "It crashed." */
export const signalText = (sig: number): string => (SIGNALS[sig] ?? `signal ${sig}`).replace(/^./, (c) => c.toUpperCase()) + '.'

/** Ctrl-C in the moment before the agent takes the keys: Claude gives 130, a program that does not catch it the signal. */
export const interrupted = (code: number | null, signal: number | null | undefined, pressed: boolean): boolean =>
  pressed && (signal === 2 || code === 130)

/** One sentence for the plate and the banner. */
export function endedText(label: string, code: number | null, signal?: number | null): string {
  const sig = signal || (code !== null && code > 128 && code < 160 ? code - 128 : 0)
  // An error code says that it failed and nothing about why.
  return sig ? `${label} stopped unexpectedly: ${SIGNALS[sig] ?? `signal ${sig}`}.` : `${label} stopped with an error.`
}

/** The end of what was on its screen: rules and frames say nothing and are left out. */
export function lastLines(screen: string, count = 4): string[] {
  return screen
    .split('\n')
    .map((l) => l.replace(/[\u2500-\u259f]/g, ' ').trim())
    .filter((l) => /[\p{L}\p{N}]/u.test(l))
    .slice(-count)
    .map((l) => (l.length > 160 ? `${l.slice(0, 159)}…` : l))
}

/**
 * What it said last. An error exit prints its reason and is gone, often before
 * the window has drawn it: then it is only in the raw output, and goes last.
 */
export function lastSaid(screen: string, out: string, signal?: number | null): string[] {
  const seen = lastLines(screen)
  const last = lastLines(out, 1)[0]
  if (!seen.length) return lastLines(out)
  return signal || !last || seen.some((l) => l.includes(last)) ? seen : [...seen, last].slice(-4)
}

/** What its button will do, after why it stopped. */
export const SAME_CHAT = 'Its chat is saved.'
export const NEW_CHAT = 'harNES found no chat that is certainly its own, so the button starts a new one.'
export const FOLDER_GONE = 'The project folder is missing. Nothing was started.'
