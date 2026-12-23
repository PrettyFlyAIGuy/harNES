/** What Summons shows on the demo board. See main/demo. */

import { GAP, NBSP } from '@core/gap'
import type { SummonView } from './core'

/** Where Link A stands: the one summon the booklet follows from start to finish. */
export type DemoStory = 'off' | 'none' | 'linked' | 'building' | 'approved' | 'waiting' | 'watching' | 'watch-stopped'
const STORIES: DemoStory[] = ['off', 'none', 'linked', 'building', 'approved', 'waiting', 'watching', 'watch-stopped']

/**
 * Three duos for the demo board, so Summons can be looked at without a
 * single relayed turn: Link A mid-task on the first two panes, Link B finished
 * on the next two with the roles the other way round, and Link C just summoned
 * on panes 6 and 7, its TASK written and START not yet pressed. Stated, like
 * every other demo value. See features/summons/core.ts for what the fields mean.
 *
 * `story` (HARNES_DEMO_SUMMON, captures only) moves Link A through its life, so
 * the booklet can show one summon, one pair and one task at every step: absent
 * (P1 has not summoned yet), linked (TASK written, START not pressed), building
 * (the default) and approved. Anything else is the default. `off` states no
 * summons at all, for the trailer scene (main/demoTrailer), which has none.
 */
