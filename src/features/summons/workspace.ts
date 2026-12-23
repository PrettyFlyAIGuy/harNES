/**
 * WHAT CHANGED IN THE FOLDER SINCE THE LAST REVIEW, for WATCH.
 *
 * The quest asks the implementer to name its diff. WATCH reviews every turn,
 * including ones that never mention files, so harNES takes the picture itself:
 * a snapshot of the scoped folder's dirty state (modified, staged, untracked,
 * deleted) at WATCH start and at every review boundary, and a diff between the
 * last reviewed snapshot and now. The starting one is kept for WRAP UP.
 *
 * CHEAP ON PURPOSE: git's own idea of what is dirty (so ignored files never
 * count), at most MAX_FILES files, none over MAX_FILE_BYTES read, binaries
 * named and not shown, and the whole delta capped. A folder that is not a git
 * repository gets no diff, and the prompt says so.
 *
 * Main-process only (child_process, fs). Every call to the machine goes through
 * `WorkspaceIo`, so a test can run it against a real throwaway repository.
 */

import { execFile } from 'node:child_process'
import crypto from 'node:crypto'
import fsp from 'node:fs/promises'
import path from 'node:path'

export interface FileState {
  /** sha1 of the bytes, or null when deleted. */
  hash: string | null
  /** The text, when it is text and small enough. */
  text: string | null
  note: 'binary' | 'large' | 'deleted' | null
}

export interface WorkspaceSnapshot {
  git: boolean
  /** The repository root (git) or the folder (not git). */
  root: string
  /** HEAD's commit, or null (no git, or no commit yet). */
  head: string | null
  at: number
  /** Dirty files only, by path relative to root. Clean files are HEAD's. */
  files: Record<string, FileState>
  /** More files were dirty than were read. */
  truncated: boolean
}

export interface WorkspaceIo {
  git(cwd: string, args: string[]): Promise<{ ok: boolean; out: string }>
  read(file: string, max: number): Promise<{ bytes: Buffer; size: number } | null>
}

export const MAX_FILES = 200
export const MAX_FILE_BYTES = 256 * 1024
export const MAX_DELTA_CHARS = 14_000
const MAX_FILE_DIFF_CHARS = 4_000
const MAX_DIFF_LINES = 2_000

export const defaultIo: WorkspaceIo = {
  git: (cwd, args) =>
    new Promise((resolve) => {
      execFile('git', ['-C', cwd, ...args], { maxBuffer: 16 * 1024 * 1024, timeout: 15_000, encoding: 'buffer' }, (err, stdout) => {
        resolve({ ok: !err, out: Buffer.isBuffer(stdout) ? stdout.toString('utf8') : String(stdout ?? '') })
      })
    }),
  read: async (file, max) => {
    try {
      const st = await fsp.stat(file)
      if (!st.isFile()) return null
      if (st.size > max) return { bytes: Buffer.alloc(0), size: st.size }
      return { bytes: await fsp.readFile(file), size: st.size }
    } catch {
      return null
    }
  },
}

function stateOf(read: { bytes: Buffer; size: number } | null): FileState {
  if (!read) return { hash: null, text: null, note: 'deleted' }
  if (read.size > MAX_FILE_BYTES) return { hash: `size:${read.size}`, text: null, note: 'large' }
  const hash = crypto.createHash('sha1').update(read.bytes).digest('hex')
  if (read.bytes.subarray(0, 8_000).includes(0)) return { hash, text: null, note: 'binary' }
  return { hash, text: read.bytes.toString('utf8'), note: null }
}

/** The folder's dirty state now, scoped to `cwd`. */
export async function takeSnapshot(cwd: string, now: number, io: WorkspaceIo = defaultIo): Promise<WorkspaceSnapshot> {
  const top = await io.git(cwd, ['rev-parse', '--show-toplevel'])
  if (!top.ok || !top.out.trim()) return { git: false, root: cwd, head: null, at: now, files: {}, truncated: false }
  const root = top.out.trim()
  const head = await io.git(cwd, ['rev-parse', '--verify', '-q', 'HEAD'])
  const paths = await dirtyPaths(cwd, io)
  const files: Record<string, FileState> = {}
  const picked = paths.slice(0, MAX_FILES)
  await Promise.all(picked.map(async (p) => { files[p] = stateOf(await io.read(path.join(root, p), MAX_FILE_BYTES)) }))
  return { git: true, root, head: head.ok ? head.out.trim() || null : null, at: now, files, truncated: paths.length > MAX_FILES }
}

