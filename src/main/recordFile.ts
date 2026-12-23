/**
 * Reading an append-only record from where we last stopped.
 *
 * Offsets are in BYTES and only ever land just after a newline, so a character
 * split across two chunks, or a line still being written, is never decoded early.
 */

import crypto from 'node:crypto'
import fsp from 'node:fs/promises'

const CHUNK_BYTES = 256 * 1024
const PRINT_BYTES = 4096

export interface LinesRead {
  /** The offset just after the last whole line handed over. */
  end: number
  /** Whatever came after it, with no newline yet. */
  rest: Buffer
  /**
   * THE FILE THAT WAS ACTUALLY READ: device and inode of the descriptor the
   * lines came from, and its size when opened. A checkpoint is bound to this,
   * never to whatever the path names by the time it is saved.
   */
  id: { dev: number; ino: number; print?: string | null; printAt?: number }
  size: number
}

/**
 * Hand over every whole line from `start`. Throws if the file cannot be read.
 * `limit`: read at most that many bytes past `start` (a page), so one cold
 * read of an 845 MB transcript never holds a reading pass up; `end` then says
 * how far it got and the next read carries on from there.
 */
export async function readLinesFrom(file: string, start: number, visit: (line: string) => void, opts: { limit?: number } = {}): Promise<LinesRead> {
  let end = start
  let pending: Buffer[] = []
  const handle = await fsp.open(file, 'r')
  try {
    const st = await handle.stat()
    const limit = opts.limit !== undefined && Number.isFinite(opts.limit) && opts.limit > 0 ? opts.limit : null
    // THE PRINT OF WHAT WAS REDUCED (printBefore at `end`), from the bytes this
    // read handed over and, before them, from this descriptor: a checkpoint is
    // certified against these, never against what the file holds by the time
    // it is saved (2026-12-11 review: truncated and regrown in place).
    const prior = await priorBytes(handle, start)
    let head = prior.head
    let tail = prior.tail
    const stream = handle.createReadStream({ start, highWaterMark: CHUNK_BYTES, autoClose: false, ...(limit !== null ? { end: start + limit - 1 } : {}) })
    for await (const raw of stream) {
      const chunk = raw as Buffer
      const newline = chunk.lastIndexOf(0x0a)
      if (newline < 0) {
        pending.push(chunk)
        continue
      }
      const consumed = Buffer.concat([...pending, chunk.subarray(0, newline + 1)])
      const whole = consumed.subarray(0, consumed.length - 1)
      end += consumed.length
      if (head.length < PRINT_BYTES) head = Buffer.concat([head, consumed.subarray(0, PRINT_BYTES - head.length)])
      tail = Buffer.concat([tail, consumed.subarray(Math.max(0, consumed.length - PRINT_BYTES))])
      if (tail.length > PRINT_BYTES) tail = tail.subarray(tail.length - PRINT_BYTES)
      pending = newline + 1 < chunk.length ? [chunk.subarray(newline + 1)] : []
      for (const line of whole.toString('utf8').split('\n')) visit(line)
    }
    const print = prior.ok ? printFrom(head, tail, end) : null
    return { end, rest: Buffer.concat(pending), id: { dev: st.dev, ino: st.ino, print, printAt: end }, size: st.size }
  } finally {
    await handle.close().catch(() => {})
  }
}

/**
 * A hash of how a file starts and of the bytes just before an offset: how a later
 * read tells that the file it stopped partway through is still the same file, and
 * was only added to. Null if those bytes cannot be read, as when the file is now
 * shorter than the offset.
 *
 * A CHECK, NOT A PROOF. It catches a file replaced or cut short. It would miss an
 * edit to the middle of a file that kept its length and both ends, and hashing the
 * whole file to catch that is the read this exists to avoid. Agents only ever
 * append to these records.
 */
export async function printBefore(file: string, offset: number): Promise<string | null> {
  let handle: fsp.FileHandle | null = null
  try {
    handle = await fsp.open(file, 'r')
    return await printOf(handle, offset)
  } catch {
    return null
  } finally {
    await handle?.close().catch(() => {})
  }
}

/** The bytes a print at or after `start` needs from before it: the file's first and the last PRINT_BYTES before `start`. */
async function priorBytes(handle: fsp.FileHandle, start: number): Promise<{ head: Buffer; tail: Buffer; ok: boolean }> {
  const len = Math.min(start, PRINT_BYTES)
  try {
    const head = Buffer.alloc(len)
    const tail = Buffer.alloc(len)
    const a = await handle.read(head, 0, len, 0)
    const b = await handle.read(tail, 0, len, start - len)
    return { head, tail, ok: a.bytesRead === len && b.bytesRead === len }
  } catch {
    return { head: Buffer.alloc(0), tail: Buffer.alloc(0), ok: false }
  }
}

