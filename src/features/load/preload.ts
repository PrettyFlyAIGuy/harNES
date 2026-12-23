/** The MAC panel's and the leftovers' part of the bridge: one wrapper per call. */

import type { IpcRenderer } from 'electron'
import type { SortBy } from './mac'
import { FILES_CH, LOAD_CH as CH, type EndResult, type FilesApi, type LoadApi, type StopResult } from './ipc'

export function loadBridge(ipc: Pick<IpcRenderer, 'invoke'>): LoadApi & FilesApi {
  return {
    loadWatch: (on: boolean, openKey: string | null, sort: SortBy) => ipc.invoke(CH.loadWatch, on, openKey, sort) as Promise<void>,
    loadStop: (pid: number, name: string, birth: number) => ipc.invoke(CH.loadStop, pid, name, birth) as Promise<StopResult>,
    loadActivityMonitor: () => ipc.invoke(CH.loadActivityMonitor) as Promise<void>,
    loadBackupSettings: () => ipc.invoke(CH.loadBackupSettings) as Promise<void>,
    filesEnd: (paneId: string) => ipc.invoke(FILES_CH.filesEnd, paneId) as Promise<EndResult>,
    filesKeep: (paneId: string) => ipc.invoke(FILES_CH.filesKeep, paneId) as Promise<void>,
  }
}
