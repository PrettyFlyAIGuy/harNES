/**
 * OWNERLESS WORK THROUGH A REAL GUESSED WATCHER. A real SessionWatcher on a guessed binding wrote its helpers
 * `ownerProof: null`, and the board listed ownerless records only by
 * 'ambiguous', so a guessed session's helpers vanished when its watcher went.
 * A demoted pane's retired watchers also stayed counted as readers after their
 * refresh stopped. Every helper must be in exactly one list (a pane's or OWNER
 * UNKNOWN) at every step: guess, a second guess, proof, retirement, demotion,
 * closing the pane, and a restart. Transcripts here are scrubbed placeholders.
 */
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { newRecord } from '@core/quests'
import { mercWork } from '@core/subagents'
import { createReader, ownerUnknownRows, readerSessions, type ReaderDeps } from '../src/main/reading'
import { QuestStore, parseQuestStore, sessionReadUnderGuess, setBoardQuests } from '../src/main/quests'
import { SessionWatcher } from '../src/main/watcher'
import type { Pane } from '../src/main/panes'
import { makePane } from './helpers/pane'

const SLUG = '-work-r7'
const G1 = '71717171-0000-4000-8000-000000000001'
const G2 = '71717171-0000-4000-8000-000000000002'
const CUR = '71717171-0000-4000-8000-000000000003'
const S1 = '71717171-0000-4000-8000-000000000004'
const S2 = '71717171-0000-4000-8000-000000000005'
const D = 'a7d00000000000011'
const W = 'a7e00000000000012'
const N = 'a7f00000000000013'
const A = 'a7a00000000000001'
const B = 'a7b00000000000002'
const T0 = Date.parse('2026-12-01T10:00:00Z')
const at = (ms: number) => new Date(T0 + ms).toISOString()

let root: string
beforeEach(async () => {
  root = await fsp.mkdtemp(path.join(os.tmpdir(), 'harnes-r7own-'))
  for (const s of [G1, G2, CUR, S1, S2]) await fsp.mkdir(path.join(root, SLUG, s, 'subagents'), { recursive: true })
})
afterEach(async () => {
  setBoardQuests(null)
  await fsp.rm(root, { recursive: true, force: true })
})

const parentFile = (s: string) => path.join(root, SLUG, `${s}.jsonl`)
const sub = (s: string, agent: string, ext: string) => path.join(root, SLUG, s, 'subagents', `agent-${agent}${ext}`)

/** A session that launched one helper, which is at work (mid-turn, no notice). */
function launch(session: string, agent: string) {
  const first = !fs.existsSync(parentFile(session))
  fs.appendFileSync(parentFile(session), [
    ...(first ? [JSON.stringify({ type: 'user', timestamp: at(0), uuid: `u-${session}`, message: { role: 'user', content: '[text:10]' } })] : []),
    JSON.stringify({
      type: 'user', timestamp: at(10), uuid: `l-${agent}`,
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `toolu_${agent}`, content: '[text:10]' }] },
      toolUseResult: { status: 'async_launched', agentId: agent, description: 'Placeholder helper' },
    }),
  ].join('\n') + '\n')
  fs.writeFileSync(sub(session, agent, '.meta.json'), JSON.stringify({ agentType: 'general-purpose', description: 'Placeholder helper' }))
  fs.writeFileSync(sub(session, agent, '.jsonl'), [
    JSON.stringify({ type: 'user', timestamp: at(100), uuid: 'w1', message: { role: 'user', content: '[text:20]' } }),
    JSON.stringify({ type: 'assistant', timestamp: at(200), uuid: 'x1', message: { role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: {} }] } }),
  ].join('\n') + '\n')
}

