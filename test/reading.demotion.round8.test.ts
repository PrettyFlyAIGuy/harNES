/**
 * LEAVING THE FOREGROUND IS NOT AN EXIT. A terminal's agent leaving the foreground ended its sessions'
 * helpers as STOPPED, "its session ended", whatever the reason: a Ctrl-Z, or
 * a terminal that had only guessed its transcript. A helper is stopped by its
 * session ending only when the process the session was proved to run in (pid
 * and birth from its verified session record) is verified gone. Otherwise it
 * keeps what its records prove; at work, it is held: not confirmed, with when
 * it was last seen, in no busy count. Transcripts are scrubbed placeholders.
 */
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import { AsyncLocalStorage } from 'node:async_hooks'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mercWord, mercWork, stoppedText } from '@core/subagents'
import { lstartToMs } from '../src/main/liveness'
import { projectSlug } from '@core/transcript'
import { createReader, ownerUnknownRows, type ReaderDeps } from '../src/main/reading'
import { QuestStore, setBoardQuests } from '../src/main/quests'
import { log } from '../src/main/log'
import { SessionWatcher } from '../src/main/watcher'
import { diskFiles } from '../src/main/recordFile'
import type { Pane } from '../src/main/panes'
import { makePane } from './helpers/pane'

const START = 'Fri Dec 11 08:00:00 2026'
const CWD = '/w/r8'
const slug = projectSlug(CWD)
const S = '81818181-0000-4000-8000-000000000001'
const A = 'a8a00000000000001'
const PID = 4242
const T0 = Date.now() - 10 * 60_000
const at = (ms: number) => new Date(T0 + ms).toISOString()

let dir: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harnes-r8dem-'))
  vi.spyOn(log, 'info').mockImplementation(() => {})
})
afterEach(() => {
  vi.restoreAllMocks()
  setBoardQuests(null)
  fs.rmSync(dir, { recursive: true, force: true })
})

/** Session S launched helper A, which is mid-turn (no notice, no end). */
function sessionWithHelperAtWork(): void {
  const proj = path.join(dir, 'projects', slug)
  const sub = path.join(proj, S, 'subagents')
  fs.mkdirSync(sub, { recursive: true })
  fs.writeFileSync(path.join(proj, `${S}.jsonl`), [
    JSON.stringify({ type: 'user', timestamp: at(0), uuid: 'u0', message: { role: 'user', content: '[text:10]' } }),
    JSON.stringify({
      type: 'user', timestamp: at(10), uuid: 'l1',
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `toolu_${A}`, content: '[text:10]' }] },
      toolUseResult: { status: 'async_launched', agentId: A, description: 'Placeholder helper' },
    }),
  ].join('\n') + '\n')
  fs.writeFileSync(path.join(sub, `agent-${A}.meta.json`), JSON.stringify({ agentType: 'general-purpose', description: 'Placeholder helper' }))
  fs.writeFileSync(path.join(sub, `agent-${A}.jsonl`), [
    JSON.stringify({ type: 'user', timestamp: at(100), uuid: 'w1', message: { role: 'user', content: '[text:20]' } }),
    JSON.stringify({ type: 'assistant', timestamp: at(200), uuid: 'x1', message: { role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: {} }] } }),
  ].join('\n') + '\n')
}

/** The session record Claude Code keeps for the process in the terminal. */
function pidFiles(withRecords: boolean): ReaderDeps['pidFiles'] {
  const byName: Record<string, string> = withRecords
    ? { [`${PID}.json`]: JSON.stringify({ pid: PID, sessionId: S, status: 'busy', kind: 'interactive', cwd: CWD, procStart: START }) }
    : {}
  return {
    home: () => dir,
    listDir: async (d) => {
      if (withRecords && d === path.join(dir, 'sessions')) return Object.keys(byName)
      const e = new Error('ENOENT') as NodeJS.ErrnoException
      e.code = 'ENOENT'
      throw e
    },
    readFile: async (f) => byName[path.basename(f)] ?? Promise.reject(new Error('ENOENT')),
    alive: () => true,
  }
}

