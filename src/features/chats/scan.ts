import { constants } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { projectSlug } from '@core/transcript'
import { rolloutCwd } from '../../agents/codex'
import { chatReader, codexProject, excerpt, parseRecord, phrase } from './core'
import type { Hit, Line, Provider, Query } from './ipc'
import { LIMITS, zstdReader, type Head } from './zstd'

export interface Roots {
  claude: string
  codex?: string
}
interface Source {
  file: string
  provider: Provider
  modified: number
  size: number
  packed: boolean
}
export interface Progress {
  /** Logs searched to the end, or being searched. */
  scanned: number
  /** Records passed over inside those logs, and folders that could not be listed. */
  skipped: number
  /** Logs that could not be read, so were not searched. */
  unread: number
}
const { CHUNK, MAX_LINE } = LIMITS
const MAX_FILES = 50_000
/** Compressed logs whose first record is read in one go. Most belong to jobs
 * and subagents, which the search leaves out, so this is most of the work. */
const HEADS = 64
/** Codex compresses a log about a week after its last use, so a plain one used
 * this recently is newer than all of them. Those are searched first, without
 * waiting for the dates of what can be many thousand compressed files. */
const FRESH = 3 * 24 * 60 * 60 * 1000
/** What a compressed log's first record said, for as long as the app runs: the
 * folder of a conversation, or null for a job or subagent. Never any text, and
 * never on disk. A log whose size or date changed is read again. Named logins
 * have no Codex root, so nothing here can reach their searches. */
const known = new Map<string, { size: number; modified: number; project: string | null }>()
function recall(s: Source): string | null | undefined {
  const was = known.get(s.file)
  return was && was.size === s.size && was.modified === s.modified ? was.project : undefined
}
const newestFirst = (a: Source, b: Source) => b.modified - a.modified || a.file.localeCompare(b.file)

/** Only direct Claude project logs and date-nested Codex rollouts. Do not
 * descend into agent folders, symlinks, or renderer-specified paths. */
async function sources(roots: Roots, cwd: string | null, state: Progress, live: () => boolean) {
  const list: Source[] = []
  const packed: string[] = []
  async function dates(files: string[], provider: Provider) {
    const dated: Source[] = []
    for (let i = 0; i < files.length && live(); i += 32) {
      await Promise.all(
        files.slice(i, i + 32).map(async (file) => {
          try {
            const info = await fs.lstat(file)
            if (info.isFile())
              dated.push({ file, provider, modified: info.mtimeMs, size: info.size, packed: file.endsWith('.zst') })
          } catch {
            state.unread++
          }
        }),
      )
    }
    return dated
  }
  async function visit(dir: string, provider: Provider, depth: number): Promise<void> {
    if (!live()) return
    try {
      const entries = await fs.readdir(dir, { withFileTypes: true })
      if (depth && provider === 'codex') entries.sort((a, b) => b.name.localeCompare(a.name))
      const files: string[] = []
      // Codex may leave both forms for a moment. The plain one is read.
      const plain = new Set(provider === 'codex' && !depth ? entries.map((e) => e.name) : [])
      for (const e of entries) {
        if (!live()) return
        if (list.length + packed.length + files.length >= MAX_FILES) {
          state.skipped++
          break
        }
        if (depth && e.isDirectory()) {
          if (provider === 'claude' && cwd && e.name !== projectSlug(cwd)) continue
          if (provider === 'codex' && !/^\d{2,4}$/.test(e.name)) continue
          await visit(path.join(dir, e.name), provider, depth - 1)
        } else if (
          !depth &&
          e.isFile() &&
          (provider === 'codex'
            ? /^rollout-.*\.jsonl(\.zst)?$/.test(e.name) && !(e.name.endsWith('.zst') && plain.has(e.name.slice(0, -4)))
            : e.name.endsWith('.jsonl') && !e.name.startsWith('agent-'))
        ) {
          ;(e.name.endsWith('.zst') ? packed : files).push(path.join(dir, e.name))
        }
      }
      for (const source of await dates(files, provider)) list.push(source)
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') state.skipped++
    }
  }
  await visit(roots.claude, 'claude', 1)
  if (roots.codex) await visit(roots.codex, 'codex', 3)
  list.sort(newestFirst)
  const now = Date.now()
  const old = list.findIndex((s) => now - s.modified > FRESH)
  const fresh = old < 0 ? list : list.slice(0, old)
  return {
    fresh,
    rest: async () => list.slice(fresh.length).concat(await dates(packed, 'codex')).sort(newestFirst),
  }
}

// Reverse complete records by byte offset. Split UTF-8 sequences survive chunk
// boundaries. Large binary/tool records cannot grow the pending buffer forever.
async function* backwards(fd: fs.FileHandle, end: number, state: Progress, live: () => boolean) {
  let carry: Buffer | null = Buffer.alloc(0)
  while (end > 0 && live()) {
    const size = Math.min(CHUNK, end)
    const part = Buffer.allocUnsafe(size)
    end -= size
    if ((await fd.read(part, 0, size, end)).bytesRead !== size) throw new Error('Changed record')
    let right = part.length
    for (let i = part.length - 1; i >= 0; i--) {
      if (part[i] !== 10) continue
      if (carry && right - i - 1 + carry.length <= MAX_LINE) {
        if (carry.length) yield Buffer.concat([part.subarray(i + 1, right), carry]).toString('utf8')
        else if (i + 1 < right) yield part.toString('utf8', i + 1, right)
      } else state.skipped++
      carry = Buffer.alloc(0)
      right = i
    }
    carry = carry && carry.length + right <= MAX_LINE ? Buffer.concat([part.subarray(0, right), carry]) : null
    yield null // a progress boundary even if this block contained no chat
  }
  if (carry === null) state.skipped++
  else if (carry.length) yield carry.toString('utf8')
}

