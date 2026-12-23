/**
 * FRIDAY TO MONDAY: work that ended with nobody looking, its pane closed, and
 * harNES opened again after the weekend. For each kind of work, its own feature's
 * test brings the real feature; here are the real quest store (which knows what
 * nobody has looked at) and the real database.
 */
import path from 'node:path'
import { expect } from 'vitest'
import type { QuestKind, QuestRecord } from '@core/quests'
import type { MercList } from '@core/subagents'
import { FEATURE_SAVED_QUESTS } from '../../src/features/data'
import { createQuestLog, savedQuestRecords, type QuestLog } from '../../src/main/questLog'
import { QuestStore, awaitsLook, setBoardQuests } from '../../src/main/quests'
import { tempHome } from './helpers'

export const FRIDAY = Date.UTC(2026, 11, 18, 18)
const DAY = 86_400_000

export interface Feature { lists(): MercList[]; saved(): unknown; more(): QuestRecord[]; scan(): Promise<void> }
export interface World { key: string; at: { now: number }; start(record: (r: never, why: never) => void, saved: unknown): Feature; closePane(): void; end?(): void }

/** On Monday it is still on the board and in the database, as it ended. */
export async function fridayToMonday(make: () => World, slice: string, kind: QuestKind, state: string): Promise<void> {
  const w = make()
  const home = tempHome()
  const run = (saved?: unknown) => {
    let q: QuestLog | null = null
    const store = new QuestStore({ file: path.join(home, 'quests.json'), now: () => w.at.now, onRecord: (r, why) => q?.record(r, why) })
    setBoardQuests(store)
    const f = w.start((r, why) => q?.record(r, why), saved)
    q = createQuestLog({
      home, off: false, now: () => w.at.now, appStartedAt: w.at.now, appVersion: '1.0.0', saveWords: () => true, settled: () => true,
      helpers: () => ({ records: store.all(), whole: true }), teardowns: () => store.teardowns(), folderOf: () => null, onStatus: () => {},
      featureRecords: () => [...savedQuestRecords({ [slice]: f.saved() }), ...f.more()], savedRecords: (k, v) => FEATURE_SAVED_QUESTS[k]?.(v) ?? null,
    })
    const log = q
    return {
      f, log,
      looks: async (n: number, open: boolean) => {
        for (let i = 0; i < n; i++) {
          w.at.now += 10_000
          await f.scan()
          store.noteAsks(open ? [{ id: 'p1', lists: f.lists(), working: false }] : [], new Set(open ? ['p1'] : []))
          log.tick()
        }
      },
      quit: () => { const layout = JSON.parse(JSON.stringify(f.saved())) as unknown; store.saveSync(); store.close(); log.save(); log.close(); return layout },
    }
  }
  const onBoard = (f: Feature) => savedQuestRecords({ [slice]: f.saved() }).filter((r) => r.nativeId === w.key).map((r) => [r.state, r.seenAttempt, r.clearedAttempt])
  const inDb = (log: QuestLog) => log.db.standing(kind).filter((s) => s.record.nativeId === w.key).map((s) => [s.record.state, s.record.seenAttempt, s.record.clearedAttempt, s.attempt.releasedAt])

  const friday = run()
  await friday.looks(12, true)
  expect(awaitsLook(w.key)).toBe(true)
  w.closePane()
  await friday.looks(12, false)
  expect(onBoard(friday.f)).toEqual([[state, null, null]])
  const end = friday.log.db.records(kind).find((r) => r.nativeId === w.key)!
  const layout = friday.quit()

  w.at.now += 3 * DAY
  const monday = run(layout)
  await monday.looks(30, false)
  expect(awaitsLook(w.key)).toBe(true)
  expect(onBoard(monday.f)).toEqual([[state, null, null]])
  expect(inDb(monday.log)).toEqual([[state, null, null, null]])
  const now = monday.log.db.records(kind).find((r) => r.nativeId === w.key)!
  expect([now.attemptId, now.endedAt, now.exitCode]).toEqual([end.attemptId, end.endedAt, end.exitCode])
  monday.quit()
}
