/** The About window: what its links and keys may do, and that it is a window of its own (main/about). */
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ABOUT_GITHUB, ABOUT_LICENSES, ABOUT_MAKER, ABOUT_SOURCE, ABOUT_WEBSITE, ABOUT_X, aboutLink, closesAbout } from '@core/about'
import { GB_SYSTEM } from '../src/systems/gb'

const made: FakeWindow[] = []
class FakeWindow extends EventEmitter {
  shown = 0; focused = 0; destroyed = false
  opener: ((d: { url: string }) => { action: string }) | null = null
  css = ''
  webContents = Object.assign(new EventEmitter(), {
    setWindowOpenHandler: (f: FakeWindow['opener']) => { this.opener = f },
    insertCSS: (css: string) => { this.css = css; return Promise.resolve('') },
  })
  constructor(readonly opts: Record<string, unknown> & { webPreferences: Record<string, unknown> }) { super(); made.push(this) }
  loadFile() { return Promise.resolve() }
  isDestroyed() { return this.destroyed }
  show() { this.shown++ }
  focus() { this.focused++ }
  close() { this.destroy() }
  destroy() { this.destroyed = true; this.emit('closed') }
}
const openExternal = vi.fn(() => Promise.resolve())
const showItemInFolder = vi.fn()
const app = { isPackaged: false, getAppPath: () => '/repo' }
vi.mock('electron', () => ({ app, BrowserWindow: FakeWindow, shell: { openExternal, showItemInFolder } }))
const { createAboutWindow, aboutColors, licenseFile } = await import('../src/main/about')

const settle = () => new Promise((r) => setTimeout(r, 0))
beforeEach(() => { made.length = 0; openExternal.mockClear(); showItemInFolder.mockClear() })

describe('the addresses it may open', () => {
  it('the website, the source, the maker\'s two accounts and page, and the licenses', () => {
    expect(aboutLink(ABOUT_WEBSITE)).toEqual({ kind: 'browser', url: 'https://harnes.app/' })
    expect(aboutLink(ABOUT_SOURCE)).toEqual({ kind: 'browser', url: 'https://github.com/PrettyFlyAIGuy/harNES' })
    expect(aboutLink(ABOUT_X)).toEqual({ kind: 'browser', url: 'https://x.com/PrettyFlyAIGuy' })
    expect(aboutLink(ABOUT_GITHUB)).toEqual({ kind: 'browser', url: 'https://github.com/PrettyFlyAIGuy' })
    expect(aboutLink(ABOUT_MAKER)).toEqual({ kind: 'browser', url: 'https://flyaiguy.com/' })
    expect(aboutLink(ABOUT_LICENSES)).toEqual({ kind: 'licenses' })
  })
  it('nothing else, however close', () => {
    for (const url of [
      'http://harnes.app/', 'https://harnes.app/x', 'https://harnes.app.evil.com/', 'https://harnes.app@evil.com/', 'https://harnes.app/?u=1',
      'https://github.com/', 'https://github.com/PrettyFlyAIGuy/', 'https://github.com/PrettyFlyAIGuy2', 'https://x.com/', 'http://flyaiguy.com/', 'https://flyaiguy.com/x', 'https://flyaiguy.com.evil.com/', 'https://x.com/PrettyFlyAIGuy/status/1', 'https://x.com/intent/post?text=x',
      'https://github.com/PrettyFlyAIGuy/harNES/issues', 'https://github.com/PrettyFlyAIGuy/harNES-other',
      'harnes-about:licenses/../../x', 'file:///etc/passwd', 'javascript:alert(1)', 'about:blank', '',
    ]) expect(aboutLink(url), url).toBeNull()
  })
  it('its page links to those six, and runs no script', () => {
    const html = readFileSync(new URL('../src/renderer/about.html', import.meta.url), 'utf8')
    expect([...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]).filter((h) => h !== './about.css')).toEqual([ABOUT_X, ABOUT_GITHUB, ABOUT_MAKER, ABOUT_WEBSITE, ABOUT_SOURCE, ABOUT_LICENSES])
    expect(html).not.toMatch(/<script/i)
    expect(html).toContain("default-src 'none'")
  })
})

