/**
 * The hired feature's reads of the disk and the process table, apart from
 * its logic (main.ts) so a test can point them at a folder of its own.
 * Read-only on every Codex and Claude file; the only writes are its own
 * checkpoints and header cache under the cache folder it is given.
 */

import { Decompress } from 'fzstd'
import crypto from 'node:crypto'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { loadCheckpoint, saveCheckpoint, type FileIdentity } from '../../main/checkpoint'
import { boundedListing } from '../../main/listing'
import { procHealth } from '../../main/procHealth'

export type { FileIdentity }

export interface RolloutFile {
  /** Only its compressed copy is there (`<file>.zst`). */
  packed?: boolean
  file: string
  size: number
  mtimeMs: number
  /** Its identity, when the listing read it: a header kept for another file at this path is not this one's. */
  dev?: number
  ino?: number
}

/** A Codex record's header (`session_meta`): who, where, when. Never changes once written. */
export interface RolloutHead {
  id: string
  cwd: string
  startedAt: number | null
  originator: string | null
}

const CHUNK = 1024 * 1024

/** How much of a file's start and of the bytes before an offset its print covers (main/recordFile printBefore). */
const PRINT_BYTES = 4096

/** printBefore's hash, from the first bytes of a file and the bytes just before `offset`; null when either is short. */
export function printFrom(head: Buffer, tail: Buffer, offset: number): string | null {
  const length = Math.min(offset, PRINT_BYTES)
  if (head.length < length || tail.length < length) return null
  return crypto.createHash('sha1').update(head.subarray(0, length)).update(tail.subarray(tail.length - length)).digest('hex')
}

/**
 * HAND OVER EVERY WHOLE LINE in [start, end), as bytes with its offset; `end`
 * null reads to the end of the file. A line whose newline is not before `end`
 * is left for the next read. Returns the offset just after the last whole
 * line handed over (`start` when there was none). Throws when unreadable.
 *
 * THE READ-TIME PRINT: the identity handed to `onId` gains, once the
 * read is over, `print` and `printAt` - printBefore at the offset returned,
 * taken from the bytes this read handed over and, before them, from this
 * descriptor. A checkpoint or a later look is certified against these, never
 * against what the file holds by then (a rewrite on the same inode).
 */
export async function scanLines(
  file: string,
  start: number,
  end: number | null,
  visit: (line: Buffer, offset: number) => void,
  /** Told the identity (device, inode) of the file actually read, before any line; its print is filled in when the read ends. */
  onId?: (id: FileIdentity) => void,
): Promise<number> {
  if (end !== null && end <= start) return start
  let pos = start
  let pending: Buffer[] = []
  let pendingLen = 0
  // One descriptor: its identity is the identity of the bytes read.
  const handle = await fsp.open(file, 'r')
  const st = await handle.stat().catch(async (err) => {
    await handle.close().catch(() => {})
    throw err
  })
  const id: FileIdentity = { dev: st.dev, ino: st.ino }
  onId?.(id)
  // What comes before `start`, from this descriptor: the file's first bytes and the last before `start`.
  const prior = await priorBytes(handle, start)
  let head = prior.head
  let tail = prior.tail
  const feed = (bufs: Buffer[]) => {
    const consumed = bufs.length === 1 ? bufs[0]! : Buffer.concat(bufs)
    if (head.length < PRINT_BYTES) head = Buffer.concat([head, consumed.subarray(0, PRINT_BYTES - head.length)])
    tail = Buffer.concat([tail, consumed.subarray(Math.max(0, consumed.length - PRINT_BYTES))])
    if (tail.length > PRINT_BYTES) tail = tail.subarray(tail.length - PRINT_BYTES)
  }
  const stream = handle.createReadStream({ start, ...(end !== null ? { end: end - 1 } : {}), highWaterMark: CHUNK, autoClose: true })
  for await (const raw of stream) {
    let chunk = raw as Buffer
    const carried = pending
    let at = 0
    for (;;) {
      const nl = chunk.indexOf(0x0a, at)
      if (nl < 0) break
      const piece = chunk.subarray(at, nl)
      const line = pendingLen ? Buffer.concat([...pending, piece]) : piece
      visit(line, pos)
      pos += line.length + 1
      pending = []
      pendingLen = 0
      at = nl + 1
    }
    // The bytes handed over from this chunk (and what was carried into its first line).
    if (at > 0) feed([...carried, chunk.subarray(0, at)])
    if (at < chunk.length) {
      chunk = chunk.subarray(at)
      pending.push(chunk)
      pendingLen += chunk.length
    }
  }
  id.print = prior.ok ? printFrom(head, tail, pos) : null
  id.printAt = pos
  return pos
}

