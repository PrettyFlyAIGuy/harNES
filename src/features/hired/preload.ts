/** Hired mercs' part of the bridge: one wrapper per call. */

import type { IpcRenderer } from 'electron'
import { HIRED_CH as CH, type HiredApi, type HiredReport } from './ipc'

export function hiredBridge(ipc: Pick<IpcRenderer, 'invoke'>): HiredApi {
  return {
    hiredClear: (paneIds, picks) => ipc.invoke(CH.hiredClear, paneIds, picks) as Promise<boolean>,
    hiredSeen: (keys, attempts) => ipc.invoke(CH.hiredSeen, keys, attempts) as Promise<void>,
    hiredReport: (key, attempt) => ipc.invoke(CH.hiredReport, key, attempt) as Promise<HiredReport>,
    hiredReveal: (id: string) => ipc.invoke(CH.hiredReveal, id) as Promise<void>,
  }
}
