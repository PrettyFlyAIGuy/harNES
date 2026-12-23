/**
 * WHAT THE FEATURES ADD TO THE BRIDGE, one line each. Each lists its calls by
 * name, so the bridge stays a static allowlist.
 */

import type { IpcRenderer } from 'electron'
import { chatsBridge } from './chats/preload'
import { collectionsBridge } from './collections/preload'
import { hiredBridge } from './hired/preload'
import { introBridge } from './intro/preload'
import { loadBridge } from './load/preload'
import { shellsBridge } from './shells/preload'
import { summonsBridge } from './summons/preload'

export const featureBridges = (ipc: Pick<IpcRenderer, 'invoke'>): object => ({
  ...summonsBridge(ipc),
  ...chatsBridge(ipc),
  ...collectionsBridge(ipc),
  ...hiredBridge(ipc),
  ...introBridge(ipc),
  ...loadBridge(ipc),
  ...shellsBridge(ipc),
})
