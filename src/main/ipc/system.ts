/** What the window asks of the machine: links, ports, files, the log. */

import fsp from 'node:fs/promises'
import path from 'node:path'
import { CH } from '@shared/ipc'
import { attachmentName } from '@core/attachments'
import { externalUrl } from '@core/links'
import { levelFrom } from '@core/log'
import { log } from '../log'
import type { Pane } from '../panes'
import { forgetRole } from '../ports'
import type { IpcRouter } from './router'

export interface FolderChoice {
  title: string
  properties: Array<'openDirectory' | 'createDirectory'>
  buttonLabel: string
}

export interface SystemIpcDeps {
  panes: Map<string, Pane>
  ptyPid(id: string): number | null
  killPort(shellPid: number, pids: number[]): Promise<number>
  openExternal(url: string): void
  /** Send a banner now, to see whether macOS shows it. */
  testBanner?(): void
  /** macOS's own page for harNES's notifications. */
  bannerSettings?(): void
  /** Parented to the window when there is one. */
  chooseFolder(choice: FolderChoice): Promise<{ canceled: boolean; filePaths: string[] }>
  /** Where pasted and dropped attachments are kept. */
  attachmentsDir(): string
  push(): void
}

export function registerSystemIpc(ipc: IpcRouter, deps: SystemIpcDeps): void {
  const { panes, push } = deps
  /** True while a folder chooser is open, so a second one cannot stack. */
  let browsing = false

  /**
   * A link clicked in a pane. ONLY http and https: the text came out of a
   * terminal, which means it came out of whatever program was running there,
   * and a `file:` or custom-scheme URL handed to the OS is a way to run things.
   */
  ipc.handle(CH.testBanner, () => deps.testBanner?.())
  ipc.handle(CH.bannerSettings, () => deps.bannerSettings?.())
  ipc.handle(CH.openUrl, (_e, url: string) => {
    const href = externalUrl(url)
    if (!href) {
      log.warn('open-url-refused', { url: String(url).slice(0, 200) })
      return
    }
    deps.openExternal(href)
  })

  ipc.handle(CH.openPort, (_e, port: number) => {
    if (!Number.isInteger(port) || port <= 0 || port > 65535) return
    deps.openExternal(`http://localhost:${port}`)
  })

  ipc.handle(CH.killPort, async (_e, id: string, port: number) => {
    const pane = panes.get(id)
    const shellPid = deps.ptyPid(id)
    const entry = pane?.ports.find((p) => p.port === port)
    if (!pane || shellPid === null || !entry) return false
    const sent = await deps.killPort(shellPid, entry.pids)
    forgetRole(port)
    log.info('port-kill', { pane: id, port, pids: entry.pids, sent })
    // Off the strip at once rather than at the next scan: the click has to
    // visibly do something, and the scan will put it back if it did not.
    pane.ports = pane.ports.filter((p) => p.port !== port)
    push()
    return sent > 0
  })

  /**
   * Pick a directory that has no cartridge yet.
   *
   * NOTHING IS REMEMBERED HERE: the load that follows is what puts the folder
   * on harNES's own shelf, marked as chosen (lifecycle.createSession,
   * layout.ShelfRecord). Waiting for Claude Code's session file instead left a
   * folder off the shelf when nothing was typed, or when another agent ran it.
   */
  ipc.handle(CH.browseForProject, async () => {
    // ONE PANEL AT A TIME. Nothing stopped a second call stacking another
    // chooser behind the first, and a stack of app-modal panels is
    // indistinguishable from one that will not close: you dismiss the top and
    // the next is still there, in the same place, looking identical.
    if (browsing) {
      log.info('browse-project-ignored', { reason: 'a chooser is already open' })
      return null
    }
    browsing = true
    try {
      // PARENTED TO THE WINDOW, which on macOS is the difference between a
      // sheet that belongs to harNES and a loose application-modal panel. The
      // loose one is owned by nothing, so it does not go away with the window
      // that loaded it and it can be left painted over the board while the
      // main process is busy spawning the console you just chose - which is
      // exactly when this happens, every time.
      const res = await deps.chooseFolder({
        title: 'Choose a project',
        properties: ['openDirectory', 'createDirectory'],
        buttonLabel: 'Load Cartridge',
      })
      const picked = res.canceled ? null : (res.filePaths[0] ?? null)
      log.info('browse-project', { picked })
      return picked
    } finally {
      browsing = false
    }
  })

  /**
   * WHAT A DROPPED PATH MEANS, decided in main because only main can stat.
   *
   * A directory is the project. A FILE is its containing directory, which is
   * the forgiving reading and almost always the intended one - you drag the
   * thing you were just looking at, not the folder icon two levels up. Null for
   * anything that no longer exists or is neither, so the renderer can ignore a
   * drop rather than open a console somewhere that is not there.
   */
  ipc.handle(CH.folderForDrop, async (_e, p: string) => {
    if (typeof p !== 'string' || !p.startsWith('/')) return null
    try {
      const st = await fsp.stat(p)
      const dir = st.isDirectory() ? p : st.isFile() ? path.dirname(p) : null
      log.info('drop-folder', { folder: st.isDirectory(), opened: dir !== null })
      return dir
    } catch {
      return null
    }
  })

  ipc.handle(CH.saveAttachment, async (_e, bytes: Uint8Array, mime: string) => {
    const dir = deps.attachmentsDir()
    await fsp.mkdir(dir, { recursive: true })
    const now = new Date()
    // A second paste in the same second must not overwrite the first.
    for (let seq = 0; ; seq++) {
      const file = path.join(dir, attachmentName(String(mime), now, seq))
      try {
        await fsp.writeFile(file, Buffer.from(bytes), { flag: 'wx', mode: 0o600 })
        log.info('attachment-saved', { bytes: bytes.byteLength, mime })
        return file
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
      }
    }
  })

  // Renderer lines land in the SAME file, in order, rather than a second log
  // that has to be interleaved by hand. Levels are validated here because the
  // renderer is the untrusted side of the bridge, cheap as that check is.
  ipc.on(CH.log, (_e, entries: Array<{ lvl: string; msg: string; ctx?: Record<string, unknown> }>) => {
    if (!Array.isArray(entries)) return
    for (const entry of entries.slice(0, 256)) {
      if (!entry || typeof entry.msg !== 'string') continue
      log.fromRenderer(levelFrom(entry.lvl), entry.msg, entry.ctx)
    }
  })
}