/** The bytes a print at or after `start` needs from before it: the file's first and the last PRINT_BYTES before `start`. */
async function priorBytes(handle: fsp.FileHandle, start: number): Promise<{ head: Buffer; tail: Buffer; ok: boolean }> {
  const len = Math.min(start, PRINT_BYTES)
  if (len === 0) return { head: Buffer.alloc(0), tail: Buffer.alloc(0), ok: true }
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

/** The first `bytes` of a file as text ('' when unreadable). */
export async function readHeadText(file: string, bytes: number): Promise<string> {
  let handle: fsp.FileHandle | null = null
  try {
    handle = await fsp.open(file, 'r')
    const buf = Buffer.alloc(bytes)
    const { bytesRead } = await handle.read(buf, 0, bytes, 0)
    return buf.subarray(0, bytesRead).toString('utf8')
  } catch {
    return ''
  } finally {
    await handle?.close().catch(() => {})
  }
}

/**
 * A header not readable yet: its first line is not whole (Codex is still
 * writing it), or the file could not be read. Looked at again later; never
 * kept as "not a record".
 */
export const PARTIAL = 'partial'

/** A record's first line as its header; null when it is not one. */
function headIn(line: string): RolloutHead | null {
  try {
    const o = JSON.parse(line) as Record<string, unknown>
    if (o['type'] !== 'session_meta') return null
    const p = (o['payload'] ?? {}) as Record<string, unknown>
    if (typeof p['id'] !== 'string') return null
    const t = typeof p['timestamp'] === 'string' ? Date.parse(p['timestamp']) : NaN
    return {
      id: (p['id'] as string).toLowerCase(),
      cwd: typeof p['cwd'] === 'string' ? p['cwd'] : '',
      startedAt: Number.isFinite(t) ? t : null,
      originator: typeof p['originator'] === 'string' ? p['originator'] : null,
    }
  } catch {
    return null
  }
}

/**
 * A record's header: its first line. It carries Codex's whole instructions
 * (30KB and more), so it is read in growing steps until its newline. Null
 * only when that whole first line is not a Codex header; PARTIAL when there
 * is no whole first line yet, or the file could not be read.
 */
export async function readRolloutHead(file: string): Promise<RolloutHead | null | typeof PARTIAL> {
  for (const bytes of [64 * 1024, 512 * 1024, 4 * 1024 * 1024]) {
    let text: string
    try {
      text = await readHeadStrict(file, bytes)
    } catch {
      return PARTIAL
    }
    const nl = text.indexOf('\n')
    if (nl < 0 && text.length >= bytes - 4) continue
    // No newline yet: the first line is still being written.
    if (nl < 0) return PARTIAL
    return headIn(text.slice(0, nl))
  }
  // A first line longer than 4 MiB: not a header this reader can use.
  return null
}

/** The first `bytes` of a file as text; throws when it cannot be read. */
async function readHeadStrict(file: string, bytes: number): Promise<string> {
  const handle = await fsp.open(file, 'r')
  try {
    const buf = Buffer.alloc(bytes)
    const { bytesRead } = await handle.read(buf, 0, bytes, 0)
    return buf.subarray(0, bytesRead).toString('utf8')
  } finally {
    await handle.close().catch(() => {})
  }
}

/** `len` bytes of a file from `start`, or null when unreadable. */
export async function readSlice(file: string, start: number, len: number): Promise<Buffer | null> {
  let handle: fsp.FileHandle | null = null
  try {
    handle = await fsp.open(file, 'r')
    const buf = Buffer.alloc(len)
    const { bytesRead } = await handle.read(buf, 0, len, start)
    return buf.subarray(0, bytesRead)
  } catch {
    return null
  } finally {
    await handle?.close().catch(() => {})
  }
}

/** The first time a transcript states (`"timestamp":"…"` in its first 64KB), or null. */
export async function firstTimeIn(file: string): Promise<number | null> {
  const m = /"timestamp":"([^"]+)"/.exec(await readHeadText(file, 64 * 1024))
  const t = m ? Date.parse(m[1]!) : NaN
  return Number.isFinite(t) ? t : null
}

