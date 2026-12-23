/** What the SHELLS camp shows on the demo board. See main/demo. */

import { ORPHAN_DETACHED } from '@core/quests'
import type { ShellDetail } from './ipc'
import type { ShellsView } from './core'

/** The demo pane that started them: cinder, whose dev server is on its PORTS strip. */
export const DEMO_SHELLS_PANE = 'demo-8'

/** The pane the booklet's card page shows: tidepool, so its card carries a >_ count. */
export const DEMO_CARD_SHELL_PANE = 'demo-2'

/** On the quest-state board, the pane that shows every way a quest ends (main/demoQuests demo-1). */
export const DEMO_MIXED_PANE = 'demo-1'
/** On the quest-state board, the pane still reading its history: its saved command is held (UNCONFIRMED). */
export const DEMO_HELD_PANE = 'demo-5'

/**
 * Two background commands on one pane: the dev server still running, and a
 * test run that failed. And one on tidepool, still running, for the shell
 * count on the card the booklet labels. Stated, like every other demo value - no transcript
 * or output file is behind them, so SHOW FILE has nothing to show.
 */
export function demoShells(now: number): { view: ShellsView; details: Record<string, ShellDetail> } {
  const min = 60_000
  return {
    view: {
      [DEMO_SHELLS_PANE]: [
        {
          id: 'demo-shell-1',
          paneId: DEMO_SHELLS_PANE,
          description: 'Start the dev server',
          state: 'running',
          startedAt: now - 48 * min,
          endedAt: null,
          lastOutputAt: now - 2 * min,
          reason: null,
          alive: true,
          // A dev server: it serves a port, so it never keeps its pane at work.
          serving: true,
        },
        {
          id: 'demo-shell-2',
          paneId: DEMO_SHELLS_PANE,
          description: 'Run the end-to-end tests',
          state: 'failed',
          startedAt: now - 19 * min,
          endedAt: now - 14 * min,
          lastOutputAt: now - 14 * min,
          reason: { kind: 'exit', code: 1 },
          serving: false,
        },
      ],
      [DEMO_CARD_SHELL_PANE]: [
        {
          id: 'demo-shell-3',
          paneId: DEMO_CARD_SHELL_PANE,
          description: 'Watch the pricing page build',
          state: 'running',
          startedAt: now - 9 * min,
          endedAt: null,
          lastOutputAt: now - 1 * min,
          reason: null,
          alive: true,
          serving: false,
        },
      ],
    },
    details: {
      'demo-shell-1': {
        command: 'npm run dev',
        output: '  VITE v6.0.3  ready in 412 ms\n\n  ➜  Local:   http://localhost:5173/\n  ➜  press h + enter to show help',
        file: null,
      },
      'demo-shell-2': {
        command: 'npm run test:e2e',
        output: ' ✓ timeline loads a project (1.2s)\n ✓ export dialog opens (0.8s)\n ✗ export renders 30fps\n   Error: expected 900 frames, got 899\n\n 2 passed, 1 failed',
        file: null,
      },
      'demo-shell-3': {
        command: 'npm run build -- --watch',
        output: 'vite v6.0.3 building for production...\nwatching for file changes...\n✓ built in 1.84s',
        file: null,
      },
    },
  }
}

/**
 * THE QUEST-STATE BOARD's commands (main/demoQuests): the demo's, plus one cut
 * at its time limit and one whose pane was closed while it ran (DETACHED).
 */
