/**
 * Reading and writing the saved layout. The rules live in core/layout.ts; this file
 * only owns the file itself.
 *
 * Two things here are deliberate:
 *
 *  - **The save is synchronous and atomic.** harNES bypasses Electron's graceful
 *    quit (`app.exit`, see index.ts `shutdown`), so an async write started on the
 *    way out is a write that never lands. Writing to a temp file and renaming means
 *    a quit interrupted mid-write leaves the PREVIOUS layout intact rather than a
 *    truncated file that parses to nothing.
 *  - **The layout lives beside the profiles, not in Electron's userData.** It is
 *    harNES state, it belongs with harNES's other state, and it stays findable
 *    (and deletable) by hand when a restore goes wrong.
 */

import { FEATURE_SETTINGS, FEATURE_SLICES } from '../features/data'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { log } from './log'
import { harnesHome, profileDir } from './profiles'
import { projectsRoot } from './watcher'
import { folderSlugs } from './realFolder'
import { getAdapter } from '../agents'
import { parseLayout, serializeLayout, type LayoutInput, type PersistedLayout, type PersistedPane } from '@core/layout'

export function layoutPath(): string {
  return path.join(harnesHome(), 'layout.json')
}

/**
 * WHAT IS ON DISK, in three answers, because two of them used to be one: a
 * missing file is a fresh install; a file that is there but could not be read
 * (EIO, EACCES, a file another build or a hand edit left that does not parse)
 * is NOT. Treating both as "boot fresh" let the first save write an empty
 * board over the real one after one transient read error.
 */
export type LayoutLoad =
  | { state: 'fresh'; setAside?: string }
  | { state: 'read'; layout: PersistedLayout }
  | { state: 'unreadable'; why: string }

/** Why every layout save is held, or null when saving is allowed. */
let heldWhy: string | null = null

/** The same unparsable file seen this many times running (same size and mtime) is taken as permanent. */
export const PARSE_FAILS_TO_SET_ASIDE = 3
/** A file as one read saw it: which file (device, inode), its size and mtime, and its bytes' fingerprint. */
interface FileSeen { dev: number | null; ino: number | null; size: number; mtimeMs: number; print: string }
/** The unparsable file as last seen, and how many reads in a row found it so. */
let parseFails: (FileSeen & { count: number }) | null = null

const sameFile = (a: FileSeen, b: FileSeen): boolean =>
  a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs && a.print === b.print

/** Is every layout save held, because the file there could not be read? */
export function layoutSavesHeld(): boolean {
  return heldWhy !== null
}

export interface LayoutFileOps {
  read(file: string): Buffer
  stat(file: string): { size: number; mtimeMs: number; dev?: number; ino?: number }
  rename(from: string, to: string): void
  /** A hard link; throws (EEXIST) when `to` is already there, never replacing it. */
  link(from: string, to: string): void
  unlink(file: string): void
  now(): number
}

const diskOps: LayoutFileOps = {
  read: (f) => fs.readFileSync(f),
  stat: (f) => fs.statSync(f),
  rename: (a, b) => fs.renameSync(a, b),
  link: (a, b) => fs.linkSync(a, b),
  unlink: (f) => fs.unlinkSync(f),
  now: () => Date.now(),
}

/** `layout.unreadable-20261211T180501Z.json`, beside the layout. */
function asideName(file: string, now: number): string {
  const stamp = new Date(now).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')
  return path.join(path.dirname(file), `layout.unreadable-${stamp}.json`)
}

/**
 * Read the saved layout. Two kinds of failure, told apart:
 *  - A READ ERROR (EIO, EBUSY, EACCES, a read shorter than the file) is
 *    transient: every save is held (saveLayout refuses) and the caller reads
 *    again; the file is left exactly as it is.
 *  - A PARSE FAILURE of a file read in full is permanent once the same file
 *    (same size and mtime) has failed PARSE_FAILS_TO_SET_ASIDE reads in a row:
 *    it is RENAMED aside in the same folder, never deleted or cut, and the run
 *    starts fresh with saves on. A file that changes between reads is still
 *    being written and is not set aside. A rename that fails keeps holding.
 * quests.json is another file and is never touched here.
 */
