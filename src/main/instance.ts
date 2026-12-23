/**
 * TAKING TURNS. Only one harNES may use ~/.harnes at a time (main/singleInstance),
 * and quitting takes time: usually a second or two, up to a quarter of a minute
 * on a very slow Mac. A copy opened meanwhile must neither start beside the
 * old one nor vanish, so the one that is running leaves a note of how it is
 * doing, ~/.harnes/instance.json, and the new one reads it before it asks for
 * the lock. (Asking a copy that does not answer is not harmless: after 20
 * seconds Chromium kills it, saved or not.)
 *
 * The note's own time on disk is the heartbeat: touched every BEAT_MS while
 * the app is answering at all.
 */

import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { PS_UTC, psStartMs } from '@core/procStart'

export type InstanceState = 'up' | 'quitting' | 'done'
export interface InstanceNote {
  pid: number
  /** When that process started, so a pid used again is not taken for harNES. */
  born: number | null
  state: InstanceState
  /** Since when. */
  at: number
}

export const BEAT_MS = 5_000
/** No heartbeat for this long: it is not answering. */
export const SILENT_MS = 20_000
/** Quitting for longer than this: stuck. Past the quit's own hard stop (index.ts shutdown). */
export const QUIT_STUCK_MS = 30_000
/** Everything saved, and the process still there: it is ended within this (endForCertain). */
export const DONE_MS = 4_000

/**
 * What a copy that has just been opened does.
 * start: nobody is there. open: harNES is open and answering, so it comes to
 * the front and this one goes. closing: wait for it. The stuck ones: wait, and say so.
 */
export type Turn = 'start' | 'open' | 'closing' | 'stuck-closing' | 'stuck-open'

/**
 * `watched`: how long this copy has itself seen the very same note, on a clock
 * nobody can set. It is the age whenever the note is dated in the future (the
 * Mac's clock was set back since), so such a note holds nobody up.
 */
export function turnNow(note: InstanceNote | null, beat: number, alive: boolean, now: number, watched = 0): Turn {
  if (!note || !alive) return 'start'
  const age = (t: number): number => (t > now ? watched : now - t)
  if (note.state === 'done') return age(note.at) < DONE_MS ? 'closing' : 'start'
  if (note.state === 'quitting') return age(note.at) < QUIT_STUCK_MS ? 'closing' : 'stuck-closing'
  return age(beat) < SILENT_MS ? 'open' : 'stuck-open'
}

const noteFile = (home: string): string => path.join(home, 'instance.json')

export function readNote(home: string): { note: InstanceNote | null; beat: number } {
  try {
    const o = JSON.parse(fs.readFileSync(noteFile(home), 'utf8')) as Partial<InstanceNote>
    if (typeof o.pid !== 'number' || typeof o.at !== 'number' || (o.state !== 'up' && o.state !== 'quitting' && o.state !== 'done')) return { note: null, beat: 0 }
    return { note: { pid: o.pid, born: typeof o.born === 'number' ? o.born : null, state: o.state, at: o.at }, beat: fs.statSync(noteFile(home)).mtimeMs }
  } catch {
    return { note: null, beat: 0 }
  }
}

/** The last time a pid was checked to be the one the note means: a waiting copy asks four times a second, and `ps` is not cheap. */
let checked: { pid: number; at: number } | null = null

/** Is the process the note names still there? When it cannot be told, yes: waiting is safe, starting beside it is not. */
export function stillThere(note: InstanceNote): boolean {
  try {
    process.kill(note.pid, 0)
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM'
  }
  if (note.born === null || (checked?.pid === note.pid && performance.now() - checked.at < 5_000)) return true
  try {
    const born = psStartMs(execFileSync('/bin/ps', ['-o', 'lstart=', '-p', String(note.pid)], { encoding: 'utf8', timeout: 10_000, env: { ...process.env, ...PS_UTC } }))
    if (born !== null && Math.abs(born - note.born) >= 3_000) return false
    checked = { pid: note.pid, at: performance.now() }
    return true
  } catch {
    return true
  }
}

let watching: { print: string; since: number } | null = null

export function turn(home: string, now = Date.now()): Turn {
  const { note, beat } = readNote(home)
  const print = JSON.stringify([note, beat])
  if (watching?.print !== print) watching = { print, since: performance.now() }
  return turnNow(note, beat, note !== null && note.pid !== process.pid && stillThere(note), now, performance.now() - watching.since)
}

/** The running copy's note. Never throws: a note that cannot be written costs only the waiting. */
export interface Tenure {
  say(state: InstanceState): void
}

export function holdInstance(home: string): Tenure {
  const note: InstanceNote = { pid: process.pid, born: Math.round(Date.now() - process.uptime() * 1_000), state: 'up', at: Date.now() }
  const write = (): void => {
    try {
      fs.mkdirSync(home, { recursive: true, mode: 0o700 })
      const tmp = `${noteFile(home)}.${process.pid}.tmp`
      fs.writeFileSync(tmp, JSON.stringify(note))
      fs.renameSync(tmp, noteFile(home))
    } catch {
      // See above.
    }
  }
  write()
  setInterval(() => {
    try {
      const t = new Date()
      fs.utimesSync(noteFile(home), t, t)
    } catch {
      write()
    }
  }, BEAT_MS).unref?.()
  return {
    say(state) {
      note.state = state
      note.at = Date.now()
      write()
    },
  }
}

/** Set by the starter (main/boot) before the app loads. Absent on scripted runs, which take no turns. */
let mine: Tenure | null = null
export const setTenure = (t: Tenure): void => { mine = t }
export const sayInstance = (state: InstanceState): void => mine?.say(state)

/**
 * GONE FOR CERTAIN. Electron can wait on its own threads for minutes after it
 * was told to exit, holding everything up. Called when nothing is left to
 * lose: a helper outside this process gives it `ms`, then ends it.
 */
export function endForCertain(pid = process.pid, ms = 2_000): void {
  try {
    const n = Math.max(1, Math.round(ms / 100))
    spawn('/bin/sh', ['-c', `i=0; while kill -0 "$0" 2>/dev/null; do [ $i -ge ${n} ] && { kill -9 "$0"; exit; }; i=$((i+1)); sleep 0.1; done`, String(pid)], { detached: true, stdio: 'ignore' }).unref()
  } catch {
    // The normal exit still stands.
  }
}

/** What the waiting copy's window says. */
export function waitingWords(t: 'closing' | 'stuck-closing' | 'stuck-open'): { title: string; body: string[] } {
  if (t === 'closing') {
    return { title: 'WAITING FOR harNES TO CLOSE', body: ['The harNES you quit is still saving its board. This one opens by itself as soon as that is\u00a0done.'] }
  }
  const how = 'This one opens by itself once the other is gone. To end it: press Option, Command and Escape, choose the harNES that is not responding, then press Force\u00a0Quit.'
  return t === 'stuck-closing'
    ? { title: 'harNES IS STUCK CLOSING', body: ['The harNES you quit has not finished closing. Your board was saved when it began to\u00a0quit.', how] }
    : { title: 'harNES IS NOT ANSWERING', body: ['harNES is already open, but it is not answering. It may only be very\u00a0busy.', how] }
}