/** The automatic handoff needs only names. No file contents are opened here. */
export async function dirtyPaths(cwd: string, io: WorkspaceIo = defaultIo): Promise<string[]> {
  // -z: names exactly as they are; untracked files listed one by one; ignored never.
  const status = await io.git(cwd, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--', '.'])
  if (!status.ok) return []
  const entries = status.out.split('\0').filter(Boolean)
  const paths: string[] = []
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i]!
    const code = e.slice(0, 2)
    paths.push(e.slice(3))
    // A rename names its source next; the source is gone from the tree.
    if (code[0] === 'R' || code[0] === 'C') {
      const src = entries[i + 1]
      if (src) paths.push(src)
      i += 1
    }
  }
  return paths
}

/* --------------------------------------------------------------- the diff */

/**
 * A unified diff of two texts, line by line. Common head and tail are trimmed
 * first, so an edit in a large file costs only its middle; a middle still too
 * large is reported by size, not diffed.
 */
export function unifiedDiff(file: string, before: string | null, after: string | null, context = 2): string {
  const a = before === null ? [] : before.split('\n')
  const b = after === null ? [] : after.split('\n')
  let pre = 0
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++
  let suf = 0
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++
  const am = a.slice(pre, a.length - suf)
  const bm = b.slice(pre, b.length - suf)
  const head = `--- ${before === null ? '/dev/null' : `a/${file}`}\n+++ ${after === null ? '/dev/null' : `b/${file}`}`
  if (am.length === 0 && bm.length === 0) return ''
  if (am.length * bm.length > MAX_DIFF_LINES * MAX_DIFF_LINES / 4 || am.length > MAX_DIFF_LINES || bm.length > MAX_DIFF_LINES) {
    return `${head}\n@@ changed: ${am.length} lines out, ${bm.length} lines in (too large to show) @@`
  }
  // LCS over the middle.
  const n = am.length
  const m = bm.length
  const dp: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1))
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i]![j] = am[i] === bm[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!)
  const ops: Array<{ t: ' ' | '-' | '+'; s: string }> = []
  for (let k = Math.max(0, pre - context); k < pre; k++) ops.push({ t: ' ', s: a[k]! })
  let i = 0
  let j = 0
  while (i < n || j < m) {
    if (i < n && j < m && am[i] === bm[j]) { ops.push({ t: ' ', s: am[i]! }); i++; j++ }
    else if (j < m && (i >= n || dp[i]![j + 1]! >= dp[i + 1]![j]!)) { ops.push({ t: '+', s: bm[j]! }); j++ }
    else { ops.push({ t: '-', s: am[i]! }); i++ }
  }
  for (let k = a.length - suf; k < Math.min(a.length, a.length - suf + context); k++) ops.push({ t: ' ', s: a[k]! })
  // Long unchanged runs inside the middle shrink to their context.
  const out: string[] = []
  let run: string[] = []
  const flush = (last: boolean) => {
    if (last) out.push(...run.slice(0, context))
    else if (run.length > context * 2 + 1) out.push(...run.slice(0, context), ' …', ...run.slice(-context))
    else out.push(...run)
    run = []
  }
  for (const op of ops) {
    if (op.t === ' ') run.push(` ${op.s}`)
    else { flush(false); out.push(`${op.t}${op.s}`) }
  }
  flush(true)
  return `${head}\n@@ near line ${pre + 1} @@\n${out.join('\n')}`
}

/** Paths whose content differs between two snapshots, with commits in between included. */
async function changedPaths(prev: WorkspaceSnapshot, cur: WorkspaceSnapshot, io: WorkspaceIo): Promise<string[]> {
  const set = new Set<string>()
  for (const p of new Set([...Object.keys(prev.files), ...Object.keys(cur.files)])) {
    if (prev.files[p]?.hash !== cur.files[p]?.hash || !prev.files[p] !== !cur.files[p]) set.add(p)
  }
  if (prev.head !== cur.head && prev.head && cur.head) {
    const r = await io.git(cur.root, ['diff', '--name-only', '-z', prev.head, cur.head])
    for (const p of r.out.split('\0').filter(Boolean)) set.add(p)
  }
  return [...set].sort()
}

async function atHead(root: string, head: string | null, file: string, io: WorkspaceIo): Promise<FileState> {
  if (!head) return { hash: null, text: null, note: 'deleted' }
  const r = await io.git(root, ['show', `${head}:${file}`])
  if (!r.ok) return { hash: null, text: null, note: 'deleted' }
  if (r.out.length > MAX_FILE_BYTES) return { hash: 'large', text: null, note: 'large' }
  if (r.out.includes('\0')) return { hash: 'binary', text: null, note: 'binary' }
  return { hash: crypto.createHash('sha1').update(r.out).digest('hex'), text: r.out, note: null }
}

