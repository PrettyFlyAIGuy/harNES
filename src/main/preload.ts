/**
 * The context-isolated bridge. Nothing but the named channels crosses it.
 */

import type { ReopenResult } from '@core/closedPanes'
import type { CastResult } from '@core/cast'
import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { CH } from '@shared/ipc'
import type { AppSnapshot, AttachNote, HarnesApi, CreateSessionRequest, ProjectOption, MercReport } from '@shared/ipc'
import type { System } from '@core/theme'
import type { World } from '@shared/types'
import type { StartCheck } from '@core/startFlags'
import { featureBridges } from '../features/preload'

const api: HarnesApi = {
  getSnapshot: () => ipcRenderer.invoke(CH.getSnapshot) as Promise<AppSnapshot>,
  createSession: (req: CreateSessionRequest) => ipcRenderer.invoke(CH.createSession, req) as Promise<string>,
  loadHere: (from: string | null) => ipcRenderer.invoke(CH.loadHere, from) as Promise<string>,
  openOther: (from: string, agentId?: string) => ipcRenderer.invoke(CH.openOther, from, agentId) as Promise<string | null>,
  openTerminal: (from: string | null) => ipcRenderer.invoke(CH.openTerminal, from) as Promise<string>,
  browseForProject: () => ipcRenderer.invoke(CH.browseForProject) as Promise<string | null>,
  folderForDrop: (path) => ipcRenderer.invoke(CH.folderForDrop, path) as Promise<string | null>,
  closeSession: (id) => ipcRenderer.invoke(CH.closeSession, id) as Promise<void>,
  openPort: (port: number) => ipcRenderer.invoke(CH.openPort, port) as Promise<void>,
  openUrl: (url: string) => ipcRenderer.invoke(CH.openUrl, url) as Promise<void>,
  testBanner: () => ipcRenderer.invoke(CH.testBanner) as Promise<void>,
  bannerSettings: () => ipcRenderer.invoke(CH.bannerSettings) as Promise<void>,
  onShowNeeds: (cb) => {
    const h = () => cb()
    ipcRenderer.on(CH.showNeeds, h)
    return () => ipcRenderer.removeListener(CH.showNeeds, h)
  },
  killPort: (id: string, port: number) => ipcRenderer.invoke(CH.killPort, id, port) as Promise<boolean>,
  write: (id, data) => ipcRenderer.send(CH.write, id, data),
  resize: (id, cols, rows) => ipcRenderer.send(CH.resize, id, cols, rows),
  setActive: (id) => ipcRenderer.invoke(CH.setActive, id) as Promise<void>,
  setPartyOrder: (ids) => ipcRenderer.invoke(CH.setPartyOrder, ids) as Promise<void>,
  toggleRailPin: (id) => ipcRenderer.invoke(CH.toggleRailPin, id) as Promise<void>,
  setLabel: (id, label) => ipcRenderer.invoke(CH.setLabel, id, label) as Promise<void>,
  reopenPane: (label, at) => ipcRenderer.invoke(CH.reopenPane, label, at) as Promise<ReopenResult>,
  putLater: (ids) => ipcRenderer.invoke(CH.putLater, ids) as Promise<void>,
  bringBack: (ids, opened) => ipcRenderer.invoke(CH.bringBack, ids, opened) as Promise<void>,
  togglePin: (id) => ipcRenderer.invoke(CH.togglePin, id) as Promise<boolean>,
  markSeen: (id) => ipcRenderer.send(CH.markSeen, id),
  outputReady: () => ipcRenderer.send(CH.outputReady),
  outputAck: (id, bytes) => ipcRenderer.send(CH.outputAck, id, bytes),
  reportScreen: (id, text, upTo) => ipcRenderer.send(CH.reportScreen, id, text, upTo),
  log: (entries) => ipcRenderer.send(CH.log, entries),
  pathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file)
    } catch {
      return ''
    }
  },
  saveAttachment: (bytes, mime) => ipcRenderer.invoke(CH.saveAttachment, bytes, mime) as Promise<string>,
  attach: (id, files) => ipcRenderer.invoke(CH.attach, id, files) as Promise<{ ok: boolean; say?: string }>,
  attachAnswer: (id, what) => ipcRenderer.send(CH.attachAnswer, id, what),
  onAttachNote: (cb) => {
    const h = (_e: unknown, note: AttachNote) => cb(note)
    ipcRenderer.on(CH.attachNote, h)
    return () => ipcRenderer.removeListener(CH.attachNote, h)
  },
  setSystem: (id) => ipcRenderer.invoke(CH.setSystem, id) as Promise<void>,
  setSetting: (key: string, value: unknown) => ipcRenderer.invoke(CH.setSetting, key, value) as Promise<void>,
  resetSettings: () => ipcRenderer.invoke(CH.resetSettings) as Promise<void>,
  castSpell: (id, spellId, opts) => ipcRenderer.invoke(CH.castSpell, id, spellId, opts) as Promise<CastResult>,
  setSpells: (list) => ipcRenderer.invoke(CH.setSpells, list) as Promise<void>,
  openReport: (sessionId, agentKey, live, who) =>
    ipcRenderer.invoke(CH.openReport, sessionId, agentKey, live === true, who) as Promise<MercReport | null>,
  revealReport: (sessionId, agentKey, who) =>
    ipcRenderer.invoke(CH.revealReport, sessionId, agentKey, who) as Promise<void>,
  clearQuests: (sessionIds, picks) =>
    ipcRenderer.invoke(CH.clearQuests, sessionIds, picks) as Promise<number>,
  questsLooked: (shown) => ipcRenderer.send(CH.questsLooked, shown),
  questsSeen: (sessionId, picks) => ipcRenderer.send(CH.questsSeen, sessionId, picks),
  getWorlds: () => ipcRenderer.invoke(CH.getWorlds) as Promise<World[]>,
  listAccounts: () => ipcRenderer.invoke(CH.listAccounts) as Promise<string[]>,
  createAccount: (name: string) => ipcRenderer.invoke(CH.createAccount, name) as Promise<string[]>,
  listUserSystems: () => ipcRenderer.invoke(CH.listUserSystems) as Promise<System[]>,
  listProjects: () => ipcRenderer.invoke(CH.listProjects) as Promise<ProjectOption[]>,
  setProjectChoice: (path, agentId, model, worktree, rememberHarness) =>
    ipcRenderer.invoke(CH.setProjectChoice, path, agentId, model, worktree, rememberHarness) as Promise<void>,
  hideProjects: (paths: string[]) => ipcRenderer.invoke(CH.hideProjects, paths) as Promise<void>,
  restoreProjects: (paths: string[]) => ipcRenderer.invoke(CH.restoreProjects, paths) as Promise<void>,
  setFavorite: (paths: string[], on: boolean) => ipcRenderer.invoke(CH.setFavorite, paths, on) as Promise<void>,
  refreshModels: () => ipcRenderer.invoke(CH.refreshModels) as Promise<void>,
  checkStart: (agentId: string, line: string) => ipcRenderer.invoke(CH.checkStart, agentId, line) as Promise<StartCheck>,
  tryStart: (ids: string[]) => ipcRenderer.invoke(CH.tryStart, ids) as Promise<void>,
  dismissCutOff: () => ipcRenderer.invoke(CH.dismissCutOff) as Promise<void>,
  dismissStartFailure: (agentId: string) => ipcRenderer.invoke(CH.dismissStartFailure, agentId) as Promise<void>,

  onOutput: (cb) => {
    const h = (_e: unknown, id: string, chunk: string, print?: number) => cb(id, chunk, print)
    ipcRenderer.on(CH.output, h)
    return () => ipcRenderer.removeListener(CH.output, h)
  },
  onSnapshot: (cb) => {
    const h = (_e: unknown, s: AppSnapshot) => cb(s)
    ipcRenderer.on(CH.snapshot, h)
    return () => ipcRenderer.removeListener(CH.snapshot, h)
  },
  onExit: (cb) => {
    const h = (_e: unknown, id: string, code: number) => cb(id, code)
    ipcRenderer.on(CH.exit, h)
    return () => ipcRenderer.removeListener(CH.exit, h)
  },
}

contextBridge.exposeInMainWorld('harnes', { ...api, ...featureBridges(ipcRenderer) })
