/** The intro's part of the bridge: one wrapper per call. */

import type { IpcRenderer } from 'electron'
import type { AgentId, AgentStates } from './core'
import { INTRO_CH as CH, type IntroApi, type TypeAnswer } from './ipc'

export function introBridge(ipc: Pick<IpcRenderer, 'invoke'>): IntroApi {
  return {
    introReached: () => ipc.invoke(CH.introReached) as Promise<void>,
    introEnd: () => ipc.invoke(CH.introEnd) as Promise<void>,
    introAgents: () => ipc.invoke(CH.introAgents) as Promise<AgentStates>,
    introTermOpen: (cols: number, rows: number) => ipc.invoke(CH.introTermOpen, cols, rows) as Promise<boolean>,
    introTermType: (agent: AgentId) => ipc.invoke(CH.introTermType, agent) as Promise<TypeAnswer>,
    introTermRead: () => ipc.invoke(CH.introTermRead) as Promise<{ text: string; ended: boolean; prompts: number }>,
    introTermWrite: (data: string) => ipc.invoke(CH.introTermWrite, data) as Promise<void>,
    introTermResize: (cols: number, rows: number) => ipc.invoke(CH.introTermResize, cols, rows) as Promise<void>,
    introTermClose: (anyway: boolean) => ipc.invoke(CH.introTermClose, anyway) as Promise<{ closed: boolean; running: string | null }>,
  }
}
