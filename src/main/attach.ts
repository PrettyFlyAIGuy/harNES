/**
 * FILES INTO A PANE. The window says which pane and which files; this makes sure
 * they get there or that somebody is told why not. The rules are core/attach's.
 *
 * One pane, one queue: two drops go in one after the other, and a file that is
 * still waiting to go in is not queued a second time by dropping it again.
 */

import { constants } from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { attachmentName } from '@core/attachments'
import { attachArrived, attachSays, dropNames, attachWait, attachWrites, sameBox, unsafeName, type AttachItem, type AttachPane, type AttachSay } from '@core/attach'
import { log } from './log'

/** How often the pane is looked at. */
const LOOK_MS = 200
/** Said out loud only when it takes this long: most waits are over before that. */
const SAY_AFTER_MS = 1_200
/** How long a drop waits for a pane that is starting or asking. */
const HOLD_MS = 15 * 60_000
/** When it is said that the pane does not look ready: neither a question nor a prompt box harNES knows. */
const UNSEEN_MS = 15_000
/** ...less where unsent text is known to be: it has been at its prompt, and a long draft in a small pane hides the box. */
const DRAFT_MS = 1_000
/** ...and for a Codex that does not say it has begun. */
const SETTLE_MS = 8_000
/** How long the pane has to show it, and the most when it has not printed at all since. */
const SHOW_MS = 10_000
const SILENT_MS = 45_000

/** How long a file that may go away is waited for while harNES keeps a copy of it, and the most copied where it cannot be cloned. */
const KEEP_MS = 5_000
const COPY_MAX = 200_000_000

/** Image files both agents open by themselves. Any other picture is made a PNG first. */
const OPENS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp'])

/**
 * `ask`: it stays up, with what can be done about it. `wait`: the files can be let go of.
 * `add`: they can also be put in now, by somebody who can see that the pane is ready.
 */
export interface AttachNote { pane: string; say: string | null; ask?: 'wait' | 'add' }
export type AttachAnswer = 'add' | 'cancel'
export interface AttachFile { path: string; picture: boolean }
export interface AttachResult { ok: boolean; say?: string }

export interface AttachDeps {
  pane(id: string): AttachPane | null
  /** Main's picture of the pane is of all it has printed. See main/screens. */
  current(id: string): boolean
  /** Goes up whenever the pane prints. */
  printed(id: string): number
  /** Goes up whenever the owner puts input into the pane. */
  typed(id: string): number
  /** False: the terminal is gone or refused it. */
  write(id: string, data: string): boolean
  /** Something unsent is in its box now. */
  drafted(id: string): void
  note(n: AttachNote): void
  /** Where copies are kept. harNES's alone: what is in it is deleted when it is old (sweepKept). */
  keepDir(): string
  /** Folders whose files go away by themselves. */
  tempDirs(): string[]
  /** This picture as PNG bytes, or null when it cannot be read. */
  toPng(file: string): Buffer | null
  /** For tests. */
  clone?(from: string, to: string, mode: number): Promise<void>
  now?(): number
  wait?(ms: number): Promise<void>
}

export interface Attacher {
  attach(id: string, files: readonly AttachFile[]): Promise<AttachResult>
  /** What somebody said to a note that asks. */
  answer(id: string, what: AttachAnswer): void
}

/** Codex opens a picture when the message is sent, not when it is dropped, and a draft may wait for days. */
export const KEPT_MS = 7 * 24 * 60 * 60_000

/** Delete the copies older than KEPT_MS. Only plain files, and only in the folder of copies. */
export async function sweepKept(dir: string, now = Date.now()): Promise<number> {
  let gone = 0
  for (const name of await fsp.readdir(dir).catch(() => [] as string[])) {
    const file = path.join(dir, name)
    try {
      const st = await fsp.lstat(file)
      if (!st.isFile() || now - st.mtimeMs < KEPT_MS) continue
      await fsp.unlink(file)
      gone += 1
    } catch { /* gone already, or not ours to delete: the next sweep looks again */ }
  }
  if (gone > 0) log.info('drop-copies-deleted', { files: gone })
  return gone
}

