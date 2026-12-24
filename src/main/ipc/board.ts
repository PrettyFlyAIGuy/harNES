/** What the window reads about the whole board. */

import { CH, type AppSnapshot } from '@shared/ipc'
import { buildWorlds } from '@core/worldmap'
import type { Session } from '@shared/types'
import type { StartCheck } from '@core/startFlags'
import { discoverSessions } from '../watcher'
import type { IpcRouter } from './router'

export interface BoardIpcDeps {
  snapshot(): AppSnapshot
  sessions(): Session[]
  refreshModels(): unknown
  checkStart(agentId: string, line: string): Promise<StartCheck>
  dismissStartFailure(agentId: string): void
  dismissCutOff(): void
  /** TRY AGAIN on panes that were not started. */
  tryStart(paneIds: string[]): Promise<void>
}

export function registerBoardIpc(ipc: IpcRouter, deps: BoardIpcDeps): void {
  ipc.handle(CH.getSnapshot, () => deps.snapshot())

  // A picker is opening. Cheap to call: it skips a recent read. See main/models.
  ipc.handle(CH.refreshModels, () => deps.refreshModels())

  // CONFIG's START rows: the agent's own parser on a line, and putting away a failed start.
  ipc.handle(CH.checkStart, (_e, agentId: unknown, line: unknown) =>
    deps.checkStart(String(agentId), String(line ?? '').slice(0, 1000)))
  ipc.handle(CH.dismissCutOff, () => deps.dismissCutOff())
  ipc.handle(CH.dismissStartFailure, (_e, agentId: unknown) => deps.dismissStartFailure(String(agentId)))
  ipc.handle(CH.tryStart, (_e, ids: unknown) => deps.tryStart(Array.isArray(ids) ? ids.map(String) : []))

  ipc.handle(CH.getWorlds, async () =>
    buildWorlds({
      sessions: deps.sessions(),
      discovered: await discoverSessions(undefined, {
        maxAgeMs: 30 * 24 * 60 * 60 * 1000,
        now: Date.now(),
      }),
      now: Date.now(),
    }),
  )
}
