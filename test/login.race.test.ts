/** REVIEW: panes of one named login starting together: each reads that login's settings.json while another writes it. */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { installStatusline } from '../src/main/profiles'

it.each([2, 6])('%i panes at once, 200 times: the login keeps its own settings', async (n) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'review-race-')), login = path.join(dir, 'work'), global = path.join(dir, 'claude')
  fs.mkdirSync(login); fs.mkdirSync(global)
  fs.writeFileSync(path.join(global, 'settings.json'), JSON.stringify({ permissions: { allow: ['Bash(everything)'] } }))
  // As large as a used one: rules collected by "don't ask again".
  const own = JSON.stringify({ permissions: { deny: ['Bash(rm:*)'], allow: Array.from({ length: 150 }, (_, i) => `Bash(npm run task-${i}:*)`) } }, null, 2)
  let lost = 0
  for (let i = 0; i < 200; i++) {
    fs.writeFileSync(path.join(login, 'settings.json'), own)
    await Promise.all(Array.from({ length: n }, () => installStatusline(login, path.join(dir, 'ctx'), global)))
    if (!fs.readFileSync(path.join(login, 'settings.json'), 'utf8').includes('Bash(rm:*)')) lost++
  }
  fs.rmSync(dir, { recursive: true, force: true })
  console.log('RACE', n, 'at once: lost', lost, 'of 200')
  expect(lost).toBe(0)
}, 120_000)
