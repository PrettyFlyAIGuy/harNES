/**
 * THE TIME, FOR MEASURING WITH. Everything harNES decides by "how long since"
 * (is this pane quiet, has it finished, was that seen, is it time again) used
 * Date.now(), and a clock set back two hours made every answer "not yet" for
 * two hours: panes never quiet, replies never DONE.
 *
 * steadyNow() is the wall clock until the wall clock goes back; from then on
 * it carries on from where it was. It follows jumps forward, because waking
 * from sleep is one. So it can be compared with a wall time taken before, and
 * with no change to the clock it IS Date.now().
 *
 * NOT for a time that is shown, saved, or compared with another program's.
 */
export interface SteadyClock {
  now(): number
  /** How far it is ahead of the wall clock: 0 until that is set back. */
  ahead(): number
}

export function createSteadyClock(wall: () => number = () => Date.now()): SteadyClock {
  let last = -Infinity
  let ahead = 0
  return {
    now() {
      const w = wall()
      if (w + ahead < last) ahead = last - w
      last = w + ahead
      return last
    },
    ahead: () => ahead,
  }
}

const clock = createSteadyClock()
export const steadyNow = (): number => clock.now()
/** A wall time as this clock would have it, for asking it about something that is stamped with the wall clock. */
export const steadyFromWall = (t: number): number => {
  clock.now()
  return t + clock.ahead()
}
