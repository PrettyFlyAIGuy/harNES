/** The MAC panel's calls across the bridge. */

import type { SortBy } from './mac'

export const LOAD_CH = {
  loadWatch: 'harnes:loadWatch',
  loadStop: 'harnes:loadStop',
  loadActivityMonitor: 'harnes:loadActivityMonitor',
  loadBackupSettings: 'harnes:loadBackupSettings',
} as const

/** What a STOP did, in a sentence when it did not. */
export interface StopResult {
  ok: boolean
  why?: string
}

export interface LoadApi {
  /**
   * The panel is open (say so every couple of seconds) or closed: sample
   * processes only while it is. With the row that is opened and what the list
   * is ordered by.
   */
  loadWatch(on: boolean, openKey: string | null, sort: SortBy): Promise<void>
  /** SIGTERM to this process and what it started, if its pid, name and start time are still what the panel showed. */
  loadStop(pid: number, name: string, birth: number): Promise<StopResult>
  /** Open Activity Monitor. */
  loadActivityMonitor(): Promise<void>
  /** Open System Settings at Time Machine. */
  loadBackupSettings(): Promise<void>
}

/** The leftovers' calls across the bridge. See files-main.ts. */
export const FILES_CH = {
  filesEnd: 'harnes:filesEnd',
  filesKeep: 'harnes:filesKeep',
} as const

/** What END ALL did. */
export interface EndResult {
  ok: boolean
  /** How many were signalled. */
  ended: number
  why?: string
}

export interface FilesApi {
  /** End the leftovers this pane started: each checked against its start time first, SIGTERM, then SIGKILL. */
  filesEnd(paneId: string): Promise<EndResult>
  /** Leave this pane's leftovers alone and stop listing them. */
  filesKeep(paneId: string): Promise<void>
}
