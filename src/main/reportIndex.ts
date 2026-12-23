/**
 * WHERE EACH ATTEMPT OF A HELPER'S RECORD IS ASKED AND ANSWERED.
 *
 * RESULT and TASK read the attempt shown: the delivery row that starts it,
 * and its latest text or handback. Those rows can be anywhere: a working helper wrote its latest
 * text 10 MB before the end, a killed one 2.6 MB before; a fixed tail window said
 * "Nothing written yet." and the open marked the attempt read. And a first
 * open scanned the whole record for deliveries on the click, and a record can be hundreds of MB.
 *
 * So each record's rows are indexed by byte range as they are read: the
 * delivery rows (core/subagents isWake), and for each the newest assistant
 * row with text and the newest with a handback call after it. The index is
 * built off the click (the cold scan feeds it, the watcher's forward reads
 * extend it, a background pass builds what is missing), kept in a checkpoint
 * of its own, and an open reads exactly the rows it shows. Every row read by
 * its offset is checked to still be the row indexed; a mismatch drops the
 * index and the panel says the record is still being read.
 */
import crypto from 'node:crypto'
import path from 'node:path'
import { ASKED_WHOLE_MAX, HANDBACK_TOOL, finalMessage, isWake, requestText } from '@core/subagents'
import { loadCheckpoint, saveCheckpoint } from './checkpoint'
import { log } from './log'
import { printVia, type SourceFiles, type SourceStat } from './recordFile'
import type { ReportStatus } from '@shared/ipc'

export const REPORT_FACTS = 'helper-report-v1'
/** A range the scan reads at once. */
const CHUNK = 8 * 1024 * 1024
/** Growth read inline on an open (a live TASK follows a few seconds of writing); more is built off the click. */
export const INLINE_BYTES = 4 * 1024 * 1024

const USER_ROW = Buffer.from('"type":"user"')
const TOOL_RESULT = Buffer.from('"type":"tool_result"')
const FORK_LAUNCH = Buffer.from('<fork-boilerplate>')
const ASSISTANT_ROW = Buffer.from('"type":"assistant"')
const TEXT_BLOCK = Buffer.from('"type":"text"')
const HANDBACK_CALL = Buffer.from(`"name":"${HANDBACK_TOOL}"`)

export type Range = [number, number]
/** One delivery row, and the newest answer rows after it until the next delivery. */
export interface IndexedDelivery {
  uuid: string | null
  /** Its byte range. */
  row: Range
  /** The row is a fork's launch: the rows before it are copied context. */
  fork: boolean
  text: Range | null
  handback: Range | null
}
export interface ReportIndex {
  deliveries: IndexedDelivery[]
}
export interface IndexState {
  index: ReportIndex
  through: number
  dev: number
  ino: number
  /**
   * THE BYTES THE INDEX WAS BUILT FROM: the print (recordFile
   * printVia) of [0, through) as the scan itself read it, never taken after.
   * Checked before the index is reused and before it is saved, so a
   * same-size rewrite on the same inode is never answered from the old rows.
   */
  print: string | null
}

function isRange(x: unknown): x is Range {
  return Array.isArray(x) && x.length === 2 && Number.isSafeInteger(x[0]) && Number.isSafeInteger(x[1])
}
function isReportIndex(x: unknown): x is ReportIndex {
  if (!x || typeof x !== 'object' || !Array.isArray((x as ReportIndex).deliveries)) return false
  return (x as ReportIndex).deliveries.every((d) => !!d && typeof d === 'object' && (d.uuid === null || typeof d.uuid === 'string') && isRange(d.row)
    && typeof d.fork === 'boolean' && (d.text === null || isRange(d.text)) && (d.handback === null || isRange(d.handback)))
}

function parse(line: Buffer): Record<string, unknown> | null {
  try {
    const v = JSON.parse(line.toString('utf8'))
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : null
  } catch {
    return null
  }
}

