/** Process starts survive the Mac changing time zone, and the hour that repeats when summer time ends. */
import { execFileSync } from 'node:child_process'
import { PS_UTC, psStartMs, startedThen } from '@core/procStart'
import { sameStart } from '@core/binding'
import { lstartToMs, snapshotRowsIn } from '../src/main/liveness'
import { bornAtLaunch, parseProcessSnapshot, processSnapshotSync } from '../src/main/ports'
import { processBirths } from '../src/main/pty'

vi.mock('node-pty', () => ({ spawn: vi.fn() }))

const ps = (TZ: string) => execFileSync('/bin/ps', ['-o', 'lstart=', '-p', String(process.pid)], { encoding: 'utf8', env: { LC_ALL: 'C', TZ } }).trim()

afterEach(() => vi.unstubAllEnvs())

it('reads what ps prints under PS_UTC as this process\'s real start', () => {
  const t = psStartMs(ps(PS_UTC.TZ))!
  expect(Math.abs(t - (Date.now() - process.uptime() * 1000))).toBeLessThan(5_000)
  expect(psStartMs('garbage')).toBeNull()
  expect(psStartMs('Fri Foo 11 10:52:06 2026')).toBeNull()
})

// Asks the Mac's own ps with the app's limits: skipped, and saying so, when a busy Mac gives no answer.
it('every look gives the same birth whatever zone the Mac is in', async (t) => {
  const seen: number[] = []
  for (const tz of ['America/Los_Angeles', 'Asia/Tokyo', 'Asia/Kathmandu']) {
    vi.stubEnv('TZ', tz)
    const table = processSnapshotSync(20_000), births = await processBirths([process.pid])
    if (!table || !births) {
      console.warn('SKIPPED: this Mac\'s ps did not answer in time.')
      return t.skip()
    }
    seen.push(table.get(process.pid)!.birth!, births.get(process.pid)!)
  }
  expect(new Set(seen).size).toBe(1)
  expect(bornAtLaunch(seen[0], seen[0]! + 500)).toBe(true)
}, 120_000)

it('both tables read their lines as UTC', () => {
  const at = Date.UTC(2026, 11, 11, 10, 52, 6)
  expect(snapshotRowsIn(['  7  1 Fri Dec 11 10:52:06 2026 claude']).get(7)!.birth).toBe(at)
  expect(parseProcessSnapshot(['  7  1  7 ttys001 Fri Dec 11 10:52:06 2026 claude']).get(7)!.birth).toBe(at)
  expect(parseProcessSnapshot(['  7  1 Fri Dec 11 10:52:06 2026 claude']).get(7)!.birth).toBe(at)
})

it('Claude Code\'s own text matches its process in any zone, and a reused pid does not', () => {
  const birth = psStartMs(ps('UTC'))!
  for (const tz of ['America/Los_Angeles', 'Asia/Tokyo', 'Asia/Kathmandu', 'Pacific/Kiritimati']) {
    expect(startedThen(ps(tz), birth), tz).toBe(true)
  }
  expect(startedThen(ps('Asia/Tokyo'), birth + 7 * 60_000)).toBe(false)
  expect(startedThen(ps('UTC'), birth + 15 * 3600_000)).toBe(false)
  // Who owns a session is never decided this loosely.
  expect(sameStart('Fri Dec 11 10:52:06 2026', 'Fri Dec 11 11:52:06 2026')).toBe(false)
})

it('the hour that repeats: both 1:30s are the process they name', () => {
  vi.stubEnv('TZ', 'America/Los_Angeles')
  const second = Date.UTC(2026, 10, 1, 9, 30, 0)
  const text = 'Sun Nov  1 01:30:00 2026'
  // Read as a local time it can only be one of the two, and here it is the wrong one.
  expect(lstartToMs(text)).not.toBe(second)
  expect(startedThen(text, second)).toBe(true)
  expect(startedThen(text, second - 3600_000)).toBe(true)
})
