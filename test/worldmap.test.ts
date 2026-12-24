import { describe, it, expect } from 'vitest'
import {
  liveLevels,
  openWords,
  worldName,
  levelCode,
  buildWorlds,
  levelCount,
  locateSession,
  DEFAULT_MAX_AGE_MS,
  DEFAULT_LEVEL_CAP,
  isUserProject,
  type DiscoveredSession,
} from '@core/worldmap'
import type { Session } from '@shared/types'

function session(over: Partial<Session> = {}): Session {
  return {
    id: 's', slot: 1, title: 't', aiTitle: null, cwd: '/Users/me/projects/app', projectSlug: '-Users-me-projects-app',
    model: null, status: 'idle', needsReason: null, context: null, mercs: [],
    railPinned: false, configDir: null, archetype: null, kind: 'agent',
    ports: [], agentId: 'claude', peek: null, contested: false,
    ...over,
  }
}

function found(over: Partial<DiscoveredSession> = {}): DiscoveredSession {
  return {
    sessionId: 'd1', projectSlug: '-Users-me-projects-other', projectPath: '/Users/me/projects/other',
    title: 'old work', mtimeMs: 1000,
    ...over,
  }
}

describe('worldName / levelCode', () => {
  it('names a world after the project directory', () => {
    expect(worldName('/Users/me/projects-a/harNES')).toBe('harNES')
    expect(worldName('/Users/me/projects-a/harNES/')).toBe('harNES')
  })

  it('degrades safely', () => {
    expect(worldName('')).toBe('unknown')
    expect(worldName(null as unknown as string)).toBe('unknown')
  })

  it('labels levels 1-1, 1-2, 2-1 as the map draws them', () => {
    expect(levelCode(0, 0)).toBe('1-1')
    expect(levelCode(0, 1)).toBe('1-2')
    expect(levelCode(1, 0)).toBe('2-1')
  })
})

describe('buildWorlds', () => {
  it('groups live sessions into worlds by project', () => {
    const worlds = buildWorlds({
      sessions: [
        session({ id: 'a', projectSlug: 'p1', cwd: '/x/one' }),
        session({ id: 'b', projectSlug: 'p1', cwd: '/x/one' }),
        session({ id: 'c', projectSlug: 'p2', cwd: '/x/two' }),
      ],
    })
    expect(worlds).toHaveLength(2)
    expect(levelCount(worlds)).toBe(3)
  })

  it('marks live sessions as live and carries their status and merc count', () => {
    const worlds = buildWorlds({
      sessions: [session({ id: 'a', status: 'needs-you', mercs: [{ state: 'working' } as never, { state: 'joined' } as never, { state: 'paid' } as never] })],
    })
    const level = worlds[0]!.levels[0]!
    expect(level.live).toBe(true)
    expect(level.status).toBe('needs-you')
    expect(level.mercs).toBe(2)
  })

  it('adds sessions found on disk that are NOT loaded - the job the map exists for', () => {
    const worlds = buildWorlds({ sessions: [], discovered: [found()] })
    expect(worlds[0]!.levels[0]!.live).toBe(false)
    expect(worlds[0]!.name).toBe('other')
  })

  it('prefers the LIVE copy when a session appears both ways', () => {
    const worlds = buildWorlds({
      sessions: [session({ id: 'dup', projectSlug: 'p', cwd: '/x/p', status: 'working' })],
      discovered: [found({ sessionId: 'dup', projectSlug: 'p', projectPath: '/x/p' })],
    })
    expect(levelCount(worlds)).toBe(1)
    expect(worlds[0]!.levels[0]!.status).toBe('working')
    expect(worlds[0]!.levels[0]!.live).toBe(true)
  })

  it('ages out sessions untouched for too long', () => {
    const now = 10 * DEFAULT_MAX_AGE_MS
    const worlds = buildWorlds({ sessions: [], discovered: [found({ mtimeMs: 0 })], now })
    expect(worlds).toHaveLength(0)
  })

  it('keeps recent discovered sessions', () => {
    const now = DEFAULT_MAX_AGE_MS
    const worlds = buildWorlds({ sessions: [], discovered: [found({ mtimeMs: now - 1000 })], now })
    expect(levelCount(worlds)).toBe(1)
  })

  it('leads with the worlds that have something running', () => {
    const worlds = buildWorlds({
      sessions: [session({ id: 'live', projectSlug: 'zzz', cwd: '/x/zzz' })],
      discovered: [found({ projectSlug: 'aaa', projectPath: '/x/aaa' })],
    })
    expect(worlds[0]!.name).toBe('zzz')
  })

  it('handles an empty board and junk input', () => {
    expect(buildWorlds({ sessions: [] })).toEqual([])
    expect(() => buildWorlds({ sessions: null as never })).not.toThrow()
    expect(() => buildWorlds({ sessions: [], discovered: null as never })).not.toThrow()
  })
})