function blocks(entry: Record<string, unknown>): Record<string, unknown>[] {
  const msg = entry['message']
  const content = msg && typeof msg === 'object' ? (msg as Record<string, unknown>)['content'] : null
  return Array.isArray(content) ? content.filter((b): b is Record<string, unknown> => !!b && typeof b === 'object') : []
}
/** An assistant row holding text an answer can be (finalMessage's rule). */
export function hasText(entry: Record<string, unknown>): boolean {
  return entry['type'] === 'assistant' && blocks(entry).some((b) => b['type'] === 'text' && typeof b['text'] === 'string' && b['text'].trim() !== '')
}
/** An assistant row holding a handback call with a message (finalMessage's rule). */
export function hasHandback(entry: Record<string, unknown>): boolean {
  return entry['type'] === 'assistant' && blocks(entry).some((b) => {
    if (b['type'] !== 'tool_use' || b['name'] !== HANDBACK_TOOL) return false
    const input = b['input']
    const m = input && typeof input === 'object' ? (input as Record<string, unknown>)['message'] : null
    return typeof m === 'string' && m.trim() !== ''
  })
}
function isForkRow(entry: Record<string, unknown>): boolean {
  return blocks(entry).some((b) => b['type'] === 'text' && typeof b['text'] === 'string' && (b['text'] as string).trimStart().startsWith('<fork-boilerplate>'))
}

/**
 * THE ROWS AS THEY GO BY: fed every complete line of a range, in order, with
 * its byte offset. Only a line that can be a delivery or an answer is decoded.
 */
export class IndexBuilder {
  constructor(readonly index: ReportIndex = { deliveries: [] }) {}

  /** Whether the line can matter, by its bytes alone (no decoding). */
  static wants(line: Buffer): boolean {
    if (line.indexOf(USER_ROW) >= 0) return line.indexOf(TOOL_RESULT) < 0 || line.indexOf(FORK_LAUNCH) >= 0
    return line.indexOf(ASSISTANT_ROW) >= 0 && (line.indexOf(TEXT_BLOCK) >= 0 || line.indexOf(HANDBACK_CALL) >= 0)
  }

  /** A line `wants` took, at byte `at`; `entry` when the caller has decoded it already. */
  take(line: Buffer, at: number, entry: Record<string, unknown> | null = parse(line)): void {
    if (!entry) return
    const range: Range = [at, at + line.length + 1]
    if (entry['type'] === 'user') {
      if (!isWake(entry)) return
      this.index.deliveries.push({ uuid: typeof entry['uuid'] === 'string' ? (entry['uuid'] as string) : null, row: range, fork: isForkRow(entry), text: null, handback: null })
      return
    }
    const last = this.index.deliveries[this.index.deliveries.length - 1]
    if (!last) return
    if (hasText(entry)) last.text = range
    if (hasHandback(entry)) last.handback = range
  }
}

/** One run of a helper, by its own record. `lastAt`: when it handed back or last said something. */
export interface HelperRun {
  attempt: string
  at: number | null
  done?: boolean
  lastAt?: number | null
}

const rowTime = (row: Record<string, unknown> | null): number | null => {
  const at = typeof row?.['timestamp'] === 'string' ? Date.parse(row['timestamp']) : NaN
  return Number.isFinite(at) ? at : null
}

/** The attempts of an index: from a fork's last launch row on, as core/subagents attemptStarts takes them. */
export function attemptsOf(index: ReportIndex): IndexedDelivery[] {
  let from = 0
  index.deliveries.forEach((d, i) => { if (d.fork) from = i })
  return index.deliveries.slice(from)
}