/**
 * The delta between two snapshots, as text for the reviewer. A file absent
 * from a snapshot is as HEAD had it then.
 */
export async function describeDelta(prev: WorkspaceSnapshot | null, cur: WorkspaceSnapshot, io: WorkspaceIo = defaultIo): Promise<string> {
  if (!cur.git) return 'No diff is available: this folder is not a git repository. Review the reply, and read files yourself where you need to.'
  if (!prev || !prev.git) return 'No diff is available: there is no earlier snapshot to compare with.'
  const paths = await changedPaths(prev, cur, io)
  if (paths.length === 0) return 'No file changes since the last review.'
  const parts: string[] = []
  const skipped: string[] = []
  let used = 0
  for (const p of paths) {
    const before = prev.files[p] ?? (await atHead(prev.root, prev.head, p, io))
    const after = cur.files[p] ?? (await atHead(cur.root, cur.head, p, io))
    if (before.hash === after.hash) continue
    let piece: string
    if (before.note === 'binary' || after.note === 'binary') piece = `${p}: binary file changed (not shown)`
    else if (before.note === 'large' || after.note === 'large') piece = `${p}: large file changed (not shown)`
    else piece = unifiedDiff(p, before.note === 'deleted' ? null : before.text, after.note === 'deleted' ? null : after.text)
    if (!piece) continue
    if (piece.length > MAX_FILE_DIFF_CHARS) piece = `${piece.slice(0, MAX_FILE_DIFF_CHARS)}\n… (${p} cut at ${MAX_FILE_DIFF_CHARS} characters; read the file for the rest)`
    if (used + piece.length > MAX_DELTA_CHARS) { skipped.push(p); continue }
    parts.push(piece)
    used += piece.length
  }
  if (parts.length === 0 && skipped.length === 0) return 'No file changes since the last review.'
  const notes: string[] = []
  if (skipped.length > 0) notes.push(`Also changed, not shown (size cap): ${skipped.slice(0, 40).join(', ')}${skipped.length > 40 ? ` and ${skipped.length - 40} more` : ''}`)
  if (cur.truncated || prev.truncated) notes.push(`More than ${MAX_FILES} files were dirty; only the first ${MAX_FILES} were read.`)
  return [`${paths.length} file${paths.length === 1 ? '' : 's'} changed.`, '```diff', parts.join('\n'), '```', ...notes].join('\n')
}

/* ---------------------------------------------------------- record reading */

export interface RecordCursor {
  path: string
  offset: number
}

const MAX_RECORD_READ = 4 * 1024 * 1024

/**
 * The whole lines appended to a record since `cursor`. A null cursor starts
 * at the end (nothing before WATCH counts). A different file (a new session
 * after /clear) is read from its start, flagged `fresh` so the caller can drop
 * turns older than the ones it has seen.
 */
export async function readRecordFrom(file: string | null, cursor: RecordCursor | null, recent = false): Promise<{ cursor: RecordCursor | null; text: string; fresh: boolean }> {
  if (!file) return { cursor, text: '', fresh: false }
  let size: number
  try {
    size = (await fsp.stat(file)).size
  } catch {
    return { cursor, text: '', fresh: false }
  }
  if (!cursor && !recent) return { cursor: { path: file, offset: size }, text: '', fresh: false }
  const fresh = !cursor || cursor.path !== file || cursor.offset > size
  let from = fresh || !cursor ? 0 : cursor.offset
  if (size - from > MAX_RECORD_READ) from = size - MAX_RECORD_READ
  if (size === from) return { cursor: { path: file, offset: from }, text: '', fresh }
  // A preview and its live cursor share one byte boundary. In particular,
  // leave the unfinished last line for the next tick, even at first attach.
  const fh = await fsp.open(file, 'r')
  try {
    const buf = Buffer.alloc(size - from)
    const { bytesRead } = await fh.read(buf, 0, buf.length, from)
    const cut = buf.subarray(0, bytesRead).lastIndexOf(0x0a)
    if (cut < 0) return { cursor: { path: file, offset: from }, text: '', fresh }
    return { cursor: { path: file, offset: from + cut + 1 }, text: buf.subarray(0, cut + 1).toString('utf8'), fresh }
  } finally {
    await fh.close()
  }
}
