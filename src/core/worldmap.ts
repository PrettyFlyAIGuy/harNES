/**
 * The world map - the cross-project session picker.
 *
 * The job the map screen was parked without, found 2026-08-26: the party rail shows
 * sessions in the CURRENT project and nothing shows what is running everywhere.
 * Worlds are projects, levels are sessions.
 *
 * Levels come from two places - the live party, and sessions discovered on disk that
 * are not currently loaded - so this is what you open to find a session in a project
 * harNES has not attached to.
 */

import type { Session, SessionStatus, World, WorldLevel } from '@shared/types'
import { globalMercCount } from './subagents'

export interface DiscoveredSession {
  sessionId: string
  projectSlug: string
  projectPath: string
  title: string
  /** Last write to the transcript; orders levels and ages them out. */
  mtimeMs: number
}

/** Project name as shown on the map: the working directory leaf. */
export function worldName(projectPath: string): string {
  if (typeof projectPath !== 'string' || !projectPath.trim()) return 'unknown'
  const parts = projectPath.replace(/\/+$/, '').split('/')
  return parts[parts.length - 1] || 'unknown'
}

/** `1-2`-style level label: world index and level index, both 1-based. */
export function levelCode(worldIndex: number, levelIndex: number): string {
  return `${worldIndex + 1}-${levelIndex + 1}`
}

export interface BuildWorldsInput {
  /** Sessions live in the party right now. These always win over disk. */
  sessions: Session[]
  /** Sessions found on disk, including ones not loaded. */
  discovered?: DiscoveredSession[]
  /** Drop discovered sessions untouched for longer than this. */
  maxAgeMs?: number
  now?: number
  /** Levels per world before the rest collapse into `overflow`. */
  levelCap?: number
  /** Keep noise projects (temp dirs, infra, unrecoverable paths). Default false. */
  includeNonProjects?: boolean
}

/** A month of silence means a session is history, not a level you would enter. */
export const DEFAULT_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000

/**
 * Levels shown per world.
 *
 * Deliberately SMALL. The map answers two questions - what is running, and where do
 * I start something - and neither is served by a wall of history. Users do not go
 * back to old sessions; one plugin's directory can hold thousands of sessions,
 * and most projects have two or fewer. Live sessions always survive
 * the cap (they sort first), so what this trims is history nobody reopens.
 */
export const DEFAULT_LEVEL_CAP = 3

/** OS scratch roots. A session run there was throwaway by construction. */
const TEMP_ROOTS = ['/tmp/', '/private/tmp/', '/var/folders/', '/private/var/folders/']

/**
 * Is this a project a person actually works in?
 *
 * The map is a place to START work, so anything you could not sensibly start work
 * in is noise. Three kinds get dropped:
 *
 *  - no recoverable path: the on-disk slug is lossy, and without a real cwd there is
 *    nothing to launch;
 *  - OS temp roots: throwaway by construction;
 *  - hidden infrastructure directories (a dot-segment such as `~/.claude-mem/...`):
 *    machine-generated session stores, not projects. One such directory can
 *    hold most of the sessions on a machine.
 */
export function isUserProject(
  projectPath: string | null | undefined,
  /**
   * The user's home directory, when the caller knows it.
   *
   * INJECTED, because core is pure and `os.homedir()` is not. Omitted, the home
   * rule simply does not apply - which is what every existing caller wants.
   */
  home?: string | null,
): boolean {
  if (typeof projectPath !== 'string') return false
  const p = projectPath.trim()
  if (!p || !p.startsWith('/')) return false
  const withSlash = p.endsWith('/') ? p : `${p}/`
  if (TEMP_ROOTS.some((root) => withSlash.startsWith(root))) return false
  // HOME IS NOT A PROJECT, nor is anything above it.
  //
  // A session started at ~ - which is where a plain terminal opens - put a
  // cartridge called HARNESOWNER in the drawer, in a shelf of its own labelled
  // /USERS, sitting beside a slot that already offers exactly that: a shell at
  // home. Two controls for one thing, one of them wearing a stranger's name.
  if (home) {
    const h = home.endsWith('/') ? home.slice(0, -1) : home
    if (p === '/' || p === h) return false
    // `/Users`, `/home`: the parents of home hold accounts, not work.
    if (h.startsWith(p + '/') && p !== h) return false
  }
  // Any hidden segment marks it as infrastructure rather than a project.
  return !p.split('/').some((seg) => seg.length > 1 && seg.startsWith('.'))
}

/**
 * Group everything into worlds.
 *
 * Live sessions take precedence over the disk copy of the same session, so a loaded
 * session shows its real status rather than a stale one.
 */
