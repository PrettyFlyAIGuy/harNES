/**
 * The window outlives its close button (terminals live in its page), nothing in
 * the menu bar can wipe the board, one copy runs at a time, and main knows when
 * it cannot see a pane's screen.
 */
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import type { MenuItemConstructorOptions } from 'electron'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const made: FakeWindow[] = []
class FakeWindow extends EventEmitter {
  visible = false; full = false; destroyed = false; crashed = false; focused = 0; reloads = 0
  webContents = Object.assign(new EventEmitter(), {
    send: vi.fn(), setWindowOpenHandler: vi.fn(), getURL: () => '',
    isCrashed: () => this.crashed, reload: () => { this.reloads++; this.crashed = false },
  })
  constructor(readonly opts: { webPreferences: Record<string, unknown> }) { super(); made.push(this) }
  loadFile() { return Promise.resolve() }
  loadURL() { return Promise.resolve() }
  isDestroyed() { return this.destroyed }
  isMinimized() { return false }
  isFullScreen() { return this.full }
  setFullScreen(on: boolean) { this.full = on; setTimeout(() => this.emit('leave-full-screen'), 0) }
  getNormalBounds() { return { x: 1, y: 2, width: 1000, height: 700 } }
  isVisible() { return this.visible }
  show() { this.visible = true }
  hide() { this.visible = false }
  focus() { this.focused++ }
  restore() {}
  /** What the red button does. */
  close() {
    let stopped = false
    this.emit('close', { preventDefault: () => { stopped = true } })
    if (!stopped) { this.destroyed = true; this.emit('closed') }
  }
}
vi.mock('electron', () => ({ BrowserWindow: FakeWindow, shell: { openExternal: vi.fn() } }))

const { createWindowHost } = await import('../src/main/window')
const { menuTemplate } = await import('../src/main/menu')
const { takesLock } = await import('../src/main/singleInstance')
const { createScreens, SCREEN_LAG_MS } = await import('../src/main/screens')
const { screenToClose, isCloseKey } = await import('../src/renderer/closeScreen')

beforeEach(() => { made.length = 0 })

describe('closing the window', () => {
  const open = (quitting = false) => {
    const reset = vi.fn()
    const host = createWindowHost({ onRendererReset: reset, mayClose: () => quitting })
    host.open(null, {})
    made[0]!.emit('ready-to-show')
    return { host, win: made[0]!, reset }
  }
  it('hides it and keeps its page; showing it again is the same window', () => {
    const { host, win, reset } = open()
    win.close()
    expect(win.destroyed).toBe(false)
    expect(win.visible).toBe(false)
    expect(host.get()).toBe(win)
    expect(host.closed()).toBe(true)
    expect(reset).not.toHaveBeenCalled()
    host.reveal({})
    expect(win.visible).toBe(true)
    expect(host.closed()).toBe(false)
    expect(made).toHaveLength(1)
  })
  it('leaves full screen before hiding, or macOS keeps a black space', async () => {
    const { win } = open()
    win.full = true
    win.close()
    expect(win.visible).toBe(true)
    await new Promise((r) => setTimeout(r, 5))
    expect(win.full).toBe(false)
    expect(win.visible).toBe(false)
  })
  it('really closes when harNES is quitting', () => {
    const { host, win } = open(true)
    win.close()
    expect(win.destroyed).toBe(true)
    expect(host.get()).toBeNull()
  })
  it('keeps reporting screens while hidden', () => {
    open()
    expect(made[0]!.opts.webPreferences['backgroundThrottling']).toBe(false)
  })
  it('a scripted run stays hidden', () => {
    const { host, win } = open()
    win.close()
    host.reveal({ HARNES_SMOKE_HIDDEN: '1' })
    expect(win.visible).toBe(false)
  })
  it('a crashed page is loaded again, but not for ever; then closing gives a new window', async () => {
    const { host, win, reset } = open()
    for (let i = 0; i < 5; i++) {
      win.crashed = true
      win.webContents.emit('render-process-gone', {}, { reason: 'crashed' })
      await new Promise((r) => setTimeout(r, 2))
    }
    expect(reset).toHaveBeenCalledTimes(5)
    expect(win.reloads).toBe(3)
    win.close()
    expect(host.get()).toBeNull()
  })
  // A click on the Dock icon did nothing until the dead window was closed.
  describe('a page that crashed for good, and the owner comes back (Dock icon, harNES opened again)', () => {
    const crash = async (win: FakeWindow, times: number) => {
      for (let i = 0; i < times; i++) {
        win.crashed = true
        win.webContents.emit('render-process-gone', {}, { reason: 'crashed' })
        await new Promise((r) => setTimeout(r, 2))
      }
    }
    it('its page is loaded anew, once, in the same window', async () => {
      const { host, win } = open()
      await crash(win, 4)
      expect(win.reloads).toBe(3)
      expect(host.revive()).toBe(true)
      expect(win.reloads).toBe(4)
      expect(host.revive()).toBe(false)
      expect(win.reloads).toBe(4)
      expect(host.get()).toBe(win)
      expect(win.destroyed).toBe(false)
      expect(made).toHaveLength(1)
    })
    it('crashing on, it is left again after three more; each time only the owner brings it back', async () => {
      const { host, win } = open()
      await crash(win, 4)
      for (const total of [7, 11]) {
        host.revive()
        await crash(win, 6)
        expect(win.reloads).toBe(total)
      }
    })
    it('a page that is well, or about to be loaded again by itself, is left alone', async () => {
      const { host, win } = open()
      expect(host.revive()).toBe(false)
      win.crashed = true
      win.webContents.emit('render-process-gone', {}, { reason: 'crashed' })
      expect(host.revive()).toBe(false)
      await new Promise((r) => setTimeout(r, 2))
      expect(win.reloads).toBe(1)
    })
    it('no window: nothing', () => expect(createWindowHost().revive()).toBe(false))
    it('main asks for it on both ways back', () => {
      const main = readFileSync(new URL('../src/main/index.ts', import.meta.url), 'utf8')
      for (const on of ["app.on('second-instance'", "app.on('activate'"]) expect(main.slice(main.indexOf(on), main.indexOf(on) + 420)).toContain('host.revive()')
    })
  })
})

