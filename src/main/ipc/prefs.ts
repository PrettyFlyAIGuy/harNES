/** Choices: settings, spells, theme, and what each project opens with. */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { CH } from '@shared/ipc'
import { validProfileName } from '@core/env'
import { hideProjects, restoreProjects, setFavorites, shelfProjects } from '@core/projects'
import { profileDir } from '../profiles'
import { projectOverride, resolveLaunchChoice } from '@core/layout'
import { getAdapter } from '../../agents'
import { log } from '../log'
import type { Prefs } from '../prefs'
import type { listProfiles, ensureProfile } from '../profiles'
import type { discoverProjects } from '../watcher'
import { looksLikeRepo } from '../worktree'
import type { IpcRouter } from './router'

export interface PrefsIpcDeps {
  prefs: Prefs
  userSystems: unknown
  listProfiles: typeof listProfiles
  ensureProfile: typeof ensureProfile
  discoverProjects: typeof discoverProjects
  /** Whether a recorded folder is there right now. Injected for tests; a stat otherwise. */
  exists?(path: string): boolean
  /** What a folder with no choice of its own opens with. Absent: DEFAULT AGENT as set. See main/startCheck. */
  defaultLaunch?(): { agentId: string; model: string }
  /** Injected for tests; the real home otherwise. */
  home?: string
  push(): void
}

const startLineKey = (key: string): boolean => key === 'claudeStart' || key === 'codexStart'

export function registerPrefsIpc(ipc: IpcRouter, deps: PrefsIpcDeps): void {
  const { prefs, push } = deps

  ipc.handle(CH.setSystem, (_e, id: string) => {
    prefs.setSystem(id)
    push()
  })

  ipc.handle(CH.setSpells, (_e, list: unknown) => {
    prefs.setSpells(list)
    log.info('spells-updated', { count: prefs.get().spells.length })
    push()
  })

  ipc.handle(CH.setSetting, (_e, key: string, value: unknown) => {
    if (!prefs.setSetting(key, value)) return
    // A START line can hold a token: the log says it changed, never what to.
    log.info('setting-changed', startLineKey(key) ? { key } : { key, value })
    push()
  })

  ipc.handle(CH.resetSettings, () => {
    const changed = prefs.resetSettings()
    log.info('settings-restored', { rows: changed.length, keys: changed })
    push()
  })

  /**
   * The drawer, each cartridge carrying what it will load on. See
   * ProjectOption.agentId: resolved here because here is where launching decides.
   */
  ipc.handle(CH.listProjects, async () => {
    // EVERY TREE an agent writes sessions into: the default one, and each
    // named account's own, since an account pane's transcripts are never under
    // ~/.claude. Then harNES's own record on top. See core/projects shelfProjects.
    const accounts = await deps.listProfiles()
    const trees = await Promise.all([
      deps.discoverProjects(),
      ...accounts.map((a) => deps.discoverProjects(path.join(profileDir(a), 'projects'))),
    ])
    const { settings, projects, shelf } = prefs.get()
    const defaults = deps.defaultLaunch?.() ?? { agentId: settings.loadAgent, model: settings.loadModel }
    const found = shelfProjects(trees.flat(), shelf, {
      exists: deps.exists ?? ((p) => fs.existsSync(p)),
      home: deps.home ?? os.homedir(),
    })
    return found.map((p) => {
      const choice = projects[p.path]
      const { agentId, model } = resolveLaunchChoice(
        defaults, choice,
      )
      return {
        ...p,
        agentId,
        model: model ?? 'auto',
        worktree: choice?.worktree === true,
        // A stat, not a git call: this is asked once per cartridge and there
        // are 162 of them here. See worktree.looksLikeRepo.
        git: looksLikeRepo(p.path),
        remembered: Boolean(projectOverride(choice)),
      }
    })
  })

  ipc.handle(CH.setProjectChoice, (_e, cwd: string, agentId: string, model: string, worktree: boolean, rememberHarness: boolean) => {
    if (typeof cwd !== 'string' || !cwd.startsWith('/')) return
    const previous = projectOverride(prefs.get().projects[cwd])
    prefs.rememberProject(cwd, {
      ...(rememberHarness === true || !previous
        ? { agentId: getAdapter(agentId).id, model: typeof model === 'string' && model ? model : 'auto' }
        : previous),
      worktree: worktree === true,
      override: rememberHarness === true || Boolean(previous),
    })
    log.info('project-choice', { cwd, agentId, model, worktree: worktree === true })
    push()
  })

  /**
   * THE SHELF'S THREE VERBS, each applied here to the state main holds now -
   * never a replacement list the renderer built from a snapshot that may be a
   * change behind. Anything that is not an absolute path is ignored.
   */
  const paths = (v: unknown): string[] =>
    Array.isArray(v) ? v.filter((p): p is string => typeof p === 'string' && p.startsWith('/')) : []

  ipc.handle(CH.hideProjects, (_e, list: unknown) => {
    const given = paths(list)
    if (given.length === 0) return
    if (!prefs.setSetting('hiddenProjects', hideProjects(prefs.get().settings.hiddenProjects, given))) return
    log.info('projects-hidden', { count: given.length })
    push()
  })

  ipc.handle(CH.restoreProjects, (_e, list: unknown) => {
    const given = paths(list)
    if (given.length === 0) return
    prefs.setSetting('hiddenProjects', restoreProjects(prefs.get().settings.hiddenProjects, given))
    // ON THE SHELF, so it comes back even when no session file is left to
    // find it by. Putting it back by hand is choosing it; when it was last
    // used is not moved.
    for (const p of given) prefs.recordShelf(p, { chosen: true })
    log.info('projects-restored', { count: given.length })
    push()
  })

  ipc.handle(CH.setFavorite, (_e, list: unknown, on: unknown) => {
    const given = paths(list)
    if (given.length === 0) return
    if (!prefs.setSetting('pinnedProjects', setFavorites(prefs.get().settings.pinnedProjects, given, on === true))) return
    push()
  })

  ipc.handle(CH.listUserSystems, () => deps.userSystems)

  ipc.handle(CH.listAccounts, () => deps.listProfiles())

  ipc.handle(CH.createAccount, async (_e, name: unknown) => {
    // Refusing quietly is right here: the picker validates before asking, so a
    // bad name reaching main is not a user error to explain, it is a bug.
    if (validProfileName(name)) await deps.ensureProfile({ account: name })
    return deps.listProfiles()
  })
}