/** The helper finishes: its own record ends its turn and the parent gets the notice. */
function finish(session: string, agent: string) {
  fs.appendFileSync(sub(session, agent, '.jsonl'), [
    JSON.stringify({ type: 'user', timestamp: at(300), uuid: 'r1', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: '[text:5]' }] } }),
    JSON.stringify({ type: 'assistant', timestamp: at(400), uuid: 'x2', message: { role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: '[text:30]' }] } }),
  ].join('\n') + '\n')
  fs.appendFileSync(parentFile(session), JSON.stringify({
    type: 'queue-operation', operation: 'enqueue', timestamp: at(500),
    content: `<task-notification>\n<task-id>${agent}</task-id>\n<tool-use-id>toolu_${agent}</tool-use-id>\n<status>completed</status>\n<summary>[summary]</summary>\n</task-notification>`,
  }) + '\n')
  // A later mtime, so the watcher's stat cache sees the change.
  const later = new Date(Date.now() + 5_000)
  for (const f of [sub(session, agent, '.jsonl'), parentFile(session)]) fs.utimesSync(f, later, later)
}

function readerOf(panes: Map<string, Pane>, quests: QuestStore, foreground: string[] = []) {
  const deps: ReaderDeps = {
    panes,
    ptyPid: () => 1,
    foregroundCommands: async () => new Map([[1, foreground]]),
    shellCwds: async () => new Map(),
    readContextFile: async () => null,
    readBranch: async () => null,
    isVisible: () => false,
    changed: () => {},
    quests,
  }
  return createReader(deps)
}

const watcherOn = (session: string, quests: QuestStore) => new SessionWatcher(session, SLUG, () => {}, root, null, quests)

/** Where each helper is listed now: every one in exactly one list, never zero, never two. */
function placeOf(panes: Map<string, Pane>, quests: QuestStore, agents: string[]): Record<string, 'pane' | 'unknown'> {
  const own = [...panes.values()].flatMap((p) => (p.lastReading?.mercs ?? []).map((m) => m.agentId))
  const unknown = ownerUnknownRows(panes.values(), quests).map((m) => m.agentId)
  const out: Record<string, 'pane' | 'unknown'> = {}
  for (const a of agents) {
    const n = own.filter((x) => x === a).length + unknown.filter((x) => x === a).length
    expect(n, `${a} listed ${n} times`).toBe(1)
    out[a] = own.includes(a) ? 'pane' : 'unknown'
  }
  return out
}

/** Each helper's drawn state, wherever it is listed: what its records prove must not depend on its owner. */
function statesOf(panes: Map<string, Pane>, quests: QuestStore, agents: string[]): Record<string, string> {
  const rows = [...[...panes.values()].flatMap((p) => p.lastReading?.mercs ?? []), ...ownerUnknownRows(panes.values(), quests)]
  const out: Record<string, string> = {}
  for (const a of agents) out[a] = rows.find((m) => m.agentId === a)!.state
  return out
}

