/**
 * WHAT HAS STOPPED, for the parts that leave nothing behind to say so (a screen
 * that closed itself, a feature's window), and the features the board is doing
 * without. Outside React: it has to outlive the board it is about.
 */

export interface StoppedNote {
  key: string
  say: string
  /** Its button. None: it can only be put away. */
  reload?: () => void
}

let notes: readonly StoppedNote[] = []
const heard = new Set<() => void>()
const tell = (): void => { for (const f of [...heard]) f() }

export const stoppedNotes = (): readonly StoppedNote[] => notes
export const isStopped = (key: string): boolean => notes.some((n) => n.key === key)
export function onStopped(f: () => void): () => void {
  heard.add(f)
  return () => { heard.delete(f) }
}
export function noteStopped(note: StoppedNote): void {
  notes = [...notes.filter((n) => n.key !== note.key), note]
  tell()
}
export function dropStopped(key: string): void {
  if (!isStopped(key)) return
  notes = notes.filter((n) => n.key !== key)
  tell()
}

/* ---- the features ---- */

/** Thrown for a feature whose own code failed while the board was asking it what to draw. */
export class FeatureStopped extends Error {
  constructor(readonly feature: string, readonly label: string, readonly why: unknown) {
    super(why instanceof Error ? why.message : String(why))
    this.name = 'FeatureStopped'
    if (why instanceof Error && why.stack) this.stack = why.stack
  }
}

const off = new Set<string>()
export const featureOn = (key: string): boolean => !off.has(key)
export const featureOff = (key: string): void => { off.add(key) }
export const featuresBack = (): void => off.clear()

/* ---- what goes in the log ---- */

/**
 * An error for the run log. NOTHING A PANE SAID: a message can quote what it
 * choked on (JSON.parse does), so whatever is in quotes stays out.
 */
export function errorForLog(e: unknown): { err: string; stack?: string } {
  const clean = (s: string): string => s.replace(/"[^"\n]*"?|'[^'\n]*'|`[^`\n]*`/g, '"…"').replace(/\s+/g, ' ').slice(0, 200)
  if (!(e instanceof Error)) return { err: `threw a ${typeof e}` }
  // Only the frames: the stack repeats the message, however many lines it has.
  const frames = (e.stack ?? '').split('\n').filter((l) => /^\s*at /.test(l)).slice(0, 12)
  return { err: `${e.name}: ${clean(e.message)}`, ...(frames.length ? { stack: frames.join('\n') } : {}) }
}
