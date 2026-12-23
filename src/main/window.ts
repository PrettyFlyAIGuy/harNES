/**
 * The one window. Owns the BrowserWindow and the last good frame, so nothing else
 * holds a reference that can go stale when it closes.
 */

import { steadyNow } from '@core/steadyClock'
import { BrowserWindow, shell } from 'electron'
import { externalUrl } from '@core/links'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { WindowBounds } from '@core/layout'
import { MIN_PANE_PX } from '@core/ledgerFit'
import { log } from './log'
import { windowHash } from './verify'

const __dirname_ = path.dirname(fileURLToPath(import.meta.url))

/** Everything across the window that is not the stage column: both rails and the board's gaps (measured: 1600 - 896). */
export const WINDOW_CHROME_PX = 704

export interface FrameSource {
  isDestroyed(): boolean
  isMinimized(): boolean
  isFullScreen(): boolean
  getNormalBounds(): WindowBounds
}

/**
 * What should be saved. A minimised or fullscreen window reports bounds that are
 * not the layout you want restored, so the last NORMAL frame is what gets saved.
 */
export function savedFrame(win: FrameSource | null, last: WindowBounds | null): WindowBounds | null {
  return win && !win.isDestroyed() && !win.isMinimized() && !win.isFullScreen() ? win.getNormalBounds() : last
}

/** The dev server reloading its own page is not a link anyone clicked. */
function isAppUrl(href: string, env: Record<string, string | undefined>): boolean {
  const dev = env['VITE_DEV_SERVER_URL']
  return Boolean(dev && href.startsWith(dev))
}

export interface WindowHost {
  get(): BrowserWindow | null
  open(bounds: WindowBounds | null, env?: Record<string, string | undefined>): BrowserWindow
  /** The frame to save now. */
  frame(): WindowBounds | null
  /** Last known normal frame, kept so a minimised quit still saves a sane one. */
  lastFrame(): WindowBounds | null
  noteFrame(bounds: WindowBounds | null): void
  send(channel: string, ...args: unknown[]): void
  /** Closed with its button: hidden, its page and terminals alive. */
  closed(): boolean
  /** Bring it to the front, from closed or minimised too. Does nothing on a scripted hidden run. */
  reveal(env?: Record<string, string | undefined>): void
  /** The owner came back (the Dock icon, harNES opened again): a page that crashed for good is loaded anew, in the same window. True if it was. */
  revive(): boolean
}

/** A page that keeps crashing is loaded again this many times in RELOAD_WINDOW_MS, then left. */
const RELOADS = 3
const RELOAD_WINDOW_MS = 60_000

/**
 * `onRendererReset`: the window went or is starting over, so what it owed is forgotten.
 * `mayClose`: harNES is quitting, so a close is a close.
 */
