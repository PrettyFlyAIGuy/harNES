/**
 * FITTING THE PANEL IN A LOW WINDOW, where nothing may be cut: the list gives up
 * rows, into "n more", until what is under it is in view.
 *
 * THIS ONCE BLANKED THE WHOLE WINDOW. The advice was worked out from
 * the folded rows, so folding took advice away, which made room, which unfolded
 * the rows, which brought the advice back, without end, and React gave up. So:
 *  - the advice comes from every row, and folding cannot change it (panelParts);
 *  - only something else changing starts the fitting again (`shape`), and from
 *    there the limit only goes down, so it ends after ROW_LIMIT steps at most.
 */

import { ROW_LIMIT, foldRows, suggest, type Suggestion, type UsageRow } from './mac'

/** Rows the list keeps however low the window; past that it scrolls, and only it. */
export const LEAST_ROWS = 2
export const MOST_ROWS = ROW_LIMIT + 1

/** What is drawn for these rows at this limit. */
export function panelParts(
  all: readonly UsageRow[] | null,
  limit: number,
  openKey: string | null,
  ctx: Omit<Parameters<typeof suggest>[0], 'rows'>,
): { rows: UsageRow[] | null; tips: Suggestion[] } {
  return { rows: all && foldRows(all, limit, openKey), tips: all ? suggest({ ...ctx, rows: all }) : [] }
}

export interface Fit {
  /** What the panel was fitted for: anything that changes its height, except the folding itself. */
  shape: string
  limit: number
}
export const UNFITTED: Fit = { shape: '', limit: MOST_ROWS }

/** After a draw: the fit to draw next, or the same one when this is it. `overflows`: the list is taller than its room. */
export function nextFit(f: Fit, shape: string, overflows: boolean): Fit {
  // Room may have come back: from every row again, then down as far as it takes.
  if (f.shape !== shape && f.limit !== MOST_ROWS) return { shape, limit: MOST_ROWS }
  if (overflows && f.limit > LEAST_ROWS) return { shape, limit: f.limit - 1 }
  return f.shape === shape ? f : { shape, limit: f.limit }
}
