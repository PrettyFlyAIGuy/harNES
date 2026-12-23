/** NOTHING IS FILED UNSEEN (test/nothingUnseen.test.ts), for a command: it stays listed until somebody has looked, however old its end. */
import { expect, it } from 'vitest'
import { QUEST_FRESH_MS } from '@core/questView'
import { FAILED_COMMAND } from '../../../../test/helpers/failedCommand'
import { asMerc, cleanShell, viewOf, type ShellRecord } from '../core'

const T = Date.UTC(2026, 11, 21, 18)
const DAY = QUEST_FRESH_MS
const shell = (o: Partial<ShellRecord> = {}): ShellRecord => ({ ...cleanShell({ id: 'bfern0001', toolUseId: 't1', description: 'Count ferns', command: './count.sh', startedAt: T - 60_000 })!, notice: { status: 'failed', at: T, exitCode: 1, orphan: false }, ...o })
const view = (now: number, awaits: (id: string) => boolean, o: Partial<ShellRecord> = {}, extra = {}) => viewOf(shell(o), 'p1', { now, paneStartedAt: null, awaits }, extra)

it('a command: listed past a day only while it waits for a look', () => {
  // The row the book's own tests go by is the one drawn here.
  expect(asMerc(view(T, () => false)!)).toEqual(FAILED_COMMAND(T))
  const late = T + 2 * DAY
  expect(view(late, () => true)).not.toBeNull()
  expect(view(late, () => false)).toBeNull()
  expect(view(late, () => true, {}, { seen: new Set(['bfern0001']) })).toBeNull()
  expect(view(late, () => true, {}, { cleared: new Set(['bfern0001']) })).toBeNull()
  expect(view(late, () => true, { notice: { status: 'failed', at: T, exitCode: 1, orphan: false, deliveredAt: T + 1_000 } })).toBeNull()
})
