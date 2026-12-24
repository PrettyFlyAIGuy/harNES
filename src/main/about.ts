/**
 * THE ABOUT WINDOW. Its own small window, never the board's: main/window does
 * not know it, so nothing that asks for the window (quit, the Dock icon, focus,
 * the saved frame) can get this one. Its page has no preload and runs no script.
 */

import { app, BrowserWindow, shell } from 'electron'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { aboutLink, closesAbout } from '@core/about'
import { smallInk, type System } from '@core/theme'
import { log } from './log'

const __dirname_ = path.dirname(fileURLToPath(import.meta.url))

export const ABOUT_SIZE = { width: 640, height: 536 }

/** The theme's colors for the page. Only hex colors: a theme is a file anyone can write. */
export function aboutColors({ palette }: System): string {
  const roles = { bg: palette.bg, paper: palette.paper, text: palette.text, dim: smallInk(palette), border: palette.border, accent: palette.accent, selected: palette.selected, logo: palette.dangerFill }
  const vars = Object.entries(roles).filter(([, hex]) => /^#[0-9a-f]{3,8}$/i.test(hex)).map(([role, hex]) => `--about-${role}: ${hex};`)
  return `:root { ${vars.join(' ')} }`
}

/** In the app the licenses are in its Resources folder (electron-builder.yml), otherwise in the repository. */
export function licenseFile(): string {
  return path.join(app.isPackaged ? process.resourcesPath : app.getAppPath(), 'LICENSE')
}

function follow(url: string): void {
  const link = aboutLink(url)
  if (link?.kind === 'licenses') shell.showItemInFolder(licenseFile())
  else if (link) void shell.openExternal(link.url).catch((err) => log.warn('about-link-failed', { err: String(err) }))
}

/** Opens it, or brings the open one forward. */
export function createAboutWindow(theme: () => System): { open(env?: Record<string, string | undefined>): void; close(): void } {
  let win: BrowserWindow | null = null

  const show = (w: BrowserWindow, env: Record<string, string | undefined>): void => {
    if (w.isDestroyed() || env['HARNES_SMOKE_HIDDEN']) return
    w.show()
    w.focus()
  }

  return {
    close: () => win?.close(),
    open(env = process.env) {
      if (win) return show(win, env)
      const system = theme()
      const opened = new BrowserWindow({
        ...ABOUT_SIZE,
        useContentSize: true,
        center: true,
        resizable: false,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
        title: 'About harNES',
        titleBarStyle: 'hidden',
        backgroundColor: system.palette.bg,
        show: false,
        webPreferences: { javascript: false, contextIsolation: true, nodeIntegration: false, sandbox: true },
      })
      win = opened
      opened.on('closed', () => { win = null })

      const page = opened.webContents
      page.setWindowOpenHandler(({ url }) => {
        follow(url)
        return { action: 'deny' }
      })
      page.on('will-navigate', (e, url) => {
        e.preventDefault()
        follow(url)
      })
      // Taken here, before the page or a menu: neither key can reach the board.
      page.on('before-input-event', (e, key) => {
        if (!closesAbout(key)) return
        e.preventDefault()
        opened.close()
      })
      // Nothing in it to keep: the next About opens a new one.
      page.on('render-process-gone', () => { if (!opened.isDestroyed()) opened.destroy() })

      const devUrl = env['VITE_DEV_SERVER_URL']
      const loaded = devUrl ? opened.loadURL(new URL('about.html', devUrl).href) : opened.loadFile(path.join(__dirname_, '../../dist/renderer/about.html'))
      // Colored before it is shown.
      void loaded.then(() => page.insertCSS(aboutColors(system))).then(() => show(opened, env)).catch((err) => {
        log.error('about-window-failed', { err: String(err) })
        if (!opened.isDestroyed()) opened.destroy()
      })
    },
  }
}
