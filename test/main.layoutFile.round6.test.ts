/**
 * SETTING THE SAVED BOARD ASIDE ONLY IF IT IS STILL THE FILE THAT FAILED.
 * After the third parse failure the rename used
 * to act on the pathname alone: a repair written meanwhile would be moved
 * aside. Now the file is looked at again before the rename, and the moved one
 * after it; on any difference nothing is set aside and the count starts again.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DEFAULT_SETTINGS } from '@core/settings'
import type { LayoutInput } from '@core/layout'

const realHome = process.env['HOME']
let home = ''

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'harnes-layout-r6-'))
  process.env['HOME'] = home
  vi.resetModules()
})
afterEach(() => {
  process.env['HOME'] = realHome
  fs.rmSync(home, { recursive: true, force: true })
})

const file = () => path.join(home, '.harnes', 'layout.json')
const dir = () => path.join(home, '.harnes')
const empty: LayoutInput = { window: null, systemId: 'nes-01', terminalFont: 'mono', panes: [], projects: {}, stage: { active: null, pinned: [] }, settings: DEFAULT_SETTINGS, spells: [] }
const good = (): LayoutInput => ({
  ...empty,
  panes: [{ id: 'aaaaaaaa-0000-4000-8000-000000000001', cwd: '/w/a', slot: 1, account: null, railPinned: false, archetype: null, agentId: 'claude', model: 'opus' } as LayoutInput['panes'][number]],
})
const load = () => import('../src/main/layout')

/** A good board, as a repair (another build's save, a hand fix) would write it. */
async function goodText(): Promise<string> {
  const m = await load()
  m.saveLayout(good())
  const t = fs.readFileSync(file(), 'utf8')
  vi.resetModules()
  return t
}

describe('the third failure, with a repair landing', () => {
  it('a repair written just before the rename (after the third read) is not moved aside, and is read next', async () => {
    const repaired = await goodText()
    fs.writeFileSync(file(), 'not json')
    const m = await load()
    expect(m.loadLayout().state).toBe('unreadable')
    expect(m.loadLayout().state).toBe('unreadable')
    // The third read sees the bad file; the look right before the rename sees the repair.
    let reads = 0
    const got = m.loadLayout({
      read: (f) => {
        reads += 1
        if (reads === 2) fs.writeFileSync(file(), repaired)
        return fs.readFileSync(f)
      },
    })
    expect(got.state).toBe('unreadable')
    expect(fs.readdirSync(dir()).filter((n) => n.startsWith('layout.unreadable'))).toEqual([])
    expect(fs.readFileSync(file(), 'utf8')).toBe(repaired)
    // Saves stay held until it is read; the next read takes it.
    expect(m.saveLayout(empty)).toBe(false)
    const next = m.loadLayout()
    expect(next.state).toBe('read')
    expect(next.state === 'read' && next.layout.panes).toHaveLength(1)
  })

  it('a repair landing between the look and the rename is moved back: nothing set aside, the count starts again', async () => {
    const repaired = await goodText()
    fs.writeFileSync(file(), 'not json')
    const m = await load()
    expect(m.loadLayout().state).toBe('unreadable')
    expect(m.loadLayout().state).toBe('unreadable')
    const got = m.loadLayout({
      rename: (from, to) => {
        // The repair lands first; the rename then moves IT.
        if (from === file()) fs.writeFileSync(file(), repaired)
        fs.renameSync(from, to)
      },
    })
    expect(got.state).toBe('unreadable')
    expect(fs.readFileSync(file(), 'utf8')).toBe(repaired)
    expect(fs.readdirSync(dir()).filter((n) => n.startsWith('layout.unreadable'))).toEqual([])
    expect(m.loadLayout().state).toBe('read')
  })

  it('the same bad bytes rewritten under a new inode restart the count', async () => {
    fs.mkdirSync(dir(), { recursive: true })
    fs.writeFileSync(file(), 'not json')
    const m = await load()
    expect(m.loadLayout().state).toBe('unreadable')
    expect(m.loadLayout().state).toBe('unreadable')
    const st = fs.statSync(file())
    fs.rmSync(file())
    fs.writeFileSync(file(), 'not json')
    fs.utimesSync(file(), st.atime, st.mtime)
    // A new file: its first failure, not the third.
    expect(m.loadLayout().state).toBe('unreadable')
    expect(fs.readdirSync(dir())).toEqual(['layout.json'])
  })

  it('the same unchanged bad file is still set aside on the third failure', async () => {
    fs.mkdirSync(dir(), { recursive: true })
    fs.writeFileSync(file(), 'not json')
    const m = await load()
    expect(m.loadLayout().state).toBe('unreadable')
    expect(m.loadLayout().state).toBe('unreadable')
    const got = m.loadLayout()
    expect(got.state).toBe('fresh')
    expect(got.state === 'fresh' && fs.readFileSync(got.setAside!, 'utf8')).toBe('not json')
  })
})