export function createAttacher(deps: AttachDeps): Attacher {
  const now = deps.now ?? (() => performance.now())
  const wait = deps.wait ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const lines = new Map<string, Promise<unknown>>()
  /** Paths waiting to be written, per pane. */
  const waiting = new Map<string, Map<string, number>>()
  /** Drops are numbered. An answer to a pane's note goes for every drop into it so far: the note names them all. */
  let drops = 0
  const answers = new Map<string, Record<AttachAnswer, number>>()
  const answered = (id: string, what: AttachAnswer, drop: number): boolean => (answers.get(id)?.[what] ?? 0) >= drop

  /** A path of our own under attachments: never over another file. */
  const own = async (name: string, put: (to: string) => Promise<unknown>): Promise<string> => {
    const dir = deps.keepDir()
    await fsp.mkdir(dir, { recursive: true, mode: 0o700 })
    await fsp.chmod(dir, 0o700)
    const { name: stem, ext } = path.parse(name)
    for (let i = 0; ; i++) {
      const to = path.join(dir, `${stem}${i > 0 ? `-${i}` : ''}${ext}`)
      try {
        await put(to)
        // A clone brings the first file's rights and date with it: readable by nobody else, and old from today.
        await fsp.chmod(to, 0o600)
        await fsp.utimes(to, new Date(), new Date())
        return to
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
      }
    }
  }

  const clone = deps.clone ?? fsp.copyFile

  /** The file as the agent will be given it, or why it cannot be. */
  const ready = async (f: AttachFile): Promise<AttachItem | AttachSay> => {
    if (typeof f?.path !== 'string' || !f.path.startsWith('/')) return 'gone'
    if (unsafeName(f.path)) return 'name'
    let file = f.path
    try {
      const st = await fsp.stat(file)
      if (st.isDirectory()) return { path: file, picture: false }
      const real = await fsp.realpath(file)
      if (f.picture && !OPENS.has(path.extname(file).toLowerCase())) {
        const png = deps.toPng(file)
        // One harNES cannot read either: its path is still something the agent can act on.
        if (!png) return { path: file, picture: false }
        const name = attachmentName('image/png', new Date(), 0)
        file = await own(name, (to) => fsp.writeFile(to, png, { flag: 'wx', mode: 0o600 }))
      } else if (deps.tempDirs().some((d) => real.startsWith(d.endsWith('/') ? d : `${d}/`))) {
        // THE FLOATING SCREENSHOT is a file macOS deletes when the drag is over. A clone costs no space, and mostly no time;
        // a big file on a busy disk took over 15 seconds, so past KEEP_MS the file is given as it is.
        const kept = own(path.basename(file), async (to) => {
          try {
            await clone(f.path, to, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE_FORCE)
          } catch (err) {
            if ((err as NodeJS.ErrnoException).code === 'EEXIST' || st.size > COPY_MAX) throw err
            await clone(f.path, to, constants.COPYFILE_EXCL)
          }
        }).catch(() => null)
        file = (await Promise.race([kept, wait(KEEP_MS).then(() => null)])) ?? file
      }
      return { path: file, picture: f.picture === true }
    } catch (err) {
      log.warn('drop-unreadable', { code: (err as NodeJS.ErrnoException).code ?? 'unknown' })
      return 'gone'
    }
  }

  const deliver = async (id: string, items: AttachItem[], what: string, drop: number): Promise<AttachResult> => {
    const from = now()
    const n = items.length
    let name = deps.pane(id)?.name ?? 'That pane'
    let said: string | null = null
    const say = (why: AttachSay | null): void => {
      const waits = why === 'stuck' || why === 'asking' || why === 'starting' || why === 'settling' || why === 'unseen'
      const text = why && attachSays(why, name, waits ? dropNames([...(waiting.get(id)?.keys() ?? [])]) : what)
      if (text === said) return
      said = text
      const ask = why === 'stuck' ? 'add' : waits ? 'wait' : null
      deps.note({ pane: id, say: text, ...(ask ? { ask } : {}) })
    }
    const end = (why: AttachSay | null, how: string): AttachResult => {
      log[why ? 'warn' : 'info'](why ? 'drop-failed' : 'drop-added', { pane: id, files: n, pictures: items.filter((i) => i.picture).length, how, ms: Math.round(now() - from) })
      say(why)
      return why ? { ok: false, say: attachSays(why, name, what) } : { ok: true }
    }

    /** Until the pane may be written to: null, or why it never could be. */
    const open = async (): Promise<AttachSay | 'canceled' | null> => {
      const began = now()
      let blind = 0
      let unseenFrom: number | null = null
      let held: string | null = null
      for (;;) {
        const p = deps.pane(id)
        if (!p) return 'closed'
        name = p.name
        const why = attachWait(p)
        if (answered(id, 'cancel', drop)) return 'canceled'
        let stuck = false
        if (why !== held) {
          held = why
          if (why) log.info('drop-waits', { pane: id, why })
        }
        if (why === null) {
          // THE LAST LOOK is at the screen as it is: a question may be on its way.
          // One that never stops printing is as current as it gets.
          if (deps.current(id) || (blind += LOOK_MS) > 1_500) return null
        } else if (why === 'unseen' || why === 'settling') {
          unseenFrom ??= now()
          // NOT TYPED BLIND: a screen harNES cannot place may be a list, and a letter chooses something there.
          // Somebody looking at the pane may say it is ready; a question that harNES does see still stops that.
          stuck = now() - unseenFrom >= (why === 'settling' ? SETTLE_MS : UNSEEN_MS)
          if (answered(id, 'add', drop)) return null
          if (why === 'unseen' && p.draft && now() - unseenFrom >= DRAFT_MS) return null
        } else unseenFrom = null
        if (now() - began > HOLD_MS) return 'gave-up'
        if (why && now() - began >= SAY_AFTER_MS) say(stuck ? 'stuck' : why)
        await wait(LOOK_MS)
      }
    }

    /** Look for it. `ignored`: the pane has printed since, and its box is just as it was. */
    const shown = async (before: string, printed: number, typed: number): Promise<'yes' | 'ignored' | 'no' | 'closed'> => {
      const began = now()
      for (;;) {
        await wait(LOOK_MS)
        const p = deps.pane(id)
        if (!p) return 'closed'
        if (attachArrived(before, p.screen, items) >= n) return 'yes'
        const heard = deps.printed(id) !== printed
        const past = now() - began
        if (past >= SAY_AFTER_MS * 2) say('adding')
        if (past < (heard ? SHOW_MS : SILENT_MS)) continue
        const mine = deps.typed(id) === typed
        return heard && mine && deps.current(id) && attachArrived(before, p.screen, items) === 0 && sameBox(before, p.screen, p.agentId) ? 'ignored' : 'no'
      }
    }

    const put = async (list: AttachItem[]): Promise<'yes' | 'ignored' | 'no' | 'closed' | 'canceled' | AttachSay> => {
      const stop = await open()
      if (stop) return stop
      const p = deps.pane(id)!
      const before = p.screen ?? ''
      const printed = deps.printed(id)
      for (const w of attachWrites(list, p)) if (!deps.write(id, w)) return 'closed'
      if (p.agent) deps.drafted(id)
      return shown(before, printed, deps.typed(id))
    }

    let got = await put(items)
    const agent = deps.pane(id)?.agent === true
    // ONCE MORE, and only when the pane was seen to have heard and done nothing. The path as
    // plain typing: should the first turn up after all, the same picture is not in there twice by paste.
    const again = got === 'ignored' && agent
    if (again) {
      log.info('drop-retry', { pane: id })
      got = await put(items.map((i) => ({ ...i, picture: false })))
    }
    switch (got) {
      case 'canceled': say(null); log.info('drop-canceled', { pane: id, files: n }); return { ok: true }
      case 'yes': return end(null, again ? 'second try' : 'first try')
      case 'ignored': case 'no': return end('not-shown', got)
      default: return end(got, got)
    }
  }

  return {
    answer(id, what) { answers.set(id, { ...(answers.get(id) ?? { add: 0, cancel: 0 }), [what]: drops }) },
    async attach(id, files) {
      const list = Array.isArray(files) ? files.slice(0, 200) : []
      const name = deps.pane(id)?.name ?? 'That pane'
      const mine = waiting.get(id) ?? new Map<string, number>()
      waiting.set(id, mine)
      const fresh = list.filter((f) => !mine.has(f?.path))
      if (list.length > 0 && fresh.length === 0) {
        log.info('drop-repeated', { pane: id, files: list.length })
        return { ok: true }
      }
      for (const f of fresh) mine.set(f.path, 1)
      // Read NOW, before the queue: a file that is about to be deleted is copied while it is there.
      const drop = ++drops
      const what = dropNames(fresh.map((f) => String(f?.path)))
      let told = false
      const slow = setTimeout(() => {
        told = true
        deps.note({ pane: id, say: attachSays('reading', name, what) })
      }, SAY_AFTER_MS)
      const made = await Promise.all(fresh.map(ready)).finally(() => clearTimeout(slow))
      if (told) deps.note({ pane: id, say: null })
      const items = made.filter((m): m is AttachItem => typeof m !== 'string')
      const bad = made.find((m): m is AttachSay => typeof m === 'string')
      const refuse = (): AttachResult => {
        const say = attachSays(bad ?? 'gone', name, dropNames(fresh.filter((_f, i) => typeof made[i] === 'string').map((f) => String(f?.path))))
        log.warn('drop-failed', { pane: id, files: made.length - items.length, how: bad ?? 'nothing' })
        deps.note({ pane: id, say })
        return { ok: false, say }
      }
      const done = () => { for (const f of fresh) mine.delete(f.path) }
      if (items.length === 0) {
        done()
        return refuse()
      }
      const turn = (lines.get(id) ?? Promise.resolve()).then(() => deliver(id, items, what, drop))
      const line = turn.catch(() => {}).finally(() => {
        done()
        if (lines.get(id) === line) {
          lines.delete(id)
          if (mine.size === 0) waiting.delete(id)
        }
      })
      lines.set(id, line)
      const r = await turn
      return bad ? refuse() : r
    },
  }
}