interface World {
  pane: Pane
  panes: Map<string, Pane>
  quests: QuestStore
  deps: ReaderDeps
  fg: string[]
  starts: Map<number, string> | null
  /** The shared process sample the re-check reads: pid -> birth (epoch ms), or null for a failed listing. */
  snap: { wall: number; rows: Map<number, number | null> } | null
  snaps: number
}

/** A terminal running Claude, its transcript proved (or, `guess`, guessed) and read once. */
async function terminal(guess = false, watcherFiles?: ReaderDeps['watcherFiles']): Promise<World> {
  sessionWithHelperAtWork()
  const quests = new QuestStore()
  const pane = makePane({ id: 'sh1', kind: 'shell', slot: 1, cwd: CWD, configDir: dir, startedAt: Date.now() - 120_000, label: 'R8' })
  const panes = new Map([[pane.id, pane]])
  const w: World = { pane, panes, quests, fg: ['claude'], starts: new Map([[PID, START]]), snap: null, snaps: 0, deps: null as never }
  w.deps = {
    panes,
    ptyPid: () => 1,
    foregroundCommands: async () => new Map([[1, w.fg]]),
    shellCwds: async () => new Map(),
    readContextFile: async () => null,
    readBranch: async () => null,
    isVisible: () => false,
    changed: () => {},
    processParents: async () => new Map([[PID, 1]]),
    processStarts: async () => w.starts,
    pidFiles: pidFiles(!guess),
    ...(watcherFiles ? { watcherFiles } : {}),
    quests,
    noticeDir: null,
    procSnapshot: async () => {
      w.snaps += 1
      const s = w.snap
      if (!s) return null
      return { wall: s.wall, mono: 0, epoch: 0, seq: w.snaps, rows: new Map([...s.rows].map(([pid, birth]) => [pid, { ppid: 1, birth, command: 'claude' }])) }
    },
  }
  if (guess) {
    // The old newest-unclaimed search's answer (no session records kept), as a guessed binding.
    pane.running = 'claude'
    pane.agentId = 'claude'
    pane.binding = { sessionId: S, generation: 1, proof: 'heuristic', since: null } as never
    pane.adoptedId = S
    pane.watcher = new SessionWatcher(S, slug, () => {}, path.join(dir, 'projects'), null, quests, watcherFiles)
  } else {
    await createReader(w.deps).refreshShells()
  }
  expect(pane.adoptedId).toBe(S)
  expect(pane.binding!.proof).toBe(guess ? 'heuristic' : 'session-record')
  await createReader(w.deps).refreshPane(pane)
  const rows = guess ? ownerUnknownRows(panes.values(), quests) : pane.lastReading!.mercs
  expect(rows.find((m) => m.agentId === A)!.state).toBe('working')
  return w
}

/** The agent leaves the foreground. */
async function demote(w: World): Promise<void> {
  w.fg = ['-zsh']
  expect(await createReader(w.deps).refreshShells()).toBe(true)
  expect(w.pane.running).toBeNull()
}

const rec = (w: World) => w.quests.all().find((r) => r.extra?.['agentId'] === A)!
const row = (w: World) => [...(w.pane.lastReading?.mercs ?? []), ...ownerUnknownRows(w.panes.values(), w.quests)].find((m) => m.agentId === A)!

