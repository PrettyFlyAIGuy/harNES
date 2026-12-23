/**
 * THE QUEST DATABASE'S FILES: a folder only you can open (0700), files only
 * you can read (0600), and nothing of yours written over or thrown away. A
 * damaged database is moved aside whole; a -wal left beside a database it does
 * not belong to is moved aside too, never read into it.
 */

import fs from 'node:fs'
import path from 'node:path'

/** SQLite keeps recent writes in `-wal`, and an unfinished one in `-journal`: together they are one database. */
export const SIDES = ['', '-wal', '-shm', '-journal'] as const

const HEADER = Buffer.from('SQLite format 3\0', 'latin1')

export class UnsafeFileError extends Error {
  readonly code = 'HARNES_UNSAFE'
}

const mine = (st: fs.Stats): boolean => !process.getuid || st.uid === process.getuid()

export function lstat(p: string): fs.Stats | null {
  try {
    return fs.lstatSync(p)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw err
  }
}

/** The folder, closed to everyone else. */
export function prepareFolder(file: string): void {
  const dir = path.dirname(file)
  // ~/.harnes itself keeps the mode it has, or the usual one.
  fs.mkdirSync(path.dirname(dir), { recursive: true })
  try {
    fs.mkdirSync(dir, { mode: 0o700 })
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
  }
  const d = lstat(dir)
  if (!d || !d.isDirectory() || !mine(d)) throw new UnsafeFileError('the quest folder is not a folder of yours')
  if ((d.mode & 0o777) !== 0o700) fs.chmodSync(dir, 0o700)
}

/** A plain file of yours, closed to everyone else. Absent is fine. */
export function checkFile(p: string): void {
  const st = lstat(p)
  if (!st) return
  if (!st.isFile() || !mine(st)) throw new UnsafeFileError('a quest file is not a plain file of yours')
  if ((st.mode & 0o777) !== 0o600) fs.chmodSync(p, 0o600)
}

/**
 * COULD SQLITE READ THIS AT ALL? Looked at before SQLite is, because opening a
 * main file it does not recognise, or an empty one, deletes the -wal beside
 * it, and that may be the only copy of the latest quests.
 */
export function looksReadable(file: string): boolean {
  const fd = fs.openSync(file, 'r')
  try {
    if (fs.fstatSync(fd).size === 0) return (lstat(`${file}-wal`)?.size ?? 0) === 0
    const head = Buffer.alloc(HEADER.length)
    fs.readSync(fd, head, 0, head.length, 0)
    return head.equals(HEADER)
  } finally {
    fs.closeSync(fd)
  }
}

const stampOf = (now: number): string => {
  const d = new Date(Number.isFinite(now) ? now : 0)
  return d.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')
}

/** A name nobody has, for a file being moved out of the way. */
function freeName(file: string, what: string, now: number): string {
  const base = path.join(path.dirname(file), `${path.basename(file, '.db')}.${what}-${stampOf(now)}`)
  let to = `${base}.db`
  for (let n = 2; SIDES.some((s) => lstat(to + s)); n++) to = `${base}-${n}.db`
  return to
}

/** The name a damaged database is kept under. */
export const asideName = (file: string, now: number): string => freeName(file, 'unreadable', now)

/** The same file under another name as well, or where that cannot be done (ExFAT), a copy of it. */
export function keepAs(from: string, to: string): void {
  try {
    fs.linkSync(from, to)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') throw err
    fs.copyFileSync(from, to, fs.constants.COPYFILE_FICLONE)
    fs.chmodSync(to, 0o600)
  }
}

/** Move only what was left beside a database it does not belong to. Returns its new path. */
export function setAsideLeftover(file: string, now: number): string {
  const to = freeName(file, 'leftover', now)
  for (const side of ['-wal', '-shm', '-journal'] as const) if (lstat(file + side)) fs.renameSync(file + side, to + side)
  return `${to}-wal`
}

/** Which file is at this path, and how it stands. Null: none. */
export interface Identity {
  dev: number
  ino: number
  size: number
  mtimeMs: number
}

export function identity(file: string): Identity | null {
  const st = lstat(file)
  return st ? { dev: st.dev, ino: st.ino, size: st.size, mtimeMs: st.mtimeMs } : null
}

export const sameIdentity = (a: Identity | null, b: Identity | null): boolean =>
  a !== null && b !== null && a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs

/** A private copy of a database to look at, so that looking changes nothing. APFS makes it at once, whatever its size. */
export function copyToLook(from: string, sides: readonly string[]): { file: string; done(): void } {
  const dir = fs.mkdtempSync(path.join(path.dirname(from), `.look-${process.pid}-`))
  const done = () => fs.rmSync(dir, { recursive: true, force: true })
  try {
    fs.chmodSync(dir, 0o700)
    const file = path.join(dir, 'copy.db')
    for (const side of sides) if (lstat(from + side)) fs.copyFileSync(from + side, file + side, fs.constants.COPYFILE_FICLONE)
    return { file, done }
  } catch (err) {
    done()
    throw err
  }
}

/** Where a database is built before it takes its place. A name of its own: another harNES may be at the same. */
export const buildName = (file: string): string => path.join(path.dirname(file), `building-${process.pid}.db`)

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** Copies and half-built files left by a run that was killed: those of any process that is gone, and our own. */
export function clearLeft(file: string): void {
  const dir = path.dirname(file)
  for (const name of fs.readdirSync(dir)) {
    const pid = Number(/^(?:\.look|building)-(\d+)/.exec(name)?.[1] ?? NaN)
    if (Number.isInteger(pid) && (pid === process.pid || !alive(pid))) fs.rmSync(path.join(dir, name), { recursive: true, force: true })
  }
}
