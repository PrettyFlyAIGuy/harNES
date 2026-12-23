/** An agent that died while its pane stays on the board: the helpers that ran in it are over, and ask; what it takes up again is at work again. */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MercList } from '@core/subagents'
import { askKey, questStanding } from '@core/questView'
import type { Mercenary } from '@shared/types'
import { agentSince } from '../src/main/reading'
import { paneRemoved } from '../src/main/paneRemoval'
import { QuestStore } from '../src/main/quests'
import { SessionWatcher } from '../src/main/watcher'

const SESSION = '11111111-2222-4333-8444-555555555555', SLUG = '-Users-owner-demo'
const T = Date.parse('2026-12-21T20:00:00Z')
const iso = (t: number) => new Date(t).toISOString()
let root: string
let w: SessionWatcher | null = null
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(T); root = fs.mkdtempSync(path.join(os.tmpdir(), 'dead-agent-')) })
afterEach(() => { w?.dispose(); w = null; vi.useRealTimers(); fs.rmSync(root, { recursive: true, force: true }) })

const dir = () => path.join(root, SLUG, SESSION, 'subagents')
const parent = () => path.join(root, SLUG, `${SESSION}.jsonl`)
const file = (id: string) => path.join(dir(), `agent-a${id}.jsonl`)
const row = (at: number, o: object) => `${JSON.stringify({ sessionId: SESSION, timestamp: iso(at), ...o })}\n`
const add = (f: string, at: number, ...rows: string[]) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.appendFileSync(f, rows.join('')); fs.utimesSync(f, at / 1000, at / 1000) }
const BUSY = '0123456789abcdef', DONE = 'fedcba9876543210'
const launch = (id: string, at: number) => {
  add(parent(), at,
    row(at, { type: 'assistant', uuid: `p${id}`, message: { role: 'assistant', content: [{ type: 'tool_use', id: `toolu_${id}`, name: 'Agent', input: { description: `Count ${id}`, prompt: 'Count', run_in_background: true } }] } }),
    row(at + 100, { type: 'user', uuid: `q${id}`, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `toolu_${id}`, content: 'Async agent launched successfully.' }] }, toolUseResult: { status: 'async_launched', isAsync: true, agentId: `a${id}` } }))
  fs.mkdirSync(dir(), { recursive: true })
  fs.writeFileSync(path.join(dir(), `agent-a${id}.meta.json`), JSON.stringify({ agentType: 'general-purpose', description: `Count ${id}`, toolUseId: `toolu_${id}` }))
}
const asked = (id: string, n: number, at: number) => add(file(id), at, row(at, { type: 'user', isSidechain: true, agentId: `a${id}`, uuid: `${id}-u${n}`, parentUuid: null, message: { role: 'user', content: 'Count' } }))
const works = (id: string, n: number, at: number) => add(file(id), at, row(at, { type: 'assistant', isSidechain: true, agentId: `a${id}`, uuid: `${id}-w${n}`, message: { id: `m${n}`, role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: `t${n}`, name: 'Bash', input: {} }] } }))
const hands = (id: string, at: number) => add(file(id), at, row(at, { type: 'assistant', isSidechain: true, agentId: `a${id}`, uuid: `${id}-h`, message: { id: 'mh', role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'th', name: 'SubagentHandback', input: { message: 'Nine.' } }] } }),
  row(at + 50, { type: 'user', isSidechain: true, agentId: `a${id}`, uuid: `${id}-r`, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'th', content: 'Message delivered.' }] } }))

/** One run of harNES over it, with the pane's own word on its agent. */
function app(quests = new QuestStore({ file: path.join(root, 'quests.json'), now: () => Date.now() })) {
  const pane = { launched: { line: '', at: T - 60_000 } as { line: string; at: number } | null, adoptedId: null, kind: 'agent' as const, diedAt: null as number | null }
  let pid = true
  w = new SessionWatcher(SESSION, SLUG, () => {}, root, null, quests)
  w.setOwner?.({ paneId: 'p1', generation: 1, proof: 'launched', label: 'P1 DEMO', profile: null } as never)
  const mercs = async (): Promise<Mercenary[]> => { w!.setAgentRun(agentSince(pane as never, pid), T - 120_000); return (await w!.read()).mercs }
  /** Looks a few seconds apart, as the board makes them. */
  const looks = async (n = 1) => {
    let list: Mercenary[] = []
    for (let i = 0; i < n; i++) {
      vi.setSystemTime(Date.now() + 5_000)
      list = await mercs()
      listed = new Set(list.map((m) => askKey('own', m)))
      quests.noteAsks([{ id: 'p1', lists: [{ kind: 'own', name: 'H', mercs: list } as never as MercList], working: false }], new Set(['p1']))
    }
    return list
  }
  const at = (list: Mercenary[], id: string) => list.find((m) => m.agentId.includes(id))
  /** What asks of the runs that are listed: the book keeps a note of a run that has had another since. */
  let listed = new Set<string>()
  const asks = () => Object.entries(quests.questAsks()).filter(([k, v]) => typeof v === 'number' && listed.has(k))
  return {
    pane, quests, looks, at, asks,
    dies: () => { pid = false; pane.diedAt = Date.now() },
    opened: () => { pid = true; pane.diedAt = null; pane.launched = { line: '', at: Date.now() } },
    stand: (list: Mercenary[], id: string) => { const m = at(list, id); return m ? questStanding(m, Date.now()) : 'none' },
  }
}