describe('a terminal\'s agent leaving the foreground', () => {
  it('its host verified gone (pid no longer listed): the helper cut off at work reads as its session ended', async () => {
    const w = await terminal()
    w.starts = new Map()
    await demote(w)
    expect(rec(w)).toMatchObject({ state: 'stopped', cause: 'its session ended' })
    expect(row(w).state).toBe('left')
    expect(row(w).unconfirmed).toBeUndefined()
  })

  it('its pid now another process (a different birth): the host is gone, the same verdict', async () => {
    const w = await terminal()
    w.starts = new Map([[PID, 'Fri Dec 11 09:37:00 2026']])
    await demote(w)
    expect(rec(w)).toMatchObject({ state: 'stopped', cause: 'its session ended' })
  })

  it('CTRL-Z: the agent backgrounded, its host still alive: nothing ends; the helper is held, not confirmed and not busy', async () => {
    const w = await terminal()
    await demote(w)
    expect(rec(w).state).toBe('working')
    const m = row(w)
    expect(m.state).toBe('working')
    expect(m.unconfirmed).toBe(true)
    expect(m.checkedAt).not.toBeUndefined()
    expect(m.stopped).toBeUndefined()
    // Under the pane, never STOPPED, and in no busy count.
    expect(w.pane.lastReading!.mercs.map((x) => x.agentId)).toEqual([A])
    expect(mercWork([{ kind: 'own', mercs: w.pane.lastReading!.mercs }]).busy).toBe(0)
  })

  it('a process listing that failed proves nothing: held', async () => {
    const w = await terminal()
    w.starts = null
    await demote(w)
    expect(rec(w).state).toBe('working')
    expect(row(w).unconfirmed).toBe(true)
  })

  it('A GUESSED TRANSCRIPT (no session records kept): its host is unknown, so its helper is held in OWNER UNKNOWN, never STOPPED', async () => {
    const w = await terminal(true)
    w.starts = new Map()
    await demote(w)
    expect(rec(w).state).toBe('working')
    const m = row(w)
    expect(m.owner?.state).toBe('unknown')
    expect(m.state).toBe('working')
    expect(m.unconfirmed).toBe(true)
    expect(m.stopped).toBeUndefined()
  })
})

describe('a backgrounded agent killed later (round 8)', () => {
  const BORN = lstartToMs(START)!
  const LOOK = Date.now() + 60_000
  /** Another look at the terminal: the agent still not in its foreground. */
  const look = async (w: World) => createReader(w.deps).refreshShells()

  async function backgrounded() {
    const w = await terminal()
    await demote(w)
    // Step 1: held. WORKING, dim, "last seen at work HH:MM, not confirmed since", not busy.
    expect(row(w)).toMatchObject({ state: 'working', unconfirmed: true })
    return w
  }

  it('held while its host lives; a failed listing changes nothing; the look that finds it gone ends it, on that look\'s time', async () => {
    const w = await backgrounded()
    // Step 2: the host still listed with its birth: held.
    w.snap = { wall: LOOK - 60_000, rows: new Map([[PID, BORN]]) }
    expect(await look(w)).toBe(false)
    expect(rec(w).state).toBe('working')
    expect(row(w).unconfirmed).toBe(true)
    // Step 3: the listing failed: proves nothing, still held.
    w.snap = null
    const before = w.snaps
    expect(await look(w)).toBe(false)
    expect(w.snaps).toBe(before + 1)
    expect(rec(w).state).toBe('working')
    expect(row(w).unconfirmed).toBe(true)
    // Step 4: the agent was killed: its pid is no longer listed. STOPPED, its session ended.
    w.snap = { wall: LOOK, rows: new Map([[1, null]]) }
    expect(await look(w)).toBe(true)
    expect(rec(w)).toMatchObject({ state: 'stopped', cause: 'its session ended' })
    // Read once more with no agent running before anything is ended: it ended after its record's last write,
    // which is kept as that; no end time is saved, and nothing is placed after the look.
    expect(rec(w).endedAt).toBeNull()
    expect(rec(w).extra?.['endedAfter'] as number).toBeLessThanOrEqual(LOOK)
    const m = row(w)
    expect(m.state).toBe('left')
    expect(m.unconfirmed).toBeUndefined()
    // Drawn from its record as a live watcher draws it: STOPPED, "its session ended after HH:MM" (its last write), never "stopped at".
    expect(mercWord(m)).toBe('STOPPED')
    expect(m.outcome).toBeUndefined()
    expect(m.stopped?.by).toBe('session')
    expect(stoppedText(m.stopped!)).toMatch(/^its session ended after \d\d:\d\d$/)
    // Nothing left to re-check: no further sample is asked for.
    const after = w.snaps
    await look(w)
    expect(w.snaps).toBe(after)
  })

  it('its pid listed again with another birth (reused): the host is gone', async () => {
    const w = await backgrounded()
    w.snap = { wall: LOOK, rows: new Map([[PID, BORN + 3_600_000 + 7 * 60_000]]) }
    expect(await look(w)).toBe(true)
    expect(rec(w)).toMatchObject({ state: 'stopped', cause: 'its session ended' })
  })

  it('a birth the sample could not read proves nothing: held', async () => {
    const w = await backgrounded()
    w.snap = { wall: LOOK, rows: new Map([[PID, null]]) }
    expect(await look(w)).toBe(false)
    expect(rec(w).state).toBe('working')
  })

  it('back in the foreground: read as before, and no longer re-checked from outside', async () => {
    const w = await backgrounded()
    w.fg = ['claude']
    await look(w)
    expect(w.pane.running).toBe('claude')
    await createReader(w.deps).refreshShells()
    await createReader(w.deps).refreshPane(w.pane)
    expect(row(w).state).toBe('working')
    expect(row(w).unconfirmed).toBeUndefined()
    // Killed now, while in the foreground: the re-check does not touch it (the pane's own reading does).
    w.snap = { wall: LOOK, rows: new Map() }
    const n = w.snaps
    await look(w)
    expect(w.snaps).toBe(n)
    expect(rec(w).state).toBe('working')
  })

  it('a guessed session has no remembered host: never re-checked, stays held', async () => {
    const w = await terminal(true)
    await demote(w)
    w.snap = { wall: LOOK, rows: new Map() }
    await look(w)
    expect(w.snaps).toBe(0)
    expect(rec(w).state).toBe('working')
    expect(row(w).unconfirmed).toBe(true)
  })
})