export function loadLayout(ops: Partial<LayoutFileOps> = {}): LayoutLoad {
  const io = { ...diskOps, ...ops }
  const file = layoutPath()
  const hold = (why: string): LayoutLoad => {
    if (heldWhy !== why) log.warn('layout-unreadable', { file, why, kept: true, savesHeld: true })
    heldWhy = why
    return { state: 'unreadable', why }
  }
  let bytes: Buffer
  let st: { size: number; mtimeMs: number; dev?: number; ino?: number }
  try {
    st = io.stat(file)
    bytes = io.read(file)
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code
    if (code === 'ENOENT') {
      if (heldWhy !== null) log.info('layout-gone', { file })
      heldWhy = null
      parseFails = null
      return { state: 'fresh' }
    }
    parseFails = null
    return hold(`read failed: ${code ?? String(err)}`)
  }
  if (bytes.length !== st.size) {
    parseFails = null
    return hold(`short read: ${bytes.length} of ${st.size} bytes`)
  }
  const layout = parseLayout(bytes.toString('utf8'), FEATURE_SLICES, FEATURE_SETTINGS)
  if (layout) {
    if (heldWhy !== null) log.info('layout-read-late', { file })
    heldWhy = null
    parseFails = null
    return { state: 'read', layout }
  }
  const seenNow = (s: { size: number; mtimeMs: number; dev?: number; ino?: number }, b: Buffer): FileSeen =>
    ({ dev: s.dev ?? null, ino: s.ino ?? null, size: s.size, mtimeMs: s.mtimeMs, print: crypto.createHash('sha256').update(b).digest('hex') })
  const failed = seenNow(st, bytes)
  const same = parseFails !== null && sameFile(parseFails, failed)
  parseFails = { ...failed, count: same ? parseFails!.count + 1 : 1 }
  if (parseFails.count < PARSE_FAILS_TO_SET_ASIDE) return hold(`does not parse (${st.size} bytes)`)
  // STILL THE FILE THAT FAILED: looked at again right before the
  // rename, by device, inode, size, mtime and its bytes. A repair written
  // since (a hand fix, another build's save) is never moved aside.
  const look = (f: string): FileSeen | null => {
    try {
      const s2 = io.stat(f)
      return seenNow(s2, io.read(f))
    } catch {
      return null
    }
  }
  const before = look(file)
  if (!before || !sameFile(before, failed)) {
    log.info('layout-changed-before-set-aside', { file })
    parseFails = null
    return hold(`does not parse (${st.size} bytes), changed since`)
  }
  const aside = asideName(file, io.now())
  try {
    io.rename(file, aside)
  } catch (err) {
    log.warn('layout-set-aside-failed', { file, aside, err: String(err) })
    return hold(`does not parse (${st.size} bytes), could not be set aside`)
  }
  // AND THE FILE MOVED IS THAT FILE: a write landing between the look and the
  // rename would have been moved instead. Then it goes back where it was
  // (unless something newer is already there), nothing is set aside, and the
  // count starts again.
  // PUT BACK WITHOUT REPLACING: a link fails when a file is already
  // at the layout's name, where a rename would overwrite one written since
  // the look. On that conflict both files stay as they are.
  const moved = look(aside)
  if (!moved || !sameFile(moved, failed)) {
    let back = false
    if (moved) {
      try {
        io.link(aside, file)
        back = true
      } catch {
        // Left beside it, under the aside name; the log says where.
      }
      if (back) {
        try {
          io.unlink(aside)
        } catch {
          // Both names now hold the same file; nothing is lost.
        }
      }
    }
    log.warn('layout-set-aside-raced', { file, aside, back })
    parseFails = null
    return hold(`does not parse (${st.size} bytes), changed while being set aside`)
  }
  log.warn('layout-set-aside', { file, aside, bytes: st.size })
  console.error(`[harNES] the saved board could not be read; it was kept at ${aside}`)
  heldWhy = null
  parseFails = null
  return { state: 'fresh', setAside: aside }
}

/** What was saved last time, or null for a fresh boot OR a file that could not be read (see loadLayout). */
export function readLayout(): PersistedLayout | null {
  const got = loadLayout()
  return got.state === 'read' ? got.layout : null
}

let lastWritten = ''

/**
 * Write the layout, unless it is byte-identical to the last one written.
 *
 * The skip matters: this is called on every snapshot push, which is once a second
 * while anything is running, and the layout changes only when you move a pane.
 *
 * NEVER while the file there could not be read (loadLayout): an empty or
 * partial board must not replace a board that is merely unreadable for now.
 * Returns whether the board on disk is now this one.
 */
export function saveLayout(input: LayoutInput): boolean {
  if (heldWhy !== null) {
    log.once('warn', 'layout-save-held', 'layout-save-held', { file: layoutPath(), why: heldWhy })
    return false
  }
  const layout = serializeLayout(input, FEATURE_SLICES)
  const text = JSON.stringify(layout, null, 2)
  if (text === lastWritten) return true
  const target = layoutPath()
  const tmp = `${target}.tmp`
  try {
    fs.mkdirSync(harnesHome(), { recursive: true })
    fs.writeFileSync(tmp, text)
    fs.renameSync(tmp, target)
    lastWritten = text
    return true
  } catch (err) {
    // Losing the layout must never take the app down with it.
    log.error('layout-save-failed', { file: target, err: String(err) })
    return false
  }
}

/**
 * Where a pane's transcript lives.
 *
 * An account pane runs under its own CLAUDE_CONFIG_DIR, so its projects tree is
 * inside the profile rather than under ~/.claude. A folder opened through a
 * symlink or with an accent has two possible places; see main/realFolder.
 */
export function transcriptPathsFor(pane: PersistedPane): string[] {
  const root = pane.account ? path.join(profileDir(pane.account), 'projects') : projectsRoot()
  // The conversation it resumes, which is not its id for a restored promoted terminal.
  return folderSlugs(pane.cwd).map((slug) => path.join(root, slug, `${pane.resumeId ?? pane.id}.jsonl`))
}

