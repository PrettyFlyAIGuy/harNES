/** A stand-in for `lsof`, so a test never waits for the Mac's own, which takes minutes on a busy one. Answers as `-F pan` does. */
import fs from 'node:fs'
import path from 'node:path'

const script = (dir: string, name: string, body: string): string => {
  const f = path.join(dir, name)
  fs.writeFileSync(f, `#!/bin/sh\n${body}\n`, { mode: 0o755 })
  return f
}
/** This process holds the control (the first file asked about) and each of `held` to write; nothing holds the rest. */
export function lsofHolding(dir: string, held: readonly string[]): string {
  const list = path.join(dir, 'held.txt')
  fs.writeFileSync(list, held.map((f) => `${f}\n`).join(''))
  return script(dir, 'lsof-holding', [
    'while [ "$1" != "--" ]; do shift; done; shift', `echo p${process.pid}`, 'printf "f3\\naw\\nn%s\\n" "$1"; shift',
    `for f in "$@"; do if grep -qxF "$f" '${list}'; then printf "f4\\naw\\nn%s\\n" "$f"; fi; done`,
  ].join('\n'))
}
/** One that never answers and, as the real one does without -b, forks a helper that keeps its output open. Each start adds the two process ids to `pids`. */
export function lsofHanging(dir: string): { cmd: string; pids: () => number[] } {
  const log = path.join(dir, 'pids.txt')
  fs.writeFileSync(log, '')
  const cmd = script(dir, 'lsof-hanging', [`( trap '' TERM; echo $$ >> /dev/null; exec sleep 600 ) &`, `echo $! >> '${log}'`, `echo $$ >> '${log}'`, "trap '' TERM", 'wait', 'exec sleep 600'].join('\n'))
  return { cmd, pids: () => fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map(Number) }
}
export const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true } catch { return false } }