const adjacent = (line: Line): Line => ({ ...line, text: excerpt(line.text, 0, 0, 850) })

/** One ephemeral iterator per open search. Pausing never queues another read. */
export async function* scan(
  roots: Roots,
  query: Query,
  folder: string,
  state: Progress,
  live: () => boolean,
): AsyncGenerator<Hit | null> {
  const cwd = query.scope === 'project' ? folder : null
  const match = phrase(query.text)
  const { fresh, rest } = await sources(roots, cwd, state, live)
  /** Compressed logs not seen before, in the order the search will reach them. */
  let packed: Source[] = []
  const heads = new Map<string, Head>()
  const zstd = zstdReader(live)
  /** Logs whose batch took the thread down, so each is asked for by itself. */
  const alone = new Set<string>()
  let asked = 0
  /** The first record of a compressed log, read with those of the next few. */
  async function* headOf(file: string): AsyncGenerator<null, Head> {
    if (!heads.has(file) && !alone.has(file)) {
      heads.clear()
      const batch = packed.slice(asked, asked + HEADS)
      asked += batch.length
      const got = yield* zstd.heads(batch.map((s) => s.file))
      batch.forEach(({ file: name, size, modified }, i) => {
        const head = got?.[i]
        if (!head) return void alone.add(name)
        heads.set(name, head)
        if ('meta' in head) known.set(name, { size, modified, project: codexProject(head.meta) })
      })
    }
    return heads.get(file) ?? (live() ? (yield* zstd.heads([file]))?.[0] : undefined) ?? { error: true }
  }
  async function* all() {
    yield* fresh
    if (!live()) return
    if (known.size > MAX_FILES) known.clear()
    const older = (await rest()).filter((s) => {
      const project = s.packed ? recall(s) : undefined
      return project === undefined || (project !== null && (!cwd || project === cwd))
    })
    packed = older.filter((s) => s.packed && recall(s) === undefined)
    yield* older
  }
  try {
    for await (const source of all()) {
      const { file, provider, packed: isPacked } = source
      if (!live()) return
      yield null
      if (!live()) return
      let fd: fs.FileHandle | undefined
      let counted = false
      try {
        let project = ''
        let size = 0
        if (isPacked) {
          let from = recall(source)
          if (from === undefined) {
            const head = yield* headOf(file)
            if (!live()) return
            if ('error' in head) throw new Error('Unreadable log')
            if ('start' in head) {
              const hint = cwd && rolloutCwd(head.start)
              if (hint && hint !== cwd) continue
              throw new Error('Unreadable header')
            }
            from = codexProject(head.meta)
          }
          project = from ?? ''
          if (!project || (cwd && project !== cwd)) continue
        } else {
          fd = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
          const stat = await fd.stat()
          if (!stat.isFile() || !stat.size) continue
          size = stat.size
        }
        if (provider === 'codex' && fd) {
          // The folder is near the beginning. Avoid reading the (often large)
          // embedded instructions for other projects. A match still requires
          // the parsed metadata below, never a guess from a partial record.
          let head = Buffer.allocUnsafe(Math.min(size, 16 * 1024))
          let n = (await fd.read(head, 0, head.length, 0)).bytesRead
          let nl = head.subarray(0, n).indexOf(10)
          if (nl < 0 && n < size) {
            const hint = cwd && rolloutCwd(head.toString('utf8', 0, n))
            if (hint && hint !== cwd) continue
            head = Buffer.allocUnsafe(Math.min(size, CHUNK))
            n = (await fd.read(head, 0, head.length, 0)).bytesRead
            nl = head.subarray(0, n).indexOf(10)
            if (nl < 0 && n < size) throw new Error('Unreadable header')
          }
          project = codexProject(parseRecord(head.toString('utf8', 0, nl < 0 ? n : nl))) ?? ''
          if (!project || (cwd && project !== cwd)) continue
        }
        const records = fd ? backwards(fd, size, state, live) : zstd.records(file, state)
        if (fd) {
          state.scanned++
          counted = true
        }
        const read = chatReader(provider)
        let newer: Line | undefined
        let pending: Hit | undefined
        for await (const raw of records) {
          if (!live()) return
          if (!raw) {
            yield null
            continue
          }
          // Avoid parsing images, tool output and reasoning records on the hot path.
          if (
            provider === 'codex'
              ? !/"(?:user_message|agent_message|output_text)"/.test(raw)
              : !raw.includes('"message"')
          )
            continue
          const row = parseRecord(raw)
          if (!row) {
            // A plain log may be half way through a write. A compressed one is not.
            if (isPacked) state.skipped++
            continue
          }
          if (provider === 'claude') {
            if (typeof row.cwd !== 'string' || !row.cwd.startsWith('/') || (cwd && row.cwd !== cwd)) continue
            project = row.cwd
          }
          const line = read(row)
          if (!line) continue
          if (pending) {
            yield { ...pending, before: adjacent(line) }
            pending = undefined
          }
          if (query.speaker === 'both' || line.role === query.speaker) {
            const m = match.exec(line.text)
            if (m)
              pending = {
                ...line,
                provider,
                project: path.basename(project),
                after: newer,
                text: excerpt(line.text, m.index, m[0].length, 4000),
                snippet: excerpt(line.text, m.index, m[0].length, 70),
              }
          }
          newer = adjacent(line)
        }
        if (!live()) return
        // A compressed log counts once it is known to be whole.
        if (!counted) state.scanned++
        counted = true
        if (pending) yield pending
      } catch {
        if (counted) state.scanned--
        state.unread++
      } finally {
        await fd?.close().catch(() => {})
      }
    }
  } finally {
    zstd.stop()
  }
}
