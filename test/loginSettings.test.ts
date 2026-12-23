/** What harNES may do to a named login's settings.json (main/loginSettings), and what the person is told. */
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { noteSettings, unreadLogins } from '../src/main/loginSettings'
import { ensureProfile, installStatusline } from '../src/main/profiles'
import { LoginSettingsNotice } from '../src/renderer/components/LoginSettingsNotice'

let dir: string, login: string, global: string, file: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'login-settings-'))
  login = path.join(dir, 'work'); global = path.join(dir, 'claude'); file = path.join(login, 'settings.json')
  fs.mkdirSync(login); fs.mkdirSync(global)
  fs.writeFileSync(path.join(global, 'settings.json'), '{ "permissions": { "allow": ["Bash(everything)"] } }')
  vi.stubEnv('HOME', dir)
})
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks() })
const start = () => installStatusline(login, path.join(dir, 'ctx'), global)
const text = () => fs.readFileSync(file, 'utf8')
/** The login's folder holds nothing half done. */
const tidy = () => expect(fs.readdirSync(login).filter((f) => /tmp/.test(f))).toEqual([])

it.each([['a comma too many', '{ "a": 1, }'], ['half of it', '{ "permissions": { "deny": ["Ba'], ['nothing in it', ''], ['a list', '[]']])('unreadable (%s): not a byte of it changes', async (_why, was) => {
  fs.writeFileSync(file, was)
  const before = fs.statSync(file)
  expect(await start()).toBe('unread')
  expect(text()).toBe(was)
  expect(fs.statSync(file).mtimeMs).toBe(before.mtimeMs)
  tidy()
})
it('not UTF-8, or not ours to read: the same', async () => {
  const bytes = Buffer.from([0x7b, 0x22, 0x61, 0x22, 0x3a, 0x22, 0xff, 0x22, 0x7d])
  fs.writeFileSync(file, bytes)
  expect(await start()).toBe('unread')
  expect(fs.readFileSync(file).equals(bytes)).toBe(true)
  fs.chmodSync(file, 0)
  expect(await start()).toBe('unread')
  fs.chmodSync(file, 0o600)
  expect(fs.readFileSync(file).equals(bytes)).toBe(true)
})
it('half written by somebody else at that moment: looked at again, and all of it is kept', async () => {
  fs.writeFileSync(file, '{ "permissions": { "deny": ["Bash(rm')
  // The rest of it is written once the app has had its first look at the half, however slow the Mac is.
  const real = fsp.readFile
  const seen: string[] = []
  vi.spyOn(fsp, 'readFile').mockImplementation((async (...a: Parameters<typeof fsp.readFile>) => {
    const got = await real(...a)
    if (String(a[0]).endsWith('work/settings.json')) {
      seen.push(String(got))
      if (seen.length === 1) fs.writeFileSync(file, '{ "permissions": { "deny": ["Bash(rm:*)"] } }')
    }
    return got
  }) as typeof fsp.readFile)
  expect(await start()).toBe('ok')
  expect(seen[0]).toBe('{ "permissions": { "deny": ["Bash(rm')
  expect(JSON.parse(text())).toMatchObject({ permissions: { deny: ['Bash(rm:*)'] }, statusLine: { type: 'command' } })
})
it('written once, then left alone: the second start does not touch it', async () => {
  fs.writeFileSync(file, '{\n    "b": 1,\n    "a": 2\n}\n', { mode: 0o640 })
  fs.chmodSync(file, 0o640)
  expect(await start()).toBe('ok')
  expect(Object.keys(JSON.parse(text()))).toEqual(['b', 'a', 'statusLine'])
  expect(fs.statSync(file).mode & 0o777).toBe(0o640)
  const { ino, mtimeMs } = fs.statSync(file)
  expect(await start()).toBe('ok')
  expect(fs.statSync(file)).toMatchObject({ ino, mtimeMs })
  tidy()
})
it('changed between the reading and the writing: the change is kept, and the entry added to it', async () => {
  fs.writeFileSync(file, '{ "a": 1 }')
  const real = fs.readFileSync
  let once = true
  vi.spyOn(fs, 'readFileSync').mockImplementation(((...a: Parameters<typeof fs.readFileSync>) => {
    if (once && String(a[0]).endsWith('settings.json')) { once = false; fs.writeFileSync(String(a[0]), '{ "a": 1, "theirs": true }') }
    return real(...a)
  }) as typeof fs.readFileSync)
  expect(await start()).toBe('ok')
  expect(once).toBe(false)
  expect(JSON.parse(text())).toMatchObject({ a: 1, theirs: true, statusLine: { type: 'command' } })
  tidy()
})
it('read-only: left as it is, and the pane starts', async () => {
  fs.writeFileSync(file, '{ "a": 1 }')
  fs.chmodSync(file, 0o400)
  expect(await start()).toBe('kept')
  expect(text()).toBe('{ "a": 1 }')
  tidy()
})
it('a link stays a link; one to the default login\'s file is never written through', async () => {
  const real = path.join(dir, 'dotfiles.json')
  fs.writeFileSync(real, '{ "a": 1 }')
  fs.symlinkSync(real, file)
  expect(await start()).toBe('ok')
  expect(fs.lstatSync(file).isSymbolicLink()).toBe(true)
  expect(JSON.parse(fs.readFileSync(real, 'utf8'))).toMatchObject({ a: 1, statusLine: { type: 'command' } })
  const other = path.join(dir, 'other'); fs.mkdirSync(other)
  const theirs = path.join(global, 'settings.json'); const was = fs.readFileSync(theirs, 'utf8')
  fs.symlinkSync(theirs, path.join(other, 'settings.json'))
  expect(await installStatusline(other, path.join(dir, 'ctx'), global)).toBe('kept')
  expect(fs.readFileSync(theirs, 'utf8')).toBe(was)
})
it('only a login without the file gets the default\'s, and the default is not touched', async () => {
  const theirs = path.join(global, 'settings.json'); const was = fs.readFileSync(theirs, 'utf8')
  expect(await start()).toBe('ok')
  expect(JSON.parse(text())).toMatchObject({ permissions: { allow: ['Bash(everything)'] }, statusLine: { type: 'command' } })
  expect(fs.readFileSync(theirs, 'utf8')).toBe(was)
  tidy()
})
it('a CLAUDE.md the login has is never written over', async () => {
  const home = path.join(dir, '.harnes/profiles/WORK'); fs.mkdirSync(home, { recursive: true })
  fs.writeFileSync(path.join(global, 'CLAUDE.md'), 'default')
  fs.writeFileSync(path.join(home, 'CLAUDE.md'), 'mine')
  await Promise.all([ensureProfile({ account: 'WORK', globalDir: global }), ensureProfile({ account: 'WORK', globalDir: global }), ensureProfile({ account: 'NEW', globalDir: global }), ensureProfile({ account: 'NEW', globalDir: global })])
  expect(fs.readFileSync(path.join(home, 'CLAUDE.md'), 'utf8')).toBe('mine')
  expect(fs.readFileSync(path.join(dir, '.harnes/profiles/NEW/CLAUDE.md'), 'utf8')).toBe('default')
})
it('the pane starts, and it is said once a login, until it can be read again', async () => {
  const home = path.join(dir, '.harnes/profiles/WORK'); fs.mkdirSync(home, { recursive: true })
  const f = path.join(home, 'settings.json'); fs.writeFileSync(f, '{,}')
  const both = await Promise.all([ensureProfile({ account: 'WORK', globalDir: global }), ensureProfile({ account: 'WORK', globalDir: global })])
  expect(both.map((p) => p.dir)).toEqual([home, home])
  expect(unreadLogins()).toEqual([{ login: 'WORK', file: f }])
  const html = renderToStaticMarkup(createElement(LoginSettingsNotice, { unread: unreadLogins() })).replace(/&#x27;/g, "'")
  expect(html).toContain("The settings of the login WORK can't be read. harNES left them as they are.")
  expect(html).toContain(f)
  fs.writeFileSync(f, '{}')
  await ensureProfile({ account: 'WORK', globalDir: global })
  expect(unreadLogins()).toEqual([])
  noteSettings('X', '/x', 'kept')
  expect(unreadLogins()).toEqual([])
})
it('a login folder that is there and cannot be used is refused, and the folder for readings never decides it', async () => {
  const home = path.join(dir, '.harnes/profiles/WORK'); fs.mkdirSync(home, { recursive: true })
  fs.chmodSync(home, 0o500)
  await expect(ensureProfile({ account: 'WORK', globalDir: global })).rejects.toMatchObject({ code: 'EACCES' })
  fs.chmodSync(home, 0o700)
  fs.writeFileSync(path.join(dir, '.harnes/profiles/FILE'), '')
  await expect(ensureProfile({ account: 'FILE', globalDir: global })).rejects.toMatchObject({ code: 'EEXIST' })
  fs.writeFileSync(path.join(dir, '.harnes/ctx'), '')
  await expect(ensureProfile({ account: 'WORK', globalDir: global })).resolves.toMatchObject({ dir: home })
})
