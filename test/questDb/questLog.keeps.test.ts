/** What the features and the board let go by size, by age or with a pane is told to the database first. */
import { afterEach, expect, it } from 'vitest'
import path from 'node:path'
import { FEATURE_SAVED_QUESTS } from '../../src/features/data'
import { createQuestLog, type QuestLog, type QuestLogDeps } from '../../src/main/questLog'
import { QuestStore } from '../../src/main/quests'
import { cleanUp, ended, rec, T0, tempHome } from './helpers'

afterEach(cleanUp)

const DAY = 86_400_000
const deps = (home: string, over: Partial<QuestLogDeps> = {}): QuestLogDeps => ({
  home, off: false, appStartedAt: T0, appVersion: '1.0.0', saveWords: () => true, settled: () => true,
  helpers: () => ({ records: [], whole: true }), featureRecords: () => [], teardowns: () => [], folderOf: () => null,
  savedRecords: (k, v) => FEATURE_SAVED_QUESTS[k]?.(v) ?? null, onStatus: () => {}, ...over,
})

it('Friday to Monday: a helper that failed as its pane closed, seen by nobody, is on the board and in the database after the weekend', () => {
  const home = tempHome()
  let now = T0
  let q: QuestLog | null = null
  const start = () => {
    const store = new QuestStore({ file: path.join(home, 'quests.json'), now: () => now, onRecord: (r, why) => q?.record(r, why) })
    q = createQuestLog(deps(home, { now: () => now, appStartedAt: now, helpers: () => ({ records: store.all(), whole: true }), teardowns: () => store.teardowns() }))
    return store
  }
  const a = rec('helper', 'a')
  const friday = start()
  friday.settle('sess-1', [a], false)
  q!.tick()
  friday.settle('sess-1', [ended(a, 'failed', now, { cause: 'exit 1' })], false)
  friday.detachPane('pane-1', 'P1 DEMO')
  q!.tick()
  friday.saveSync()
  friday.close()
  q!.save()
  q!.close()
  q = null
  now += 3 * DAY
  const monday = start()
  for (let i = 0; i < 90; i++) { q!.tick(); now += 1_000 }
  expect(monday.all().map((r) => [r.nativeId, r.state, r.seenAttempt, r.clearedAttempt])).toEqual([['a', 'failed', null, null]])
  expect(q!.db.standing('helper').map((s) => [s.record.state, s.record.seenAttempt, s.record.clearedAttempt, s.attempt.releasedAt])).toEqual([['failed', null, null, null]])
  q!.close()
  monday.dispose()
})
