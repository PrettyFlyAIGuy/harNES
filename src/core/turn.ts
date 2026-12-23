/** For a pane's `turnKey`: the reading's stop reason and turn count, and whether that is a finished turn. */
export function turnKeyOf(
  reading: { stopReason: string | null; tasksCompleted: number; lastTurnId?: string | null } | null,
  discovers: boolean,
): { turnKey: string; turnEnded: boolean } {
  if (!reading) return { turnKey: '', turnEnded: false }
  const turnKey = `${reading.stopReason ?? ''}:${reading.tasksCompleted}:${reading.lastTurnId ?? ''}`
  // A turn has ended when the agent says so: `end_turn`, from Claude's
  // transcript or Codex's task_complete. Only an adapter that reports no
  // lifecycle at all - neither a stop reason nor a turn id - falls back to
  // "its count moved", which is how every Codex turn used to be read, and why
  // a fresh Codex pane's first turn was relayed half written.
  const lifecycle = reading.stopReason !== null || (reading.lastTurnId ?? null) !== null
  const turnEnded = reading.stopReason === 'end_turn' || (discovers && !lifecycle)
  return { turnKey, turnEnded }
}
