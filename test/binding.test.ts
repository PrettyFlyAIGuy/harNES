/**
 * Which session a pane is. A pane is bound
 * only to a session record whose process is provably its own; /clear rotates
 * the binding and keeps the old rows with their owner; eject detaches.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { launchedBinding, restoredBinding, rotateBinding, sameStart, verifySessionRecord, type SessionRecordSample } from '@core/binding'
import { newRecord, questKey, recordMerc } from '@core/quests'
import { mercWord } from '@core/subagents'
import { projectSlug } from '@core/transcript'
import { createReader, discoverTranscript, type ReaderDeps } from '../src/main/reading'
import { QuestStore } from '../src/main/quests'
import { SessionWatcher } from '../src/main/watcher'
import { log } from '../src/main/log'
import type { Pane } from '../src/main/panes'
import { makePane } from './helpers/pane'

const START = 'Fri Dec 11 08:00:00 2026'
const sample = (over: Partial<SessionRecordSample> = {}): SessionRecordSample => ({ pid: 200, sessionId: 'S2', kind: 'interactive', cwd: '/w/app', procStart: START, ...over })
const check = { inPane: true as boolean | null, liveStart: START as string | null, paneCwd: '/w/app', claimed: new Set<string>() }

describe('is this session record the pane\'s own process', () => {
  it('yes, when every condition holds', () => {
    expect(verifySessionRecord(sample(), check)).toEqual({ ok: true })
  })
  it.each([
    ['a background job', sample({ kind: 'bg' }), check, 'kind bg'],
    ['a process outside the pane', sample(), { ...check, inPane: false }, 'process outside the pane'],
    ['a tree that could not be read', sample(), { ...check, inPane: null }, 'process tree unknown'],
    ['PID REUSE: the pid now belongs to a process started later', sample(), { ...check, liveStart: 'Fri Dec 11 09:30:00 2026' }, 'pid reused'],
    ['a record that states no start', sample({ procStart: null }), check, 'record states no start'],
    ['another folder', sample({ cwd: '/w/other' }), check, 'another folder'],
    ['a session another pane holds', sample(), { ...check, claimed: new Set(['S2']) }, 'another pane holds it'],
  ])('no: %s', (_name, s, c, why) => {
    expect(verifySessionRecord(s, c)).toEqual({ ok: false, why })
  })
  it('compares starts whatever the spacing', () => {
    expect(sameStart('Fri Dec  1 08:00:00 2026', 'Fri Dec 1 08:00:00 2026')).toBe(true)
    expect(sameStart(null, START)).toBe(false)
  })
})

describe('the generation', () => {
  it('goes up on each move, and not on a non-move', () => {
    const b = rotateBinding(launchedBinding('S1'), 'S2', 'session-record', 5)
    expect(b).toEqual({ sessionId: 'S2', generation: 1, proof: 'session-record', since: 5 })
    expect(rotateBinding(b, 'S2', 'session-record', 9)).toBe(b)
  })
  it('a restored pane carries its saved generation, one more if it had moved off this id', () => {
    expect(restoredBinding('S1', undefined).generation).toBe(0)
    expect(restoredBinding('S1', { sessionId: 'S1', generation: 3 }).generation).toBe(3)
    expect(restoredBinding('S1', { sessionId: 'S2', generation: 3 }).generation).toBe(4)
  })
})

// --- through the reader, on real files -------------------------------------------

let dir: string
const CWD = '/w/app'
const slug = projectSlug(CWD)
const line = (o: unknown) => JSON.stringify(o) + '\n'
const turn = (stop: string, at = Date.now() - 60_000) =>
  line({ type: 'assistant', timestamp: new Date(at).toISOString(), message: { model: 'claude-opus-5', stop_reason: stop, content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 1, output_tokens: 1 } } })

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'binding-'))
  fs.mkdirSync(path.join(dir, 'sessions'), { recursive: true })
  vi.spyOn(log, 'info').mockImplementation(() => {})
})
afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(dir, { recursive: true, force: true })
})

/** A session on disk with one finished helper. */
function session(id: string, helper: string | null, mtimeAgoMs = 0): void {
  const proj = path.join(dir, 'projects', slug)
  fs.mkdirSync(proj, { recursive: true })
  const file = path.join(proj, `${id}.jsonl`)
  fs.writeFileSync(file, turn('end_turn'))
  if (helper) {
    const sub = path.join(proj, id, 'subagents')
    fs.mkdirSync(sub, { recursive: true })
    fs.writeFileSync(path.join(sub, `agent-${helper}.meta.json`), JSON.stringify({ agentType: 'g', description: `helper of ${id}`, finished: true }))
    fs.writeFileSync(path.join(sub, `agent-${helper}.jsonl`), turn('end_turn'))
  }
  if (mtimeAgoMs) {
    const t = new Date(Date.now() - mtimeAgoMs)
    fs.utimesSync(file, t, t)
  }
}

