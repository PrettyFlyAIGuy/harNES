/** REVIEW: main/profiles installStatusline runs at every start of a pane on a named login, and writes that login's settings.json. */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { installStatusline } from '../src/main/profiles'

let dir: string, login: string, global: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'review-login-')); login = path.join(dir, 'work'); global = path.join(dir, 'claude')
  fs.mkdirSync(login); fs.mkdirSync(global)
  fs.writeFileSync(path.join(global, 'settings.json'), JSON.stringify({ model: 'opus', permissions: { allow: ['Bash(everything)'] } }))
})
afterEach(() => { try { fs.chmodSync(path.join(login, 'settings.json'), 0o600) } catch { /* gone */ } fs.rmSync(dir, { recursive: true, force: true }) })
const mine = () => fs.readFileSync(path.join(login, 'settings.json'), 'utf8')
const kept = (needle: string) => fs.readdirSync(login).some((f) => fs.readFileSync(path.join(login, f), 'utf8').includes(needle))

it('control: a sound file keeps what is in it', async () => {
  fs.writeFileSync(path.join(login, 'settings.json'), JSON.stringify({ permissions: { deny: ['Bash(rm:*)'] } }))
  await installStatusline(login, path.join(dir, 'ctx'), global)
  expect(JSON.parse(mine())).toMatchObject({ permissions: { deny: ['Bash(rm:*)'] }, statusLine: { type: 'command' } })
})
it('edited by hand, one comma too many: what the person wrote is still somewhere', async () => {
  fs.writeFileSync(path.join(login, 'settings.json'), '{ "permissions": { "deny": ["Bash(rm:*)"], }, }')
  await installStatusline(login, path.join(dir, 'ctx'), global)
  expect(kept('Bash(rm:*)')).toBe(true)
})
it('...and the login does not take over the permissions of the default one', async () => {
  fs.writeFileSync(path.join(login, 'settings.json'), '{ "permissions": { "deny": ["Bash(rm:*)"], }, }')
  await installStatusline(login, path.join(dir, 'ctx'), global)
  expect(mine()).not.toContain('Bash(everything)')
})
