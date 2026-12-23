/**
 * THE STARTER: whose turn it is, before anything of harNES is loaded. The app
 * itself (index.ts) opens its stores as it loads, so it is loaded only once
 * this copy has the lock. See main/instance for the note the copies leave each
 * other, and main/singleInstance for who is exempt.
 */

import { app, BrowserWindow } from 'electron'
import { holdInstance, setTenure, turn, waitingWords, type Turn } from './instance'
import { heldLettersRepeat } from './pressAndHold'
import { harnesHome } from './profiles'
import { takesLock } from './singleInstance'

const LOOK_EVERY_MS = 250
/** A wait shorter than this needs no window. */
const SAY_AFTER_MS = 1_000

const load = (): Promise<unknown> => {
  heldLettersRepeat()
  return import('./index')
}

/**
 * THIS COPY GOES, AND DOES NOTHING MORE. Once Electron is ready, neither exit
 * stops the code that called it: a refused copy went on to write its note over
 * the running one's and load the app beside it. So whoever calls
 * this waits for it, for ever.
 */
function goAway(): Promise<never> {
  app.exit(0)
  process.exit(0)
  return new Promise<never>(() => {})
}

/** Take the lock and start; or, with harNES already open, let that one come forward and go. */
async function begin(): Promise<void> {
  if (!app.requestSingleInstanceLock()) await goAway()
  setTenure(holdInstance(harnesHome()))
  await load()
}

function page(t: Exclude<Turn, 'start' | 'open'>): string {
  const { title, body } = waitingWords(t)
  const html = `<!doctype html><meta charset="utf-8"><title>harNES</title><style>
    body { margin: 0; padding: 30px 32px; background: #111; color: #ddd; font: 14px/1.55 ui-monospace, Menlo, monospace; -webkit-app-region: drag; user-select: none; cursor: default }
    h1 { margin: 0 0 12px; font-size: 15px; letter-spacing: 1px; color: #fff }
    p { margin: 0 0 10px; text-wrap: pretty }
  </style><h1>${title}</h1>${body.map((b) => `<p>${b}</p>`).join('')}`
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`
}

/** Not this copy's turn yet: look again until it is, and say why it takes long. Closing the window gives up. */
async function wait(): Promise<void> {
  // Without this Electron quits when the waiting window goes, just as the app is about to open.
  const stay = (): void => {}
  app.on('window-all-closed', stay)
  const since = performance.now()
  let win: BrowserWindow | null = null
  let shown: Turn | null = null
  let givenUp = false
  for (;;) {
    const t = turn(harnesHome())
    if (t === 'start' || t === 'open') break
    if (performance.now() - since >= SAY_AFTER_MS && t !== shown) {
      await app.whenReady()
      if (!win) {
        win = new BrowserWindow({
          width: 520, height: 250, resizable: false, maximizable: false, fullscreenable: false, title: 'harNES', backgroundColor: '#111111',
          show: !process.env['HARNES_SMOKE_HIDDEN'], webPreferences: { javascript: false, contextIsolation: true, nodeIntegration: false, sandbox: true },
        })
        win.on('close', () => {
          givenUp = true
          void goAway()
        })
      }
      shown = t
      void win.loadURL(page(t))
    }
    await new Promise((r) => setTimeout(r, LOOK_EVERY_MS))
    if (givenUp) await goAway()
  }
  const old = win
  await begin()
  if (old && !old.isDestroyed()) {
    old.removeAllListeners('close')
    old.destroy()
  }
  app.off('window-all-closed', stay)
}

if (!takesLock(process.env)) await load()
else {
  const t = turn(harnesHome())
  // Not awaited while waiting: Electron is only ready, and can only show a window, once this module has loaded.
  if (t === 'start' || t === 'open') await begin()
  else void wait()
}
