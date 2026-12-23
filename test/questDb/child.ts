/**
 * Run as its own process by the kill tests, which stop it with SIGKILL:
 *   write <home>    ticks as fast as it can, saying each number once it is saved
 *   import <home>   opens once, importing what `legacy.json` in the home holds
 */
import fs from 'node:fs'
import path from 'node:path'
import type { QuestRecord } from '@core/quests'
import { open, rec, T0 } from './helpers'

const [, , what, home] = process.argv as [string, string, string, string]

if (what === 'import') {
  const records = JSON.parse(fs.readFileSync(path.join(home, 'legacy.json'), 'utf8')) as QuestRecord[]
  const half = Math.floor(records.length / 2)
  fs.writeSync(1, 'ready\n')
  open(home, {
    legacy: () => [
      { name: 'quests.json', state: 'read', records: records.slice(0, half), left: 0 },
      { name: 'layout.json', state: 'read', records: records.slice(half), left: 0 },
    ],
  }).close()
  fs.writeSync(1, 'done\n')
} else {
  const db = open(home)
  for (let i = 0; ; i++) {
    const r = rec('helper', `n${i}`)
    // Two quests, a prompt and the owner's click, all in one tick: all of it lands or none.
    db.sync([{ ...r, seenAttempt: r.attemptId }, rec('shell', `s${i}`, { state: 'done', endedAt: T0 })])
    db.words({ key: `helper||sess-1|n${i}`, attempt: null, role: 'prompt', text: `prompt number ${i}` })
    if (!db.flush()) throw new Error('not saved')
    // writeSync: what the parent read was said after the commit, never before.
    fs.writeSync(1, `${i}\n`)
  }
}
