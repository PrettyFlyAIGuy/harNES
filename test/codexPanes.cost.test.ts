/** WHAT KNOWING WHOSE EACH CODEX CHAT IS COSTS: twenty panes, a folder of 600 old records, five minutes of looks. */
import fs from 'node:fs'
import { afterEach, expect, it, vi } from 'vitest'
import { NODE_FS } from '../src/agents/nodeFs'
import { CodexWorld, type Chat } from './helpers/codexWorld'

let w: CodexWorld
afterEach(() => { w.dispose() })

it.each(['locks', 'daemon', 'no locks'])('twenty panes and 600 old records: %s', async (how) => {
  w = new CodexWorld()
  w.locks = how !== 'no locks'
  const at = w.now
  for (let i = 0; i < 600; i++) {
    w.later(-3 * 3_600_000)
    const c: Chat = { ...w.chat('none', 'server', '/work/same') }
    w.unlock(c.id); w.head(c)
  }
  w.later(at - w.now)
  const n = { stat: 0, list: 0, head: 0 }
  vi.spyOn(NODE_FS, 'mtime').mockImplementation((f) => { n.stat += 1; try { return fs.statSync(f).mtimeMs } catch { return null } })
  const list = NODE_FS.list.bind(NODE_FS); const head = NODE_FS.head.bind(NODE_FS)
  vi.spyOn(NODE_FS, 'list').mockImplementation((d) => { n.list += 1; return list(d) })
  vi.spyOn(NODE_FS, 'head').mockImplementation((f, b) => { n.head += 1; return head(f, b) })
  const by = how === 'daemon' ? 'server' : 'itself'
  const ids = Array.from({ length: 20 }, (_, i) => `P${i}`)
  for (const [i, id] of ids.entries()) w.pane(id, `/work/${how === 'locks' && i >= 10 ? 'same' : id}`)
  const shown: number[] = []
  // Half have written; the others sit idle with no record.
  for (const [i, id] of ids.entries()) { const c = w.chat(id, by); w.later(100); if (i % 2) w.say(id, c)
    let looks = 0
    do { await w.pass(); looks += 1 } while (i % 2 && !w.model(id) && looks < 40)
    if (i % 2) shown.push(looks) }
  await w.pass(120_000)
  Object.assign(n, { stat: 0, list: 0, head: 0 }); w.looks = 0
  const t = performance.now()
  await w.pass(300_000)
  const per = (x: number) => Math.round((x / 300) * 10) / 10
  if (process.env['COST']) console.log('COST', how, 'a second:', JSON.stringify({ stat: per(n.stat), list: per(n.list), head: per(n.head), ms: per(performance.now() - t) }), 'listings in 5 minutes:', w.looks, 'looks until the pane shows its chat:', JSON.stringify(shown))
  // A look asks three folders for their time; a walk over everything is one a minute at most, for the board.
  expect(per(n.stat)).toBeLessThan(how === 'no locks' ? 40 : 8)
  expect(per(n.head)).toBeLessThan(1)
  // With the look that finds the record, or the one after it when who holds it had to be asked.
  expect(Math.max(...shown)).toBeLessThanOrEqual(3)
  expect(w.looks).toBeLessThanOrEqual(how === 'no locks' ? 0 : 6)
}, 60_000)
