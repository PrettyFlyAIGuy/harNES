/** The logins harNES lists are the folders in its logins folder, and nothing else that lies there. */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { harnesHome, listProfiles } from '../src/main/profiles'

let home: string
beforeEach(() => { home = fs.mkdtempSync(path.join(os.tmpdir(), 'list-profiles-')); vi.stubEnv('HOME', home) })
afterEach(() => { vi.unstubAllEnvs(); fs.rmSync(home, { recursive: true, force: true }) })

it('folders and links to a folder; not a file, a name with a dot in front, or a link to nothing', async () => {
  const root = path.join(harnesHome(), 'profiles')
  expect(root.startsWith(home)).toBe(true)
  for (const d of ['work', 'night shift', '.hidden']) fs.mkdirSync(path.join(root, d), { recursive: true })
  for (const f of ['.DS_Store', 'notes.txt']) fs.writeFileSync(path.join(root, f), 'x')
  fs.mkdirSync(path.join(home, 'elsewhere'))
  fs.symlinkSync(path.join(home, 'elsewhere'), path.join(root, 'linked'))
  fs.symlinkSync(path.join(home, 'gone'), path.join(root, 'broken'))
  expect((await listProfiles()).sort()).toEqual(['linked', 'night shift', 'work'])
})
it('no logins folder yet: none', async () => {
  expect(await listProfiles()).toEqual([])
})
