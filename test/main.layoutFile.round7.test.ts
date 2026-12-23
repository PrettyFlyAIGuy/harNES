/**
 * THE SET-ASIDE'S ROLLBACK NEVER REPLACES A FILE. When the file moved
 * aside turns out not to be the one that failed, it goes back by a link, which
 * fails when something is already at the layout's name; a rename there would
 * overwrite a replacement written between the check and the move.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const realHome = process.env['HOME']
let home = ''

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'harnes-layout-r7-'))
  process.env['HOME'] = home
  vi.resetModules()
})
afterEach(() => {
  process.env['HOME'] = realHome
  fs.rmSync(home, { recursive: true, force: true })
})

const file = () => path.join(home, '.harnes', 'layout.json')
const dir = () => path.join(home, '.harnes')
const load = () => import('../src/main/layout')

it('a replacement landing between the check and the put-back is not overwritten; both files stay', async () => {
  fs.mkdirSync(dir(), { recursive: true })
  fs.writeFileSync(file(), 'not json')
  const m = await load()
  expect(m.loadLayout().state).toBe('unreadable')
  expect(m.loadLayout().state).toBe('unreadable')
  let aside = ''
  // The race window: a replacement appears at the layout's name right as the put-back runs.
  const replace = () => fs.writeFileSync(file(), '{"replacement":true}')
  const got = m.loadLayout({
    rename: (from, to) => {
      if (from === file()) {
        // A write lands just before the move, so the moved file is not the one that failed.
        fs.writeFileSync(file(), 'written meanwhile')
        aside = to
      } else replace()
      fs.renameSync(from, to)
    },
    link: (from, to) => {
      replace()
      fs.linkSync(from, to)
    },
  })
  expect(got.state).toBe('unreadable')
  expect(fs.readFileSync(file(), 'utf8')).toBe('{"replacement":true}')
  expect(fs.readFileSync(aside, 'utf8')).toBe('written meanwhile')
})

it('with nothing at the layout\'s name, the moved file goes back and the aside name is gone', async () => {
  fs.mkdirSync(dir(), { recursive: true })
  fs.writeFileSync(file(), 'not json')
  const m = await load()
  m.loadLayout()
  m.loadLayout()
  const got = m.loadLayout({
    rename: (from, to) => {
      if (from === file()) fs.writeFileSync(file(), 'written meanwhile')
      fs.renameSync(from, to)
    },
  })
  expect(got.state).toBe('unreadable')
  expect(fs.readFileSync(file(), 'utf8')).toBe('written meanwhile')
  expect(fs.readdirSync(dir()).filter((n) => n.startsWith('layout.unreadable'))).toEqual([])
})
