/** Background shells' part of the bridge: one wrapper per call. */

import type { IpcRenderer } from 'electron'
import { SHELLS_CH as CH, type ShellDetail, type ShellsApi } from './ipc'

export function shellsBridge(ipc: Pick<IpcRenderer, 'invoke'>): ShellsApi {
  return {
    shellsClear: (paneIds, picks) => ipc.invoke(CH.shellsClear, paneIds, picks) as Promise<void>,
    shellsSeen: (shellIds: string[]) => ipc.invoke(CH.shellsSeen, shellIds) as Promise<void>,
    shellsDetail: (id: string) => ipc.invoke(CH.shellsDetail, id) as Promise<ShellDetail | null>,
    shellsReveal: (id: string) => ipc.invoke(CH.shellsReveal, id) as Promise<void>,
  }
}