/** Live session records, by pid. */
function records(files: Record<number, Record<string, unknown>>): ReaderDeps['pidFiles'] {
  const byName = Object.fromEntries(Object.entries(files).map(([pid, o]) => [`${pid}.json`, JSON.stringify({ pid: Number(pid), status: 'idle', kind: 'interactive', cwd: CWD, procStart: START, ...o })]))
  return {
    home: () => dir,
    listDir: async (d) => (d === path.join(dir, 'sessions') ? Object.keys(byName) : Promise.reject(new Error('ENOENT'))),
    readFile: async (f) => byName[path.basename(f)] ?? Promise.reject(new Error('ENOENT')),
    alive: () => true,
  }
}

function reader(list: Pane[], over: Partial<ReaderDeps>) {
  const panes = new Map(list.map((p) => [p.id, p]))
  const deps: ReaderDeps = {
    panes,
    ptyPid: () => null,
    foregroundCommands: async () => new Map(),
    shellCwds: async () => new Map(),
    readContextFile: async () => null,
    readBranch: async () => null,
    isVisible: () => false,
    changed: () => {},
    noticeDir: null,
    ...over,
  }
  return createReader(deps)
}

function agentPane(id: string, quests: QuestStore, slot = 1): Pane {
  const p = makePane({ id, cwd: CWD, configDir: dir, slot, binding: launchedBinding(id) })
  p.watcher = new SessionWatcher(id, slug, () => {}, path.join(dir, 'projects'), null, quests)
  return p
}

