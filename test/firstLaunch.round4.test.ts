/**
 * THE FIRST LAUNCH OF THIS BUILD, interrupted.
 *
 * The real board has no quests.json, the v1 per-session files in
 * ~/.harnes/cache/mercs (read lists, and CLEARs bound to file stamps, 74 in
 * one), notice indexes in an older shape, and parent transcripts read whole
 * once. A quit, a crash or a read error anywhere in that first read must lose
 * no acknowledgement (seen, CLEAR) and no unresolved row, and the next launch
 * must carry on to the same board an uninterrupted launch reaches.
 *
 * The fixture is the real files' SHAPE, scrubbed: placeholder ids, text and
 * stamps; nothing read from the owner's home.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { PAGING, SessionWatcher } from '../src/main/watcher'
import { QuestStore, parseQuestStore } from '../src/main/quests'
import { checkpointFile } from '../src/main/checkpoint'
import { NOTICE_FACTS } from '../src/main/noticeIndex'
import { isCleared, type QuestRecord } from '../src/core/quests'
import { parseLayout } from '../src/core/layout'
import { mergeFeatureData } from '../src/core/slices'
import { restoredBinding } from '../src/core/binding'
import type { Mercenary } from '../src/shared/types'

const SESSION = '0f0f0f0f-1111-4222-8333-444444444444'
const SLUG = '-Users-owner-projects-fixture'
const K1 = 'a1111111111111111' // finished FAILED; its report was read under the old build
const K2 = 'a2222222222222222' // finished DONE; CLEARed under the old build, at its file stamp
const K3 = 'a3333333333333333' // still at work
const key = (a: string) => a.slice(1)
const T0 = Date.parse('2026-12-10T20:00:00Z')
const at = (ms: number) => new Date(T0 + ms).toISOString()

let home: string
let projects: string
let harnes: string
let parent: string
let subagents: string
const page = PAGING.parentBytes

/**
 * THE CLOCK IS PINNED: twenty minutes after K3's last line. A helper whose agent's start is not known, never
 * seen at work and quiet for more than a day, was over before that agent (main/watcher): with the real clock K3 became
 * one eleven days on. Only the date is pinned; reads and timers run as they do.
 */
const LAUNCHED = T0 + 70_000 + 20 * 60_000
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: LAUNCHED })
  home = await fsp.mkdtemp(path.join(os.tmpdir(), 'harnes-first-'))
  projects = path.join(home, '.claude', 'projects')
  harnes = path.join(home, '.harnes')
  parent = path.join(projects, SLUG, `${SESSION}.jsonl`)
  subagents = path.join(projects, SLUG, SESSION, 'subagents')
  await fsp.mkdir(subagents, { recursive: true })
  await fsp.mkdir(path.join(harnes, 'cache', 'mercs'), { recursive: true })
  await fsp.mkdir(path.join(harnes, 'cache', 'notices'), { recursive: true })
  PAGING.parentBytes = 8 * 1024
  writeBoard()
})
afterEach(async () => {
  vi.useRealTimers()
  PAGING.parentBytes = page
  await fsp.rm(home, { recursive: true, force: true })
})

const launch = (agent: string, call: string, ms: number) => JSON.stringify({
  type: 'user', timestamp: at(ms), uuid: `l-${call}`,
  message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: call, content: '[text:10]' }] },
  toolUseResult: { status: 'async_launched', agentId: agent, description: `[title ${agent.slice(1, 4)}]` },
})
const notice = (agent: string, call: string, status: string, ms: number) => JSON.stringify({
  type: 'queue-operation', operation: 'enqueue', timestamp: at(ms),
  content: `<task-notification>\n<task-id>${agent}</task-id>\n<tool-use-id>${call}</tool-use-id>\n<status>${status}</status>\n<summary>[summary]</summary>\n</task-notification>`,
})
const pad = (n: number, from: number) => Array.from({ length: n }, (_, i) => JSON.stringify({
  type: 'assistant', timestamp: at(from + i), uuid: `p${from + i}`, message: { role: 'assistant', content: [{ type: 'text', text: '[text:900]'.padEnd(900, '.') }] },
}))