/** Scan [from, to) of a record into `b`. Returns where complete lines end, or null when the file changed under it. */
export async function scanInto(files: SourceFiles, file: string, from: number, to: number, id: { dev: number; ino: number }, b: IndexBuilder, taker?: PrintTaker): Promise<number | null> {
  let pos = from
  let carry: Buffer = Buffer.alloc(0)
  let carryAt = from
  while (pos < to) {
    const r = await files.readRange(file, pos, Math.min(to, pos + CHUNK))
    if (!r || r.bytes.length === 0) return null
    if (r.stat.dev !== id.dev || r.stat.ino !== id.ino) return null
    pos += r.bytes.length
    const chunk = carry.length ? Buffer.concat([carry, r.bytes]) : r.bytes
    let at = 0
    for (;;) {
      const nl = chunk.indexOf(0x0a, at)
      if (nl < 0) break
      const line = chunk.subarray(at, nl)
      if (IndexBuilder.wants(line)) b.take(line, carryAt + at)
      at = nl + 1
    }
    taker?.push(chunk.subarray(0, at))
    carry = Buffer.from(chunk.subarray(at))
    carryAt += at
  }
  return carryAt
}

/** Where the index checkpoints live: a folder of their own, beside the helpers' facts. */
export function reportDir(childDir: string | null): string | null {
  return childDir ? path.join(childDir, 'reports') : null
}

export async function loadReportIndex(dir: string, file: string, files: SourceFiles, seam?: SourceFiles): Promise<IndexState | null> {
  const c = await loadCheckpoint(dir, file, REPORT_FACTS, isReportIndex, seam)
  if (!c) return null
  // The checkpoint's print was checked against the file by the load; it is kept with the index.
  const p = await printVia(files, file, c.through).catch(() => null)
  if (!p || p.stat.dev !== c.id.dev || p.stat.ino !== c.id.ino) return null
  return { index: c.facts, through: c.through, dev: c.id.dev, ino: c.id.ino, print: p.print }
}

/**
 * Kept only with the print its scan took, and only while the file still
 * prints so: a rewrite during or after the scan is not saved.
 */
export async function saveReportIndex(dir: string, file: string, s: IndexState, files: SourceFiles, seam?: SourceFiles): Promise<boolean> {
  if (s.through <= 0 || s.print === null) return false
  const p = await printVia(files, file, s.through).catch(() => null)
  if (!p || p.stat.dev !== s.dev || p.stat.ino !== s.ino || p.print !== s.print) return false
  await saveCheckpoint(dir, file, REPORT_FACTS, s.through, s.index, { dev: s.dev, ino: s.ino, print: s.print, printAt: s.through }, seam)
  return true
}

/** recordFile's PRINT_BYTES: the print is the sha1 of the first and the last this many bytes before its offset. */
export const PRINT_BYTES = 4096

/**
 * THE PRINT OF WHAT A SCAN READ: fed the complete-line bytes a
 * scan reads, in order, it gives printVia's print at the scan's end from
 * those very bytes. A scan that starts part-way is handed the bytes before
 * it, read first and checked against the print the index already holds.
 */
export class PrintTaker {
  private constructor(private head: Buffer, private tail: Buffer, private at: number) {}

  static fresh(): PrintTaker {
    return new PrintTaker(Buffer.alloc(0), Buffer.alloc(0), 0)
  }

  /** For a scan from `from`: the bytes before it, which must still print as `print`; null when they do not. */
  static async before(files: SourceFiles, file: string, from: number, id: { dev: number; ino: number }, print: string | null): Promise<PrintTaker | null> {
    if (from === 0) return PrintTaker.fresh()
    if (print === null) return null
    const len = Math.min(from, PRINT_BYTES)
    const h = await files.readRange(file, 0, len)
    const t = await files.readRange(file, from - len, from)
    if (!h || !t || h.bytes.length !== len || t.bytes.length !== len) return null
    for (const r of [h, t]) if (r.stat.dev !== id.dev || r.stat.ino !== id.ino) return null
    const taker = new PrintTaker(Buffer.from(h.bytes), Buffer.from(t.bytes), from)
    return taker.print() === print ? taker : null
  }

