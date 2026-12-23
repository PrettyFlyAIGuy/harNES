/**
 * A NAMED LOGIN'S settings.json IS THE PERSON'S. harNES needs one entry in it,
 * the statusline that reports context, and changes nothing else.
 *
 * It used to be read and written out again at every start of a pane, and when it
 * could not be read the DEFAULT login's settings were written over it: one comma
 * too many, or two panes starting together, and the login's own permissions were
 * gone and the default's applied (found 2026-12-22). So:
 *  - a file that is there and cannot be read is never written, and that is said;
 *  - nothing is written when harNES's entry is already right;
 *  - what is written is written beside it and moved into place, one at a time,
 *    and only if the file is still the one that was read;
 *  - only a login that has no such file gets one from the default login.
 */

import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { readJsonObject, setJsonEntry } from '@core/jsonEdit'

type Warn = (msg: string, ctx?: Record<string, unknown>) => void
let say: Warn = () => {}
/** The run log, handed in (main/index): it asks main/profiles where it lives, so it cannot be imported here. */
export const logLoginTrouble = (f: Warn): void => { say = f }
export const warn: Warn = (msg, ctx) => say(msg, ctx)

/** `unread`: left alone, and the person is told. `kept`: readable, but not ours to change or not writable. */
export type SettingsOutcome = 'ok' | 'unread' | 'kept'

/** Claude Code writes this file too, and not in one piece: half a file is looked at again before it is called unreadable. */
const LOOKS = 4
const LOOK_AGAIN_MS = 60

let n = 0
/** Write beside the target, whole and on the disk. */
async function beside(target: string, text: string, mode: number): Promise<string> {
  const temp = `${target}.harnes-${process.pid}-${++n}.tmp`
  try {
    const f = await fsp.open(temp, 'wx', mode)
    try {
      await f.writeFile(text)
      // Past the umask: the file keeps the rights it had.
      await f.chmod(mode)
      await f.sync()
    } finally {
      await f.close()
    }
    return temp
  } catch (err) {
    await fsp.rm(temp, { force: true }).catch(() => {})
    throw err
  }
}

/** Make a file that is not there. False: there is one now, and it was left alone. */
export async function createFile(target: string, text: string, mode: number): Promise<boolean> {
  const temp = await beside(target, text, mode)
  try {
    // A link is refused where a name is taken. A rename would replace it.
    await fsp.link(temp, target)
    return true
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') return false
    throw err
  } finally {
    await fsp.rm(temp, { force: true }).catch(() => {})
  }
}

/** Replace a file of harNES's own, if it is not as it should be. */
export async function ownFile(target: string, text: string, mode: number): Promise<void> {
  if ((await fsp.readFile(target, 'utf8').catch(() => null)) === text) return
  await fsp.rename(await beside(target, text, mode), target)
}

const isMissing = (err: unknown): boolean => (err as NodeJS.ErrnoException).code === 'ENOENT'
/** The bytes as text, or null when they are not UTF-8: writing those back would change them. */
function asText(bytes: Buffer): string | null {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch {
    return null
  }
}

async function point(file: string, globalDir: string, statusLine: { type: string; command: string }): Promise<SettingsOutcome> {
  for (let look = 1; ; look++) {
    const again = look < LOOKS
    try {
      await fsp.lstat(file)
    } catch (err) {
      if (!isMissing(err)) return 'unread'
      const from = path.join(globalDir, 'settings.json')
      const seed = await fsp.readFile(from).then(asText, () => null)
      const text = (seed === null ? null : setJsonEntry(seed, 'statusLine', statusLine)) ?? `${JSON.stringify({ statusLine }, null, 2)}\n`
      const mode = seed === null ? 0o600 : (await fsp.stat(from)).mode & 0o777
      if (await createFile(file, text, mode | 0o600)) return 'ok'
      if (again) continue
      return 'kept'
    }
    let target: string
    let bytes: Buffer
    let mode: number
    try {
      target = await fsp.realpath(file)
      bytes = await fsp.readFile(target)
      mode = (await fsp.stat(target)).mode & 0o777
    } catch {
      return 'unread'
    }
    const text = asText(bytes)
    const value = text === null ? null : readJsonObject(text)
    if (text === null || !value) {
      if (!again) return 'unread'
      await new Promise((r) => setTimeout(r, LOOK_AGAIN_MS))
      continue
    }
    const have = value['statusLine'] as { type?: unknown; command?: unknown } | null | undefined
    if (have && have.type === statusLine.type && have.command === statusLine.command) return 'ok'
    // Linked to the default login's file: that one is never harNES's to write.
    const home = await fsp.realpath(globalDir).catch(() => globalDir)
    if (target.startsWith(home + path.sep)) return 'kept'
    const next = setJsonEntry(text, 'statusLine', statusLine)
    if (next === null) return 'kept'
    // A rename would replace a file its owner made read-only.
    await fsp.access(target, fs.constants.W_OK)
    const temp = await beside(target, next, mode)
    // From here to the rename nothing else of ours runs: whoever wrote it since it was read wins, and it is read again.
    let same = false
    try {
      same = fs.readFileSync(target).equals(bytes)
      if (same) fs.renameSync(temp, target)
    } finally {
      if (!same) await fsp.rm(temp, { force: true }).catch(() => {})
    }
    if (same) return 'ok'
    if (!again) return 'kept'
  }
}

const lines = new Map<string, Promise<unknown>>()

/** Have this settings.json run harNES's statusline. Never throws: a pane starts without its context reading rather than not at all. */
export function pointStatusline(file: string, globalDir: string, command: string): Promise<SettingsOutcome> {
  const run = (lines.get(file) ?? Promise.resolve()).then(async (): Promise<SettingsOutcome> => {
    try {
      return await point(file, globalDir, { type: 'command', command })
    } catch (err) {
      warn('login-settings-kept', { err: (err as NodeJS.ErrnoException).code ?? 'unknown' })
      return 'kept'
    }
  })
  lines.set(file, run)
  void run.then(() => { if (lines.get(file) === run) lines.delete(file) })
  return run
}

/* ---- what the person is told ---- */

const unread = new Map<string, string>()

/** Said once for a login, however many panes start on it, until it can be read again. */
export function noteSettings(login: string, file: string, outcome: SettingsOutcome): void {
  if (outcome !== 'unread') {
    unread.delete(login)
    return
  }
  if (!unread.has(login)) warn('login-settings-unread')
  unread.set(login, file)
}
export const unreadLogins = (): Array<{ login: string; file: string }> => [...unread].map(([login, file]) => ({ login, file }))
