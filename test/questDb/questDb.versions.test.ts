import { afterEach, expect, it } from 'vitest'
import { createQuestLog } from '../../src/main/questLog'
import { cleanUp, clock, ended, open, rec, T0, tempHome } from './helpers'
afterEach(cleanUp)
it('E1 back to the build without a database, where a quest ends DONE, and forward: it is not left reading lost contact', async () => {
  const home = tempHome(); const t = clock(); const r = rec('helper', 'a'); const n = open(home); n.sync([r]); n.close()
  void ended(r, 'done', T0) // seen by the older build only, and let go by its files
  const log = createQuestLog({ home, off: false, appStartedAt: T0, appVersion: 't', saveWords: () => true, settled: () => false, helpers: () => ({ records: [], whole: true }), featureRecords: () => [], teardowns: () => [], folderOf: () => null, savedRecords: () => null, onStatus: () => {}, now: t.now, births: async () => new Map() })
  log.tick(); t.pass(61_000); await log.closeStrays(); log.tick(); const got = log.db.records('helper')[0]!.state; log.close(); expect(got).toBe('lost-contact')
})
it('E2 a title cut through an emoji is saved once, however often harNES starts', () => {
  const home = tempHome(); const r = rec('hired', 'j', { title: ('a'.repeat(71) + '🚀 launch it').slice(0, 72) })
  for (let i = 0; i < 5; i++) { const q = open(home); q.sync([r]); q.close() }
  const q = open(home); const n = q.history('hired||j').length; q.close(); expect(n).toBe(1)
})