export function demoParties(now: number, story?: string): SummonView[] {
  const at: DemoStory = STORIES.includes(story as DemoStory) ? (story as DemoStory) : 'building'
  const m = (id: number, at: number, from: string, role: 'host' | 'implementer' | 'reviewer', round: number,
             kind: 'brief' | 'report' | 'review' | 'fix', summary: string, via: 'socket' | 'queue' | 'pty') =>
    ({ id, at, from, role, round, kind, summary, bytes: 900 + id * 137, via })
  // One job for both terminals (main/demo): P1 builds it, P2 checks its page in a browser.
  const quest = { task: 'Add search to the pricing page.', check: 'npm test' }
  const base = { id: 'demo-party-a', label: 'A', quest,
    members: [{ paneId: 'demo-1', role: 'implementer' }, { paneId: 'demo-2', role: 'reviewer' }] as SummonView['members'] }
  const building: SummonView = {
    ...base,
    phase: 'building', round: 1,
    messages: [
      m(1, now - 9 * 60_000, 'host', 'host', 0, 'brief', 'party quest - you are the reviewer, read-only', 'queue'),
      m(2, now - 9 * 60_000, 'host', 'host', 0, 'brief', 'party quest - you are the implementer', 'pty'),
      m(3, now - 5 * 60_000, 'demo-1', 'implementer', 1, 'report', 'implementation report', 'queue'),
      m(4, now - 2 * 60_000, 'demo-2', 'reviewer', 1, 'review', `needs-attention${GAP}2${NBSP}findings`, 'pty'),
    ],
    startedAt: now - 9 * 60_000, endedAt: null, stopReason: null, verdict: 'needs-attention',
    findings: 2, fixed: 0, confirmed: 0, disputes: {},
    checks: [{ ok: true, code: 0, at: now - 5 * 60_000, output: 'Tests 38 passed (38)' }],
    tokens: { 'demo-1': { start: 76_000, last: 104_000 }, 'demo-2': { start: 24_000, last: 41_000 } },
  }
  const linked: SummonView = {
    ...base,
    phase: 'linked', round: 0, messages: [],
    startedAt: null, endedAt: null, stopReason: null, verdict: null,
    findings: 0, fixed: 0, confirmed: 0, disputes: {}, checks: [], tokens: {},
  }
  const approved: SummonView = {
    ...base,
    phase: 'approved', round: 2,
    messages: [
      ...building.messages,
      m(5, now - 1 * 60_000, 'demo-1', 'implementer', 2, 'fix', 'fix response', 'queue'),
    ],
    startedAt: now - 9 * 60_000, endedAt: now - 30_000, stopReason: null, verdict: 'approve',
    findings: 2, fixed: 2, confirmed: 2, disputes: {},
    checks: [
      { ok: true, code: 0, at: now - 5 * 60_000, output: 'Tests 38 passed (38)' },
      { ok: true, code: 0, at: now - 1 * 60_000, output: 'Tests 39 passed (39)' },
    ],
    tokens: { 'demo-1': { start: 76_000, last: 112_000 }, 'demo-2': { start: 24_000, last: 47_000 } },
  }
  // WAITING FOR CLAUDE: START pressed, the implementer's brief held on a
  // half-written message in its box. The reviewer has not been briefed yet.
  const waiting: SummonView = {
    ...linked, phase: 'building', startedAt: now - 3 * 60_000,
    held: { paneId: 'demo-1', reason: 'you have unsent text in its prompt box', since: now - 3 * 60_000 },
  }
  const watchTask = 'Keep the nightly pipeline green; every check-in reports its result.'
  const open = [
    { batch: 'QA-A2', text: '[Important] scripts/nightly.sh:41 — the retry swallows the exit code, so a failed upload reports success' },
  ]
  const watchBase = {
    task: watchTask, startedAt: now - 48 * 60_000, reviewed: 6, turns: 8, open, lastReviewAt: now - 2 * 60_000, maxPerHour: null, held: null,
  }
  const watchMsgs = [
    m(1, now - 9 * 60_000, 'demo-1', 'implementer', 5, 'report', 'R5 turn sent for review', 'queue'),
    m(2, now - 7 * 60_000, 'demo-2', 'reviewer', 5, 'review', 'R5 review: findings', 'pty'),
    m(3, now - 7 * 60_000, 'demo-2', 'reviewer', 5, 'fix', 'QA-A2: 1 finding sent', 'pty'),
    m(4, now - 3 * 60_000, 'demo-1', 'implementer', 6, 'fix', 'R6 verify QA-A2 sent', 'queue'),
    m(5, now - 2 * 60_000, 'demo-2', 'reviewer', 6, 'review', 'R6 verify QA-A2: findings', 'pty'),
    m(6, now - 1 * 60_000, 'demo-1', 'implementer', 7, 'report', 'R7 turn sent for review', 'queue'),
  ]
  const watching: SummonView = {
    ...base, quest: { task: watchTask, check: '' }, phase: 'watching', round: 0, messages: watchMsgs,
    startedAt: now - 48 * 60_000, endedAt: null, stopReason: null, verdict: 'needs-attention',
    findings: 3, fixed: 0, confirmed: 0, disputes: {}, checks: [],
    tokens: { 'demo-1': { start: 61_000, last: 118_000 }, 'demo-2': { start: 22_000, last: 71_000 } },
    watch: { ...watchBase, pendingCount: 1, inFlight: { n: 7, kind: 'organic', batch: null }, lastVerdict: 'findings', lastSummary: 'R6 verify QA-A2: findings', wrapping: false },
  }
  const watchStopped: SummonView = {
    ...watching, phase: 'stopped', endedAt: now - 30_000, stopReason: 'stopped by you',
    watch: { ...watchBase, pendingCount: 0, inFlight: null, lastVerdict: 'findings', lastSummary: 'R6 verify QA-A2: findings', wrapping: false },
  }
  if (at === 'off') return []
  const a = at === 'linked' ? linked : at === 'approved' ? approved : at === 'waiting' ? waiting
    : at === 'watching' ? watching : at === 'watch-stopped' ? watchStopped : building
  const b: SummonView = {
    id: 'demo-party-b', label: 'B',
    members: [{ paneId: 'demo-4', role: 'implementer' }, { paneId: 'demo-3', role: 'reviewer' }],
    quest: { task: 'Make the trust-folder prompt read as HELP: the option marker misses the unnumbered caret form.', check: 'npm test -- status' },
    phase: 'approved', round: 2,
    messages: [
      m(1, now - 26 * 60_000, 'host', 'host', 0, 'brief', 'party quest - you are the reviewer, read-only', 'socket'),
      m(2, now - 26 * 60_000, 'host', 'host', 0, 'brief', 'party quest - you are the implementer', 'pty'),
      m(3, now - 21 * 60_000, 'demo-4', 'implementer', 1, 'report', 'implementation report', 'socket'),
      m(4, now - 18 * 60_000, 'demo-3', 'reviewer', 1, 'review', `needs-attention${GAP}3${NBSP}findings`, 'pty'),
      m(5, now - 14 * 60_000, 'demo-4', 'implementer', 2, 'fix', 'fix response', 'socket'),
    ],
    startedAt: now - 26 * 60_000, endedAt: now - 12 * 60_000, stopReason: null, verdict: 'approve',
    findings: 3, fixed: 2, confirmed: 2, disputes: { 'src/core/status.ts:121': 1 },
    checks: [
      { ok: true, code: 0, at: now - 21 * 60_000, output: '' },
      { ok: true, code: 0, at: now - 14 * 60_000, output: '' },
    ],
    tokens: { 'demo-4': { start: 30_000, last: 58_000 }, 'demo-3': { start: 12_000, last: 25_000 } },
  }
  const c: SummonView = {
    id: 'demo-party-c', label: 'C',
    members: [{ paneId: 'demo-6', role: 'implementer' }, { paneId: 'demo-7', role: 'reviewer' }],
    quest: { task: 'Move the UI kit to the 4.1 range so the install passes.', check: '' },
    phase: 'linked', round: 0, messages: [],
    startedAt: null, endedAt: null, stopReason: null, verdict: null,
    findings: 0, fixed: 0, confirmed: 0, disputes: {}, checks: [], tokens: {},
  }
  return at === 'none' ? [b, c] : [a, b, c]
}
