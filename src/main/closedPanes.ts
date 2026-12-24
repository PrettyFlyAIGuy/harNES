/**
 * THE PANES THE OWNER EJECTED (core/closedPanes): each as it would have been
 * saved, so it can be opened again with its chat, and when. In a file of its
 * own beside the layout, which only holds what is on the board.
 */
import fs from 'node:fs'
import path from 'node:path'
import type { ClosedPane, Closes } from '@core/closedPanes'
import type { PersistedPane } from '@core/layout'
import { pidAlive, sessionsDirFor } from './claudePidFiles'
import type { CreateOptions } from './lifecycle'
import { log } from './log'

interface Entry { id: string; label: string; at: number; about: string | null; list: string[]; look: ClosedPane['look']; pane: PersistedPane | null; reopen: boolean }
/** Longest ago first out, but never one whose rows are still kept: without its close they would ask again. */
const MAX = 60

const texts = (x: unknown): string[] => (Array.isArray(x) ? x.filter((k): k is string => typeof k === 'string') : [])
const clean = (raw: unknown): Entry[] => (Array.isArray(raw) ? raw : []).flatMap((e: Partial<Entry> | null) =>
  e && typeof e.id === 'string' && typeof e.label === 'string' && typeof e.at === 'number' && Number.isFinite(e.at)
    ? [{ id: e.id, label: e.label, at: e.at, about: typeof e.about === 'string' ? e.about : null, list: texts(e.list), look: e.look && typeof e.look.id === 'string' ? e.look : null,
      pane: e.pane && typeof e.pane.id === 'string' && typeof e.pane.cwd === 'string' ? e.pane : null, reopen: e.reopen === true }]
    : [])

export interface Closing { id: string; label: string; about: string | null; list: string[]; look: ClosedPane['look']; pane: PersistedPane | null; reopen: boolean }

/** `kept`: harNES has kept closes on this board before (the saved layout says so), so a missing file is a lost one. */
export function createClosedPanes(deps: { file: string | null; now(): number; kept?(): boolean }) {
  const run = deps.now()
  let entries: Entry[] = []
  /** No file yet: harNES keeps closes from now on, and says so at once. A file that cannot be read says nothing of the time before it. */
  let since: number | null = null
  let ok = true
  const save = (): void => {
    if (!deps.file || !ok) return
    try {
      fs.mkdirSync(path.dirname(deps.file), { recursive: true })
      const temp = `${deps.file}.${process.pid}.tmp`
      const fd = fs.openSync(temp, 'w', 0o600)
      try { fs.writeSync(fd, JSON.stringify({ v: 1, since, panes: entries })); fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
      fs.renameSync(temp, deps.file)
    } catch (err) { log.warn('closed-panes-unsaved', { err: String(err) }) }
  }
  if (deps.file) {
    try {
      const d = JSON.parse(fs.readFileSync(deps.file, 'utf8')) as { since?: unknown; panes?: unknown }
      entries = clean(d?.panes)
      since = typeof d?.since === 'number' ? d.since : null
    } catch (err) {
      // LOST IS NOT NEW: only a board that never kept closes starts keeping them today. Else nothing is known of before, and nothing is filed for it.
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') { since = deps.kept?.() ? null : run; save() }
      else {
        // Damaged: set aside, never written over. Not readable at all: left alone, and nothing is saved this run.
        // And written at once, naming no first day: the next start must not take itself for the first.
        try { fs.renameSync(deps.file, `${deps.file}.damaged`); save() } catch { ok = false }
        log.warn('closed-panes-unread', { err: String(err) })
      }
    }
  }
  const find = (label: unknown, at: unknown): Entry | undefined => entries.find((e) => e.label === label && e.at === at)
  return {
    /** The moment of the close, which every row of it is detached at. Saved before anything else happens. `kept`: the closes whose rows are still somewhere. */
    add(c: Closing, kept: (label: string, at: number) => boolean = () => true): number {
      let at = deps.now()
      while (find(c.label, at)) at += 1
      const all = [...entries, { ...c, at }]
      const spare = all.length - MAX
      entries = all.filter((e, i) => i >= spare || kept(e.label, e.at))
      save()
      return at
    },
    /** The features have looked: the eject did stop these. */
    stopped(at: number, label: string, keys: ReadonlySet<string>): void {
      const e = find(label, at)
      if (!e || !e.list.some((k) => keys.has(k))) return
      e.list = e.list.filter((k) => !keys.has(k))
      save()
    },
    view: (): Closes => ({ panes: entries.map(({ label, at, about, list, look, reopen }) => ({ label, at, about, list, look, reopen })), since, run }),
    /** When the owner closed this pane, if they did: a session of it read only now belongs to that close. */
    closedAt: (paneId: string): number | undefined => entries.filter((e) => e.id === paneId).at(-1)?.at,
    paneOf: (label: unknown, at: unknown): PersistedPane | null => { const e = find(label, at); return e?.reopen ? e.pane : null },
    /** On the board again, or its chat is gone for good: nothing more to press. */
    reopened(label: unknown, at: unknown): void {
      const e = find(label, at)
      if (!e) return
      e.reopen = false
      save()
    },
  }
}
export type ClosedPanes = ReturnType<typeof createClosedPanes>

/** REOPEN is for a Claude chat that is proven: launched or verified by harNES, and its file is there. */
export const canReopen = (p: PersistedPane | null, chat: (p: PersistedPane) => boolean | 'unknown'): boolean =>
  p !== null && p.agentId === 'claude' && p.resumeId !== null && chat(p) === true

/** Is that chat open somewhere else, in harNES or in any terminal? Two of them in one chat would write over each other. */
export function chatOpen(sessionId: string, configDir: string | null, onBoard: ReadonlySet<string>, dir = sessionsDirFor(configDir), alive = pidAlive): boolean {
  if (onBoard.has(sessionId)) return true
  let names: string[] = []
  try { names = fs.readdirSync(dir) } catch { return false }
  return names.some((n) => {
    if (!/^\d+\.json$/.test(n) || !alive(Number(n.slice(0, -5)))) return false
    // One that cannot be read may be it.
    try { return (JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8')) as { sessionId?: unknown }).sessionId === sessionId } catch { return true }
  })
}

/** How it is opened again: as a restart would bring it back (main/restore), at once and on the stage. */
export function reopenOptions(p: PersistedPane): CreateOptions {
  const resumeId = p.resumeId === undefined ? p.id : p.resumeId
  return {
    resumeId, ...(resumeId !== p.id ? { paneId: p.id } : {}),
    railPinned: p.railPinned, archetype: p.archetype, randomClass: p.randomClass ?? null, firstModel: p.firstModel ?? null,
    label: p.label ?? null, lastPromptAt: p.lastPromptAt ?? null, lastActivityAt: p.lastActivityAt ?? null,
    agentId: p.agentId ?? null, model: p.model ?? 'auto', effort: p.effort ?? null,
    ...(p.binding ? { binding: p.binding } : {}),
  }
}
