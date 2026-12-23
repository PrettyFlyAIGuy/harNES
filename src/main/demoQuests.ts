/**
 * THE QUEST-STATE BOARD: the demo party with every state a quest row can
 * show, for checking the quest log by eye (HARNES_DEMO_SCENE=quests). Opt-in;
 * without it the booklet's board is exactly as before. Invented, like every
 * other demo value: no transcript or record is behind any of it.
 *
 *   demo-1  NEEDS YOU: FAILED, KILLED, STOPPED (at harNES's quit), TURN LIMIT, a
 *           DONE nobody collected. AT WORK: a merc with one helper at work and
 *           one just delivered (drawn for a minute at the foot).
 *   demo-2  no helper at all; its Codex camp stays.
 *   demo-3  LOST CONTACT and OUTCOME UNKNOWN under NEEDS YOU; an idle teammate,
 *           and one with no start on record (TRACKED); its context gauge says
 *           WINDOW UNKNOWN.
 *   demo-5  still reading its history: READING HISTORY, and a saved row held
 *           as it was, saying when it was last checked.
 *   demo-8  the rows the features state for it (each feature's own demo).
 *   demo-10 restored, and its launch quit as it started: STANDBY, its saved
 *           row held as it was, and the party's notice saying why.
 *   demo-12 one helper, finished and delivered: its quest log is empty, and says so.
 */

import type { Mercenary } from '@shared/types'
import type { DemoPane } from './demo'

export const QUESTS_SCENE = 'quests'

const MIN = 60_000

const merc = (agentId: string, label: string, state: Mercenary['state'], over: Partial<Mercenary> = {}): Mercenary => ({
  agentId,
  label,
  agentType: 'general-purpose',
  model: 'claude-sonnet-5',
  state,
  currentTool: null,
  tokens: 0,
  hasReport: false,
  // The attempt drawn: RESULT, DISMISS and CLEAR name it, as on a real row.
  attempt: `demo:${agentId}`,
  ...over,
})

/** The demo party with the quest states stated on its first four panes. */
export function questStatePanes(base: readonly DemoPane[], now = Date.now()): DemoPane[] {
  const quitAt = now - 25 * MIN
  const ended = (m: number) => ({ hasReport: true, read: false, startedAt: now - (m + 20) * MIN, finishedAt: now - m * MIN })
  // Its outcome reached the agent that sent it: a minute at the foot of AT WORK, then gone (core/questView).
  const told = (ago = MIN) => ({ receipt: { state: 'delivered' as const, at: now - ago } })
  const over: Record<number, Partial<DemoPane>> = {
    0: {
      mercs: [
        merc('q-fail', 'Migrate the save format', 'left', { ...ended(14), outcome: { state: 'failed', at: now - 14 * MIN } }),
        merc('q-kill', 'Bisect the audio drift', 'left', { ...ended(31), outcome: { state: 'killed', at: now - 31 * MIN } }),
        merc('q-quit', 'Rebuild the sprite atlas', 'left', { ...ended(25), stopped: { at: quitAt, by: 'harNES' } }),
        merc('q-turns', 'Trace the input lag', 'paid', { ...ended(48), outcome: { state: 'turn-limit', at: now - 48 * MIN } }),
        merc('q-done', 'Sort the level list', 'paid', ended(6)),
        merc('aq-lead-00000000000000a1', 'Port the level editor', 'working', { startedAt: now - 9 * MIN, currentTool: 'Edit' }),
        merc('aq-kid1-00000000000000a2', 'Read the old editor', 'paid', { ...ended(4), ...told(0), parentKey: '00000000000000a1' }),
        merc('aq-kid2-00000000000000a3', 'Write the new panels', 'working', { startedAt: now - 3 * MIN, parentKey: '00000000000000a1', currentTool: 'Write' }),
      ],
      // Its answer was not found in its record: RESULT says so.
      reports: { 'q-done': { asked: 'Sort the level list by world, then by stage.', text: '', status: 'not-found' } },
    },
    2: {
      contextUnknown: true,
      mercs: [
        merc('q-lost', 'Index the asset folder', 'left', { ...ended(40), uncertain: { state: 'lost-contact', since: now - 40 * MIN } }),
        merc('q-idle', 'researcher', 'working', { agentType: 'teammate', hasReport: true, startedAt: now - 50 * MIN, outcome: { state: 'idle', at: now - 6 * MIN } }),
        merc('q-wait', 'Run the long benchmark', 'working', { hasReport: true, outcome: { state: 'waiting', at: now - 2 * MIN } }),
        merc('q-unknown', 'Tidy the changelog', 'left', { ...ended(130), uncertain: { state: 'outcome-unknown', since: null } }),
        merc('q-seen', 'Draft the release notes', 'left', { ...ended(90), read: true, stopped: { at: now - 90 * MIN, by: 'session' } }),
      ],
    },
    1: { mercs: [] },
    4: {
      readingHistory: true,
      mercs: [
        merc('q-held', 'Port the quest rail', 'working', { startedAt: now - 70 * MIN, checkedAt: now - 12 * MIN }),
        merc('q-r1', 'Sort the bug reports', 'paid', { ...ended(200), ...told(200 * MIN) }),
        merc('q-r2', 'Check the build cache', 'paid', ended(260)),
      ],
      // A long request, folded until WHOLE PROMPT.
      reports: {
        'q-r1': {
          asked: 'Go through every open bug report in issues/, group them by the part of the app they touch, and sort each group by how many people reported it. Mark the ones that look like the same bug filed twice, and list any report that names a version older than 1.0 so it can be closed. Write the result to issues/SORTED.md.',
          text: 'Sorted 41 reports into 6 groups in issues/SORTED.md. The quest rail has the most (14). Five pairs look like the same bug filed twice, and three reports name a version older than 1.0.',
        },
      },
    },
    11: {
      mercs: [merc('q-cut', 'Tidy the cutter presets', 'paid', { ...ended(15), ...told(15 * MIN) })],
    },
    9: {
      standby: true,
      startFailed: { line: 'claude --resume 9f2c41d0', code: 1, text: 'Error: No conversation found with session ID: 9f2c41d0\n' },
      mercs: [
        merc('q-park', 'Rewrite the license page', 'working', { startedAt: now - 95 * MIN, checkedAt: now - 30 * MIN }),
      ],
    },
  }
  return base.map((d, i) => ({ ...d, ...(over[i] ?? {}) }))
}
