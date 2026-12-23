/**
 * A READER'S CHECKPOINT: how far into a source file it got, and the facts it
 * had reduced from everything before that point, kept as ONE file so the two
 * can never disagree.
 *
 * A cache, never a record. Torn, foreign, from an older version, or describing
 * a file that has since been replaced or cut short: all read as no checkpoint,
 * and the reader starts from the top. Only the records (core/quests) hold what
 * cannot be read again.
 */

import crypto from 'node:crypto'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { printOf, printVia, type SourceFiles } from './recordFile'

export const CHECKPOINT_VERSION = 3

export interface FileIdentity {
  dev: number
  ino: number
  /**
   * printBefore at `printAt`, taken from the bytes the facts were reduced
   * from (recordFile LinesRead.id). When it is there for the offset saved,
   * the checkpoint is stored with it, and only if the file still matches it.
   */
  print?: string | null
  printAt?: number
}

interface Stored<F> {
  v: typeof CHECKPOINT_VERSION
  /** What the facts are, so a reader with a new shape reads an old file as none. */
  kind: string
  source: string
  id: FileIdentity
  /** Just past the last complete line read. */
  through: number
  /** printBefore(source, through) when saved. */
  print: string
  facts: F
}

export function checkpointFile(dir: string, source: string): string {
  return path.join(dir, `${crypto.createHash('sha1').update(source).digest('hex')}.json`)
}

/**
 * The checkpoint for `source`, if it still describes that file: same file
 * (device and inode), at least as long, the same bytes before the cursor.
 */
export async function loadCheckpoint<F>(
  dir: string,
  source: string,
  kind: string,
  isFacts: (x: unknown) => x is F,
  /** How the source is reached (recordFile SourceFiles); the disk, through one descriptor, by default. */
  files?: SourceFiles,
): Promise<{ through: number; facts: F; id: FileIdentity } | null> {
  let raw: unknown
  try {
    raw = JSON.parse(await fsp.readFile(checkpointFile(dir, source), 'utf8'))
  } catch {
    return null
  }
  if (!raw || typeof raw !== 'object') return null
  const s = raw as Partial<Stored<unknown>>
  if (s.v !== CHECKPOINT_VERSION || s.kind !== kind || s.source !== source) return null
  if (!Number.isSafeInteger(s.through) || (s.through as number) <= 0 || typeof s.print !== 'string') return null
  if (!s.id || typeof s.id.dev !== 'number' || typeof s.id.ino !== 'number') return null
  if (!isFacts(s.facts)) return null
  if (files) {
    const p = await printVia(files, source, s.through as number)
    if (!p || p.stat.dev !== s.id.dev || p.stat.ino !== s.id.ino || p.print !== s.print) return null
    return { through: s.through as number, facts: s.facts, id: { dev: p.stat.dev, ino: p.stat.ino } }
  }
  // One descriptor for the identity and the print, so the two describe one file.
  let handle: fsp.FileHandle | null = null
  try {
    handle = await fsp.open(source, 'r')
    const st = await handle.stat()
    if (st.dev !== s.id.dev || st.ino !== s.id.ino) return null
    if (await printOf(handle, s.through as number) !== s.print) return null
    return { through: s.through as number, facts: s.facts, id: { dev: st.dev, ino: st.ino } }
  } catch {
    return null
  } finally {
    await handle?.close().catch(() => {})
  }
}

/**
 * Whole or not at all: a crash mid-write leaves the last good checkpoint in place.
 *
 * BOUND TO THE BYTES THAT WERE READ, and refused without them: `readId`
 * must carry the read-time print at `through`. It is the identity of the
 * descriptor the facts were reduced from (recordFile LinesRead.id). The file
 * is opened once, and its identity and print both come from that one
 * descriptor: if the path now names another file (replaced between the read
 * and this save), nothing is saved, and the next read starts over rather than
 * pairing the old file's facts with the new file's identity.
 */
export async function saveCheckpoint<F>(dir: string, source: string, kind: string, through: number, facts: F, readId?: FileIdentity | null, files?: SourceFiles): Promise<void> {
  // NO READ-TIME PRINT, NO SAVE: device and inode alone cannot tell
  // a rewrite on the same inode, and a print taken now would certify whatever
  // the file holds by now, not the bytes the facts came from.
  if (!readId || typeof readId.print !== 'string' || readId.printAt !== through) return
  let handle: fsp.FileHandle | null = null
  let id: FileIdentity
  let print: string | null
  if (files) {
    const st = await files.stat(source).catch(() => null)
    if (!st || st.size < through) return
    const p = await printVia(files, source, through)
    if (!p) return
    id = { dev: p.stat.dev, ino: p.stat.ino }
    if (readId && (readId.dev !== id.dev || readId.ino !== id.ino)) return
    print = p.print
  } else try {
    handle = await fsp.open(source, 'r')
    const st = await handle.stat()
    id = { dev: st.dev, ino: st.ino }
    if (readId && (readId.dev !== id.dev || readId.ino !== id.ino)) return
    if (st.size < through) return
    print = await printOf(handle, through)
  } catch {
    return
  } finally {
    await handle?.close().catch(() => {})
  }
  if (print === null) return
  // VALIDATED AGAINST WHAT WAS READ. The facts were reduced from bytes whose
  // print the read took; the file must still hold those bytes, or the facts
  // are another content's (same inode, cut and regrown) and nothing is saved.
  if (readId.print !== print) return
  const stored: Stored<F> = { v: CHECKPOINT_VERSION, kind, source, id: { dev: id.dev, ino: id.ino }, through, print, facts }
  const file = checkpointFile(dir, source)
  const temp = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`
  await fsp.mkdir(dir, { recursive: true })
  try {
    await fsp.writeFile(temp, JSON.stringify(stored))
    await fsp.rename(temp, file)
  } catch (err) {
    await fsp.rm(temp, { force: true }).catch(() => {})
    throw err
  }
}
