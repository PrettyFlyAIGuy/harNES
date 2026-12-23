/**
 * ASKING AGAIN AFTER A FAILED READ: always, and less often each
 * time, so a file that cannot be opened is neither given up on nor asked for
 * every second on a Mac that has run out of open files. Per file or session: one
 * that fails says nothing about another.
 */
const FIRST_MS = 1_000
const LONGEST_MS = 15_000

export class Retry {
  private readonly failed = new Map<string, { times: number; next: number }>()

  /** May it be asked now? Always, unless it failed and its pause is not over. */
  due(key: string, now: number): boolean {
    const f = this.failed.get(key)
    // A clock set back must not hold it for longer than the longest pause.
    return !f || now >= f.next || f.next - now > LONGEST_MS
  }

  fail(key: string, now: number): void {
    const times = (this.failed.get(key)?.times ?? 0) + 1
    this.failed.set(key, { times, next: now + Math.min(LONGEST_MS, FIRST_MS * 2 ** (times - 1)) })
  }

  ok(key: string): void {
    this.failed.delete(key)
  }
}