function child(agent: string, lines: object[], mtime: number): void {
  fs.writeFileSync(path.join(subagents, `agent-${agent}.meta.json`), JSON.stringify({ agentType: 'general-purpose', description: `[title ${agent.slice(1, 4)}]` }))
  const file = path.join(subagents, `agent-${agent}.jsonl`)
  fs.writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
  const t = new Date(mtime)
  fs.utimesSync(file, t, t)
  fs.utimesSync(path.join(subagents, `agent-${agent}.meta.json`), t, t)
}

const stampOf = (agent: string) => {
  const s = (f: string) => { const st = fs.statSync(path.join(subagents, f)); return `${st.size}:${st.mtimeMs}` }
  return `${s(`agent-${agent}.meta.json`)}|${s(`agent-${agent}.jsonl`)}`
}

function writeBoard(): void {
  const wake = (agent: string, ms: number) => ({ type: 'user', timestamp: at(ms), uuid: `w-${agent}`, message: { role: 'user', content: '[text:20]' } })
  const answer = (agent: string, ms: number, stop: string) => ({
    type: 'assistant', timestamp: at(ms), uuid: `x-${agent}-${ms}`,
    message: { role: 'assistant', stop_reason: stop, content: stop === 'tool_use' ? [{ type: 'tool_use', id: `t-${ms}`, name: 'Bash', input: {} }] : [{ type: 'text', text: '[text:10]' }] },
  })
  child(K1, [wake(K1, 1_000), answer(K1, 5_000, 'end_turn')], T0 + 5_000)
  child(K2, [wake(K2, 2_000), answer(K2, 6_000, 'end_turn')], T0 + 6_000)
  child(K3, [wake(K3, 3_000), answer(K3, 70_000, 'tool_use')], T0 + 70_000)
  // The parent: three launches, about 70 KB between them and the notices, so the first read takes pages.
  fs.writeFileSync(parent, [
    launch(K1, 'toolu_1', 500), launch(K2, 'toolu_2', 600), launch(K3, 'toolu_3', 700),
    ...pad(70, 10_000),
    notice(K1, 'toolu_1', 'failed', 5_500), notice(K2, 'toolu_2', 'completed', 6_500),
  ].join('\n') + '\n')
  // THE OLD BUILD'S FILES, in their shapes: the v1 session file, and a notice
  // index from before checkpoints (v1: print, through, done, reports).
  fs.writeFileSync(path.join(harnes, 'cache', 'mercs', `${SESSION}.json`), JSON.stringify({ v: 1, read: [key(K1)], cleared: { [key(K2)]: stampOf(K2) } }))
  fs.writeFileSync(checkpointFile(path.join(harnes, 'cache', 'notices'), parent), JSON.stringify({ v: 1, print: '0'.repeat(40), through: 123, done: [key(K2)], reports: [] }))
}

const questsFile = () => path.join(harnes, 'quests.json')

/** One launch of harNES over the board: a store from the file, one watcher, `steps` reads (Infinity: until whole). */
async function launchApp(steps: number, end: 'quit' | 'crash', act?: (w: SessionWatcher, i: number) => void): Promise<{ rows: Mercenary[]; whole: boolean }> {
  const quests = new QuestStore({ file: questsFile() })
  const w = new SessionWatcher(SESSION, SLUG, () => {}, projects, path.join(harnes, 'cache', 'notices'), quests)
  w.setOwner({ paneId: 'p1', generation: 0, proof: 'launched', label: 'P1 FIXTURE', profile: null })
  w.setAgentRun(null)
  let rows: Mercenary[] = []
  for (let i = 0; i < steps && i < 60; i++) {
    rows = (await w.read()).mercs
    act?.(w, i)
    if (steps === Infinity && w.helperCoverage() === 'complete') break
  }
  const whole = w.helperCoverage() === 'complete'
  w.dispose()
  // A quit writes the store synchronously; a crash leaves only what had landed (nothing: saves wait 2 s).
  if (end === 'quit') quests.saveSync()
  quests.dispose()
  return { rows, whole }
}