  /** The next bytes, which start where the last ended. */
  push(bytes: Buffer): void {
    if (bytes.length === 0) return
    if (this.head.length < PRINT_BYTES) this.head = Buffer.concat([this.head, bytes.subarray(0, PRINT_BYTES - this.head.length)])
    const t = this.tail.length + bytes.length > PRINT_BYTES
      ? Buffer.concat([this.tail, bytes.subarray(Math.max(0, bytes.length - PRINT_BYTES))])
      : Buffer.concat([this.tail, bytes])
    this.tail = Buffer.from(t.subarray(Math.max(0, t.length - PRINT_BYTES)))
    this.at += bytes.length
  }

  /** printVia's print at the end of what was pushed. */
  print(): string | null {
    const len = Math.min(this.at, PRINT_BYTES)
    if (len <= 0 || this.head.length < len || this.tail.length < len) return null
    return crypto.createHash('sha1').update(this.head.subarray(0, len)).update(this.tail.subarray(this.tail.length - len)).digest('hex')
  }
}

/** What RESULT and TASK are given: the attempt's answer and request, or why they cannot be shown. */
export type ReportRead = { text: string | null; file: string | null; asked?: string | null; askedCut?: number; status?: ReportStatus }

function parseText(text: string): Record<string, unknown> | null {
  try {
    const v = JSON.parse(text)
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : null
  } catch {
    return null
  }
}

export interface ReaderOptions {
  /** Where its checkpoints go (reportDir); null keeps them in memory only. */
  dir: string | null
  /** A scan slot for a large range (watcher noticeScanSlot). */
  slot: () => Promise<() => void>
  /** A range at least this large takes a slot. */
  slotBytes: number
  /** The seam handed to checkpoints (none for the disk). */
  seam?: SourceFiles
}

/**
 * ONE REPORT READER PER PROFILE AND SESSION: every watcher made
 * for a session (the pane's own, a retired one, the one a DETACHED or OWNER
 * UNKNOWN click makes, a host re-check's) reaches the same reader, so an
 * index built for one click is there for the next, and a build is never
 * thrown away with the watcher that asked for it. Kept for the app's life;
 * an index is a few ranges per attempt.
 */
export class ReportReader {
  private indexes = new Map<string, IndexState>()
  private builds = new Map<string, Promise<void>>()
  private again = new Set<string>()
  /** Records whose index was found stale: their checkpoint is not trusted again until rebuilt. */
  private fresh = new Set<string>()

  constructor(private readonly files: SourceFiles, private opts: ReaderOptions) {}

  /** A later watcher with a checkpoint folder gives one to a reader made without. */
  adopt(dir: string | null): void {
    if (dir && !this.opts.dir) this.opts = { ...this.opts, dir }
  }

  /** The attempt's request and answer by the index's exact rows; see watcher readReport. */
  async read(file: string, attempt?: string | null): Promise<ReportRead> {
    try {
      const st = await this.files.stat(file)
      if (!st) return { text: null, file, asked: null, status: 'not-found' }
      const idx = await this.current(file, st)
      if (!idx) return { text: null, file, asked: null, status: 'pending' }
      const starts = attemptsOf(idx.index)
      // Named by its row's uuid; a round 10 or 11 name (its launch call) is the first attempt; none given, the newest.
      const i = attempt == null ? starts.length - 1
        : attempt.startsWith('tool:') ? 0
          : starts.findIndex((r) => r.uuid !== null && `uuid:${r.uuid}` === attempt)
      if (i < 0 || !starts[i]) return { text: null, file, asked: null, status: 'not-found' }
      const d = starts[i]!
      const row = await this.rowAt(file, d.row, idx)
      if (!row || row['type'] !== 'user' || (d.uuid !== null && row['uuid'] !== d.uuid)) return this.stale(file, idx)
      const answers: Record<string, unknown>[] = []
      for (const [range, check] of [[d.handback, hasHandback], [d.text, hasText]] as const) {
        if (!range) continue
        const e = await this.rowAt(file, range, idx)
        if (!e || !check(e)) return this.stale(file, idx)
        answers.push(e)
      }
      const whole = requestText(row, ASKED_WHOLE_MAX)
      const full = requestText(row, Number.MAX_SAFE_INTEGER)
      return {
        text: finalMessage(answers),
        file,
        asked: whole,
        ...(full && whole && full.length > whole.length ? { askedCut: full.length - whole.length } : {}),
      }
    } catch (err) {
      // GONE MID-READ is not found; any other failure is a record there that could not be read.
      return { text: null, file, asked: null, status: (err as NodeJS.ErrnoException)?.code === 'ENOENT' ? 'not-found' : 'unavailable' }
    }
  }

