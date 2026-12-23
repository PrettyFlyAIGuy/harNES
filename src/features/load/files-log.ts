/**
 * THE FILES LOG: one short line a minute under ~/.harnes/, so after a freeze
 * there is a record of what climbed. macOS keeps none.
 *
 * CAPPED SMALL: past LOG_CAP_BYTES the file becomes `files.log.1` (replacing the
 * one before) and a new one starts, so the two together never pass twice the
 * cap: about a day and a half of minutes each at ~150 bytes a line.
 */

import fs from 'node:fs'
import path from 'node:path'
import { LOG_CAP_BYTES } from './files'

/** Append a line, rotating first if it would pass the cap. Never throws. */
export function appendCapped(file: string, line: string, cap = LOG_CAP_BYTES): void {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    let size = 0
    try {
      size = fs.statSync(file).size
    } catch {
      // No file yet.
    }
    const text = line.endsWith('\n') ? line : `${line}\n`
    if (size > 0 && size + Buffer.byteLength(text) > cap) fs.renameSync(file, `${file}.1`)
    fs.appendFileSync(file, text)
  } catch {
    // A full disk or a locked folder is no reason to stop counting.
  }
}

/** One line: the time, the system count, harNES's own, and the three panes holding the most. */
export function logLine(r: {
  now: number
  open: number
  max: number
  self: number | null
  top: Array<{ pane: string; fds: number; procs: number }>
}): string {
  return JSON.stringify({
    t: new Date(r.now).toISOString(),
    open: r.open,
    max: r.max,
    self: r.self,
    top: r.top.map((p) => [p.pane, p.fds, p.procs]),
  })
}
