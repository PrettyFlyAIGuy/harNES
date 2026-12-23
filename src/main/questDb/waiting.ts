/**
 * CHANGES THAT COULD NOT BE WRITTEN YET, on disk beside the database: one line
 * each, in the order they were seen, so that quitting while the disk is full,
 * the file is locked or the database will not load loses nothing. The next run
 * takes them in first and removes the file.
 *
 * TAKEN IN ONCE. Each line is numbered within its run, and the database notes
 * how far it got in the same transaction, so a file left behind by a crash
 * between the two is recognised and not taken in again.
 */

import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { cleanRecord, type QuestRecord } from '@core/quests'
import { checkFile, lstat, prepareFolder } from './files'

export interface Entry {
  run: string
  n: number
  /** When harNES saw it. */
  at: number
  /** The quest as it stood, or the key of one that left the board. */
  record?: QuestRecord
  gone?: string
  /** An earlier run of the quest, found after the one it is on now. */
  older?: true
}

export const waitingFile = (db: string): string => path.join(path.dirname(db), 'waiting.jsonl')

/** What an earlier run left. A line cut short or damaged is counted and passed over. */
export function readWaiting(file: string): { entries: Entry[]; bad: number; bytes: number } {
  let text: string
  try {
    checkFile(file)
    text = fs.readFileSync(file, 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { entries: [], bad: 0, bytes: 0 }
    throw err
  }
  const entries: Entry[] = []
  let bad = 0
  for (const line of text.split('\n')) {
    if (!line) continue
    try {
      // ITS OWN SUM, last on the line: one changed so that it still reads is not taken as true.
      const cut = line.lastIndexOf('\t')
      if (cut < 0 || Number(line.slice(cut + 1)) !== zlib.crc32(line.slice(0, cut))) throw new Error('not as it was written')
      const o = JSON.parse(line.slice(0, cut)) as Record<string, unknown>
      const record = o['record'] === undefined ? undefined : cleanRecord(o['record'])
      if (typeof o['run'] !== 'string' || typeof o['n'] !== 'number' || typeof o['at'] !== 'number' || record === null || (record === undefined && typeof o['gone'] !== 'string')) throw new Error('not an entry')
      entries.push({ run: o['run'], n: o['n'], at: o['at'], ...(record ? { record } : { gone: o['gone'] as string }), ...(o['older'] === true ? { older: true as const } : {}) })
    } catch {
      bad += 1
    }
  }
  return { entries, bad, bytes: Buffer.byteLength(text, 'utf8') }
}

const lines = (entries: readonly Entry[]): string => entries.map((e) => {
  const body = JSON.stringify(e)
  return `${body}\t${zlib.crc32(body)}\n`
}).join('')

/** Add these, on the drive before it returns. */
/** Returns how many bytes that was. */
export function appendWaiting(file: string, entries: readonly Entry[]): number {
  prepareFolder(file)
  checkFile(file)
  const fd = fs.openSync(file, 'a', 0o600)
  try {
    const start = fs.fstatSync(fd).size
    const body = Buffer.from(lines(entries), 'utf8')
    let done = 0
    try {
      while (done < body.length) done += fs.writeSync(fd, body, done)
      fs.fsyncSync(fd)
      return body.length
    } catch (err) {
      // Not half an entry: the next one would be joined onto it.
      try {
        fs.ftruncateSync(fd, start)
      } catch {
        // Then that line is counted bad when it is read.
      }
      throw err
    }
  } finally {
    fs.closeSync(fd)
  }
}

/** These and nothing else. */
export function rewriteWaiting(file: string, entries: readonly Entry[]): number {
  const temp = `${file}.tmp`
  fs.rmSync(temp, { force: true })
  const n = appendWaiting(temp, entries)
  fs.renameSync(temp, file)
  return n
}

/** Remove it, unless it has grown past what this run knows of: another harNES has put its own there. */
export function removeWaiting(file: string, known: number): boolean {
  if ((lstat(file)?.size ?? 0) > known) return false
  fs.rmSync(file, { force: true })
  return true
}

// --- room for one last save --------------------------------------------------------

const RESERVE = 1 << 20

/** A megabyte kept back, so that a full disk still has room for what is waiting at quit. */
export function keepReserve(file: string): void {
  const at = path.join(path.dirname(file), 'reserve')
  if (lstat(at)) return
  try {
    // Not zeros: a file system may store those as nothing.
    fs.writeFileSync(at, Buffer.alloc(RESERVE, 0x71), { flag: 'wx', mode: 0o600 })
  } catch {
    fs.rmSync(at, { force: true })
  }
}

export function spendReserve(file: string): boolean {
  const at = path.join(path.dirname(file), 'reserve')
  if (!lstat(at)) return false
  fs.rmSync(at, { force: true })
  return true
}
