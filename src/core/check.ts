/** What running an acceptance check found. See main/check. */
export interface CheckResult {
  ok: boolean
  code: number | null
  at: number
  /** The tail of what it printed, for the reviewer. */
  output: string
}
