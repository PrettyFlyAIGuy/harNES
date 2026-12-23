/**
 * THE TOP BAR IN A NARROW WINDOW. It never wraps, and it used to run off the
 * right edge at 840px, taking YOUR TURN with it. Now things give way in a fixed
 * order as the room runs out, so YOUR TURN is always whole:
 *
 *   0  everything
 *   1  UPTIME goes
 *   2  YOUR TURN narrows, 264 to 212px (its name ellipsises sooner)
 *   3  WORKING n goes, whole
 *
 * Pure: Hud measures the zones and draws the level.
 */

/** YOUR TURN's zone, wide and narrow: styles.css .zone.nowzone draws the same two. */
export const TURN_WIDE_PX = 264
export const TURN_NARROW_PX = 212

export type HudLevel = 0 | 1 | 2 | 3

export interface HudWidths {
  /** Inside the bar's padding. */
  room: number
  /** The brand and the counts, which never give way. */
  fixed: number
  uptime: number
  /** The last zone at its natural width: WORKING n, 0 when empty. */
  last: number
}

export function hudLevel({ room, fixed, uptime, last }: HudWidths): HudLevel {
  if (fixed + uptime + TURN_WIDE_PX + last <= room) return 0
  if (fixed + TURN_WIDE_PX + last <= room) return 1
  if (fixed + TURN_NARROW_PX + last <= room) return 2
  return 3
}