export function buildWorlds(input: BuildWorldsInput): World[] {
  const sessions = Array.isArray(input?.sessions) ? input.sessions : []
  const discovered = Array.isArray(input?.discovered) ? input.discovered : []
  const now = input?.now ?? 0
  const maxAge = input?.maxAgeMs ?? DEFAULT_MAX_AGE_MS

  const byProject = new Map<string, { path: string; levels: WorldLevel[]; seen: Set<string> }>()

  const world = (slug: string, path: string) => {
    let w = byProject.get(slug)
    if (!w) {
      w = { path, levels: [], seen: new Set() }
      byProject.set(slug, w)
    }
    // A live session knows its real cwd; prefer it over a reconstructed one.
    if (path && !w.path) w.path = path
    return w
  }

  for (const s of sessions) {
    if (!s?.id) continue
    const w = world(s.projectSlug, s.cwd)
    w.seen.add(s.id)
    w.levels.push({
      sessionId: s.id,
      label: s.title,
      ...(typeof s.slot === 'number' ? { slot: s.slot } : {}),
      status: s.status,
      live: true,
      ...(s.standby ? { standby: true } : {}),
      // At work now, as the top bar counts them: finished ones are nobody's to find here.
      mercs: globalMercCount([s]),
      lastUsedMs: Number.MAX_SAFE_INTEGER, // live beats every historical session
    })
  }

  for (const d of discovered) {
    if (!d?.sessionId) continue
    if (now > 0 && maxAge > 0 && now - d.mtimeMs > maxAge) continue
    const w = world(d.projectSlug, d.projectPath)
    if (w.seen.has(d.sessionId)) continue // already on the map as a live level
    w.seen.add(d.sessionId)
    w.levels.push({
      sessionId: d.sessionId,
      label: d.title,
      status: 'idle' as SessionStatus,
      live: false,
      mercs: 0,
      lastUsedMs: d.mtimeMs,
    })
  }

  const cap = input?.levelCap ?? DEFAULT_LEVEL_CAP
  const keepAll = input?.includeNonProjects === true
  const worlds: World[] = []
  for (const [slug, w] of byProject) {
    // A live session is always shown, wherever it is running - you need to be able
    // to reach what is running even if it started in a temp directory.
    const hasLive = w.levels.some((l) => l.live)
    if (!keepAll && !hasLive && !isUserProject(w.path)) continue
    // Newest first, so the cap keeps what you are most likely to want.
    const ordered = [...w.levels].sort((a, b) => b.lastUsedMs - a.lastUsedMs)
    // Every open pane is shown, however many a project has: the map counts them.
    const shown = cap > 0 ? Math.min(ordered.length, Math.max(cap, ordered.filter((l) => l.live).length)) : ordered.length
    worlds.push({
      projectSlug: slug,
      name: worldName(w.path),
      path: w.path,
      levels: ordered.slice(0, shown),
      overflow: ordered.length - shown,
    })
  }

  // Worlds with something live first, then by most recent activity - the map should
  // lead with what is running, then with what you touched last.
  worlds.sort((a, b) => {
    const liveDiff = countLive(b) - countLive(a)
    if (liveDiff !== 0) return liveDiff
    const recency = mostRecent(b) - mostRecent(a)
    if (recency !== 0) return recency
    return a.name.localeCompare(b.name)
  })
  return worlds
}

function mostRecent(w: World): number {
  return w.levels.reduce((m, l) => Math.max(m, l.lastUsedMs), 0)
}

/** Live sessions in a world - the part of the map that is actually about NOW. */
export function liveLevels(w: World): WorldLevel[] {
  return (w?.levels ?? []).filter((l) => l.live)
}

/**
 * WHAT OPENING A PROJECT DOES, for the map's own words: go to the pane running
 * in it, and which one when there are several, or start one. `live[0]` is the one.
 */
export function openWords(w: World): { verb: 'FOCUS' | 'START'; says: string } {
  const live = liveLevels(w)
  const first = live[0]
  if (!first) return { verb: 'START', says: 'Click or ENTER starts a pane here' }
  const name = first.slot ? `P${first.slot}` : first.label
  return { verb: 'FOCUS', says: live.length > 1 ? `Click or ENTER goes to ${name}, the first of ${live.length} panes here` : `Click or ENTER goes to ${name}` }
}

/** The newest session in a world, live or not. Drives "resume last". */
export function mostRecentLevel(w: World): WorldLevel | null {
  const levels = w?.levels ?? []
  if (levels.length === 0) return null
  return levels.reduce((best, l) => (l.lastUsedMs > best.lastUsedMs ? l : best), levels[0]!)
}

/** Total sessions a world holds, including the ones the cap withheld. */
export function worldSessionCount(w: World): number {
  return (w?.levels?.length ?? 0) + (w?.overflow ?? 0)
}

function countLive(w: World): number {
  return w.levels.filter((l) => l.live).length
}

/** Total levels across the map. */
export function levelCount(worlds: World[]): number {
  return (worlds ?? []).reduce((n, w) => n + w.levels.length, 0)
}

/** Find the world/level a session sits at, for cursor placement on open. */
export function locateSession(
  worlds: World[],
  sessionId: string,
): { worldIndex: number; levelIndex: number } | null {
  for (let wi = 0; wi < (worlds ?? []).length; wi++) {
    const levels = worlds[wi]!.levels
    for (let li = 0; li < levels.length; li++) {
      if (levels[li]!.sessionId === sessionId) return { worldIndex: wi, levelIndex: li }
    }
  }
  return null
}