describe('ROTATION ON /CLEAR', () => {
  it('a verified record naming a new session rebinds the pane: new watcher, generation up, old rows kept with their owner', async () => {
    const quests = new QuestStore()
    session('S1', 'a1111111111111111')
    session('S2', 'a2222222222222222')
    const pane = agentPane('S1', quests)
    const r = reader([pane], {
      ptyPid: () => 100,
      processParents: async () => new Map([[200, 100]]),
      processStarts: async () => new Map([[200, START]]),
      pidFiles: records({ 200: { sessionId: 'S2' } }),
      quests,
    })
    await r.refreshPane(pane)
    expect(pane.lastReading!.mercs.map((m) => m.label)).toEqual(['helper of S1'])

    expect(await r.refreshClaudePids()).toBe(true)
    expect(pane.watcher!.sessionId).toBe('S2')
    expect(pane.binding).toMatchObject({ sessionId: 'S2', generation: 1, proof: 'session-record' })

    await r.refreshPane(pane)
    expect(pane.lastReading!.mercs.map((m) => m.label).sort()).toEqual(['helper of S1', 'helper of S2'])
    const old = quests.get(questKey({ kind: 'helper', profile: dir, sessionId: 'S1', nativeId: '1111111111111111' }))!
    const now = quests.get(questKey({ kind: 'helper', profile: dir, sessionId: 'S2', nativeId: '2222222222222222' }))!
    expect([old.paneId, old.sessionId, old.generation]).toEqual(['S1', 'S1', 0])
    expect([now.paneId, now.sessionId, now.generation]).toEqual(['S1', 'S2', 1])
    // The retired watcher had nothing at work: let go, its row now from the record.
    expect(pane.retired ?? []).toEqual([])
  })

  it('PID REUSE: the record\'s pid now runs a later process: no rebinding', async () => {
    const quests = new QuestStore()
    session('S1', null)
    const pane = agentPane('S1', quests)
    const r = reader([pane], {
      ptyPid: () => 100,
      processParents: async () => new Map([[200, 100]]),
      processStarts: async () => new Map([[200, 'Fri Dec 11 09:30:00 2026']]),
      pidFiles: records({ 200: { sessionId: 'S2' } }),
      quests,
    })
    await r.refreshClaudePids()
    expect(pane.watcher!.sessionId).toBe('S1')
    expect(pane.binding!.generation).toBe(0)
  })

  it('no way to tell when a process started: no rebinding', async () => {
    const quests = new QuestStore()
    session('S1', null)
    const pane = agentPane('S1', quests)
    const r = reader([pane], {
      ptyPid: () => 100,
      processParents: async () => new Map([[200, 100]]),
      pidFiles: records({ 200: { sessionId: 'S2' } }),
      quests,
    })
    await r.refreshClaudePids()
    expect(pane.watcher!.sessionId).toBe('S1')
  })

  it('SHARED CWD: two panes in one folder each keep to their own process', async () => {
    const quests = new QuestStore()
    session('SA', null)
    session('SB', null)
    const a = agentPane('SA', quests, 1)
    const b = agentPane('SB', quests, 2)
    const r = reader([a, b], {
      ptyPid: (id) => (id === 'SA' ? 100 : 300),
      // A cleared into SA2; B still on SB; a stranger's session in the same folder, in neither tree.
      processParents: async () => new Map([[200, 100], [400, 300], [500, 1]]),
      processStarts: async () => new Map([[200, START], [400, START], [500, START]]),
      pidFiles: records({ 200: { sessionId: 'SA2' }, 400: { sessionId: 'SB' }, 500: { sessionId: 'SX' } }),
      quests,
    })
    await r.refreshClaudePids()
    expect([a.watcher!.sessionId, a.binding!.generation]).toEqual(['SA2', 1])
    expect([b.watcher!.sessionId, b.binding!.generation]).toEqual(['SB', 0])
  })
})