  /**
   * EVERY RUN THE RECORD HOLDS, oldest first, by the name a quest record knows it
   * by, and when it began. Null: still being read, or it could not be.
   */
  async runs(file: string): Promise<HelperRun[] | null> {
    try {
      const st = await this.files.stat(file)
      const idx = st ? await this.current(file, st) : null
      if (!idx) return null
      const out: HelperRun[] = []
      for (const d of attemptsOf(idx.index)) {
        if (d.uuid === null) continue
        const row = await this.rowAt(file, d.row, idx)
        if (!row || row['uuid'] !== d.uuid) return null
        // HOW IT ENDED, as far as its own rows say: it handed its result back, or its last word ended its turn.
        // Anything else was cut off after that word, nobody knows how.
        const handed = d.handback ? await this.rowAt(file, d.handback, idx) : null
        const last = handed ?? (d.text ? await this.rowAt(file, d.text, idx) : null)
        const stop = last && typeof last['message'] === 'object' ? (last['message'] as { stop_reason?: unknown } | null)?.stop_reason : null
        out.push({ attempt: `uuid:${d.uuid}`, at: rowTime(row), done: handed !== null || stop === 'end_turn', lastAt: rowTime(last) })
      }
      return out
    } catch {
      return null
    }
  }

  /** A scan that indexed the record on its way (watcher deliveriesBefore): kept unless one further is held. */
  seed(file: string, s: IndexState): void {
    const now = this.indexes.get(file)
    if (now && now.dev === s.dev && now.ino === s.ino && now.through >= s.through) return
    this.indexes.set(file, s)
  }

  /** Build or extend the index off the click, one pass per record at a time, large ranges taking a scan slot. */
  build(file: string): Promise<void> {
    const running = this.builds.get(file)
    // ASKED WHILE ONE RUNS: once it is done, one more pass reads what was written since it looked.
    if (running) {
      this.again.add(file)
      return running
    }
    const job = (async () => {
      try {
        const st = await this.files.stat(file)
        if (!st) return
        const s = await this.stateOf(file, st)
        if (s && s.through >= st.size) return
        const release = st.size - (s?.through ?? 0) > this.opts.slotBytes ? await this.opts.slot() : null
        try {
          await this.extend(file, st, s)
        } finally {
          release?.()
        }
      } catch (err) {
        log.once('warn', `report-index:${file}`, 'report-index-build-failed', { err: String(err) })
      } finally {
        this.builds.delete(file)
      }
      if (this.again.delete(file)) await this.build(file)
    })()
    this.builds.set(file, job)
    return job
  }

  /** One row by its byte range, decoded; null when it is not one whole JSON line there. */
  private async rowAt(file: string, [from, to]: Range, idx: IndexState): Promise<Record<string, unknown> | null> {
    const r = await this.files.readRange(file, from, to)
    if (!r || r.stat.dev !== idx.dev || r.stat.ino !== idx.ino || r.bytes.length !== to - from) return null
    if (r.bytes[r.bytes.length - 1] !== 0x0a) return null
    return parseText(r.bytes.subarray(0, r.bytes.length - 1).toString('utf8'))
  }

