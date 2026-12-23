/** Summons' part of the bridge: one wrapper per call, never a generic invoke. */

import type { IpcRenderer } from 'electron'
import type { ReviewPlan, ReviewPreview } from './handoff'
import type { PartnerChoice } from '@core/models'
import { SUMMON_CH as CH, type SummonApi } from './ipc'

export function summonsBridge(ipc: Pick<IpcRenderer, 'invoke'>): SummonApi {
  return {
    summonPreview: (from) => ipc.invoke(CH.summonPreview, from) as Promise<ReviewPreview>,
    summonEditBrief: (id, brief, focus) => ipc.invoke(CH.summonEditBrief, id, brief, focus) as Promise<void>,
    summonAdd: (from: string, agentId: string, choice?: PartnerChoice, plan?: ReviewPlan) =>
      ipc.invoke(CH.summonAdd, from, agentId, choice, plan) as Promise<string | null>,
    summonDismiss: (id: string) => ipc.invoke(CH.summonDismiss, id) as Promise<void>,
    summonSetQuest: (id: string, task: string, check: string) =>
      ipc.invoke(CH.summonSetQuest, id, task, check) as Promise<void>,
    summonStart: (id: string) => ipc.invoke(CH.summonStart, id) as Promise<void>,
    summonStop: (id: string) => ipc.invoke(CH.summonStop, id) as Promise<void>,
    summonSend: (from: string) => ipc.invoke(CH.summonSend, from) as Promise<boolean>,
    summonWatch: (id: string, plan?: ReviewPlan) => ipc.invoke(CH.summonWatch, id, plan) as Promise<void>,
    summonWrapUp: (id: string) => ipc.invoke(CH.summonWrapUp, id) as Promise<void>,
    summonWatchCap: (id: string, perHour: number | null) => ipc.invoke(CH.summonWatchCap, id, perHour) as Promise<void>,
  }
}
