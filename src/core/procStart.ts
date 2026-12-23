/**
 * WHEN A PROCESS STARTED, as `ps -o lstart` prints it: "Fri Dec 11 10:52:06
 * 2026". The text carries no time zone, and there are two kinds of it.
 *
 *  - OURS. harNES runs `ps` with TZ=UTC (PS_UTC) and reads it with psStartMs,
 *    so a birth is the same number whatever zone the Mac is in, and through
 *    the hour that repeats when summer time ends.
 *  - ANOTHER PROGRAM'S. Claude Code writes the same text into its session
 *    record: in UTC (2.1.353 to 2.1.355, every live record looked at on
 *    2026-12-22), and nothing in it says so, so an older or a later one may
 *    write the Mac's own zone. It is never turned into a time and used: once it
 *    names the process, the birth `ps` gives is. WHO OWNS WHAT (core/binding)
 *    asks startedExactly: those two zones, to the second. "IS IT STILL RUNNING?",
 *    where a wrong yes only waits longer, asks startedThen: any zone. Zones differ by whole quarter hours, so a pid
 *    used again passes only if it also started on the same second of a
 *    quarter hour: 1 in 900, on top of the pid being reused at all.
 */

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const QUARTER = 15 * 60_000

/** What `ps` is run with for psStartMs to read it. */
export const PS_UTC = { LC_ALL: 'C', TZ: 'UTC' } as const

/** A start printed under PS_UTC, as epoch ms; null when unreadable. */
export function psStartMs(text: string): number | null {
  const m = /^\s*\w{3}\s+(\w{3})\s+(\d{1,2})\s+(\d{1,2}):(\d{2}):(\d{2})\s+(\d{4})\s*$/.exec(text)
  const mon = m ? MONTHS.indexOf(m[1]!) : -1
  if (!m || mon < 0) return null
  const t = Date.UTC(Number(m[6]), mon, Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5]))
  return Number.isFinite(t) ? t : null
}

const two = (n: number): string => String(n).padStart(2, '0')
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
/**
 * IS THIS EXACTLY THAT START, for who owns what (core/binding)? Claude Code writes `procStart` in UTC (2.1.353 to 2.1.355,
 * seen on 17 live sessions, 2026-12-22); an older one may have written the Mac's own zone. Those two, to the second, and no
 * other zone: startedThen takes any, which is too loose here. `birth`: epoch ms, from psStartMs.
 */
export function startedExactly(text: string | null | undefined, birth: number): boolean {
  if (!text) return false
  if (psStartMs(text) === birth) return true
  const d = new Date(birth)
  const local = `${DAYS[d.getDay()]} ${MONTHS[d.getMonth()]} ${d.getDate()} ${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())} ${d.getFullYear()}`
  return text.trim().replace(/\s+/g, ' ') === local
}

/** Could another program's start text name this birth (epoch ms, from psStartMs)? `ps` can be a second off itself. */
export function startedThen(text: string, birth: number, slack = 999): boolean {
  const t = psStartMs(text)
  if (t === null) return false
  const d = t - birth
  // A zone is at most 14 hours ahead of UTC and 12 behind.
  return d <= 14 * 3600_000 + slack && d >= -12 * 3600_000 - slack && Math.abs(d - Math.round(d / QUARTER) * QUARTER) <= slack
}
