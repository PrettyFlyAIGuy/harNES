import fs from 'node:fs'
import { afterEach, expect, it } from 'vitest'
import { all, cleanUp, clock, dbFile, open, rec, T0, tempHome } from './helpers'
afterEach(cleanUp)
it('F1 a Claude background job whose state file is only touched makes no event each time', () => {
  // As the jobs feature's main.ts builds it: evidence eventId is `${id}:${phase}:${updatedAt}`.
  const home = tempHome(); const t = clock(); const db = open(home, { now: t.now })
  for (let i = 0; i < 600; i++) { t.pass(1000); db.sync([rec('hired', 'j1', { attemptId: 'j1', lastObservedAt: t.now(), evidence: [{ source: 'claude-job', fileId: 'j1', offset: null, eventId: `j1:working:${T0 + i * 1000}`, eventAt: T0 + i * 1000 }], extra: { agent: 'claude', phase: 'working', file: '/x', model: 'm' } })]); db.flush() }
  db.close(); const n = all<{ n: number }>(home, "SELECT count(*) n FROM events WHERE quest_key = 'hired||j1'")[0]!.n; expect(n).toBeLessThan(10)
})
