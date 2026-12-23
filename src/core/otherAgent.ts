/**
 * OPEN THIS FOLDER IN THE OTHER AGENT (⌥⌘N): the project you have open in
 * Claude, open in Codex too, and the other way round. A plain new pane beside
 * the one you are in: no pairing, no summon. Main does it (ipc/panes openOther).
 */

/** The chord. Option turns N into a dead key or a tilde on many layouts, so those count too. */
export function isOtherAgentKey(e: { key: string; code?: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean }): boolean {
  if (!e.metaKey || e.ctrlKey || !e.altKey || e.shiftKey) return false
  return e.key === 'n' || e.key === 'N' || e.key === '\u02dc' || (e.key === 'Dead' && e.code === 'KeyN')
}

/** The agent to open: the one asked for, or the first that is not the pane's own. Null when there is none. */
export function otherAgent(own: string, ids: readonly string[], want?: string | null): string | null {
  return ids.find((id) => id !== own && (want == null || id === want)) ?? null
}
