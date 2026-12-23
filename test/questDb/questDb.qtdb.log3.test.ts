/** Round 3 through the quest log: runs harNES was not there for, unknown ends, and an owner's DISMISS. */
import { afterEach, describe, expect, it } from 'vitest'
import type { QuestRecord } from '@core/quests'
import { createQuestLog, type QuestLogDeps } from '../../src/main/questLog'
import { all, cleanUp, clock, ended, rec, T0, tempHome } from './helpers'
afterEach(cleanUp)
const deps = (home: string, o: Partial<QuestLogDeps>): QuestLogDeps => ({ home, off: false, appStartedAt: T0, appVersion: 't', saveWords: () => true, settled: () => false, helpers: () => ({ records: [], whole: true }), featureRecords: () => [], teardowns: () => [], folderOf: () => null, savedRecords: () => null, onStatus: () => {}, ...o })
const last = ended(rec('helper', 'h', { attemptId: 'uuid:h-3' }), 'done', T0)
const runs = async () => [{ attempt: 'uuid:h-1', at: T0 - 9_000_000 }, { attempt: 'uuid:h-2', at: T0 - 5_000_000 }, { attempt: 'uuid:h-3', at: T0 - 60_000 }]
const got = (h: string) => all<{ a: string }>(h, 'SELECT attempt_id a FROM attempts ORDER BY started_at').map((r) => r.a)
async function seen(o: Partial<QuestLogDeps>, r: QuestRecord = last) {
  const h = tempHome(); const t = clock(); const log = createQuestLog(deps(h, { now: t.now, helpers: () => ({ records: [r], whole: true }), runs, texts: async () => ({ prompt: 'p', result: 'r' }), ...o }))
  for (let i = 0; i < 40; i++) { log.tick(); await log.fetchTexts(); t.pass(30_000) } log.save(); log.close(); return got(h)
}
const three = ['uuid:h-1', 'uuid:h-2', 'uuid:h-3']
describe('a helper started three times while harNES was closed', () => {
  it('K1 control: every run is kept', async () => { expect(await seen({})).toEqual(three) })
  it('K2 with SAVE QUEST WORDS off: every run is kept', async () => { expect(await seen({ saveWords: () => false })).toEqual(three) })
  it('K3 when its last run left no report that can be read: every run is kept', async () => { expect(await seen({ texts: async () => null })).toEqual(three) })
  it('K4 when its record stays "still being read": every run is kept', async () => { expect(await seen({ texts: async () => 'later' })).toEqual(three) })
  it('K5 while its last run is still at work: every run is kept', async () => { expect(await seen({}, rec('helper', 'h', { attemptId: 'uuid:h-3' }))).toEqual(three) })
})
describe('an unknown end', () => {
  it('K6 of a job that was seen alive for ten minutes before a crash is dated by the last look, not the first', async () => {
    const h = tempHome(); const t = clock(); const job = (): QuestRecord => rec('hired', 'j', { attemptId: 'run', process: { pid: 4242, birth: T0 - 60_000 }, lastObservedAt: t.now(), extra: { agent: 'codex', aliveAt: t.now() } })
    const a = createQuestLog(deps(h, { now: t.now, featureRecords: () => [job()] })); for (let i = 0; i < 600; i++) { t.pass(1000); a.tick() } const lastLook = t.now()
    ;(a.db as unknown as { owner?: { close(): void } | null }).owner?.close() // killed
    t.pass(3_600_000); const b = createQuestLog(deps(h, { now: t.now, births: async () => new Map() })); b.tick(); for (let i = 0; i < 4; i++) { t.pass(61_000); await b.closeStrays(); b.tick() }
    const r = b.db.records('hired')[0]!; b.close();
    expect(r.state).toBe('outcome-unknown'); expect(r.endedAt).toBeNull(); expect(Math.abs(Number(r.extra?.['endedAfter']) - lastLook)).toBeLessThan(120_000)
  })
  it('K7 whose last look moves after it was saved as unknown: the database follows', () => {
    const h = tempHome(); const t = clock(); let r = rec('hired', 'j', { attemptId: 'run', state: 'outcome-unknown', extra: { agent: 'codex', aliveAt: T0 } }); const q = createQuestLog(deps(h, { now: t.now, featureRecords: () => [r] })); q.tick(); t.pass(1000); r = { ...r, extra: { agent: 'codex', aliveAt: T0 + 600_000 } }; q.tick(); q.save(); q.close()
    expect(JSON.parse(all<{ x: string }>(h, "SELECT record x FROM attempts WHERE native_id='j'")[0]!.x).extra.aliveAt).toBe(T0 + 600_000)
  })
})
describe('a Claude job told No, and dismissed', () => {
  it('K8 stays dismissed in the database over restarts, and over a reader that starts again without the mark', () => {
    const h = tempHome(); const t = clock(); const job = rec('hired', 'claude-job:j', { attemptId: 'turn-1', state: 'stopped', endedAt: T0, extra: { agent: 'claude', phase: 'blocked', waitingFor: null, aliveAt: T0 } }); const gone = { ...job, clearedAttempt: 'turn-1' }
    const run = (r: QuestRecord) => { const q = createQuestLog(deps(h, { now: t.now, featureRecords: () => [r] })); q.tick(); t.pass(1000); q.save(); q.close() }
    run(job); run(gone); run({ ...gone, extra: { ...gone.extra!, aliveAt: T0 + 5000 } }); run(gone)
    expect(all(h, 'SELECT cleared c, state s FROM attempts')).toEqual([{ c: 1, s: 'stopped' }]); expect(all(h, "SELECT count(*) n FROM events WHERE type='receipt.cleared'")).toEqual([{ n: 1 }])
  })
})