/** printBefore's hash, from the first bytes of a file and the bytes just before `offset`. */
function printFrom(head: Buffer, tail: Buffer, offset: number): string | null {
  const length = Math.min(offset, PRINT_BYTES)
  if (head.length < length || tail.length < length) return null
  return crypto.createHash('sha1').update(head.subarray(0, length)).update(tail.subarray(tail.length - length)).digest('hex')
}

/** printBefore, of a file already open: the print and the identity then come from one descriptor. */
export async function printOf(handle: fsp.FileHandle, offset: number): Promise<string | null> {
  const length = Math.min(offset, PRINT_BYTES)
  try {
    const hash = crypto.createHash('sha1')
    for (const at of [0, offset - length]) {
      const buf = Buffer.alloc(length)
      const { bytesRead } = await handle.read(buf, 0, length, at)
      if (bytesRead !== length) return null
      hash.update(buf)
    }
    return hash.digest('hex')
  } catch {
    return null
  }
}

// --- the file seam ----------------------------------------------------

/** What a reader needs of a file's stat: its size, last write, and identity (device and inode). */
export interface SourceStat {
  size: number
  mtimeMs: number
  dev: number
  ino: number
}

/**
 * HOW A READER REACHES THE FILES IT FOLLOWS. The disk by default (`diskFiles`);
 * a replay hands in a view that
 * stops every file at the size it had at a recorded moment, so the same code
 * reads the board as it stood then.
 */
export interface SourceFiles {
  /** Null when it is not there; throws when it is there and cannot be looked at. */
  stat(file: string): Promise<SourceStat | null>
  /** Bytes [start, end) of the file, never past its size; with the stat they were read under. Null when it is not there. */
  readRange(file: string, start: number, end: number): Promise<{ bytes: Buffer; stat: SourceStat } | null>
  /** As readLinesFrom: every whole line from `start` (at most `limit` bytes). Throws when it cannot be read. */
  linesFrom(file: string, start: number, visit: (line: string) => void, opts?: { limit?: number }): Promise<LinesRead>
}

/** The SessionWatcher's whole seam: the files above, and the folders and small files beside them. */
export interface WatcherFiles extends SourceFiles {
  /** A folder's names; throws (code ENOENT) when it is not there. */
  readdir(dir: string): Promise<string[]>
  /** A small file whole (a helper's meta); throws when it cannot be read. */
  readText(file: string): Promise<string>
  /** Is anything at this path (a file that cannot be stat'ed may still be there)? */
  exists(file: string): Promise<boolean>
}

const statOf = (st: { size: number; mtimeMs: number; dev: number; ino: number }): SourceStat => ({ size: st.size, mtimeMs: st.mtimeMs, dev: st.dev, ino: st.ino })

export const diskFiles: WatcherFiles = {
  stat: async (file) => {
    try {
      return statOf(await fsp.stat(file))
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return null
      throw err
    }
  },
  readRange: async (file, start, end) => {
    let handle: fsp.FileHandle | null = null
    try {
      handle = await fsp.open(file, 'r')
      const st = statOf(await handle.stat())
      const to = Math.min(end, st.size)
      if (to <= start) return { bytes: Buffer.alloc(0), stat: st }
      const buf = Buffer.alloc(to - start)
      const { bytesRead } = await handle.read(buf, 0, buf.length, start)
      return { bytes: buf.subarray(0, bytesRead), stat: st }
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return null
      throw err
    } finally {
      await handle?.close().catch(() => {})
    }
  },
  linesFrom: (file, start, visit, opts) => readLinesFrom(file, start, visit, opts ?? {}),
  readdir: (dir) => fsp.readdir(dir),
  readText: (file) => fsp.readFile(file, 'utf8'),
  exists: async (file) => (await fsp.lstat(file).catch(() => null)) !== null,
}

/**
 * printBefore through a seam: the same hash, from two range reads that must
 * come from one file (same identity). Null when the bytes cannot be read.
 */
export async function printVia(files: SourceFiles, file: string, offset: number): Promise<{ print: string; stat: SourceStat } | null> {
  const length = Math.min(offset, PRINT_BYTES)
  try {
    const hash = crypto.createHash('sha1')
    let stat: SourceStat | null = null
    for (const at of [0, offset - length]) {
      const r = await files.readRange(file, at, at + length)
      if (!r || r.bytes.length !== length) return null
      if (stat && (stat.dev !== r.stat.dev || stat.ino !== r.stat.ino)) return null
      stat = r.stat
      hash.update(r.bytes)
    }
    return stat ? { print: hash.digest('hex'), stat } : null
  } catch {
    return null
  }
}
