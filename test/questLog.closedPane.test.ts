/** REVIEW: what the database is left saying. */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { newRecord } from '@core/quests'
import { createQuestLog, type QuestLog } from '../src/main/questLog'
import { QuestStore } from '../src/main/quests'

const T0 = Date.UTC(2026, 11, 21, 12)
const HOUR = 3_600_000
const KEY = '00000000000000a1'
const dirs: string[] = []
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }) })
const helper = (over = {}) => newRecord('helper', KEY, { attemptId: 'uuid:1', sessionId: 's1', paneId: 'p1', ownerProof: 'transcript', ownerLabel: 'P1 W', state: 'working', startedAt: T0, lastObservedAt: T0, title: 'Count ferns', extra: { agentId: `a${KEY}`, slug: '-w' }, ...over })

describe('a helper at work when its pane was closed', () => {
  it('is not still at work in the database two days and a restart later', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'review-db-')); dirs.push(home)
    let now = T0
    let log: QuestLog | null = null
    const run = () => {
      const store = new QuestStore({ file: path.join(home, 'quests.json'), now: () => now, onRecord: (r, why) => log?.record(r, why) })
      log = createQuestLog({ home, off: false, appStartedAt: now, appVersion: '1', saveWords: () => true, settled: () => false, helpers: () => ({ records: store.all(), whole: true }), featureRecords: () => [], teardowns: () => store.teardowns(), folderOf: () => '/w', savedRecords: () => null, births: async () => new Map(), now: () => now, onStatus: () => {} })
      return store
    }
    const one = run()
    one.settle('s1', [helper()], true)
    log!.tick()
    // Closing the pane kills its agent, and the helper with it.
    one.detachPane('p1', 'P1 W')
    log!.tick(); one.saveSync(); log!.close()
    now += 48 * HOUR
    const two = run()
    two.detachMissing(new Set())
    log!.tick()
    now += HOUR
    await log!.closeStrays()
    log!.tick()
    expect(log!.db.stillOpen()).toEqual([])
    log!.close()
  })
})
