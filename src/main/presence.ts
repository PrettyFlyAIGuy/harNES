/**
 * IS SOMEBODY LOOKING AT harNES NOW? The one answer, for everything that marks
 * something as seen or decides that a notice is not needed.
 *
 * "On the stage of a focused window" is not it: a Mac left alone overnight with
 * harNES in front keeps both, and every reply that finished in the night was
 * marked seen by an empty room. So a person is here only while
 *
 *  - harNES's window has the focus, and is shown, not closed or minimised.
 *    Asked of the window in main: the page is told it is visible even while it
 *    is hidden (window.ts, backgroundThrottling);
 *  - the Mac is awake, unlocked and on this user's screen;
 *  - there was a key, click or movement on the Mac in the last minute, and
 *    since the Mac came back, if it slept or was locked;
 *  - and that somebody brought harNES to the front, or has touched the Mac
 *    since. harNES coming forward by itself (it was launched, another app
 *    closed) is not a person.
 *
 * HERE IS NOT THE SAME AS SAW IT. Somebody who walks off is still "here" for up
 * to a minute, so whatever turns up in that minute is not seen by being on
 * screen: ask `touchedSince` with when it turned up.
 */

/** No input for this long: nobody is here. */
export const AWAY_AFTER_S = 60
/** Back at the Mac this long before what was waiting on screen counts as seen. The quest log's own dwell. */
export const LOOK_MS = 1_500

export interface PresenceDeps {
  /** A clock that never goes back (core/steadyClock). */
  now(): number
  /** A wall-clock time on that clock. Absent: the same. */
  fromWall?(t: number): number
  /** The window has the focus and is on screen. */
  inFront(): boolean
  /** Whole seconds since the last input anywhere on the Mac (powerMonitor.getSystemIdleTime). */
  idleSeconds(): number
  /** The system says the screen is locked (powerMonitor.getSystemIdleState). */
  locked(): boolean
  /** Read at every question, so a scripted run can change its answer. */
  env(): Record<string, string | undefined>
}

export interface Presence {
  /** Somebody is looking at harNES now. */
  here(): boolean
  /** ...and has been for LOOK_MS: long enough that what is on screen has been seen. */
  looking(): boolean
  /**
   * There was a key, click or movement on the Mac at or after `t` (epoch ms, wall clock).
   * The system counts whole seconds, so a touch is known about a second late,
   * and "it could be either" is no.
   */
  touchedSince(t: number): boolean
  /**
   * What is on screen has been seen up to this time: the last touch, while
   * somebody is looking. Null: nobody is. The other rounding: a touch in the
   * second now running is now, so nothing flickers for somebody at the keys.
   */
  seenUpTo(): number | null
  /** Since when somebody has been here without a break. Null: nobody is. */
  hereSince(): number | null
  /** The window got or lost the focus. `itself`: harNES came forward without being asked. */
  focus(on: boolean, itself?: boolean): void
  /** The Mac slept, locked or switched user (true), or came back from it (false). */
  away(why: 'sleep' | 'lock' | 'user', on: boolean): void
}

/**
 * WHAT A SCRIPTED RUN SAYS. Demo and smoke runs have no person and often no
 * visible window, so they state it: HARNES_SMOKE_PRESENT=1 somebody is here,
 * 0 nobody is, real: work it out as usual. Unsaid, somebody is, which is what
 * those runs have always assumed. Null on a normal launch: worked out.
 */
export function statedPresence(env: Record<string, string | undefined>): boolean | null {
  const said = env['HARNES_SMOKE_PRESENT']
  if (said === 'real') return null
  if (said) return said !== '0'
  return Object.keys(env).some((k) => env[k] && (k === 'HARNES_DEMO' || k.startsWith('HARNES_SMOKE_'))) ? true : null
}

export function createPresence(deps: PresenceDeps): Presence {
  /** Why the Mac is away, and since when. */
  const gone = new Map<string, number>()
  /** When it last came back. The idle clock may leave sleep out, so a touch worked out to be older than this proves nothing. */
  let backAt = -Infinity
  /** The latest time there certainly was a touch at or after. */
  let touch = -Infinity
  let focusedAt: number | null = null
  /** Somebody has shown themselves since harNES came to the front. */
  let touched = false
  let since: number | null = null

  const idle = (): number => {
    const said = deps.env()['HARNES_SMOKE_IDLE']
    return said ? Number(said) : deps.idleSeconds()
  }

  /** The idle seconds now, and what they prove. */
  const sample = (): number => {
    const s = idle()
    // WHOLE SECONDS: 0 can mean 0.9 s ago, so the touch is only known to be after this.
    const after = deps.now() - (s + 1) * 1_000
    if (after >= backAt && after > touch) touch = after
    return s
  }

  /** Somebody has to show themselves again after this. */
  const startOver = (): void => {
    backAt = deps.now()
    since = null
    touched = false
    if (focusedAt !== null) focusedAt = backAt
  }

  const real = (): boolean => {
    if (!deps.inFront() || deps.locked()) return false
    const s = sample()
    // A LOST "UNLOCKED" OR "AWAKE" HEALS: the system says it is not locked, and
    // somebody has touched the Mac since. Not for another user's session.
    for (const [why, at] of gone) {
      if (why === 'user' || touch < at) continue
      gone.delete(why)
      startOver()
    }
    if (gone.size > 0) return false
    if (!(s < AWAY_AFTER_S)) return false
    if (!touched) {
      if (focusedAt === null) focusedAt = deps.now()
      touched = touch >= focusedAt
    }
    return touched
  }

  const here = (): boolean => {
    const yes = statedPresence(deps.env()) ?? real()
    since = yes ? since ?? deps.now() : null
    return yes
  }

  const looking = (): boolean => here() && deps.now() - since! >= LOOK_MS

  return {
    here,
    looking,
    hereSince: () => (here() ? since : null),
    touchedSince(t) {
      const env = deps.env()
      const stated = statedPresence(env)
      if (stated !== null && !(stated && env['HARNES_SMOKE_IDLE'])) return stated
      sample()
      return touch >= (deps.fromWall?.(t) ?? t)
    },
    seenUpTo() {
      if (!looking()) return null
      const env = deps.env()
      return statedPresence(env) && !env['HARNES_SMOKE_IDLE'] ? deps.now() : deps.now() - idle() * 1_000
    },
    focus(on, itself = false) {
      focusedAt = on ? deps.now() : null
      // The click or the keys that brought it forward are the person.
      touched = on && !itself && idle() <= 1
      if (!on) since = null
    },
    away(why, on) {
      if (on) gone.set(why, deps.now())
      else if (gone.delete(why)) startOver()
    },
  }
}
