/** Background shells' calls across the bridge. */

export const SHELLS_CH = {
  shellsClear: 'harnes:shellsClear',
  shellsSeen: 'harnes:shellsSeen',
  shellsDetail: 'harnes:shellsDetail',
  shellsReveal: 'harnes:shellsReveal',
} as const

/** What OUTPUT opens: the command as written and the end of what it printed. */
export interface ShellDetail {
  command: string
  /** Characters of the command past what `command` carries: never called whole when cut. */
  commandCut?: number
  output: string | null
  file: string | null
  /**
   * WHAT THE READ OF ITS OUTPUT FOUND: a text is a claim. `empty`
   * a file read that holds nothing; `blank` one that holds only blank lines or
   * control codes; `not-found` and `unreadable` a read that failed; `no-file`
   * no output file on record. Absent (a demo's): no claim past `output`.
   */
  read?: 'ok' | 'empty' | 'blank' | 'not-found' | 'unreadable' | 'no-file'
  /** Bytes of the file before what `output` shows, and the file's size when read. */
  omitted?: number
  size?: number
  /** Still running when it was read: an empty file then says "nothing printed yet". */
  running?: boolean
}

export interface ShellsApi {
  /** Sweep these panes' stopped and failed shells out of the log. Running ones stay. */
  shellsClear(paneIds: string[], picks?: Array<{ pane: string; id: string; attempt: string | null }>): Promise<void>
  /** The quest log listed these while following their pane: a restart-stopped one moves to DONE. */
  shellsSeen(shellIds: string[]): Promise<void>
  /** A shell's command and the tail of its output, read now. */
  shellsDetail(id: string): Promise<ShellDetail | null>
  /** Show a shell's output file in Finder. */
  shellsReveal(id: string): Promise<void>
}
