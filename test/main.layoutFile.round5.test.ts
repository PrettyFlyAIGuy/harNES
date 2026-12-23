/**
 * THE SAVED BOARD ON DISK (round 5, finding: a transient layout.json read
 * error read as a fresh install, and the first save or the quit wrote an
 * empty board over the real one). A missing file is a fresh install; any other
 * read or parse failure holds every save and keeps the file as it is.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DEFAULT_SETTINGS } from '@core/settings'
import type { LayoutInput } from '@core/layout'

const realHome = process.env['HOME']
let home = ''

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'harnes-layout-r5-'))
  process.env['HOME'] = home
  vi.resetModules()
})
afterEach(() => {
  process.env['HOME'] = realHome
  fs.rmSync(home, { recursive: true, force: true })
})

const file = () => path.join(home, '.harnes', 'layout.json')
const empty: LayoutInput = { window: null, systemId: 'nes-01', terminalFont: 'mono', panes: [], projects: {}, stage: { active: null, pinned: [] }, settings: DEFAULT_SETTINGS, spells: [] }
const board = (): LayoutInput => ({
  ...empty,
  panes: [{ id: 'aaaaaaaa-0000-4000-8000-000000000001', cwd: '/w/a', slot: 1, account: null, railPinned: false, archetype: null, agentId: 'claude', model: 'opus' } as LayoutInput['panes'][number]],
})
const load = () => import('../src/main/layout')

describe('reading the saved board', () => {
  it('a missing file is a fresh install: saving is allowed', async () => {
    const m = await load()
    expect(m.loadLayout()).toEqual({ state: 'fresh' })
    expect(m.layoutSavesHeld()).toBe(false)
    expect(m.saveLayout(empty)).toBe(true)
    expect(fs.existsSync(file())).toBe(true)
  })

  it('EIO on read, then the quit save: the file is byte-identical', async () => {
    const m = await load()
    expect(m.saveLayout(board())).toBe(true)
    const before = fs.readFileSync(file())
    vi.resetModules()
    const n = await load()
    const eio = Object.assign(new Error('EIO: i/o error, read'), { code: 'EIO' })
    expect(n.loadLayout({ read: () => { throw eio } }).state).toBe('unreadable')
    expect(n.layoutSavesHeld()).toBe(true)
    // What the quit (or any snapshot) would write: an empty party.
    expect(n.saveLayout(empty)).toBe(false)
    expect(fs.readFileSync(file()).equals(before)).toBe(true)
  })

  it('EIO three times, then it reads: restored normally, never renamed', async () => {
    const m = await load()
    expect(m.saveLayout(board())).toBe(true)
    vi.resetModules()
    const n = await load()
    const eio = Object.assign(new Error('EIO'), { code: 'EIO' })
    const rename = vi.fn()
    for (let i = 0; i < 3; i++) expect(n.loadLayout({ read: () => { throw eio }, rename }).state).toBe('unreadable')
    const got = n.loadLayout({ rename })
    expect(got.state).toBe('read')
    expect(got.state === 'read' && got.layout.panes.map((p) => p.id)).toEqual(['aaaaaaaa-0000-4000-8000-000000000001'])
    expect(rename).not.toHaveBeenCalled()
    expect(n.layoutSavesHeld()).toBe(false)
  })

  it('a short read is a read error, not a parse failure', async () => {
    fs.mkdirSync(path.dirname(file()), { recursive: true })
    fs.writeFileSync(file(), '{"version": 1}')
    const m = await load()
    const rename = vi.fn()
    for (let i = 0; i < 5; i++) expect(m.loadLayout({ read: () => Buffer.from('{"vers'), rename }).state).toBe('unreadable')
    expect(rename).not.toHaveBeenCalled()
  })

  it('a truncated file is held twice, then set aside with its bytes intact; a fresh board then saves', async () => {
    fs.mkdirSync(path.dirname(file()), { recursive: true })
    const half = '{"version": 1, "panes": [{"id": "aaaa'
    fs.writeFileSync(file(), half)
    fs.writeFileSync(path.join(home, '.harnes', 'quests.json'), '{"v":2}')
    const m = await load()
    expect(m.loadLayout().state).toBe('unreadable')
    expect(m.loadLayout().state).toBe('unreadable')
    expect(m.saveLayout(empty)).toBe(false)
    expect(fs.readFileSync(file(), 'utf8')).toBe(half)
    const third = m.loadLayout({ now: () => Date.parse('2026-12-11T18:05:01.250Z') })
    expect(third).toEqual({ state: 'fresh', setAside: path.join(home, '.harnes', 'layout.unreadable-20261211T180501Z.json') })
    expect(fs.readFileSync(path.join(home, '.harnes', 'layout.unreadable-20261211T180501Z.json'), 'utf8')).toBe(half)
    expect(m.layoutSavesHeld()).toBe(false)
    expect(m.saveLayout(board())).toBe(true)
    expect(JSON.parse(fs.readFileSync(file(), 'utf8')).panes).toHaveLength(1)
    // quests.json is another file: left alone.
    expect(fs.readFileSync(path.join(home, '.harnes', 'quests.json'), 'utf8')).toBe('{"v":2}')
  })

  it('a file that changes between tries (still being written) is not set aside', async () => {
    fs.mkdirSync(path.dirname(file()), { recursive: true })
    const m = await load()
    let text = '{"version": 1, "pan'
    for (let i = 0; i < 6; i++) {
      text += 'x'
      fs.writeFileSync(file(), text)
      expect(m.loadLayout().state).toBe('unreadable')
    }
    expect(fs.readdirSync(path.dirname(file()))).toEqual(['layout.json'])
  })

  it('a rename that fails keeps holding', async () => {
    fs.mkdirSync(path.dirname(file()), { recursive: true })
    fs.writeFileSync(file(), 'not json')
    const m = await load()
    const rename = () => { throw Object.assign(new Error('EPERM'), { code: 'EPERM' }) }
    for (let i = 0; i < 4; i++) expect(m.loadLayout({ rename }).state).toBe('unreadable')
    expect(m.layoutSavesHeld()).toBe(true)
    expect(fs.readFileSync(file(), 'utf8')).toBe('not json')
  })

  it('an unreadable file that is then removed becomes a fresh install', async () => {
    fs.mkdirSync(path.dirname(file()), { recursive: true })
    fs.writeFileSync(file(), 'not json')
    const m = await load()
    expect(m.loadLayout().state).toBe('unreadable')
    fs.rmSync(file())
    expect(m.loadLayout().state).toBe('fresh')
    expect(m.saveLayout(empty)).toBe(true)
  })
})