const view = (rows: Mercenary[]) => rows.map((m) => [m.agentId, m.state, m.outcome?.state ?? null, m.read]).sort()
const recordsView = (rs: readonly QuestRecord[]) => rs.filter((r) => r.kind === 'helper')
  .map((r) => [r.nativeId, r.state, r.attemptId, r.seenAttempt, isCleared(r)]).sort()

async function uninterrupted(): Promise<{ rows: Mercenary[]; records: unknown[] }> {
  const r = await launchApp(Infinity, 'quit')
  expect(r.whole).toBe(true)
  return { rows: r.rows, records: recordsView(parseQuestStore(fs.readFileSync(questsFile(), 'utf8'))!.records) }
}

describe('the first launch, uninterrupted', () => {
  it('imports the old read and CLEAR, reads the parent in pages, and ignores the old notice index', async () => {
    const r = await uninterrupted()
    // K2 was CLEARed at its stamp: hidden. K1's report was read: dimmed. K3 at work.
    expect(view(r.rows)).toEqual([[K1, 'left', 'failed', true], [K3, 'working', null, false]].sort())
    // Each is on its first attempt, named by its launch row (round 12: the
    // helper's own record alone, never the launch call), the seen and CLEAR carried to it.
    expect(r.records).toEqual([
      [key(K1), 'failed', `uuid:w-${K1}`, `uuid:w-${K1}`, false],
      [key(K2), 'done', `uuid:w-${K2}`, null, true],
      [key(K3), 'working', `uuid:w-${K3}`, null, false],
    ].sort())
  })
})

describe('a helper with no ending, its agent\'s start not known, by its last sign of life', () => {
  const k3 = (rows: Mercenary[]) => rows.find((m) => m.agentId === K3)!
  it('twenty minutes: at work', async () => {
    expect(k3((await launchApp(Infinity, 'quit')).rows).state).toBe('working')
  })
  it('twenty-five hours: over, said to be its session\'s end and never a finish; a new line of its own takes that back', async () => {
    vi.setSystemTime(T0 + 70_000 + 25 * 3_600_000)
    const m = k3((await launchApp(Infinity, 'quit')).rows)
    expect(m).toMatchObject({ state: 'left', stopped: { by: 'session', at: T0 + 70_000 } })
    expect(m.outcome ?? null).toBeNull()
    const saved = () => parseQuestStore(fs.readFileSync(questsFile(), 'utf8'))!.records.find((r) => r.nativeId === key(K3))!
    expect(saved()).toMatchObject({ state: 'stopped', cause: 'its session ended', endedAt: null })
    // It wrote again: at work.
    const file = path.join(subagents, `agent-${K3}.jsonl`)
    const now = T0 + 70_000 + 25 * 3_600_000 + 60_000
    fs.appendFileSync(file, JSON.stringify({ type: 'assistant', timestamp: new Date(now).toISOString(), uuid: 'x-late', message: { role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't-late', name: 'Bash', input: {} }] } }) + '\n')
    fs.utimesSync(file, now / 1000, now / 1000)
    vi.setSystemTime(now + 1_000)
    expect(k3((await launchApp(Infinity, 'quit')).rows).state).toBe('working')
    expect(saved().state).toBe('working')
  })
})