describe('A BACKGROUND JOB RUNNING UNDER THE PANE\'S AGENT (2026-12-22)', () => {
  // As on a real Mac: the job's process is a descendant of the agent's, and each keeps a record of its own.
  const tree = async () => new Map([[200, 100], [300, 200], [301, 300]])
  const starts = async () => new Map([[200, START], [301, START]])

  it('/CLEAR with a job running: the pane moves to the new conversation, and its helpers are read', async () => {
    const quests = new QuestStore()
    session('S1', null)
    session('S2', 'a2222222222222222')
    const pane = agentPane('S1', quests)
    const r = reader([pane], { ptyPid: () => 100, processParents: tree, processStarts: starts, pidFiles: records({ 200: { sessionId: 'S2' }, 301: { sessionId: 'JOB', kind: 'bg' } }), quests })
    await r.refreshClaudePids()
    expect(pane.watcher!.sessionId).toBe('S2')
    await r.refreshPane(pane)
    expect(pane.lastReading!.mercs.map((m) => m.label)).toEqual(['helper of S2'])
  })

  it('a terminal whose agent has a job running adopts the agent\'s conversation, never the job\'s', async () => {
    session('X1', null)
    const one = makePane({ id: 'sh1', kind: 'shell', slot: 1, cwd: CWD, configDir: dir, startedAt: Date.now() - 120_000 })
    const over = { ptyPid: () => 100, foregroundCommands: async () => new Map([[100, ['claude']]]), processParents: tree, processStarts: starts }
    await reader([one], { ...over, pidFiles: records({ 301: { sessionId: 'JOB', kind: 'bg' } }) }).refreshShells()
    expect(one.adoptedId).toBeNull()
    await reader([one], { ...over, pidFiles: records({ 200: { sessionId: 'X1' }, 301: { sessionId: 'JOB', kind: 'bg' } }) }).refreshShells()
    expect(one.adoptedId).toBe('X1')
  })

  const claudeP = { sessionId: 'PRINT', entrypoint: 'sdk-cli' }
  const moved = async (files: Record<number, Record<string, unknown>>, over: Partial<ReaderDeps> = {}, half: string[] = []) => {
    const quests = new QuestStore()
    session('S1', null)
    const pane = agentPane('S1', quests)
    const pidFiles = records(files)!
    const read = pidFiles.readFile!
    const r = reader([pane], { ptyPid: () => 100, processParents: tree, processStarts: starts, quests, pidFiles: { ...pidFiles, readFile: async (f) => { const t = await read(f); return half.includes(path.basename(f)) ? t.slice(0, 20) : t } }, ...over })
    await r.refreshClaudePids()
    return pane.watcher!.sessionId
  }

  it('/CLEAR while a `claude -p` the agent started runs (its record says interactive too): the pane follows the agent', async () => {
    expect(await moved({ 200: { sessionId: 'S2' }, 301: claudeP })).toBe('S2')
    // With a job beside it as well.
    expect(await moved({ 200: { sessionId: 'S2' }, 300: { sessionId: 'JOB', kind: 'bg' }, 301: claudeP })).toBe('S2')
  })

  it('the agent\'s record half written at that look: the pane never goes to the `claude -p`, a job or not beside it', async () => {
    expect(await moved({ 200: { sessionId: 'S2' }, 301: claudeP }, {}, ['200.json'])).toBe('S1')
    expect(await moved({ 200: { sessionId: 'S2' }, 300: { sessionId: 'JOB', kind: 'bg' }, 301: claudeP }, {}, ['200.json'])).toBe('S1')
    // Another process's half-written record is in nobody's way.
    expect(await moved({ 200: { sessionId: 'S2' }, 301: claudeP }, {}, ['301.json'])).toBe('S2')
  })

  it('/CLEAR while a job holds the pane\'s old conversation: the pane follows the agent', async () => {
    expect(await moved({ 200: { sessionId: 'S2' }, 301: { sessionId: 'S1', kind: 'bg' } })).toBe('S2')
  })

  it('no process list: nothing moves', async () => {
    expect(await moved({ 200: { sessionId: 'S2' }, 301: claudeP }, { processParents: async () => null })).toBe('S1')
  })

  it('two agents side by side in one terminal are still not knowable: nothing is adopted', async () => {
    const one = makePane({ id: 'sh1', kind: 'shell', slot: 1, cwd: CWD, configDir: dir, startedAt: Date.now() - 120_000 })
    await reader([one], { ptyPid: () => 100, foregroundCommands: async () => new Map([[100, ['claude']]]), processParents: async () => new Map([[200, 100], [301, 100]]), processStarts: starts, pidFiles: records({ 200: { sessionId: 'X1' }, 301: { sessionId: 'X2' } }) }).refreshShells()
    expect(one.adoptedId).toBeNull()
  })
})