describe('a real guessed watcher, through every step', () => {
  it('writes its helpers OWNER UNKNOWN, and each is in exactly one list at every step', async () => {
    launch(G1, A)
    launch(G2, B)
    fs.writeFileSync(parentFile(CUR), JSON.stringify({ type: 'user', timestamp: at(0), uuid: 'c1', message: { role: 'user', content: '[text:10]' } }) + '\n')
    const file = path.join(root, 'quests.json')
    const quests = new QuestStore({ file })
    const panes = new Map<string, Pane>()
    const pane = makePane({ id: 'p1', kind: 'shell', running: 'claude', label: 'APP' })
    panes.set('p1', pane)
    const r = readerOf(panes, quests)

    // 1. GUESS: the newest unclaimed transcript, G1.
    pane.binding = { sessionId: G1, generation: 0, proof: 'heuristic', since: null } as never
    pane.adoptedId = G1
    pane.watcher = watcherOn(G1, quests)
    await r.refreshPane(pane)
    // The shape a real guessed watcher writes: no pane, OWNER UNKNOWN.
    const recA = quests.all().find((x) => x.kind === 'helper' && x.extra?.['agentId'] === A)!
    expect(recA).toMatchObject({ paneId: null, ownerProof: 'ambiguous', sessionId: G1 })
    expect(placeOf(panes, quests, [A])).toEqual({ [A]: 'unknown' })
    expect(statesOf(panes, quests, [A])).toEqual({ [A]: 'working' })
    expect(sessionReadUnderGuess(G1, null)).toBe(true)

    // 2. A SECOND GUESS: G2. G1's watcher is retired, still read (A at work).
    pane.retired = [pane.watcher]
    pane.binding = { sessionId: G2, generation: 1, proof: 'heuristic', since: null } as never
    pane.adoptedId = G2
    pane.watcher = watcherOn(G2, quests)
    await r.refreshPane(pane)
    expect(placeOf(panes, quests, [A, B])).toEqual({ [A]: 'unknown', [B]: 'unknown' })

    // 3. PROOF onto another session, CUR: G2 is retired too.
    pane.retired = [...pane.retired, pane.watcher]
    pane.binding = { sessionId: CUR, generation: 2, proof: 'session-record', since: 1 } as never
    pane.adoptedId = CUR
    pane.watcher = watcherOn(CUR, quests)
    await r.refreshPane(pane)
    expect(pane.retired).toHaveLength(2)
    expect(placeOf(panes, quests, [A, B])).toEqual({ [A]: 'unknown', [B]: 'unknown' })
    expect(sessionReadUnderGuess(CUR, null)).toBe(false)

    // 4. RETIREMENT: A finishes, G1's watcher is read whole with nothing at work and let go.
    finish(G1, A)
    await r.refreshPane(pane)
    expect(pane.retired!.map((w) => w.sessionId)).toEqual([G2])
    expect(placeOf(panes, quests, [A, B])).toEqual({ [A]: 'unknown', [B]: 'unknown' })
    // A's notice proves DONE: drawn DONE from the records once its watcher is let go.
    expect(statesOf(panes, quests, [A, B])).toEqual({ [A]: 'paid', [B]: 'working' })
    expect(sessionReadUnderGuess(G1, null)).toBe(true)

    // 5. DEMOTION: the agent leaves the foreground; the pane's refresh stops,
    // its watchers read one last time. LEAVING THE FOREGROUND IS NOT AN EXIT:
    // B's session was only guessed, so nothing
    // proves its host is gone. B keeps what its records prove (at work) and
    // is held: not confirmed, never STOPPED. A stays DONE.
    expect(await readerOf(panes, quests, ['-zsh']).refreshShells()).toBe(true)
    expect(pane.watcher).toBeNull()
    expect(readerSessions(panes.values()).size).toBe(0)
    expect(placeOf(panes, quests, [A, B])).toEqual({ [A]: 'unknown', [B]: 'unknown' })
    expect(statesOf(panes, quests, [A, B])).toEqual({ [A]: 'paid', [B]: 'working' })
    expect(quests.all().find((x) => x.extra?.['agentId'] === B)).toMatchObject({ state: 'working' })
    expect(ownerUnknownRows(panes.values(), quests).find((m) => m.agentId === B)).toMatchObject({ unconfirmed: true })

    // 6. THE PANE IS CLOSED: its own records detach; ownerless ones stay ownerless.
    quests.detachPane('p1', 'P1 APP')
    panes.delete('p1')
    expect(placeOf(panes, quests, [A, B])).toEqual({ [A]: 'unknown', [B]: 'unknown' })
    expect(statesOf(panes, quests, [A, B])).toEqual({ [A]: 'paid', [B]: 'working' })
    expect(quests.detachedRows()).toEqual([])

    // 7. A RESTART: the saved file, read back.
    quests.saveSync()
    quests.close()
    const again = new QuestStore({ file })
    expect(placeOf(new Map(), again, [A, B])).toEqual({ [A]: 'unknown', [B]: 'unknown' })
    expect(statesOf(new Map(), again, [A, B])).toEqual({ [A]: 'paid', [B]: 'working' })
    expect(ownerUnknownRows([], again).find((m) => m.agentId === B)).toMatchObject({ unconfirmed: true })
    expect(again.sessionGuessed(G1, null)).toBe(true)
    expect(again.sessionGuessed(G2, null)).toBe(true)
    expect(again.sessionGuessed(CUR, null)).toBe(false)
    again.close()
  })

  it('a guess proved for the same session: the helper moves from OWNER UNKNOWN to the pane, never in both', async () => {
    launch(G1, A)
    const quests = new QuestStore()
    const panes = new Map<string, Pane>()
    const pane = makePane({ id: 'p2', kind: 'shell', running: 'claude' })
    panes.set('p2', pane)
    const r = readerOf(panes, quests)
    pane.binding = { sessionId: G1, generation: 0, proof: 'heuristic', since: null } as never
    pane.adoptedId = G1
    pane.watcher = watcherOn(G1, quests)
    await r.refreshPane(pane)
    expect(placeOf(panes, quests, [A])).toEqual({ [A]: 'unknown' })
    pane.binding = { sessionId: G1, generation: 0, proof: 'session-record', since: 1 } as never
    await r.refreshPane(pane)
    expect(placeOf(panes, quests, [A])).toEqual({ [A]: 'pane' })
    expect(quests.all().find((x) => x.extra?.['agentId'] === A)).toMatchObject({ paneId: 'p2', ownerProof: 'session-record' })
    expect(sessionReadUnderGuess(G1, null)).toBe(false)
    pane.watcher.dispose()
  })
})

