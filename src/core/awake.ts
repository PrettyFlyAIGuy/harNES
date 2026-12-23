/**
 * STAY AWAKE: when harNES holds the Mac out of idle sleep.
 *
 * Long agent runs died with the Mac asleep, and the fix people reach for -
 * `caffeinate -i claude` - wraps the agent, which makes the PTY's process
 * caffeinate's rather than Claude's. Summons posts to Claude's socket by that
 * pid, so the wrapper quietly turns every delivery into typing. harNES holds the
 * blocker itself instead (Electron's powerSaveBlocker, the same assertion
 * caffeinate -i makes), and only for as long as there is work.
 *
 * Idle sleep only. The display may still sleep and the screen still lock, and a
 * closed lid still sleeps the machine - none of which this can or should stop.
 */

import type { SessionStatus } from '@shared/types'

export type AwakeMode = 'working' | 'always' | 'off'
export const AWAKE_MODES: AwakeMode[] = ['working', 'always', 'off']

/**
 * A pane that says WORKING but has printed nothing for this long is not
 * trusted to hold the machine awake. An agent mid-turn redraws its spinner
 * constantly, so twenty silent minutes means a stale status, not a long task -
 * and a stale status must not keep a laptop draining all night.
 */
export const STALE_WORK_MS = 20 * 60_000

export interface AwakePane {
  status: SessionStatus
  /** When the pane last printed anything, or null if it never has. */
  lastOutput: number | null
}

export function wantAwake(mode: AwakeMode, panes: readonly AwakePane[], groupActive: boolean, now: number): boolean {
  if (mode === 'off') return false
  if (mode === 'always') return true
  // A group can be at work with every member idle: a Summons quest, say, while
  // harNES runs the check or a message is on its way.
  if (groupActive) return true
  return panes.some((p) => p.status === 'working' && p.lastOutput !== null && now - p.lastOutput < STALE_WORK_MS)
}
