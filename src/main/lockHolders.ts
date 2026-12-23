/**
 * WHICH PROCESSES OF A PROGRAM HOLD A FILE UNDER A FOLDER OPEN, with each one's
 * command line: whose each Codex chat is (main/agentChats). Read only.
 */
import type { LockHolder } from './agentChats'
import { boundedListing } from './listing'

const LIMIT_MS = 20_000

/**
 * Asked by program, so the listing reads a handful of processes and not the
 * whole Mac (0.04 s against several seconds). Null when it failed: nothing is
 * known then. Every process of the program is named, one that holds nothing with
 * no file; a command that could not be read is empty.
 */
export async function lockHolders(program: string, dir: string, list: typeof boundedListing = boundedListing): Promise<LockHolder[] | null> {
  const lines = await list('/usr/sbin/lsof', ['-b', '-w', '-nP', '-c', program, '-Fpn'], { kind: `locks-${program}`, limitMs: LIMIT_MS })
  if (lines === null) return null
  const held = heldUnder(lines, dir)
  const others = lines.filter((l) => l.startsWith('p')).map((l) => ({ file: '', pid: Number(l.slice(1)), command: '' })).filter((o) => !held.some((h) => h.pid === o.pid))
  if (held.length === 0) return others
  const rows = await list('/bin/ps', ['-ww', '-o', 'pid=,command=', '-p', [...new Set(held.map((h) => h.pid))].join(',')], { kind: `lock-commands-${program}`, limitMs: LIMIT_MS })
  if (rows === null) return null
  const commands = new Map(rows.map((r) => /^\s*(\d+)\s+(.*)$/.exec(r)).filter((m): m is RegExpExecArray => m !== null).map((m) => [Number(m[1]), m[2]!]))
  return [...held.map((h) => ({ ...h, command: commands.get(h.pid) ?? '' })), ...others]
}

/** `lsof -F pn` lines: the files in a folder of this name, by process. The whole path can differ: lsof follows links. */
export function heldUnder(lines: readonly string[], dir: string): Array<{ file: string; pid: number }> {
  const under = `/${dir.split('/').filter(Boolean).at(-1)}/`
  const out: Array<{ file: string; pid: number }> = []
  let pid = 0
  for (const l of lines) {
    if (l.startsWith('p')) pid = Number(l.slice(1))
    else if (l.startsWith('n') && pid && l.includes(under)) out.push({ file: l.slice(1), pid })
  }
  return out
}