describe('isUserProject - what belongs on a map you start work from', () => {
  it('accepts an ordinary project directory', () => {
    expect(isUserProject('/Users/me/projects/app')).toBe(true)
  })

  it('rejects OS temp roots - throwaway by construction', () => {
    expect(isUserProject('/tmp/scratch')).toBe(false)
    expect(isUserProject('/private/tmp/scratch')).toBe(false)
    expect(isUserProject('/var/folders/y6/xyz/T/thing')).toBe(false)
  })

  it('rejects hidden infrastructure directories', () => {
    // Most of the sessions on a machine can live in one of these.
    expect(isUserProject('/Users/me/.claude-mem/observer-sessions')).toBe(false)
    expect(isUserProject('/Users/me/.config/thing')).toBe(false)
  })

  it('rejects an unrecoverable path - there is nothing to launch', () => {
    expect(isUserProject('')).toBe(false)
    expect(isUserProject(null)).toBe(false)
    expect(isUserProject('relative/path')).toBe(false)
  })

  it('does not mistake a dotfile-ish name for a hidden directory', () => {
    expect(isUserProject('/Users/me/projects/my.app')).toBe(true)
  })
})

describe('map noise filtering', () => {
  it('drops noise projects from the map', () => {
    const worlds = buildWorlds({
      sessions: [],
      discovered: [
        found({ sessionId: 'a', projectSlug: 'real', projectPath: '/Users/me/projects/app' }),
        found({ sessionId: 'b', projectSlug: 'tmp', projectPath: '/private/tmp/scratch' }),
        found({ sessionId: 'c', projectSlug: 'infra', projectPath: '/Users/me/.claude-mem/observer-sessions' }),
        found({ sessionId: 'd', projectSlug: 'nopath', projectPath: '' }),
      ],
    })
    expect(worlds.map((w) => w.name)).toEqual(['app'])
  })

  it('ALWAYS keeps a world with something live, wherever it is running', () => {
    // You must be able to reach a running session even if it started in /tmp.
    const worlds = buildWorlds({
      sessions: [session({ id: 'live', projectSlug: 'tmp', cwd: '/private/tmp/scratch' })],
      discovered: [],
    })
    expect(worlds).toHaveLength(1)
    expect(worlds[0]!.levels[0]!.live).toBe(true)
  })

  it('can be told to keep everything', () => {
    const worlds = buildWorlds({
      sessions: [],
      discovered: [found({ projectSlug: 'tmp', projectPath: '/private/tmp/scratch' })],
      includeNonProjects: true,
    })
    expect(worlds).toHaveLength(1)
  })
})