export function createWindowHost(hooks: {
  onRendererReset?: () => void
  mayClose?: () => boolean
  /** The window got or lost the focus; `itself`: by being opened, not by somebody asking for it. See main/presence. */
  onFocus?: (on: boolean, itself: boolean) => void
} = {}): WindowHost {
  let win: BrowserWindow | null = null
  let closed = false
  let reloads: number[] = []
  /** A crashed page is about to be loaded again by itself. */
  let due = false
  let last: WindowBounds | null = null

  return {
    get: () => win,
    frame: () => savedFrame(win, last),
    lastFrame: () => last,
    noteFrame(bounds) { last = bounds },
    send(channel, ...args) { win?.webContents.send(channel, ...args) },
    // Asked of the window, not its 'show' event: macOS sends that late, and for windows merely uncovered.
    closed: () => closed && !!win && !win.isVisible(),
    reveal(env = process.env) {
      if (!win || win.isDestroyed() || env['HARNES_SMOKE_HIDDEN']) return
      closed = false
      if (win.isMinimized()) win.restore()
      win.show()
      win.focus()
    },
    // Once per press: isCrashed is false from the reload on. Each press is somebody asking, so the count starts over;
    // a page that crashes on is left again after RELOADS more. Not while the page's own reload is still to come (`due`).
    revive() {
      if (!win || win.isDestroyed() || due || !win.webContents.isCrashed()) return false
      log.info('window-revived')
      reloads = []
      win.webContents.reload()
      return true
    },

    open(bounds, env = process.env) {
      // A capture run ignores the saved frame. The three theme plates have to differ
      // by NOTHING except the palette, and a window restored to whatever size it was
      // left at last time makes three images of three different boards.
      const plate = Boolean(env['HARNES_SMOKE_SHOT'])
      const opened = new BrowserWindow({
        ...(plate ? {} : (bounds ?? {})),
        width: plate ? 1440 : (bounds?.width ?? 1440),
        height: plate ? 900 : (bounds?.height ?? 900),
        // NO NARROWER THAN A PANE'S LAST TITLE BAR. With both rails out
        // (312px each) and the board's gaps, the stage column is the window
        // less WINDOW_CHROME_PX; below this the stage could not hold even one
        // MIN_PANE_PX pane, and its title bar would clip (core/ledgerFit).
        minWidth: WINDOW_CHROME_PX + MIN_PANE_PX + 16,
        minHeight: 480,
        // Always explicit: a transparent window composites onto the desktop.
        backgroundColor: '#000000',
        show: false,
        webPreferences: {
          preload: path.join(__dirname_, '../preload/preload.mjs'),
          contextIsolation: true,
          nodeIntegration: false,
          // A closed (hidden) window still parses output and reports screens at
          // full speed: status, and anything that types into a pane, read them.
          backgroundThrottling: false,
        },
      })
      win = opened

      // NO WEB PAGE EVER OPENS INSIDE harNES. Whatever asks the window to open
      // another one, or to leave its own page, is a link: http(s) goes to the
      // browser, everything else is refused. The terminal routes its links to
      // the browser itself; this is what stops any route that forgets to.
      opened.webContents.setWindowOpenHandler(({ url }) => {
        const href = externalUrl(url)
        if (href) void shell.openExternal(href)
        return { action: 'deny' }
      })
      opened.webContents.on('will-navigate', (e, url) => {
        if (url === opened.webContents.getURL()) return
        e.preventDefault()
        const href = externalUrl(url)
        if (href && !isAppUrl(href, env)) void shell.openExternal(href)
      })

      let opening = false
      opened.on('focus', () => hooks.onFocus?.(true, opening))
      opened.on('blur', () => hooks.onFocus?.(false, false))

      // The smoke harness runs beside real work, so it must not take the screen.
      opened.once('ready-to-show', () => {
        if (env['HARNES_SMOKE_HIDDEN']) return
        opening = true
        win?.show()
        setTimeout(() => { opening = false }, 1_000)
      })

      const devUrl = env['VITE_DEV_SERVER_URL']
      const file = path.join(__dirname_, '../../dist/renderer/index.html')
      const hash = windowHash(env)
      if (devUrl) void opened.loadURL(hash ? `${devUrl}#${hash}` : devUrl)
      else void opened.loadFile(file, hash ? { hash } : {})

      // CLOSING HIDES. The terminals and their history live in this window's page
      // and nowhere else, so destroying it empties every one of them. A page
      // that has crashed for good has nothing left to keep: that one closes,
      // and the Dock icon opens a fresh window.
      opened.on('close', (e) => {
        if (hooks.mayClose?.() || opened.webContents.isCrashed()) return
        e.preventDefault()
        last = savedFrame(opened, last)
        closed = true
        if (!opened.isFullScreen()) return opened.hide()
        // Hidden while full screen, macOS leaves its black space behind.
        opened.once('leave-full-screen', () => { if (closed) opened.hide() })
        opened.setFullScreen(false)
      })
      opened.on('closed', () => {
        win = null
        closed = false
        hooks.onRendererReset?.()
      })
      opened.webContents.on('render-process-gone', (_e, details) => {
        hooks.onRendererReset?.()
        if (hooks.mayClose?.() || details.reason === 'clean-exit') return
        // With no Reload in the menu, a crashed page is loaded again here.
        const now = steadyNow()
        reloads = [...reloads.filter((t) => now - t < RELOAD_WINDOW_MS), now]
        const again = reloads.length <= RELOADS
        log.error('window-crashed', { reason: details.reason, reloading: again })
        if (!again) return
        due = true
        setTimeout(() => { due = false; if (!opened.isDestroyed()) opened.webContents.reload() }, 0)
      })
      opened.webContents.on('did-start-loading', () => hooks.onRendererReset?.())
      return opened
    },
  }
}
