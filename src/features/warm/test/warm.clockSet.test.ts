/** The Mac's clock set back while harNES runs (test/clockSet.test.ts), for a keep-alive. */
import { expect, it } from 'vitest'
import { KEEP_ALIVE_LINE } from '../../../../test/helpers/keepAliveLine'
import { NO_PINGS, PING_TEXT, decide } from '../core'

const H2 = 2 * 3600_000
const T = 1_800_000_000_000

it('a keep-alive sent before the clock was set back does not hold off the next', () => {
  const pane = { agentId: 'claude', demo: false, live: true, status: 'idle', needsReason: null, asking: false, draft: false, viaInbox: false, lastRequestAt: T - 58 * 60_000, fiveMinuteCache: false, promptCache: true, contextTokens: 100_000, jobs: 1, lastPromptAt: null } as never
  const opts = { mode: 'jobs', awayMin: 0 } as never
  expect(decide(pane, NO_PINGS, opts, T)).toHaveProperty('ping')
  expect(decide(pane, { ...NO_PINGS, pings: 1, lastPingAt: T + H2 }, opts, T)).toHaveProperty('ping')
  // And what it types is the line test/typeLine.test.ts tries every moment of.
  expect(PING_TEXT.jobs).toBe(KEEP_ALIVE_LINE)
})
