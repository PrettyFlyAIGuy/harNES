/** Hired mercs' calls across the bridge. */

import type { MercReport } from '@shared/ipc'

export const HIRED_CH = {
  hiredClear: 'harnes:hiredClear',
  hiredSeen: 'harnes:hiredSeen',
  hiredReveal: 'harnes:hiredReveal',
  hiredReport: 'harnes:hiredReport',
} as const

/**
 * A ROW'S RESULT, read when opened: its request and answer whole,
 * of the job and attempt the row was drawn at, in the host's report fields
 * (MercReport): `status` 'unavailable' for a record there but unreadable,
 * 'not-found' for one gone or a turn it does not hold; `none` and
 * `askedNone` say why a text is missing, where the feature knows.
 */
export type HiredReport = Pick<MercReport, 'text' | 'file' | 'asked' | 'askedCut' | 'status' | 'none' | 'askedNone' | 'askedRest'>

export interface HiredApi {
  /**
   * Sweep the ended hired jobs shown under these panes (or orphan windows) out of the log:
   * only the rows drawn (`picks`), each at the attempt it was drawn at. Without them it
   * clears nothing and resolves false.
   */
  hiredClear(paneIds: string[], picks?: Array<{ pane: string; id: string; attempt: string | null }>): Promise<boolean>
  /**
   * The owner opened these rows (by record key): a LOST CONTACT looked at moves to HISTORY.
   * `attempts[i]` is the attempt the row was drawn at: only that attempt is marked,
   * never a newer one that arrived between the draw and the click.
   */
  hiredSeen(keys: string[], attempts?: Array<string | null>): Promise<void>
  /** RESULT: the row's request and answer whole, for the job (record key) and the attempt it was drawn at. */
  hiredReport(key: string, attempt: string | null): Promise<HiredReport>
  /** Show a job's record in Finder. */
  hiredReveal(id: string): Promise<void>
}