  /** The index no longer matches the file: dropped, built again off the click; the panel says it is being read. */
  private stale(file: string, idx: IndexState): ReportRead {
    if (this.indexes.get(file) === idx) this.indexes.delete(file)
    this.fresh.add(file)
    void this.build(file)
    return { text: null, file, asked: null, status: 'pending' }
  }

  /** The index, current to the file's end: growth up to INLINE_BYTES read now, more built off the click (null until it is). */
  private async current(file: string, st: SourceStat): Promise<IndexState | null> {
    const s = await this.stateOf(file, st)
    const gap = st.size - (s?.through ?? 0)
    if (gap <= 0 && s) return s
    if (gap > INLINE_BYTES) {
      void this.build(file)
      return null
    }
    return this.extend(file, st, s)
  }

  /** The index held in memory or saved, only while the file still prints as the index was built from. */
  private async stateOf(file: string, st: SourceStat): Promise<IndexState | null> {
    let s = this.indexes.get(file) ?? null
    if (s && (s.dev !== st.dev || s.ino !== st.ino || st.size < s.through)) s = null
    // CHECKED BEFORE REUSE: the bytes it was built from are still there.
    if (s) {
      const p = s.print === null ? null : await printVia(this.files, file, s.through).catch(() => null)
      if (!p || p.print !== s.print || p.stat.dev !== s.dev || p.stat.ino !== s.ino) {
        s = null
        this.fresh.add(file)
      }
    }
    const dir = this.opts.dir
    if (!s && dir && !this.fresh.has(file)) {
      const saved = await loadReportIndex(dir, file, this.files, this.opts.seam).catch(() => null)
      if (saved && saved.dev === st.dev && saved.ino === st.ino && st.size >= saved.through) s = saved
    }
    if (s) this.indexes.set(file, s)
    else this.indexes.delete(file)
    return s
  }

  /** Read [through, end) of the record into its index, and keep it. */
  private async extend(file: string, st: SourceStat, s: IndexState | null): Promise<IndexState | null> {
    const from = s?.through ?? 0
    const taker = await PrintTaker.before(this.files, file, from, st, s?.print ?? null)
    if (!taker) {
      // What it was built from is gone: built again from the start, off the click.
      if (s) {
        if (this.indexes.get(file) === s) this.indexes.delete(file)
        this.fresh.add(file)
        void this.build(file)
      }
      return null
    }
    const b = new IndexBuilder(s ? { deliveries: s.index.deliveries.map((d) => ({ ...d })) } : { deliveries: [] })
    const through = await scanInto(this.files, file, from, st.size, st, b, taker)
    if (through === null) return null
    const next: IndexState = { index: b.index, through, dev: st.dev, ino: st.ino, print: through > 0 ? taker.print() : null }
    // Another read may have moved it on meanwhile: the furthest wins.
    const now = this.indexes.get(file)
    if (now && now.dev === st.dev && now.ino === st.ino && now.through > through) return now
    this.indexes.set(file, next)
    this.fresh.delete(file)
    // KEPT ON DISK ONLY WHERE IT SAVES A REAL SCAN: a record under INLINE_BYTES is indexed again on its next open, cheaply.
    const dir = this.opts.dir
    if (dir && through > from && through > INLINE_BYTES) {
      await saveReportIndex(dir, file, next, this.files, this.opts.seam).catch((err) => log.once('warn', `report-index:${file}`, 'report-index-save-failed', { err: String(err) }))
    }
    return next
  }
}

const readers = new WeakMap<SourceFiles, Map<string, ReportReader>>()

/** The reader of one session's helper records (its subagents folder, under its profile's root), made once. */
export function reportReaderFor(files: SourceFiles, subagentsDir: string, opts: ReaderOptions): ReportReader {
  let byDir = readers.get(files)
  if (!byDir) readers.set(files, (byDir = new Map()))
  let r = byDir.get(subagentsDir)
  if (!r) byDir.set(subagentsDir, (r = new ReportReader(files, opts)))
  else r.adopt(opts.dir)
  return r
}

export type { SourceStat }