export function questStateShells(now: number): { view: ShellsView; details: Record<string, ShellDetail> } {
  const min = 60_000
  const d = demoShells(now)
  d.view[DEMO_SHELLS_PANE]!.push({
    id: 'demo-shell-4',
    paneId: DEMO_SHELLS_PANE,
    description: 'Soak test the encoder',
    state: 'time-limit',
    startedAt: now - 70 * min,
    endedAt: now - 40 * min,
    lastOutputAt: now - 40 * min,
    reason: { kind: 'time-limit', limit: '30m', code: 124 },
    exitCode: 124,
    serving: false,
  })
  // A Monitor watcher and a Workflow run, each with its own tag (MONITOR, WORKFLOW).
  d.view[DEMO_SHELLS_PANE]!.push(
    {
      id: 'demo-shell-6',
      paneId: DEMO_SHELLS_PANE,
      description: 'Watch the deploy log for errors',
      state: 'running',
      startedAt: now - 12 * min,
      endedAt: null,
      lastOutputAt: now - 1 * min,
      reason: null,
      alive: true,
      serving: false,
      kind: 'monitor',
    },
    {
      id: 'demo-shell-7',
      paneId: DEMO_SHELLS_PANE,
      description: 'Audit every export preset against the spec',
      state: 'running',
      startedAt: now - 26 * min,
      endedAt: null,
      lastOutputAt: now - 2 * min,
      reason: null,
      alive: true,
      serving: false,
      kind: 'workflow',
    },
    {
      id: 'demo-shell-8',
      paneId: DEMO_SHELLS_PANE,
      description: 'Rename the timeline modules',
      state: 'done',
      startedAt: now - 95 * min,
      endedAt: now - 61 * min,
      lastOutputAt: now - 61 * min,
      reason: null,
      serving: false,
      kind: 'workflow',
    },
  )
  // A saved one put back that no look this run has confirmed yet: UNCONFIRMED,
  // with when it was last seen running, never RUNNING.
  d.view[DEMO_SHELLS_PANE]!.push({
    id: 'demo-shell-9',
    paneId: DEMO_SHELLS_PANE,
    description: 'Tail the render farm log',
    state: 'running',
    startedAt: now - 64 * min,
    endedAt: null,
    lastOutputAt: now - 15 * min,
    reason: null,
    alive: false,
    checkedAt: now - 14 * min,
    serving: false,
  })
  // On the pane still reading its history (demo-5): a saved command not
  // confirmed yet, held beside its held helper and job.
  d.view[DEMO_HELD_PANE] = [{
    id: 'demo-shell-11',
    paneId: DEMO_HELD_PANE,
    description: 'Watch the asset server',
    state: 'running',
    startedAt: now - 80 * min,
    endedAt: null,
    lastOutputAt: now - 13 * min,
    reason: null,
    alive: false,
    checkedAt: now - 12 * min,
    serving: false,
  }]
  d.details['demo-shell-11'] = { command: 'npm run assets -- --watch', output: null, file: null }
  // On the mixed pane (demo-1), a command cut at its time limit beside the helpers' ends.
  d.view[DEMO_MIXED_PANE] = [{
    id: 'demo-shell-10',
    paneId: DEMO_MIXED_PANE,
    description: 'Soak test the save loader',
    state: 'time-limit',
    startedAt: now - 80 * min,
    endedAt: now - 20 * min,
    lastOutputAt: now - 20 * min,
    reason: { kind: 'time-limit', limit: '1h', code: 124 },
    exitCode: 124,
    serving: false,
  }]
  d.details['demo-shell-9'] = { command: 'tail -f farm/render.log', output: null, file: null }
  // Its output file is gone: OUTPUT says so, never "no output".
  d.details['demo-shell-10'] = { command: 'timeout 1h npm run soak -- --loader', output: null, file: null, read: 'not-found' }
  d.details['demo-shell-6'] = { command: 'tail -f deploy.log | grep --line-buffered ERROR', output: null, file: null }
  d.details['demo-shell-7'] = { command: 'workflows/scripts/audit-presets.js', output: null, file: null }
  d.details['demo-shell-8'] = { command: 'workflows/scripts/rename-modules.js', output: 'Renamed 14 modules. Tests pass.', file: null }
  d.view[ORPHAN_DETACHED] = [
    {
      id: 'demo-shell-5',
      paneId: ORPHAN_DETACHED,
      description: 'Rebuild the thumbnail cache',
      state: 'running',
      startedAt: now - 30 * min,
      endedAt: null,
      lastOutputAt: now - 3 * min,
      reason: null,
      serving: false,
      detached: { label: 'P6 LANTERNFISH' },
    },
  ]
  return d
}