describe('A HAND-STARTED CLAUDE IN A TERMINAL', () => {
  const shell = (id: string, slot: number) => makePane({ id, kind: 'shell', slot, cwd: CWD, configDir: dir, startedAt: Date.now() - 120_000 })

  it('REVERSED PROMPT TIMES: each terminal adopts its own session, whichever transcript is newer', async () => {
    // Terminal 1's session was written to longest ago; the newest transcript is terminal 2's.
    session('X1', null, 30_000)
    session('X2', null, 0)
    const one = shell('sh1', 1)
    const two = shell('sh2', 2)
    // Without records, the old search would hand both the newest one in turn.
    expect(await discoverTranscript(one, [])).toBe('X2')
    const r = reader([one, two], {
      ptyPid: (id) => (id === 'sh1' ? 1 : 2),
      foregroundCommands: async () => new Map([[1, ['claude']], [2, ['claude']]]),
      processParents: async () => new Map([[11, 1], [22, 2]]),
      processStarts: async () => new Map([[11, START], [22, START]]),
      pidFiles: records({ 11: { sessionId: 'X1' }, 22: { sessionId: 'X2' } }),
    })
    await r.refreshShells()
    expect([one.adoptedId, two.adoptedId]).toEqual(['X1', 'X2'])
    expect(one.binding).toMatchObject({ sessionId: 'X1', proof: 'session-record', generation: 1 })
  })

  it('a record that cannot be verified is not adopted, and nothing is guessed', async () => {
    session('X1', null)
    const one = shell('sh1', 1)
    const r = reader([one], {
      ptyPid: () => 1,
      foregroundCommands: async () => new Map([[1, ['claude']]]),
      processParents: async () => new Map([[11, 1]]),
      processStarts: async () => new Map([[11, 'Sat Dec 12 01:00:00 2026']]),
      pidFiles: records({ 11: { sessionId: 'X1' } }),
    })
    await r.refreshShells()
    expect(one.running).toBe('claude')
    expect(one.adoptedId).toBeNull()
    expect(one.watcher).toBeNull()
  })

  it('a Claude Code that keeps no session records falls back to the old search, marked a guess', async () => {
    fs.rmSync(path.join(dir, 'sessions'), { recursive: true })
    session('X1', null)
    const one = shell('sh1', 1)
    const r = reader([one], {
      ptyPid: () => 1,
      foregroundCommands: async () => new Map([[1, ['claude']]]),
      pidFiles: { home: () => dir, alive: () => true },
    })
    await r.refreshShells()
    // A Claude Code that keeps records writes its folder as it starts: nothing is guessed in that first minute.
    expect(one.adoptedId).toBeNull()
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 61_000)
    await r.refreshShells()
    expect(one.adoptedId).toBe('X1')
    expect(one.binding!.proof).toBe('heuristic')
    vi.restoreAllMocks()
  })

  it('without records, two new unclaimed transcripts is not knowable: nothing is guessed', async () => {
    fs.rmSync(path.join(dir, 'sessions'), { recursive: true })
    session('X1', null)
    session('X2', null)
    const one = shell('sh1', 1)
    const r = reader([one], {
      ptyPid: () => 1,
      foregroundCommands: async () => new Map([[1, ['claude']]]),
      pidFiles: { home: () => dir, alive: () => true },
    })
    await r.refreshShells()
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 61_000)
    await r.refreshShells()
    expect(one.running).toBe('claude')
    expect(one.adoptedId).toBeNull()
    vi.restoreAllMocks()
  })

  it('a session-record folder that cannot be listed (not missing) says nothing: no guess', async () => {
    session('X1', null)
    const one = shell('sh1', 1)
    const denied = Object.assign(new Error('denied'), { code: 'EACCES' })
    const r = reader([one], {
      ptyPid: () => 1,
      foregroundCommands: async () => new Map([[1, ['claude']]]),
      pidFiles: { home: () => dir, alive: () => true, listDir: async () => { throw denied } },
    })
    await r.refreshShells()
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 61_000)
    await r.refreshShells()
    expect(one.adoptedId).toBeNull()
    expect(one.watcher).toBeNull()
    vi.restoreAllMocks()
  })
})