describe('a proved terminal session whose agent exits (round 7)', () => {
  /** A terminal running Claude on a proved session S1: D finished, W at work. */
  async function provedTerminal(file: string | null = null) {
    launch(S1, D)
    finish(S1, D)
    launch(S1, W)
    const quests = new QuestStore({ file })
    const panes = new Map<string, Pane>()
    const pane = makePane({ id: 'p3', kind: 'shell', running: 'claude', label: 'SITE' })
    panes.set('p3', pane)
    pane.binding = { sessionId: S1, generation: 0, proof: 'session-record', since: 1 } as never
    pane.adoptedId = S1
    pane.watcher = watcherOn(S1, quests)
    return { quests, panes, pane }
  }

  it('keeps its helpers under the pane through demotion, promotion onto a new session and close', async () => {
    const file = path.join(root, 'quests-term.json')
    const { quests, panes, pane } = await provedTerminal(file)
    // 1. PROVED: both under the pane.
    await readerOf(panes, quests).refreshPane(pane)
    expect(placeOf(panes, quests, [D, W])).toEqual({ [D]: 'pane', [W]: 'pane' })
    expect(statesOf(panes, quests, [D, W])).toEqual({ [D]: 'paid', [W]: 'working' })

    // 2. DEMOTION (the agent left the foreground): still under the pane, D DONE.
    // The binding here was set by hand, with no verified session record, so
    // nothing proves its process exited (round 8; the proved-gone path is
    // reading.demotion.round8): W keeps its record's word, held, not
    // confirmed, and not busy. The pane is no longer at work.
    expect(await readerOf(panes, quests, ['-zsh']).refreshShells()).toBe(true)
    expect(pane.running).toBeNull()
    expect(pane.watcher).toBeNull()
    expect(placeOf(panes, quests, [D, W])).toEqual({ [D]: 'pane', [W]: 'pane' })
    const byId = (a: string) => pane.lastReading!.mercs.find((m) => m.agentId === a)!
    expect(byId(D).state).toBe('paid')
    expect(byId(W)).toMatchObject({ state: 'working', unconfirmed: true })
    expect(mercWork([{ kind: 'own', mercs: pane.lastReading!.mercs }]).busy).toBe(0)
    const rec = (a: string) => quests.all().find((x) => x.extra?.['agentId'] === a)!
    expect(rec(D)).toMatchObject({ state: 'done', paneId: 'p3' })
    expect(rec(W)).toMatchObject({ state: 'working', paneId: 'p3' })
    // Read again each tick as a terminal: unchanged.
    expect(await readerOf(panes, quests).refreshPane(pane)).toBe(false)
    expect(placeOf(panes, quests, [D, W])).toEqual({ [D]: 'pane', [W]: 'pane' })

    // 3. PROMOTED AGAIN onto a new session S2, with N at work: S1's rows stay the pane's history.
    launch(S2, N)
    pane.running = 'claude'
    pane.binding = { sessionId: S2, generation: 1, proof: 'session-record', since: 2 } as never
    pane.adoptedId = S2
    pane.watcher = watcherOn(S2, quests)
    await readerOf(panes, quests).refreshPane(pane)
    expect(placeOf(panes, quests, [D, W, N])).toEqual({ [D]: 'pane', [W]: 'pane', [N]: 'pane' })
    expect(statesOf(panes, quests, [D, W, N])).toEqual({ [D]: 'paid', [W]: 'working', [N]: 'working' })
    expect(pane.lastReading!.mercs.find((m) => m.agentId === W)).toMatchObject({ unconfirmed: true })
    expect(pane.lastReading!.mercs.find((m) => m.agentId === N)!.unconfirmed).toBeUndefined()

    // 4. CLOSED: the closed-pane rule. N, at work, and W, never proved ended, are DETACHED; finished work goes with the pane.
    pane.watcher.dispose()
    quests.detachPane('p3', 'P3 SITE')
    panes.delete('p3')
    expect(quests.detachedRows().map((m) => m.agentId).sort()).toEqual([N, W].sort())
    expect(quests.all().filter((x) => x.extra?.['agentId'] === D)).toEqual([])
    expect(ownerUnknownRows(panes.values(), quests)).toEqual([])
    quests.close()
  })

  it('a demoted terminal\'s rows can still be cleared, each on its attempt', async () => {
    const { quests, panes, pane } = await provedTerminal()
    await readerOf(panes, quests).refreshPane(pane)
    await readerOf(panes, quests, []).refreshShells()
    const d = pane.lastReading!.mercs.find((m) => m.agentId === D)!
    expect(quests.clearPicked('p3', new Set(), [{ id: D.slice(1), attempt: d.attempt ?? null, session: S1, profile: null }])).toBe(1)
    expect(await readerOf(panes, quests).refreshPane(pane)).toBe(true)
    expect(pane.lastReading!.mercs.map((m) => m.agentId)).toEqual([W])
  })
})

describe('ownerless helpers saved in the older shape', () => {
  it('a helper saved with no pane and no proof is listed in OWNER UNKNOWN after a restart', () => {
    const old = newRecord('helper', '7c00000000000003', {
      sessionId: G1, paneId: null, ownerProof: null, ownerLabel: 'P1 APP', state: 'done', attemptId: 'tool:x', endedAt: T0, extra: { agentId: 'a7c00000000000003' },
    })
    const detached = newRecord('helper', '7d00000000000004', {
      sessionId: G1, paneId: null, ownerProof: null, state: 'working', attemptId: 'tool:y', detachedAt: T0, extra: { agentId: 'a7d00000000000004' },
    })
    const data = parseQuestStore(JSON.stringify({ v: 2, records: [old, detached], imported: [], teardowns: [] }))!
    expect(data.records.map((r) => r.ownerProof)).toEqual(['ambiguous', null])
    const file = path.join(root, 'old.json')
    fs.writeFileSync(file, JSON.stringify({ v: 2, records: [old], imported: [], teardowns: [] }))
    const store = new QuestStore({ file })
    expect(ownerUnknownRows([], store).map((m) => m.agentId)).toEqual(['a7c00000000000003'])
    store.close()
  })
})