/**
 * Can this pane come back?
 *
 * TWO DIFFERENT QUESTIONS, one per kind of agent, and conflating them silently
 * deleted every Codex pane from every restored board.
 *
 * An agent that ASSIGNS was told its session id, so the pane can be restored to
 * the conversation itself - but only if that conversation still exists. A
 * transcript can be deleted, expire, or have been written under a different
 * config dir, and resuming an id Claude does not know drops you into an error
 * screen inside a healthy-looking pane. Claude Code writes the file at the first
 * prompt, so a pane nobody has typed in has none either. `false` is about the
 * CONVERSATION: the pane comes back and starts a new one (main/restore).
 *
 * An agent that DISCOVERS was never told anything. There is no id to check and
 * no file that would answer the question, so this used to look for a Claude
 * transcript that could not exist and drop the pane - the board came back a pane
 * short with only a "dropped" count in the log to explain it. Such a pane comes
 * back as a FRESH session in the same directory, which is what restoring a board
 * can honestly mean for an agent that cannot reopen a conversation by name.
 */
export function isResumable(pane: PersistedPane, stat: (file: string) => { size: number } = fs.statSync, listed: (dir: string) => boolean = canList): boolean | 'unknown' {
  if (getAdapter(pane.agentId).identity !== 'assign') return true
  // A GUESSED session is never resumed: the pane comes back parked and starts fresh.
  if (pane.resumeId === null) return true
  let unknown = false
  for (const file of transcriptPathsFor(pane)) {
    const got = transcriptThere(file, stat)
    if (got === true) return true
    if (got === 'unknown') unknown = true
  }
  // NOT THERE, IN A FOLDER THAT IS NOT THERE EITHER, SAYS NOTHING: a login kept on a drive that is not
  // connected has none of its chats, and all of them are safe.
  return unknown || !listed(pane.account ? profileDir(pane.account) : path.dirname(projectsRoot())) ? 'unknown' : false
}

const canList = (dir: string): boolean => {
  try {
    fs.readdirSync(dir)
    return true
  } catch {
    return false
  }
}

function transcriptThere(file: string, stat: (file: string) => { size: number }): boolean | 'unknown' {
  try {
    return stat(file).size > 0
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code
    // ENOENT is the ordinary case: the conversation really is gone. Anything else
    // means the file is there and harNES cannot see it, which is a different
    // problem entirely and has to be said out loud rather than looking like an
    // empty party.
    console.error(
      code === 'ENOENT'
        ? `[harNES] no transcript at ${file}`
        : `[harNES] cannot read ${file}: ${code}`,
    )
    // ONLY A DEFINITE "NOT THERE" IS GONE. Any other error says
    // nothing about the conversation: kept, parked, tried again when opened.
    return code === 'ENOENT' ? false : 'unknown'
  }
}

/**
 * HAS A GUESSED PANE'S NEW CONVERSATION BEGUN? Its transcript, at the
 * path its watcher follows for the session it was launched on, is there and
 * not empty. Until then the pane is saved with no conversation to resume.
 */
export function freshConversationExists(
  pane: { adoptedId: string | null; watcher?: { sessionId: string; transcriptPath: string } | null },
  stat: (file: string) => { size: number } = fs.statSync,
): boolean {
  const w = pane.watcher
  if (!pane.adoptedId || !w || w.sessionId !== pane.adoptedId) return false
  try {
    return stat(w.transcriptPath).size > 0
  } catch {
    return false
  }
}

/** Did a harNES that keeps closes save this board (core/layout closes)? A layout that is there and cannot be read may have been. */
export function layoutKeptCloses(file: string = layoutPath()): boolean {
  try { return (JSON.parse(fs.readFileSync(file, 'utf8')) as { closes?: unknown } | null)?.closes === true } catch (err) { return (err as NodeJS.ErrnoException)?.code !== 'ENOENT' }
}

/**
 * THE SAVED LAYOUT AS IT IS NOW, with no side effect: no hold, no
 * setting aside. Null for anything but a whole file that parses (missing,
 * unreadable, short, malformed). For the owner-mark save before the restore
 * settles (publish createMarksSaver), which must not write over a change it
 * cannot read.
 */
export function readLayoutNow(ops: Partial<Pick<LayoutFileOps, 'read' | 'stat'>> = {}): PersistedLayout | null {
  const io = { ...diskOps, ...ops }
  try {
    const file = layoutPath()
    const st = io.stat(file)
    const bytes = io.read(file)
    if (bytes.length !== st.size) return null
    return parseLayout(bytes.toString('utf8'), FEATURE_SLICES, FEATURE_SETTINGS)
  } catch {
    return null
  }
}

/** The saved layout file's identity now (size, mtime, inode), or null. */
export function layoutStamp(): string | null {
  try {
    const st = fs.statSync(layoutPath())
    return `${st.size}:${st.mtimeMs}:${st.ino}`
  } catch {
    return null
  }
}