const pad = (n: number) => String(n).padStart(2, '0')

/** `<root>/YYYY/MM/DD` for a moment, in local time: the folder Codex files a record started then under. */
export function dayDir(root: string, t: number): string {
  const d = new Date(t)
  return path.join(root, String(d.getFullYear()), pad(d.getMonth() + 1), pad(d.getDate()))
}

/** Midnight, local, of a moment's day. */
export function dayStart(t: number): number {
  const d = new Date(t)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

/** Decoded size a compressed record may reach. */
const PACKED_MAX = 1024 ** 3

/**
 * CODEX'S COMPRESSED RECORDS (`rollout-….jsonl.zst`, about a week after last use),
 * decoded a chunk at a time with the board given a turn between chunks. In
 * JavaScript (fzstd): Electron 33's Node has no zstd. `visit` returning false stops.
 */
async function eachPackedLine(file: string, visit: (line: Buffer, offset: number) => boolean | void): Promise<'read' | 'none' | 'failed'> {
  let handle: fsp.FileHandle
  try {
    handle = await fsp.open(`${file}.zst`, 'r')
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ENOENT' ? 'none' : 'failed'
  }
  let rest: Buffer[] = []
  let at = 0
  let size = 0
  let stop = false
  const take = (data: Uint8Array) => {
    let chunk = Buffer.from(data)
    size += chunk.length
    if (size > PACKED_MAX) throw new Error('too large')
    for (let nl = chunk.indexOf(0x0a); nl >= 0 && !stop; nl = chunk.indexOf(0x0a)) {
      const line = Buffer.concat([...rest, chunk.subarray(0, nl)])
      rest = []
      chunk = chunk.subarray(nl + 1)
      if (visit(line, at) === false) stop = true
      at += line.length + 1
    }
    if (chunk.length) rest.push(chunk)
  }
  try {
    const z = new Decompress(take)
    const buf = Buffer.alloc(CHUNK)
    while (!stop) {
      const { bytesRead } = await handle.read(buf, 0, buf.length)
      z.push(new Uint8Array(buf.subarray(0, bytesRead)), bytesRead === 0)
      if (bytesRead === 0) break
      await new Promise((r) => setImmediate(r))
    }
    const last = Buffer.concat(rest)
    if (!stop && last.length) visit(last, at)
    return 'read'
  } catch {
    return stop ? 'read' : 'failed'
  } finally {
    await handle.close().catch(() => {})
  }
}

export async function scanPacked(file: string, visit: (line: Buffer, offset: number) => void): Promise<{ mtimeMs: number } | 'none' | 'failed'> {
  const got = await eachPackedLine(file, visit)
  if (got !== 'read') return got
  const st = await fsp.stat(`${file}.zst`).catch(() => null)
  return st ? { mtimeMs: st.mtimeMs } : 'failed'
}

/** A compressed record's header. PARTIAL: it could not be read this time. */
export async function readPackedHead(file: string): Promise<RolloutHead | null | typeof PARTIAL> {
  let head: RolloutHead | null = null
  const got = await eachPackedLine(file, (line) => {
    head = headIn(line.toString('utf8'))
    return false
  })
  return got === 'read' ? head : PARTIAL
}

async function listDay(dir: string): Promise<RolloutFile[] | null> {
  let names: string[]
  try {
    names = await fsp.readdir(dir)
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ENOENT' ? [] : null
  }
  const out: RolloutFile[] = []
  for (const n of names) {
    const packed = n.endsWith('.jsonl.zst')
    // A compressed record goes by the name it had; one still there plain is read plain.
    if (!n.startsWith('rollout-') || !(packed ? !names.includes(n.slice(0, -4)) : n.endsWith('.jsonl'))) continue
    const st = await fsp.stat(path.join(dir, n)).catch(() => null)
    if (st) out.push({ ...(packed ? { packed: true } : {}), file: path.join(dir, packed ? n.slice(0, -4) : n), size: st.size, mtimeMs: st.mtimeMs, dev: st.dev, ino: st.ino })
  }
  return out
}

/** Every record in the date folders from `since`'s day to `now`'s. Null when a folder could not be listed. */
export async function listDays(root: string, since: number, now: number): Promise<RolloutFile[] | null> {
  const out: RolloutFile[] = []
  const seen = new Set<string>()
  for (let t = dayStart(since); t <= now + 1; t += 86_400_000) {
    // Daylight saving makes a day 23 or 25 hours: step from noon.
    const dir = dayDir(root, t + 12 * 3_600_000)
    if (seen.has(dir)) continue
    seen.add(dir)
    const day = await listDay(dir)
    if (day === null) return null
    out.push(...day)
  }
  return out
}

/** The records in today's and yesterday's folders: where a new job's record appears. Null when a folder could not be listed. */
export async function listRecent(root: string, now: number): Promise<RolloutFile[] | null> {
  const out: RolloutFile[] = []
  for (const dir of new Set([dayDir(root, now), dayDir(root, now - 86_400_000)])) {
    const day = await listDay(dir)
    if (day === null) return null
    out.push(...day)
  }
  return out
}

/** Where a reader keeps its place: main/checkpoint, in a folder of the cache. */
export interface CheckpointStore {
  load<F>(source: string, kind: string, isFacts: (x: unknown) => x is F): Promise<{ through: number; facts: F } | null>
  /** `readId`: the identity of the file the facts were read from; nothing is saved if the path now names another. */
  save<F>(source: string, kind: string, through: number, facts: F, readId?: FileIdentity | null): Promise<unknown>
}

export function fileCheckpoints(dir: string): CheckpointStore {
  return {
    load: (source, kind, isFacts) => loadCheckpoint(dir, source, kind, isFacts).catch(() => null),
    save: (source, kind, through, facts, readId) => saveCheckpoint(dir, source, kind, through, facts, readId).catch(() => false),
  }
}

/** The file a header was read from: its size, last write and identity then (`dev:ino`, null when unknown). */
export interface HeadVersion {
  size: number
  mtimeMs: number
  id: string | null
}

/** A header kept, with the version of the file it was read from (null: kept by an older build, version not known). */
export interface HeadEntry {
  head: RolloutHead | null
  ver: HeadVersion | null
}

/**
 * The header cache: every record's header read once, and kept with the file
 * version it was read from, so another file at the path, or (for "not a
 * record") any change, reads it again. A torn file reads as empty.
 */
export interface HeadCache {
  load(): Promise<Record<string, HeadEntry>>
  save(heads: Record<string, HeadEntry>): Promise<void>
}

const isVersion = (v: unknown): v is HeadVersion => {
  const o = (v ?? {}) as Record<string, unknown>
  return typeof o['size'] === 'number' && typeof o['mtimeMs'] === 'number' && (o['id'] === null || typeof o['id'] === 'string')
}

/** A saved cache as entries: v2 as written, v1 (headers only) with no version. */
export function cleanHeadCache(raw: unknown): Record<string, HeadEntry> {
  const o = (raw ?? {}) as { v?: unknown; heads?: unknown }
  if (!o.heads || typeof o.heads !== 'object') return {}
  const out: Record<string, HeadEntry> = {}
  for (const [f, x] of Object.entries(o.heads as Record<string, unknown>)) {
    if (o.v === 1) out[f] = { head: (x as RolloutHead | null) ?? null, ver: null }
    else if (o.v === 2 && x && typeof x === 'object') {
      const e = x as Record<string, unknown>
      out[f] = { head: (e['head'] as RolloutHead | null) ?? null, ver: isVersion(e['ver']) ? e['ver'] : null }
    }
  }
  return out
}

export function fileHeadCache(file: string): HeadCache {
  return {
    async load() {
      try {
        return cleanHeadCache(JSON.parse(await fsp.readFile(file, 'utf8')))
      } catch {
        return {}
      }
    },
    async save(heads) {
      const temp = `${file}.${process.pid}.tmp`
      try {
        await fsp.mkdir(path.dirname(file), { recursive: true })
        await fsp.writeFile(temp, JSON.stringify({ v: 2, heads }))
        await fsp.rename(temp, file)
      } catch {
        await fsp.rm(temp, { force: true }).catch(() => {})
      }
    },
  }
}

/** One at a time of each kind, killed at its limit (main/listing). */
function lsof(kind: string, args: string[]): Promise<string[] | null> {
  const began = performance.now()
  return boundedListing('/usr/sbin/lsof', args, { kind, limitMs: 45_000, told: (ok) => procHealth.note(`files:${kind}`, ok, performance.now() - began) })
}

/**
 * THE CODEX RECORDS EACH PROCESS HOLDS OPEN FOR WRITING: a `codex exec` keeps
 * its record open for writing while it runs (checked 2026-12-11), which is how
 * a record is tied to the process writing it. Only a descriptor opened for
 * writing counts (lsof access `w` or `u`): a process reading a record (a
 * viewer, `tail`, another Codex resuming it read-only) is not its writer.
 * Null when the listing failed: that says nothing either way.
 */
export async function openRollouts(pids: readonly number[]): Promise<Map<number, string[]> | null> {
  if (pids.length === 0) return new Map()
  const lines = await lsof('codex-records', ['-b', '-w', '-nP', '-Fpan', '-p', pids.join(',')])
  if (lines === null) return null
  return writableRollouts(lines)
}

/** Parse `lsof -F pan` lines: each process's rollout files held with access w or u. */
export function writableRollouts(lines: readonly string[]): Map<number, string[]> {
  const out = new Map<number, string[]>()
  let pid = 0
  let access = ''
  for (const l of lines) {
    if (l.startsWith('p')) {
      pid = Number(l.slice(1))
      access = ''
    } else if (l.startsWith('f')) access = ''
    else if (l.startsWith('a')) access = l.slice(1)
    else if (l.startsWith('n') && pid && (access === 'w' || access === 'u') && /\/rollout-[^/]*\.jsonl$/.test(l)) {
      out.set(pid, [...(out.get(pid) ?? []), l.slice(1)])
    }
  }
  return out
}

/** Where each of these processes' stdout (`1`) goes. */
export async function stdoutOf(pids: readonly number[]): Promise<Map<number, string>> {
  const out = new Map<number, string>()
  if (pids.length === 0) return out
  let pid = 0
  for (const l of (await lsof('codex-output', ['-b', '-w', '-nP', '-a', '-d', '1', '-Fpn', '-p', pids.join(',')])) ?? []) {
    if (l.startsWith('p')) pid = Number(l.slice(1))
    else if (l.startsWith('n') && pid) out.set(pid, l.slice(1))
  }
  return out
}