describe('EJECT', () => {
  // 2026-12-21 (always-active quest log): finished work whose outcome reached its
  // launcher goes; an ending nobody collected (unconfirmed, a day fresh) is
  // DETACHED too, so a closed pane cannot drop what still needs the owner.
  it('outstanding work and uncollected endings are DETACHED with their former pane label; delivered work goes; CLEAR lets it go', () => {
    const quests = new QuestStore()
    quests.settle('S1', [
      newRecord('helper', 'k1', { sessionId: 'S1', paneId: 'p1', state: 'working', title: 'Build' }),
      newRecord('helper', 'k2', { sessionId: 'S1', paneId: 'p1', state: 'done', title: 'Old', endedAt: Date.now() - 60_000, extra: { receipt: 'delivered', receiptAt: Date.now() - 50_000 } }),
      newRecord('helper', 'k4', { sessionId: 'S1', paneId: 'p1', state: 'done', title: 'Uncollected', endedAt: Date.now() - 60_000 }),
      newRecord('helper', 'k5', { sessionId: 'S1', paneId: 'p1', state: 'done', title: 'A day old', endedAt: Date.now() - 25 * 3600_000 }),
      newRecord('helper', 'k3', { sessionId: 'S9', paneId: 'p2', state: 'working', title: 'Other pane' }),
    ], true)
    expect(quests.detachPane('p1', 'P1 APP')).toBe(2)
    const rows = quests.detachedRows()
    expect(rows.map((m) => [m.label, mercWord(m), m.owner?.label]).sort()).toEqual([['Build', 'DETACHED', 'P1 APP'], ['Uncollected', 'DETACHED', 'P1 APP']])
    expect(quests.get(questKey({ kind: 'helper', profile: null, sessionId: 'S1', nativeId: 'k2' }))).toBeUndefined()
    expect(quests.get(questKey({ kind: 'helper', profile: null, sessionId: 'S1', nativeId: 'k5' }))).toBeUndefined()
    expect(quests.get(questKey({ kind: 'helper', profile: null, sessionId: 'S9', nativeId: 'k3' }))!.detachedAt).toBeNull()
    expect(quests.clearDetached()).toBe(2)
    expect(quests.detachedRows()).toEqual([])
  })

  it('a pane that did not come back on restore is detached the same way', () => {
    const quests = new QuestStore()
    quests.settle('S1', [newRecord('helper', 'k1', { sessionId: 'S1', paneId: 'gone', state: 'lost-contact', ownerLabel: 'P4 SITE' })], true)
    expect(quests.detachMissing(new Set(['here']))).toBe(1)
    expect(recordMerc(quests.all()[0]!).owner).toMatchObject({ state: 'detached', label: 'P4 SITE', at: expect.any(Number) })
  })
})

describe('A GUESS PROVED LATER (round 5)', () => {
  it('a pane guessed onto a session is upgraded when a verified record names that same session', async () => {
    const quests = new QuestStore()
    session('S1', 'a1111111111111111')
    const pane = agentPane('S1', quests)
    pane.binding = { sessionId: 'S1', generation: 0, proof: 'heuristic', since: null }
    const r = reader([pane], {
      ptyPid: () => 100,
      processParents: async () => new Map([[200, 100]]),
      processStarts: async () => new Map([[200, START]]),
      pidFiles: records({ 200: { sessionId: 'S1' } }),
      quests,
    })
    await r.refreshPane(pane)
    // On the guess: the helper is not the pane's.
    expect(pane.lastReading!.mercs).toEqual([])
    expect(await r.refreshClaudePids()).toBe(true)
    expect(pane.binding).toMatchObject({ sessionId: 'S1', generation: 0, proof: 'session-record' })
    expect(pane.watcher!.sessionId).toBe('S1')
    await r.refreshPane(pane)
    expect(pane.lastReading!.mercs.map((m) => m.label)).toEqual(['helper of S1'])
    const rec = quests.get(questKey({ kind: 'helper', profile: dir, sessionId: 'S1', nativeId: '1111111111111111' }))!
    expect(rec.paneId).toBe('S1')
  })

  it('a record that does not verify leaves the guess a guess', async () => {
    const quests = new QuestStore()
    session('S1', null)
    const pane = agentPane('S1', quests)
    pane.binding = { sessionId: 'S1', generation: 0, proof: 'heuristic', since: null }
    const r = reader([pane], {
      ptyPid: () => 100,
      processParents: async () => new Map([[200, 100]]),
      processStarts: async () => new Map([[200, 'Fri Dec 11 09:30:00 2026']]),
      pidFiles: records({ 200: { sessionId: 'S1' } }),
      quests,
    })
    await r.refreshClaudePids()
    expect(pane.binding!.proof).toBe('heuristic')
  })
})
