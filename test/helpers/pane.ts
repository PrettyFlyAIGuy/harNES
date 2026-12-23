/** A Pane built by hand, for testing main's logic without Electron or a PTY. */
import { BlockedGate, OutputRhythm, ScreenSettle, WorkHold, DEFAULT_STATUS_CONFIG } from '@core/status'
import { NO_WORK } from '@core/subagents'
import type { Pane } from '../../src/main/panes'

export function makePane(over: Partial<Pane> & { id: string }): Pane {
  // A pane stated as WORKING (or anything) is its agent's word too, unless said otherwise.
  const triaged = over.triaged ?? { status: 'idle', needsReason: null }
  return {
    cwd: `/work/${over.id}`,
    slot: 1,
    account: null,
    configDir: null,
    railPinned: false,
    label: null,
    lastPromptAt: null,
    draftAt: null,
    lastActivityAt: null,
    branch: null,
    rhythm: new OutputRhythm(DEFAULT_STATUS_CONFIG),
    gate: new BlockedGate(),
    settle: new ScreenSettle(),
    hold: new WorkHold(),
    kind: 'agent',
    running: null,
    agentId: 'claude',
    model: 'opus',
    adoptedId: null,
    ports: [],
    archetype: null,
    startedAt: 0,
    watcher: null,
    buffer: '',
    ctxMissBuffer: null,
    stateSince: null,
    seenAt: null,
    lastReading: null,
    wasWorking: false,
    wasBlocked: false,
    claudePid: null,
    triaged,
    agent: triaged,
    work: NO_WORK,
    busy: triaged.status === 'working',
    finishedAt: over.stateSince ?? null,
    lastWorkAt: null,
    ...over,
  } as Pane
}
