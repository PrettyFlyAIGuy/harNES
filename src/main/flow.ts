/** One OutputFlow per pane, doing what it says to the PTY. See core/flow. */

import { OutputFlow, type FlowChange } from '@core/flow'
import { log } from './log'

export interface FlowControl {
  sent(id: string, bytes: number): void
  acked(id: string, bytes: number): void
  forget(id: string): void
  /** Release everything: the window that owed the answers is gone. */
  resetAll(): void
}

export function createFlowControl(pty: { pause(id: string): void; resume(id: string): void }): FlowControl {
  const flows = new Map<string, OutputFlow>()
  const apply = (id: string, change: FlowChange): void => {
    if (change === 'pause') {
      log.info('output-paused', { pane: id })
      pty.pause(id)
    } else if (change === 'resume') {
      log.info('output-resumed', { pane: id })
      pty.resume(id)
    }
  }
  const flowOf = (id: string): OutputFlow => {
    let flow = flows.get(id)
    if (!flow) {
      flow = new OutputFlow()
      flows.set(id, flow)
    }
    return flow
  }
  return {
    sent: (id, bytes) => apply(id, flowOf(id).sent(bytes)),
    acked: (id, bytes) => {
      if (Number.isFinite(bytes) && bytes > 0) apply(id, flows.get(id)?.acked(bytes) ?? null)
    },
    forget: (id) => { flows.delete(id) },
    resetAll: () => { for (const [id, flow] of flows) apply(id, flow.reset()) },
  }
}
