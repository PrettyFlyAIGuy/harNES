/** What ships with harNES carries its licence, harNES's own folder is private, and a failed board save is said in the log. */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { closeHome } from '../src/main/profiles'
import { log } from '../src/main/log'
import { EMPTY_LAYOUT } from '@core/layout'
import { saveLayout } from '../src/main/layout'

const root = path.join(__dirname, '..')

describe('third-party notices', () => {
  it('are up to date and name every dependency and font', () => {
    execFileSync(process.execPath, [path.join(root, 'scripts/notices.mjs'), '--check'], { stdio: 'pipe' })
    const text = fs.readFileSync(path.join(root, 'THIRD-PARTY-NOTICES.txt'), 'utf8')
    for (const dep of Object.keys(JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).dependencies)) expect(text).toContain(`\n${dep} `)
    expect(text.match(/^  Font: /gm)!.length).toBe(fs.readdirSync(path.join(root, 'src/renderer/fonts')).filter((f) => !f.includes('.')).length)
  })
  it('go into the packaged app', () => {
    expect(fs.readFileSync(path.join(root, 'electron-builder.yml'), 'utf8')).toMatch(/extraResources:\n\s+- THIRD-PARTY-NOTICES\.txt/)
    // Electron's own and Chromium's, from where npm puts them, under the names the notices and the About panel use.
    const yml = fs.readFileSync(path.join(root, 'electron-builder.yml'), 'utf8')
    for (const [from, to] of [['LICENSE', 'LICENSE.electron.txt'], ['LICENSES.chromium.html', 'LICENSES.chromium.html']] as const) {
      expect(yml).toContain(`  - from: node_modules/electron/dist/${from}\n    to: ${to}\n`)
      expect(fs.existsSync(path.join(root, 'node_modules/electron/dist', from))).toBe(true)
    }
    expect(fs.readFileSync(path.join(root, 'THIRD-PARTY-NOTICES.txt'), 'utf8')).toContain('LICENSES.chromium.html')
  })
})

describe('harNES\'s own folder', () => {
  let dir = ''
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harnes-home-')) })
  afterEach(() => { vi.unstubAllEnvs(); fs.rmSync(dir, { recursive: true, force: true }) })
  it('is closed to other accounts, new or already there', () => {
    const fresh = path.join(dir, 'new'), old = path.join(dir, 'old')
    fs.mkdirSync(old, { mode: 0o755 })
    fs.writeFileSync(path.join(old, 'layout.json'), '{}')
    for (const d of [fresh, old]) {
      expect(closeHome(d)).toBe(true)
      expect(fs.statSync(d).mode & 0o777).toBe(0o700)
    }
    expect(fs.readFileSync(path.join(old, 'layout.json'), 'utf8')).toBe('{}')
  })
  it('a board that could not be saved is an error in the log', () => {
    vi.stubEnv('HOME', dir)
    fs.writeFileSync(path.join(dir, '.harnes'), 'a file in the way')
    const error = vi.spyOn(log, 'error').mockImplementation(() => {})
    expect(saveLayout({ ...EMPTY_LAYOUT, window: { x: 1, y: 2, width: 900, height: 700 } } as never)).toBe(false)
    expect(error).toHaveBeenCalledWith('layout-save-failed', expect.objectContaining({ file: path.join(dir, '.harnes/layout.json') }))
    error.mockRestore()
  })
})
