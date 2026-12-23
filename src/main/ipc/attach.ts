/** Files dropped or pasted into a pane. What happens to them is main/attach's. */

import { CH } from '@shared/ipc'
import type { AttachPane } from '@core/attach'
import { getAdapter } from '../../agents'
import type { Pane } from '../panes'
import { createAttacher, sweepKept, type AttachAnswer, type AttachDeps, type AttachFile } from '../attach'
import type { IpcRouter } from './router'

export interface AttachIpcDeps extends Omit<AttachDeps, 'pane' | 'typed' | 'drafted' | 'write'> {
  panes: Map<string, Pane>
  /** Restored and not started yet. See core/standby. */
  parked(id: string): boolean
  writePty(id: string, data: string): boolean
  /** Show it in a demo pane, which has no process. */
  sendOutput(id: string, text: string): void
  /** False: leave the old copies alone (tests). */
  sweep?: boolean
  /** The pane's box holds something unsent now. */
  drafted(pane: Pane): void
}

export function registerAttachIpc(ipc: IpcRouter, deps: AttachIpcDeps): void {
  const { panes } = deps
  const agentOf = (p: Pane): string => (p.kind === 'shell' && p.running ? p.running : p.agentId)
  const look = (id: string): AttachPane | null => {
    const p = panes.get(id)
    if (!p) return null
    return {
      name: `P${p.slot}`, agent: p.kind === 'agent' || Boolean(p.running), shell: p.kind === 'shell', agentId: agentOf(p),
      pictures: getAdapter(agentOf(p)).attachesPictures,
      screen: p.buffer, draft: p.draftAt !== null && p.draftAt !== undefined,
      help: p.triaged.status === 'needs-you' && p.triaged.needsReason === 'asked',
      parked: !p.demo && deps.parked(id),
    }
  }
  const attacher = createAttacher({
    ...deps,
    pane: look,
    typed: (id) => panes.get(id)?.ownerInputs ?? 0,
    write: (id, data) => {
      if (!panes.get(id)?.demo) return deps.writePty(id, data)
      // eslint-disable-next-line no-control-regex
      deps.sendOutput(id, data.replace(/\u001b\[20[01]~/g, ''))
      return true
    },
    drafted: (id) => {
      const p = panes.get(id)
      if (p) deps.drafted(p)
    },
  })
  ipc.on(CH.attachAnswer, (_e, id: string, what: AttachAnswer) => {
    if (what === 'add' || what === 'cancel') attacher.answer(String(id), what)
  })
  if (deps.sweep !== false) {
    const sweep = (): void => void sweepKept(deps.keepDir())
    setTimeout(sweep, 60_000).unref()
    setInterval(sweep, 6 * 60 * 60_000).unref()
  }
  ipc.handle(CH.attach, (_e, id: string, files: AttachFile[]) => attacher.attach(String(id), files))
}