describe('the first launch, interrupted after every step', () => {
  it('a quit after any read, then a second launch: the same board, and nothing acknowledged is lost', async () => {
    const goal = await uninterrupted()
    for (let k = 1; k <= 12; k++) {
      await fsp.rm(questsFile(), { force: true })
      await fsp.rm(path.join(harnes, 'cache', 'helpers'), { recursive: true, force: true })
      await fsp.rm(path.join(harnes, 'cache', 'notices'), { recursive: true, force: true })
      await fsp.mkdir(path.join(harnes, 'cache', 'notices'), { recursive: true })
      writeBoard()
      const first = await launchApp(k, 'quit')
      // While partial, nothing saved is dropped or shown as DONE that was not.
      if (!first.whole) expect(first.rows.filter((m) => m.agentId === K2)).toEqual([])
      const second = await launchApp(Infinity, 'quit')
      expect(second.whole).toBe(true)
      expect(view(second.rows)).toEqual(view(goal.rows))
      expect(recordsView(parseQuestStore(fs.readFileSync(questsFile(), 'utf8'))!.records)).toEqual(goal.records)
    }
  })

  it('a crash (no final write) after any read, then a second launch: the same board', async () => {
    const goal = await uninterrupted()
    for (let k = 1; k <= 12; k++) {
      await fsp.rm(questsFile(), { force: true })
      await fsp.rm(path.join(harnes, 'cache', 'helpers'), { recursive: true, force: true })
      writeBoard()
      await launchApp(k, 'crash')
      const second = await launchApp(Infinity, 'quit')
      expect(view(second.rows)).toEqual(view(goal.rows))
      expect(recordsView(parseQuestStore(fs.readFileSync(questsFile(), 'utf8'))!.records)).toEqual(goal.records)
    }
  })

  it('a seen marked in the first launch rewrites the old file without losing its imported read and CLEAR, even if the store never lands', async () => {
    const goal = await uninterrupted()
    await fsp.rm(questsFile(), { force: true })
    writeBoard()
    // First launch: one read, the owner opens K3's report (the v1 file is rewritten), then a crash.
    await launchApp(1, 'crash', (w, i) => { if (i === 0) w.markReportSeen(key(K3)) })
    await new Promise((r) => setTimeout(r, 50))
    const v1 = JSON.parse(fs.readFileSync(path.join(harnes, 'cache', 'mercs', `${SESSION}.json`), 'utf8')) as { read: string[]; cleared: Record<string, string> }
    expect(v1.read).toContain(key(K1))
    expect(v1.cleared[key(K2)]).toBe(stampOf(K2))
    const second = await launchApp(Infinity, 'quit')
    // K1 still read and K2 still cleared; K3's seen was in the store that never landed, or in the v1 file.
    expect(view(second.rows).filter((r) => r[0] !== K3)).toEqual(view(goal.rows).filter((r) => r[0] !== K3))
    expect(second.rows.some((m) => m.agentId === K2)).toBe(false)
  })

  it('a read error in the middle of the first read holds every saved row, and the next pass carries on', async () => {
    // A launch that reached the end saved its records; then the helper folder cannot be read for a while.
    await launchApp(Infinity, 'quit')
    const saved = recordsView(parseQuestStore(fs.readFileSync(questsFile(), 'utf8'))!.records)
    fs.chmodSync(subagents, 0o000)
    try {
      const broken = await launchApp(3, 'quit')
      expect(broken.whole).toBe(false)
      // Nothing settled while the read was not whole.
      expect(recordsView(parseQuestStore(fs.readFileSync(questsFile(), 'utf8'))!.records)).toEqual(saved)
      expect(broken.rows.some((m) => m.agentId === K2)).toBe(false)
    } finally {
      fs.chmodSync(subagents, 0o755)
    }
    const again = await launchApp(Infinity, 'quit')
    expect(again.whole).toBe(true)
    expect(recordsView(parseQuestStore(fs.readFileSync(questsFile(), 'utf8'))!.records)).toEqual(saved)
  })
})

/**
 * THE SAVED BOARD AS THE REAL ONE IS SHAPED (~/.harnes/layout.json, 2026-12-11,
 * read-only, scrubbed): version 1, panes with no binding, and the features'
 * legacy data (shells `{cleared, seen, running}` with one running shell, hired
 * `{id: size}`), no quests.json.
 */
