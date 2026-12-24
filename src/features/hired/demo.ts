/** What the CODEX MERCS camp shows on the demo board. See main/demo. */

import { ORPHAN_UNKNOWN } from '@core/quests'
import type { HiredTotal, HiredView } from './core'

/** The demo pane that hired them: cinder, the render project. */
export const DEMO_HIRED_PANE = 'demo-8'

/**
 * Three `codex exec` jobs on one pane, one in each state a job can be in:
 * still working, done with an answer, and lost contact (its writer gone with no end written).
 * Stated, like every other demo value: no Codex record is behind them, so
 * SHOW RECORD has nothing to show.
 */
export function demoJobs(now: number): HiredView {
  const min = 60_000
  const base = { paneId: DEMO_HIRED_PANE, route: 'output' as const, model: 'gpt-6.2-sol', provider: 'openai', file: '' }
  return {
    [DEMO_HIRED_PANE]: [
      {
        ...base,
        id: 'demo-job-1',
        task: 'Review the beat-sync timing in src/sync',
        prompt: 'Read src/sync and check that every cut lands on a beat at 24, 30 and 60fps. Report any cut that drifts by more than one frame.',
        state: 'working',
        startedAt: now - 6 * min,
        finishedAt: null,
        lastCommand: 'rg -n "beatAt" src/sync',
        answer: null,
        effort: 'medium',
      },
      {
        ...base,
        id: 'demo-job-2',
        task: 'Audit the render queue for dropped jobs',
        prompt: 'Read src/render/queue.ts and find every path where a queued job can be lost without an error.',
        state: 'done',
        startedAt: now - 41 * min,
        finishedAt: now - 33 * min,
        receipt: { state: 'delivered', at: now - 33 * min },
        lastCommand: null,
        answer: 'One path loses a job: when the encoder rejects a frame, queue.ts catches the error and moves on without re-queueing. The fix is to re-queue the job once and log the second failure.',
        effort: 'high',
      },
      {
        ...base,
        id: 'demo-job-3',
        task: 'Audit the release script',
        prompt: 'Run release.sh with --dry-run and list every step that would touch the network.',
        state: 'lost-contact',
        since: now - 58 * min,
        startedAt: now - 95 * min,
        finishedAt: now - 58 * min,
        lastCommand: './release.sh --dry-run',
        answer: null,
        effort: 'medium',
      },
    ],
  }
}

/** The demo board's scene that shows every quest state (main/demoQuests). */
export const QUESTS_SCENE = 'quests'

/** On the quest-state board, the pane whose camp is kept with no job in the last day. */
export const DEMO_QUIET_PANE = 'demo-2'
/** On the quest-state board, the pane still reading its history: N RECORDED. */
export const DEMO_READING_PANE = 'demo-5'

/**
 * THE QUEST-STATE BOARD's jobs: the demo's three, plus one cut off by a
 * harNES quit (STOPPED at the quit's time), one whose first request is not
 * read yet (titled "reading"), a Claude job that waits on you (NEEDS INPUT),
 * and one no pane can be proved to own (OWNER UNKNOWN). Totals: a camp with
 * recorded jobs and none in the last day, and a pane whose count is still
 * RECORDED.
 */
export function questStateJobs(now: number): { jobs: HiredView; totals: Record<string, HiredTotal> } {
  const min = 60_000
  const jobs = demoJobs(now)
  const base = { paneId: DEMO_HIRED_PANE, route: 'output' as const, model: 'gpt-6.2-sol', provider: 'openai', file: '', effort: 'medium' }
  jobs[DEMO_HIRED_PANE]!.push(
    {
      ...base,
      id: 'demo-job-4',
      task: 'Profile the waveform renderer',
      prompt: 'Profile src/wave and name the three slowest calls.',
      state: 'stopped',
      quitAt: now - 25 * min,
      startedAt: now - 52 * min,
      finishedAt: now - 25 * min,
      lastCommand: 'node --cpu-prof bench/wave.js',
      answer: null,
      cause: 'harNES quit',
    },
    {
      // Seen with a writer under the pane before its first request was read:
      // listed at once, AT WORK, titled "reading".
      ...base,
      id: 'demo-job-7',
      task: 'reading',
      prompt: null,
      state: 'working',
      startedAt: now - 1 * min,
      finishedAt: null,
      lastCommand: null,
      answer: null,
    },
    {
      ...base,
      agent: 'claude',
      id: 'demo-job-5',
      task: 'Rename the export presets',
      prompt: 'Rename every export preset to the new scheme and ask before touching user files.',
      state: 'needs-input',
      startedAt: now - 12 * min,
      finishedAt: null,
      lastCommand: null,
      answer: null,
      model: 'claude-sonnet-5',
      provider: null,
    },
  )
  jobs[ORPHAN_UNKNOWN] = [
    {
      ...base,
      paneId: ORPHAN_UNKNOWN,
      id: 'demo-job-6',
      task: 'Check the font licenses',
      prompt: 'List every font in assets/ with its license.',
      state: 'done',
      startedAt: now - 80 * min,
      finishedAt: now - 70 * min,
      lastCommand: null,
      answer: 'All seven fonts are under the SIL Open Font License.',
      owner: { state: 'unknown', label: null },
    },
  ]
  // On the pane still reading its history: a saved job not read again yet,
  // held as the records last said, dim in the party band.
  jobs[DEMO_READING_PANE] = [
    {
      ...base,
      paneId: DEMO_READING_PANE,
      id: 'demo-job-8',
      task: 'Sweep the unused sprites',
      prompt: 'List every sprite in assets/ that no level references.',
      state: 'working',
      startedAt: now - 75 * min,
      finishedAt: null,
      lastCommand: null,
      answer: null,
      checkedAt: now - 12 * min,
    },
  ]
  return { jobs, totals: { [DEMO_HIRED_PANE]: { count: 6, complete: true }, [DEMO_QUIET_PANE]: { count: 4, complete: true }, [DEMO_READING_PANE]: { count: 7, complete: false } } }
}