describe('a guessed session whose own session record proves its host gone', () => {
  const BORN = lstartToMs(START)!
  /** A guessed binding, with the session record Claude Code kept for S (not used for binding: the record is read only for the host). */
  async function guessedWithRecord(): Promise<World> {
    const w = await terminal(true)
    w.deps.pidFiles = pidFiles(true)
    return w
  }

  it('demoted, the record\'s pid not in the sample: its helper ends as its session ended, in OWNER UNKNOWN', async () => {
    const w = await guessedWithRecord()
    w.snap = { wall: Date.now(), rows: new Map([[1, null]]) }
    await demote(w)
    expect(rec(w)).toMatchObject({ state: 'stopped', cause: 'its session ended' })
    const m = row(w)
    expect(m.owner?.state).toBe('unknown')
    expect(m.state).toBe('left')
    expect(m.stopped?.by).toBe('session')
    expect(m.unconfirmed).toBeUndefined()
  })

  it('demoted, the record\'s pid listed with its birth (Ctrl-Z): held', async () => {
    const w = await guessedWithRecord()
    w.snap = { wall: Date.now(), rows: new Map([[PID, BORN]]) }
    await demote(w)
    expect(rec(w).state).toBe('working')
    expect(row(w)).toMatchObject({ state: 'working', unconfirmed: true })
  })

  it('demoted, the record\'s pid listed with a birth that cannot be read: held', async () => {
    const w = await guessedWithRecord()
    w.snap = { wall: Date.now(), rows: new Map([[PID, null]]) }
    await demote(w)
    expect(rec(w).state).toBe('working')
    expect(row(w).unconfirmed).toBe(true)
  })

  it('demoted, the pid listed again with another birth (reused): gone', async () => {
    const w = await guessedWithRecord()
    w.snap = { wall: Date.now(), rows: new Map([[PID, BORN + 3_600_000 + 7 * 60_000]]) }
    await demote(w)
    expect(rec(w)).toMatchObject({ state: 'stopped', cause: 'its session ended' })
  })

  it('held at demotion, then the host found gone on a later read of the demoted pane: ended on that look', async () => {
    const w = await guessedWithRecord()
    w.snap = { wall: Date.now(), rows: new Map([[PID, BORN]]) }
    await demote(w)
    expect(rec(w).state).toBe('working')
    const LOOK = Date.now() + 60_000
    vi.spyOn(Date, 'now').mockReturnValue(LOOK)
    w.snap = { wall: LOOK, rows: new Map() }
    await createReader(w.deps).refreshPane(w.pane)
    expect(rec(w)).toMatchObject({ state: 'stopped', cause: 'its session ended' })
    expect(row(w).state).toBe('left')
  })

  it('the record\'s folder cannot be listed: unknown, held, and no process sample taken for it', async () => {
    const w = await terminal(true)
    await demote(w)
    const before = w.snaps
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000)
    w.snap = { wall: Date.now(), rows: new Map() }
    await createReader(w.deps).refreshPane(w.pane)
    expect(w.snaps).toBe(before)
    expect(rec(w).state).toBe('working')
    expect(row(w).unconfirmed).toBe(true)
  })
})