describe('the menu bar', () => {
  const roles = (dev: boolean) => menuTemplate(dev, () => {}).flatMap((m) => [m.role, ...(Array.isArray(m.submenu) ? m.submenu.map((s) => s.role) : [])])
  it('nothing in it reloads, closes the window or opens developer tools', () => {
    for (const bad of ['reload', 'forceReload', 'toggleDevTools', 'close', 'viewMenu', 'fileMenu', 'windowMenu']) expect(roles(false)).not.toContain(bad)
  })
  it('copy, paste, undo, minimise, hide and quit are still there', () => {
    for (const good of ['appMenu', 'editMenu', 'minimize']) expect(roles(false)).toContain(good)
  })
  it('About harNES is the first item and opens harNES\'s own window; the rest of the app menu is the Mac\'s usual', () => {
    const about = vi.fn()
    const items = menuTemplate(false, about)[0]!.submenu as MenuItemConstructorOptions[]
    expect(items[0]!.label).toBe('About harNES')
    expect(items.map((i) => i.role).filter(Boolean)).toEqual(['services', 'hide', 'hideOthers', 'unhide', 'quit'])
    expect(items.filter((i) => i.role === 'hide' || i.role === 'quit').map((i) => i.label)).toEqual(['Hide harNES', 'Quit harNES'])
    ;(items[0]!.click as () => void)()
    expect(about).toHaveBeenCalledTimes(1)
  })
  it('the dev server keeps reload', () => expect(roles(true)).toContain('reload'))
})

describe('one copy at a time', () => {
  it('a normal launch takes the lock; demo and scripted runs do not', () => {
    expect(takesLock({ HOME: '/h' })).toBe(true)
    expect(takesLock({ HARNES_DEMO: '1' })).toBe(false)
    expect(takesLock({ HARNES_SMOKE_HIDDEN: '1' })).toBe(false)
    expect(takesLock({ HARNES_SMOKE_HIDDEN: '1', HARNES_SMOKE_LOCK: '1' })).toBe(true)
  })
})

describe('which screens main can see', () => {
  it('none until the window reports one, and none after it goes', () => {
    const s = createScreens()
    expect(s.live('a', 0)).toBe(false)
    s.reported('a')
    expect(s.live('a', 10_000)).toBe(true)
    s.reset()
    expect(s.live('a', 10_000)).toBe(false)
  })
  it('one that stops answering what the pane prints goes stale', () => {
    const s = createScreens()
    s.reported('a')
    s.printed('a', 1_000)
    s.printed('a', 1_400)
    expect(s.live('a', 1_000 + SCREEN_LAG_MS)).toBe(true)
    expect(s.live('a', 1_001 + SCREEN_LAG_MS)).toBe(false)
    s.reported('a')
    expect(s.live('a', 9_000)).toBe(true)
  })
})

describe('⌘W with a screen open', () => {
  const none = { worlds: false, picker: false, config: false, book: false, roster: false, loading: false }
  it('names the screen to close, and nothing on a clear board', () => {
    expect(screenToClose(none)).toBeNull()
    for (const k of ['worlds', 'picker', 'config', 'book', 'roster'] as const) expect(screenToClose({ ...none, [k]: true })).toBe(k)
    expect(screenToClose({ ...none, loading: true, picker: true })).toBe('nothing')
  })
  it('is ⌘W, not ⌃W', () => {
    expect(isCloseKey({ key: 'w', metaKey: true, altKey: false, ctrlKey: false })).toBe(true)
    expect(isCloseKey({ key: 'w', metaKey: false, altKey: false, ctrlKey: true })).toBe(false)
  })
})
