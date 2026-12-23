/**
 * ONE COPY OF harNES AT A TIME. Two share ~/.harnes: both restore the same
 * board, both can resume the same conversations, the last to save wins, and
 * the second clears folders the first's panes were launched with. So the lock
 * is asked for before any store or feature starts (main/boot), and a copy
 * that does not get it exits; the one already running comes to the front. One
 * opened while the other is still closing waits for it (main/instance).
 *
 * Scripted and demo runs are exempt: they use a throwaway home or write
 * nothing, and some share the app's data folder, where the lock lives.
 * HARNES_SMOKE_LOCK puts a scripted run back under the rule, to test it.
 */
export function takesLock(env: Record<string, string | undefined>): boolean {
  if (env['HARNES_SMOKE_LOCK']) return true
  return !Object.keys(env).some((k) => env[k] && (k === 'HARNES_DEMO' || k.startsWith('HARNES_SMOKE_') || k === 'HARNES_PERF_DIR'))
}