describe('a reader given a files reader (a frozen view) never reads transcripts from the disk itself', () => {
  /** Records every path the reader asks for; fails the test on any direct disk read of a transcript or helper record. */
  function guarded() {
    const viaFiles = new AsyncLocalStorage<boolean>()
    const asked: string[] = []
    const files = Object.fromEntries(Object.entries(diskFiles).map(([k, f]) => [k, (...a: unknown[]) => {
      asked.push(String(a[0]))
      // The files reader's own disk reads are the dep's (here the disk itself), not the reader's.
      return viaFiles.run(true, () => (f as (...x: unknown[]) => unknown)(...a))
    }])) as unknown as typeof diskFiles
    const projects = path.join(dir, 'projects')
    const direct: string[] = []
    const watch = (p: unknown) => { if (viaFiles.getStore()) return; const s = String(p); if (s.startsWith(projects) && /\.jsonl$|\.meta\.json$/.test(s)) direct.push(s) }
    for (const name of ['existsSync', 'readFileSync', 'statSync', 'openSync'] as const) {
      const orig = (fs as never as Record<string, (...a: unknown[]) => unknown>)[name]!
      vi.spyOn(fs, name as never).mockImplementation(((...a: unknown[]) => { watch(a[0]); return orig.apply(fs, a) }) as never)
    }
    for (const name of ['open', 'readFile', 'stat'] as const) {
      const orig = (fsp as never as Record<string, (...a: unknown[]) => unknown>)[name]!
      vi.spyOn(fsp, name as never).mockImplementation(((...a: unknown[]) => { watch(a[0]); return orig.apply(fsp, a) }) as never)
    }
    return { files, asked, direct, transcript: path.join(projects, slug, `${S}.jsonl`) }
  }

  it('a proved terminal\'s watcher (newWatcher) and the remembered host\'s re-check read through it', async () => {
    const g = guarded()
    const w = await terminal(false, g.files)
    await demote(w)
    w.snap = { wall: Date.now() + 60_000, rows: new Map() }
    expect(await createReader(w.deps).refreshShells()).toBe(true)
    expect(rec(w).state).toBe('stopped')
    expect(g.asked).toContain(g.transcript)
    expect(g.direct).toEqual([])
  })

  it('the records\' re-check (its existence check too) reads through it', async () => {
    const g = guarded()
    const w = await terminal(true, g.files)
    w.deps.pidFiles = pidFiles(true)
    w.snap = { wall: Date.now(), rows: new Map([[PID, lstartToMs(START)!]]) }
    await demote(w)
    expect(rec(w).state).toBe('working')
    const before = g.asked.length
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000)
    w.snap = { wall: Date.now(), rows: new Map() }
    await createReader(w.deps).refreshPane(w.pane)
    expect(rec(w).state).toBe('stopped')
    expect(g.asked.slice(before)).toContain(g.transcript)
    expect(g.direct).toEqual([])
  })
})