describe('the keys that close it', () => {
  const key = (key: string, more = {}) => closesAbout({ type: 'keyDown', key, meta: false, control: false, alt: false, isAutoRepeat: false, ...more })
  it('ESC and ⌘W', () => {
    expect(key('Escape')).toBe(true)
    expect(key('w', { meta: true })).toBe(true)
    expect(key('W', { meta: true })).toBe(true)
  })
  it('no other key, no release and no held one', () => {
    expect([key('w'), key('w', { control: true }), key('w', { meta: true, alt: true }), key('q', { meta: true }), key('Enter')]).toEqual([false, false, false, false, false])
    expect([key('Escape', { type: 'keyUp' }), key('Escape', { isAutoRepeat: true })]).toEqual([false, false])
  })
})

describe('the window', () => {
  const open = async (env = {}) => {
    const about = createAboutWindow(() => GB_SYSTEM)
    about.open(env)
    await settle()
    return { about, win: made[0]! }
  }
  it('has no node, no preload and no script, and cannot be resized', async () => {
    const { win } = await open()
    expect(win.opts.webPreferences).toEqual({ javascript: false, contextIsolation: true, nodeIntegration: false, sandbox: true })
    expect(win.opts).toMatchObject({ resizable: false, maximizable: false, fullscreenable: false, show: false })
  })
  it('opened twice, the open one comes forward; closed, the next is a new one', async () => {
    const { about, win } = await open()
    expect(win.shown).toBe(1)
    about.open({})
    expect(made).toHaveLength(1)
    expect([win.shown, win.focused]).toEqual([2, 2])
    win.close()
    about.open({})
    expect(made).toHaveLength(2)
  })
  it('a quit closes it before the question, which is a sheet on the board; not open, nothing', async () => {
    const { about, win } = await open()
    about.close()
    expect(win.destroyed).toBe(true)
    expect(() => about.close()).not.toThrow()
    const main = readFileSync(new URL('../src/main/index.ts', import.meta.url), 'utf8')
    expect(main.indexOf("app.on('before-quit', () => about.close())")).toBeGreaterThan(main.indexOf('quitGate.request()'))
  })
  it('stays out of sight on a scripted hidden run', async () => {
    expect((await open({ HARNES_SMOKE_HIDDEN: '1' })).win.shown).toBe(0)
  })
  it('never leaves its page: its links go to the browser or Finder, the rest nowhere', async () => {
    const { win } = await open()
    const go = (url: string) => { const e = { preventDefault: vi.fn() }; win.webContents.emit('will-navigate', e, url); expect(e.preventDefault).toHaveBeenCalled() }
    go('https://evil.com/')
    expect(win.opener!({ url: 'https://evil.com/' })).toEqual({ action: 'deny' })
    expect(openExternal).not.toHaveBeenCalled()
    go(ABOUT_WEBSITE)
    expect(win.opener!({ url: ABOUT_GITHUB })).toEqual({ action: 'deny' })
    expect(openExternal.mock.calls).toEqual([[ABOUT_WEBSITE], [ABOUT_GITHUB]])
    go(ABOUT_LICENSES)
    expect(showItemInFolder.mock.calls).toEqual([['/repo/LICENSE']])
  })
  it('takes ESC for itself and closes', async () => {
    const { win } = await open()
    const e = { preventDefault: vi.fn() }
    win.webContents.emit('before-input-event', e, { type: 'keyDown', key: 'Escape', meta: false, control: false, alt: false, isAutoRepeat: false })
    expect(e.preventDefault).toHaveBeenCalled()
    expect(win.destroyed).toBe(true)
  })
  it('wears the theme that is on, and lets no theme file write CSS into it', async () => {
    expect((await open()).win.css).toContain(`--about-bg: ${GB_SYSTEM.palette.bg};`)
    const css = aboutColors({ ...GB_SYSTEM, palette: { ...GB_SYSTEM.palette, paper: 'red; } body { background: url(https://evil.com)' } })
    expect(css).not.toContain('evil')
  })
})

describe('the licenses', () => {
  it('are in Resources in the app, and every one named there ships', () => {
    app.isPackaged = true
    Object.defineProperty(process, 'resourcesPath', { value: '/A.app/Contents/Resources', configurable: true })
    expect(licenseFile()).toBe('/A.app/Contents/Resources/LICENSE')
    app.isPackaged = false
    const yml = readFileSync(new URL('../electron-builder.yml', import.meta.url), 'utf8')
    for (const f of ['- LICENSE\n', '- LICENSE-ART\n', '- LICENSING.md\n', '- THIRD-PARTY-NOTICES.txt\n', 'to: LICENSE.electron.txt\n', 'to: LICENSES.chromium.html\n']) expect(yml).toContain(f)
  })
})
