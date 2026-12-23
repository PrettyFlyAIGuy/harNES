/** Groups' part of the bridge: one wrapper per call, never a generic invoke. */

import type { IpcRenderer } from 'electron'
import { COLLECTION_CH as CH, type CollectionsApi } from './ipc'

export function collectionsBridge(ipc: Pick<IpcRenderer, 'invoke'>): CollectionsApi {
  return {
    collectionsCreate: (name: string, paneId: string) => ipc.invoke(CH.collectionsCreate, name, paneId) as Promise<void>,
    collectionsAssign: (paneId: string, id: string | null) => ipc.invoke(CH.collectionsAssign, paneId, id) as Promise<void>,
    collectionsRename: (id: string, name: string) => ipc.invoke(CH.collectionsRename, id, name) as Promise<void>,
    collectionsRemove: (id: string) => ipc.invoke(CH.collectionsRemove, id) as Promise<void>,
    collectionsToggle: (id: string) => ipc.invoke(CH.collectionsToggle, id) as Promise<void>,
    collectionsMove: (id: string, beforeId: string) => ipc.invoke(CH.collectionsMove, id, beforeId) as Promise<void>,
    collectionsAnswerSuggestion: (accept: boolean) => ipc.invoke(CH.collectionsAnswerSuggestion, accept) as Promise<void>,
    collectionsCreateMany: (name: string | null, paneIds: string[]) => ipc.invoke(CH.collectionsCreateMany, name, paneIds) as Promise<string | null>,
    collectionsAssignMany: (paneIds: string[], id: string | null) => ipc.invoke(CH.collectionsAssignMany, paneIds, id) as Promise<void>,
    collectionsSetAllCollapsed: (collapsed: boolean) => ipc.invoke(CH.collectionsSetAllCollapsed, collapsed) as Promise<void>,
    collectionsRemoveAll: () => ipc.invoke(CH.collectionsRemoveAll) as Promise<void>,
    collectionsGroupByFolder: () => ipc.invoke(CH.collectionsGroupByFolder) as Promise<void>,
  }
}