const REAL_SHAPE_LAYOUT = {
  version: 1,
  window: { x: 0, y: 0, width: 1600, height: 1000 },
  systemId: 'dark',
  terminalFont: 'mono',
  panes: [
    { id: SESSION, cwd: '/work/fixture', account: null, slot: 1, railPinned: false, label: null, lastPromptAt: T0, lastActivityAt: T0, archetype: null, randomClass: null, firstModel: 'model-a', agentId: 'claude', model: null, effort: null, caps: { acceptInbound: true, guest: true } },
    { id: '0e0e0e0e-1111-4222-8333-555555555555', cwd: '/work/other', account: null, slot: 2, railPinned: false, label: null, lastPromptAt: T0, lastActivityAt: T0, archetype: null, randomClass: null, firstModel: 'model-a', agentId: 'claude', model: null, effort: null, caps: { acceptInbound: true, guest: true } },
  ],
  projects: { '/work/fixture': { agentId: 'claude', model: 'model-a', worktree: false } },
  shelf: { '/work/fixture': { lastUsedMs: T0, loads: 3 } },
  stage: { active: SESSION, pinned: [] },
  settings: {},
  spells: [],
  features: {
    summons: [],
    collections: { collections: [], suggestionDeclined: false, suggestionAccepted: false },
    topic: { [SESSION]: '[topic]' },
    hired: { '01a2621a-0000-7000-8000-000000000001': 718621, '01a2621a-0000-7000-8000-000000000002': -1 },
    shells: {
      cleared: ['bshell001', 'bshell002'],
      seen: ['bshell003'],
      running: { [SESSION]: { file: '/work/transcript.jsonl', shells: [{ id: 'bshell004', toolUseId: 'toolu_x', description: '[desc]', command: '[cmd]', startedAt: T0, outputFile: '/work/tasks/bshell004.output' }] } },
    },
    files: { tracked: [], kept: [] },
  },
}

describe('a cold start from the saved shapes the real board has', () => {
  it('parses the layout, brings each pane back on generation 0, and keeps every feature\'s legacy data byte for byte', () => {
    const parsed = parseLayout(JSON.stringify(REAL_SHAPE_LAYOUT))
    expect(parsed).not.toBeNull()
    expect(parsed!.panes.map((p) => p.id)).toEqual(REAL_SHAPE_LAYOUT.panes.map((p) => p.id))
    for (const p of parsed!.panes) expect(restoredBinding(p.id, p.binding ?? null)).toMatchObject({ sessionId: p.id, generation: 0 })
    // What the host keeps for features it has not heard from yet is what was saved: nothing dropped before they read it.
    const kept = mergeFeatureData(parsed!.features, {})
    expect(kept['shells']).toEqual(REAL_SHAPE_LAYOUT.features.shells)
    expect(kept['hired']).toEqual(REAL_SHAPE_LAYOUT.features.hired)
  })

  it('no quests.json and the old cache: the store starts empty and writable, and the first read imports the v1 file once', async () => {
    expect(fs.existsSync(questsFile())).toBe(false)
    const first = await launchApp(Infinity, 'quit')
    expect(first.whole).toBe(true)
    const store = parseQuestStore(fs.readFileSync(questsFile(), 'utf8'))!
    expect(store.imported).toEqual([`mercs:|${SESSION}`])
    // The old notice index was not taken for a checkpoint: it was replaced by one.
    const idx = JSON.parse(fs.readFileSync(checkpointFile(path.join(harnes, 'cache', 'notices'), parent), 'utf8')) as { v: number; kind: string }
    expect([idx.v, idx.kind]).toEqual([3, NOTICE_FACTS])
    // A second launch imports nothing again and reaches the same records.
    const before = recordsView(store.records)
    await launchApp(Infinity, 'quit')
    expect(recordsView(parseQuestStore(fs.readFileSync(questsFile(), 'utf8'))!.records)).toEqual(before)
  })
})
