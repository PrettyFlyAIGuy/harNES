/** Groups in the main process: main owns the record and answers through the snapshot. */

import crypto from 'node:crypto'
import os from 'node:os'
import type { FeatureHandle, MainFeature, MainHost } from '../../main/host'
import type { IpcRouter } from '../../main/ipc/router'
import { membersWith } from '@core/groups'
import {
  COLLECTIONS_KEY, EMPTY, applyPlan, assign, cleanState, create, createGroup, groupNamed, keepTogether, moveBefore, nextGroupName,
  planByFolder, prune, remove, removeAll, rename, setAllCollapsed, suggestFromFolders, suggestionHandled, toggleCollapsed,
  type CollectionsState, type CollectionsView, type FolderPlan, type Suggestion,
} from './core'
import { COLLECTION_CH as CH } from './ipc'

export function startCollections(host: MainHost, home: string = os.homedir(), newId: () => string = crypto.randomUUID): FeatureHandle {
  let state: CollectionsState = EMPTY
  const set = (next: CollectionsState): void => {
    if (next === state) return
    state = next
    host.push()
  }
  const s = (v: unknown): string => (typeof v === 'string' ? v : '')
  // THE PANE'S OWN ID: a promoted terminal is saved and restored under it too
  // (round 7, main/snapshot layoutPanes), so nothing is renamed on the way out.
  const savedId = (paneId: string): string => paneId
  /** A pane moves with the panes it belongs with: a duo is never split across groups. */
  const moving = (paneId: string): readonly string[] => membersWith(host.groups(), paneId).filter((id) => host.panes.has(id))
  /** Several panes, each with the panes it moves with, once each and only those that exist. */
  const movingAll = (raw: unknown): string[] =>
    [...new Set((Array.isArray(raw) ? raw : []).flatMap((p) => moving(s(p))))]
  // The demo board's panes are never offered unasked; asked for, they group like any.
  const folderPanes = (demo: boolean) =>
    [...host.panes.values()].filter((p) => demo || !p.demo).map((p) => ({ id: p.id, cwd: p.cwd }))
  const suggestion = (): Suggestion[] =>
    suggestionHandled(state) || state.collections.length > 0 ? [] : suggestFromFolders(folderPanes(false), home)
  const byFolder = (): FolderPlan => planByFolder(state, folderPanes(true), home)

  return {
    snapshot: (): CollectionsView => ({ ...state, suggestion: suggestion(), byFolder: byFolder() }),
    // UNDER THE ID THE PANE IS SAVED BY. A terminal running an agent comes back as
    // that agent's conversation, so filed by its own id it would lose its group.
    persist: () => ({
      ...state,
      collections: state.collections.map((c) => ({ ...c, paneIds: c.paneIds.map(savedId) })),
    }),
    // Read even when no board comes back, so an answered offer stays answered.
    loaded: (saved) => {
      const was = cleanState(saved)
      state = { ...state, suggestionDeclined: was.suggestionDeclined, suggestionAccepted: was.suggestionAccepted }
    },
    restore: (saved) => { state = cleanState(saved) },
    tick: () => {
      const live = new Set(host.panes.keys())
      set(keepTogether(prune(state, live), host.groups().map((g) => g.memberIds)))
    },
    ipc: (ipc: IpcRouter) => {
      // Everything here came from the window, so it is checked: a pane or group that
      // does not exist changes nothing.
      ipc.handle(CH.collectionsCreate, (_e, name: unknown, paneId: unknown) => {
        const panes = moving(s(paneId))
        // No name means GROUP n here too, as in the GROUPS menu.
        if (panes.length > 0) set(create(state, newId(), typeof name === 'string' && name.trim() ? name : nextGroupName(state), panes))
      })
      ipc.handle(CH.collectionsAssign, (_e, paneId: unknown, id: unknown) => {
        const panes = moving(s(paneId))
        if (panes.length > 0) set(assign(state, panes, id === null ? null : s(id)))
      })
      ipc.handle(CH.collectionsRename, (_e, id: unknown, name: unknown) => set(rename(state, s(id), s(name))))
      ipc.handle(CH.collectionsRemove, (_e, id: unknown) => set(remove(state, s(id))))
      ipc.handle(CH.collectionsToggle, (_e, id: unknown) => set(toggleCollapsed(state, s(id))))
      ipc.handle(CH.collectionsMove, (_e, id: unknown, beforeId: unknown) => set(moveBefore(state, s(id), s(beforeId))))
      ipc.handle(CH.collectionsCreateMany, (_e, name: unknown, paneIds: unknown): string | null => {
        const panes = movingAll(paneIds)
        // Asked to group cards that have all gone: nothing, rather than an empty group.
        if (Array.isArray(paneIds) && paneIds.length > 0 && panes.length === 0) return null
        const wanted = typeof name === 'string' && name.trim() ? name : nextGroupName(state)
        const id = newId()
        const before = state
        const next = createGroup(state, id, wanted, panes)
        set(next)
        return next === before ? null : groupNamed(next, wanted)
      })
      ipc.handle(CH.collectionsAssignMany, (_e, paneIds: unknown, id: unknown) => {
        const panes = movingAll(paneIds)
        if (panes.length > 0) set(assign(state, panes, id === null ? null : s(id)))
      })
      ipc.handle(CH.collectionsSetAllCollapsed, (_e, collapsed: unknown) => set(setAllCollapsed(state, collapsed === true)))
      ipc.handle(CH.collectionsRemoveAll, () => set(removeAll(state)))
      ipc.handle(CH.collectionsGroupByFolder, () => {
        const plan = byFolder()
        if (plan.groups.length === 0) return
        // Grouping by folder from the menu answers the offer too: disbanding
        // these later does not bring the banner back.
        set({ ...applyPlan(state, plan, newId), suggestionAccepted: true })
      })
      ipc.handle(CH.collectionsAnswerSuggestion, (_e, accept: unknown) => {
        if (accept !== true) return set({ ...state, suggestionDeclined: true })
        let next = state
        for (const g of suggestion()) next = create(next, newId(), g.name, g.paneIds)
        // Handled, so disbanding these groups later does not bring the offer back.
        set({ ...next, suggestionAccepted: true })
      })
    },
  }
}

export const collectionsMain: MainFeature = {
  key: COLLECTIONS_KEY,
  start: (host) => startCollections(host),
}