const began = () => { launch(BUSY, T - 50_000); asked(BUSY, 1, T - 49_000); works(BUSY, 1, T - 5_000) }

describe('its agent died, its pane waits', () => {
  it('a helper at work ends as when its session dies, and asks', async () => {
    began()
    const a = app()
    expect(a.stand(await a.looks(2), BUSY)).toBe('at-work')
    a.dies()
    const list = await a.looks(3)
    expect([a.at(list, BUSY)!.state, a.at(list, BUSY)!.stopped?.by, a.stand(list, BUSY)]).toEqual(['left', 'session', 'needs-you'])
    expect(a.asks()).toHaveLength(1)
    expect(a.quests.all().filter((r) => r.kind === 'helper').map((r) => [r.state, r.detachedAt, r.paneId])).toEqual([['stopped', null, 'p1']])
  })

  it('one that had handed back is DONE as before', async () => {
    began()
    launch(DONE, T - 48_000); asked(DONE, 1, T - 47_000); hands(DONE, T - 20_000)
    const a = app()
    const before = a.at(await a.looks(2), DONE)!
    a.dies()
    const after = a.at(await a.looks(3), DONE)!
    expect([after.state, after.outcome ?? null, after.finishedAt]).toEqual([before.state, before.outcome ?? null, before.finishedAt])
  })

  it('harNES restarts while the pane waits: still ended, one ask, with the look it had', async () => {
    began()
    const a = app()
    await a.looks(2)
    a.dies()
    await a.looks(3)
    const [[key]] = a.asks() as [[string, number]]
    a.quests.lookedAt([key])
    const since = a.quests.questAsks()[key]
    a.quests.saveSync(); a.quests.close(); w!.dispose()
    vi.setSystemTime(Date.now() + 60_000)
    const b = app()
    b.dies()
    const list = await b.looks(3)
    expect(b.stand(list, BUSY)).toBe('needs-you')
    expect(Object.keys(b.quests.questAsks())).toEqual([key])
    expect(b.quests.questAsks()[key]).toEqual(since)
  })
})

describe('the owner closes the pane instead of opening it', () => {
  it.each([[0], [6]])('%i looks after its agent died: the helper went with its agent, not with the close, and it asks', async (n) => {
    began()
    const a = app()
    await a.looks(2)
    a.dies()
    await a.looks(n)
    const said: Array<Record<string, unknown>> = []
    paneRemoved({ id: 'p1', slot: 1, cwd: '/w', label: null, watcher: w as never, diedAt: a.pane.diedAt }, { quests: a.quests, events: { emit: (_n: string, e: unknown) => void said.push(e as never) } as never }, 'owner')
    const [r] = a.quests.all().filter((x) => x.kind === 'helper')
    expect([r!.state, r!.cause, r!.detachedAt !== null, r!.extra?.['receipt']]).toEqual(['stopped', 'its session ended', true, 'none'])
    expect(said).toMatchObject([{ by: 'owner', died: a.pane.diedAt }])
  })
  it('one that was alive: the close stopped it, as ever', async () => {
    began()
    const a = app()
    await a.looks(2)
    paneRemoved({ id: 'p1', slot: 1, cwd: '/w', label: null, watcher: w as never, diedAt: null }, { quests: a.quests, events: { emit: () => {} } as never }, 'owner')
    expect(a.quests.all().filter((x) => x.kind === 'helper').map((x) => [x.state, x.cause])).toEqual([['stopped', 'its pane was closed']])
  })
})

describe('the pane is opened again', () => {
  const reopened = async () => { began(); const a = app(); await a.looks(2); a.dies(); await a.looks(3); vi.setSystemTime(Date.now() + 60_000); a.opened(); return a }
  it('nothing asks twice: the same ending, the same ask', async () => {
    const a = await reopened()
    const was = a.asks()
    const list = await a.looks(6)
    expect(a.stand(list, BUSY)).toBe('needs-you')
    expect(a.asks()).toEqual(was)
  })
  it('a helper taken up again is AT WORK, asks nothing, and its next end is its own', async () => {
    const a = await reopened()
    await a.looks(2)
    asked(BUSY, 2, Date.now()); works(BUSY, 2, Date.now() + 1_000)
    // A quiet helper's record is read again every half minute (watcher MERC_RECONCILE_MS).
    let list = await a.looks(7)
    expect([a.stand(list, BUSY), a.asks().length]).toEqual(['at-work', 0])
    hands(BUSY, Date.now())
    list = await a.looks(3)
    expect([a.at(list, BUSY)!.state, a.stand(list, BUSY)]).toEqual(['paid', 'needs-you'])
    expect(a.asks()).toHaveLength(1)
  })
  it('it dies a second time: what it had taken up asks once more, once', async () => {
    const a = await reopened()
    asked(BUSY, 2, Date.now()); works(BUSY, 2, Date.now() + 1_000)
    await a.looks(3)
    a.dies()
    const list = await a.looks(4)
    expect([a.stand(list, BUSY), a.asks().length]).toEqual(['needs-you', 1])
  })
})

it('a session only guessed to be this pane\'s may run in another: its helpers are not ended by this agent\'s death', () => {
  const pane = { launched: { line: '', at: T }, adoptedId: null, kind: 'agent' as const, diedAt: T + 1_000 }
  expect([agentSince(pane, false), agentSince(pane, true), agentSince(pane, false, true), agentSince({ ...pane, diedAt: null }, true)]).toEqual([Infinity, Infinity, T, T])
})
