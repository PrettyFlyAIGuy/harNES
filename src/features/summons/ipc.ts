/** The channels Summons crosses the bridge on, and what the window may call. */

import type { ReviewPlan, ReviewPreview } from './handoff'
import type { PartnerChoice } from '@core/models'

export const SUMMON_CH = {
  summonPreview: 'harnes:summonPreview',
  summonEditBrief: 'harnes:summonEditBrief',
  summonAdd: 'harnes:summonAdd',
  summonDismiss: 'harnes:summonDismiss',
  summonSetQuest: 'harnes:summonSetQuest',
  summonStart: 'harnes:summonStart',
  summonStop: 'harnes:summonStop',
  summonSend: 'harnes:summonSend',
  summonWatch: 'harnes:summonWatch',
  summonWrapUp: 'harnes:summonWrapUp',
  summonWatchCap: 'harnes:summonWatchCap',
} as const

/** Every call names a pane or a duo by id; main owns the record and answers through the snapshot. */
export interface SummonApi {
  /**
   * Load a partner for `from` on `agentId`, link them, and answer the duo's id.
   * `choice` is its MODEL and EFFORT; AUTO, or none, is the agent's own.
   */
  summonAdd(from: string, agentId: string, choice?: PartnerChoice, plan?: ReviewPlan): Promise<string | null>
  summonPreview(from: string): Promise<ReviewPreview>
  summonEditBrief(summonId: string, brief: string, focus: string): Promise<void>
  summonDismiss(summonId: string): Promise<void>
  summonSetQuest(summonId: string, task: string, check: string): Promise<void>
  summonStart(summonId: string): Promise<void>
  summonStop(summonId: string): Promise<void>
  /** Relay `from`'s last reply to its partner by hand, wrapped. */
  summonSend(from: string): Promise<boolean>
  /** WATCH: the reviewer looks at every implementer turn against the TASK, until STOP. */
  summonWatch(summonId: string, plan?: ReviewPlan): Promise<void>
  /** WATCH: one final review of everything since it began, then stop. */
  summonWrapUp(summonId: string): Promise<void>
  /** WATCH: reviews allowed per hour, or null for no cap. */
  summonWatchCap(summonId: string, perHour: number | null): Promise<void>
}