describe('per-world level cap', () => {
  const many = (n: number) =>
    Array.from({ length: n }, (_, i) =>
      found({ sessionId: `s${i}`, projectSlug: 'p', projectPath: '/x/p', mtimeMs: i }),
    )

  it('caps a runaway world and reports the overflow', () => {
    // One plugin directory can hold thousands of sessions; uncapped it buries
    // every project the user actually works in.
    const worlds = buildWorlds({ sessions: [], discovered: many(50) })
    expect(worlds[0]!.levels).toHaveLength(DEFAULT_LEVEL_CAP)
    expect(worlds[0]!.overflow).toBe(50 - DEFAULT_LEVEL_CAP)
  })

  it('keeps the NEWEST sessions when it caps', () => {
    const worlds = buildWorlds({ sessions: [], discovered: many(20), levelCap: 3 })
    expect(worlds[0]!.levels.map((l) => l.sessionId)).toEqual(['s19', 's18', 's17'])
  })

  it('has no overflow for a small world', () => {
    const worlds = buildWorlds({ sessions: [], discovered: many(3) })
    expect(worlds[0]!.overflow).toBe(0)
  })

  it('always keeps a LIVE session, however many historical ones there are', () => {
    const worlds = buildWorlds({
      sessions: [session({ id: 'live', projectSlug: 'p', cwd: '/x/p' })],
      discovered: many(50),
      levelCap: 2,
    })
    expect(worlds[0]!.levels[0]!.sessionId).toBe('live')
  })

  it('leads with the most recently used world once nothing is live', () => {
    const worlds = buildWorlds({
      sessions: [],
      discovered: [
        found({ sessionId: 'old', projectSlug: 'a', projectPath: '/x/aaa', mtimeMs: 1 }),
        found({ sessionId: 'new', projectSlug: 'b', projectPath: '/x/bbb', mtimeMs: 999 }),
      ],
    })
    expect(worlds[0]!.name).toBe('bbb')
  })
})

describe('locateSession', () => {
  const worlds = buildWorlds({
    sessions: [
      session({ id: 'a', projectSlug: 'p1', cwd: '/x/one' }),
      session({ id: 'b', projectSlug: 'p1', cwd: '/x/one' }),
    ],
  })

  it('finds where a session sits, for cursor placement on open', () => {
    expect(locateSession(worlds, 'b')).toEqual({ worldIndex: 0, levelIndex: 1 })
  })

  it('is null for an unknown session', () => {
    expect(locateSession(worlds, 'nope')).toBeNull()
    expect(locateSession([], 'a')).toBeNull()
  })
})

describe('what the map says ENTER does', () => {
  const at = (slots: number[]) => buildWorlds({ sessions: slots.map((slot) => session({ id: `s${slot}`, slot, projectSlug: 'p1', cwd: '/x/one' } as never)) })[0]!
  it('FOCUS names the pane, and says so when a project has several; it is the one that opens', () => {
    expect(openWords(at([4]))).toEqual({ verb: 'FOCUS', says: 'Click or ENTER goes to P4' })
    const two = at([4, 7])
    expect(openWords(two)).toEqual({ verb: 'FOCUS', says: 'Click or ENTER goes to P4, the first of 2 panes here' })
    expect(liveLevels(two)[0]!.sessionId).toBe('s4')
  })
  it('START where nothing runs', () => {
    expect(openWords({ projectSlug: 'p', name: 'p', path: '/x/p', levels: [], overflow: 0 })).toEqual({ verb: 'START', says: 'Click or ENTER starts a pane here' })
  })
})

describe('the counts are the board\'s own (2026-12-23)', () => {
  it('a STANDBY pane says so, and counts as open', () => {
    const [w] = buildWorlds({ sessions: [session({ id: 'a', standby: true }), session({ id: 'b' })] })
    expect(liveLevels(w!).map((l) => l.standby === true)).toEqual([true, false])
  })
  it('mercs are those at work, as the top bar counts them', () => {
    const [w] = buildWorlds({ sessions: [session({ id: 'a', mercs: Array.from({ length: 32 }, () => ({}) as never), work: { out: 2, commands: 0, busy: 2, byKind: {} } as never })] })
    expect(w!.levels[0]!.mercs).toBe(2)
  })
  it('five panes in one project are five', () => {
    const [w] = buildWorlds({ sessions: ['a', 'b', 'c', 'd', 'e'].map((id) => session({ id })) })
    expect(liveLevels(w!)).toHaveLength(5)
    expect(w!.overflow).toBe(0)
  })
})
