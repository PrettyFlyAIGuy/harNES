import type { IpcRenderer } from 'electron'
import { CHANNEL, type ChatsApi } from './ipc'

export const chatsBridge = (ipc: Pick<IpcRenderer, 'invoke'>): ChatsApi => ({
  searchChats: (req) => ipc.invoke(CHANNEL, req),
})
