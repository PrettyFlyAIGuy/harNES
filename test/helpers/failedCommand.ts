/** A command that failed at `t` and whose agent was not told, as the quest log's row of it. The commands feature's own test holds it to this. */
import type { Mercenary } from '@shared/types'

export const FAILED_COMMAND = (t: number): Mercenary => ({
  agentId: 'bfern0001', label: 'Count ferns', agentType: 'shell', model: null, state: 'left', currentTool: null, tokens: 0, hasReport: true,
  finishedAt: t, startedAt: t - 60_000, parentKey: null, attempt: 'bfern0001', receipt: { state: 'unconfirmed', at: null },
} as Mercenary)
