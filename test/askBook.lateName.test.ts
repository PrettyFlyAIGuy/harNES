/**
 * A HELPER THAT FAILED WHILE ITS OWN RECORD WAS AWAY has a run with no name, through the real reader and store.
 * What was asked is asked of the run once it has a name; that somebody looked, or that it was filed, is not said of it.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { askKey, questView } from '@core/questView'
import { askPlace } from '../src/main/askBook'
import { QuestStore } from '../src/main/quests'
import { SessionWatcher } from '../src/main/watcher'

const S = '99999999-2222-3333-4444-777777777777', SLUG = '-w-ferns', KEY = 'f851a04859c511dd', MIN = 60_000, HOUR = 60 * MIN
const L = (o: object) => `${JSON.stringify(o)}\n`
let root: string, log: string, t0: number, now: number, since: number, store: QuestStore, w: SessionWatcher
const file = () => path.join(root, 'quests.json')
const iso = (ms: number) => new Date(t0 + ms).toISOString()
const run = (u: string, at: number) => L({ type: 'user', timestamp: iso(at), uuid: u, message: { role: 'user', content: 'Count the ferns' } }) + L({ type: 'assistant', timestamp: iso(at + 2_000), uuid: `${u}a`, message: { role: 'assistant', id: u, stop_reason: 'tool_use', content: [{ type: 'tool_use', id: `t${u}`, name: 'Bash', input: {} }] } })
const append = (text: string, at: number) => { fs.appendFileSync(log, text); fs.utimesSync(log, (t0 + at) / 1000, (t0 + at) / 1000) }
const open = () => {
  store = new QuestStore({ file: file(), now: () => now })
  w = new SessionWatcher(S, SLUG, () => {}, root, null, store)
  w.setOwner({ paneId: 'p1', generation: 0, proof: 'launched', label: 'P1', profile: null })
}
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'late-name-'))
  t0 = Date.now() - 200 * HOUR; now = t0 + MIN; since = t0 - MIN
  const sub = path.join(root, SLUG, S, 'subagents'), parent = path.join(root, SLUG, `${S}.jsonl`)
  log = path.join(sub, `agent-${KEY}.jsonl`)
  fs.mkdirSync(sub, { recursive: true })
  fs.writeFileSync(parent, L({ type: 'user', timestamp: iso(0), uuid: 'l1', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tl', content: 'x' }] }, toolUseResult: { status: 'async_launched', agentId: KEY, description: 'Count ferns' } })
    + L({ type: 'queue-operation', operation: 'enqueue', timestamp: iso(10_000), sessionId: S, content: `<task-notification>\n<task-id>${KEY}</task-id>\n<status>failed</status>\n<summary>Agent "Count ferns" failed: usage limit</summary>\n</task-notification>` }))
  fs.writeFileSync(path.join(sub, `agent-${KEY}.meta.json`), JSON.stringify({ agentType: 'general-purpose', description: 'Count ferns' }))
  fs.utimesSync(parent, (t0 + 10_000) / 1000, (t0 + 10_000) / 1000)
  open()
})
afterEach(() => { w.dispose(); store.dispose(); fs.rmSync(root, { recursive: true, force: true }) })

/** One look at the board: the helper's rows, and whether it needs the owner. */
const look = async (after = 0) => {
  now += after
  w.setAgentRun(since - Math.random())
  const m = (await w.read()).mercs.filter((x) => x.agentId.endsWith(KEY)), place = askPlace('p1', S)
  store.noteAsks([{ id: place, lists: [{ kind: 'own', mercs: m }], working: false, agent: false }], new Set([place]))
  return { m, needs: questView([{ kind: 'own', mercs: m, pane: { working: false, asks: store.questAsks() } }] as never, now).needsYou.length }
}
const restart = () => { w.dispose(); store.saveSync(); store.dispose(); open() }
/** Failed with no name, and asking; then looked at. */
const seen = async () => {
  await look(); const r = await look(MIN)
  expect([r.m[0]!.attempt ?? null, r.needs]).toEqual([null, 1])
  store.lookedAt([askKey('own', r.m[0]!)])
}
/** Its lead sends it on again, and that run is cut off with its session. */
const again = async () => { append(run('w1', 1_000) + run('w2', now - t0), now - t0 + 2_000); await look(MIN); now += 10 * MIN; since = now; await look() }

describe('sent on again, and failed again', () => {
  it.each([['20 hours after the look', 20, false], ['20 hours after it, harNES restarted in between', 20, true], ['once the first was filed', 26, false], ['filed, and restarted', 26, true]] as const)('%s: the new failure asks until somebody looks at it', async (_n, hours, twice) => {
    await seen()
    await look(hours * HOUR)
    if (twice) { restart(); await look(MIN) }
    await again()
    for (const h of [1, 4, 30, 72]) expect([h, (await look(h * HOUR)).needs]).toEqual([h, 1])
    // Looked at itself: a day later it is filed.
    store.lookedAt([askKey('own', (await look()).m[0]!)])
    expect((await look(23 * HOUR)).needs).toBe(1)
    expect((await look(2 * HOUR)).needs).toBe(0)
  })
})
describe('the very same end, its name come late', () => {
  const named = async (hours: number) => { await look(hours * HOUR); append(run('w1', 1_000), 3_000); return look(MIN) }
  it.each([false, true])('looked at a while before: that look stands, and it is filed a day after it (restarted: %s)', async (twice) => {
    await seen()
    if (twice) { restart(); await look(MIN) }
    const r = await named(5)
    expect([r.m[0]!.attempt, r.needs]).toEqual(['uuid:w1', 1])
    expect((await look(18 * HOUR)).needs).toBe(1)
    for (const h of [2, 50]) expect((await look(h * HOUR)).needs).toBe(0)
  })
  it.each([false, true])('filed a day after the look: it does not come back (restarted: %s)', async (twice) => {
    await seen()
    expect((await look(26 * HOUR)).needs).toBe(0)
    if (twice) { restart(); await look(MIN) }
    for (const r of [await named(1), await look(MIN), await look(40 * HOUR)]) expect(r.needs).toBe(0)
  })
  // Named within a day of the look it comes back: a dismissal without a name goes by the helper's file as it was (main/watcher
  // clearPicked), and that file has changed. Not this book's doing, and known.
  it.each([[false, 30], [true, 30]] as const)('dismissed before it (restarted: %s, named %i h later): it stays dismissed', async (twice, hours) => {
    await seen()
    const { m } = await look(MIN)
    w.clearPicked([{ id: m[0]!.agentId, attempt: m[0]!.attempt ?? null, session: S, profile: null, ...(m[0]!.clearStamp ? { stamp: m[0]!.clearStamp } : {}) }])
    expect((await look(MIN)).needs).toBe(0)
    if (twice) { restart(); await look(MIN) }
    for (const r of [await named(hours), await look(MIN), await look(3 * HOUR)]) expect(r.needs).toBe(0)
  })
})
