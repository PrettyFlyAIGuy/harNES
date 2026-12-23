#!/usr/bin/env node
// Profile the BUILT app under a synthetic board, in a throwaway HOME with a hidden
// window, and say where the CPU went. Run `npm run build` first.
//
//   node scripts/perf.mjs                    20 panes, half of them printing
//   node scripts/perf.mjs --panes 26 --busy 6 --ms 30000 --keep
//
// The stub agents print and append to their transcripts the way a working agent
// does, so the timers, watchers and snapshot path are all exercised. The window
// is hidden, so the renderer profile shows its script cost but not painting.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const arg = (name, fallback) => {
  const at = process.argv.indexOf(`--${name}`)
  return at >= 0 ? process.argv[at + 1] : fallback
}
const app = path.resolve(arg('app', '.'))
const count = Number(arg('panes', 20))
const busy = Number(arg('busy', Math.floor(count / 2)))
const span = Number(arg('ms', 20_000))
const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'harnes-perf-')))
const out = path.join(home, 'perf')
const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const slug = (cwd) => cwd.replace(/[^a-zA-Z0-9]/g, '-')

// A busy stub streams lines and grows its transcript; a quiet one sits at a prompt.
const STUB = `#!${process.execPath}
const fs = require('fs'), path = require('path')
const args = process.argv.slice(2)
if (args.includes('daemon') || args.includes('queue')) process.exit(0)
const id = args[args.indexOf('--resume') + 1] || args[args.indexOf('--session-id') + 1] || 'x'
const n = Number(id.slice(-4))
const transcript = path.join(process.env.HOME, '.claude', 'projects', process.cwd().replace(/[^a-zA-Z0-9]/g, '-'), id + '.jsonl')
process.stdout.write('stub agent ready\\r\\n')
if (n <= ${busy}) {
  let i = 0
  setInterval(() => process.stdout.write('\\x1b[32m●\\x1b[0m working on step ' + (i++) + ' of a long task, reading src/file' + (i % 40) + '.ts\\r\\n'), 120)
  setInterval(() => fs.appendFileSync(transcript, JSON.stringify({ type: 'assistant', uuid: 'a' + i, timestamp: new Date().toISOString(),
    message: { role: 'assistant', model: 'claude-opus-4', content: [{ type: 'text', text: 'step ' + i + ' '.padEnd(600, 'x') }], usage: { input_tokens: 1000 + i, output_tokens: 50 } } }) + '\\n'), 1000)
} else {
  process.stdout.write('Ctx: 41%\\r\\n> ')
}
setTimeout(() => process.exit(0), ${span + 60_000})
`

const bin = path.join(home, 'bin')
fs.mkdirSync(bin, { recursive: true })
for (const agent of ['claude', 'codex']) fs.writeFileSync(path.join(bin, agent), STUB, { mode: 0o755 })
fs.writeFileSync(path.join(home, '.zshenv'), `export PATH="${bin}:/usr/bin:/bin"\n`)
const panes = []
for (let n = 1; n <= count; n++) {
  const id = uuid(n)
  const cwd = path.join(home, 'work', `p${n}`)
  const dir = path.join(home, '.claude', 'projects', slug(cwd))
  fs.mkdirSync(cwd, { recursive: true })
  fs.mkdirSync(dir, { recursive: true })
  // A long history, as a real session has: the watcher only ever reads its tail.
  const line = JSON.stringify({ type: 'user', uuid: `u-${n}`, timestamp: '2026-11-01T10:00:00.000Z', message: { role: 'user', content: 'ask '.padEnd(800, 'y') } })
  fs.writeFileSync(path.join(dir, `${id}.jsonl`), `${line}\n`.repeat(1500))
  panes.push({ id, cwd, account: null, slot: n, railPinned: false, label: null, lastPromptAt: 1793500000000, archetype: null, agentId: 'claude', model: 'opus', effort: null })
}
fs.mkdirSync(path.join(home, '.harnes'), { recursive: true })
fs.writeFileSync(path.join(home, '.harnes', 'layout.json'), JSON.stringify({
  version: 1, window: null, systemId: 'nes-01', terminalFont: 'mono', projects: {},
  stage: { active: panes[0].id, pinned: [] }, settings: { restoreMode: 'all' }, spells: [], panes,
}))

const env = { ...process.env, HOME: home, SHELL: '/bin/zsh', HARNES_SMOKE_HIDDEN: '1', HARNES_PERF_DIR: out, HARNES_PERF_MS: String(span), HARNES_PERF_DELAY_MS: arg('delay', '15000') }
delete env.ELECTRON_RUN_AS_NODE
const child = spawn(path.join(app, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron'), ['.', `--user-data-dir=${path.join(home, 'electron-data')}`], { cwd: app, env, stdio: 'ignore' })
const deadline = Date.now() + span + 90_000
while (Date.now() < deadline && !fs.existsSync(path.join(out, 'usage.json'))) await new Promise((r) => setTimeout(r, 500))
await new Promise((r) => setTimeout(r, 500))
child.kill('SIGKILL')

if (!fs.existsSync(path.join(out, 'usage.json'))) {
  console.error(`no profile was written; kept ${home}`)
  process.exit(1)
}

/** Self time by function, from a .cpuprofile. */
function summarise(file) {
  const p = JSON.parse(fs.readFileSync(file, 'utf8'))
  const self = new Map(p.nodes.map((n) => [n.id, 0]))
  p.samples.forEach((id, i) => self.set(id, self.get(id) + (p.timeDeltas[i] ?? 0)))
  const by = new Map()
  let total = 0, idle = 0
  for (const n of p.nodes) {
    const us = self.get(n.id)
    total += us
    const f = n.callFrame
    if (f.functionName === '(idle)') { idle += us; continue }
    const where = f.url ? `${f.url.replace(/^.*\/(out|dist|node_modules)\//, '$1/').replace(/^node:/, 'node:')}:${f.lineNumber + 1}` : ''
    const key = `${f.functionName || '(anonymous)'} ${where}`
    by.set(key, (by.get(key) ?? 0) + us)
  }
  return { totalMs: total / 1000, busyMs: (total - idle) / 1000, top: [...by].sort((a, b) => b[1] - a[1]).slice(0, Number(arg('top', 14))) }
}

const usage = JSON.parse(fs.readFileSync(path.join(out, 'usage.json'), 'utf8'))
console.log(`${count} panes, ${busy} printing, ${span / 1000}s`)
console.log(`main: ${usage.mainCpuMs}ms CPU = ${(100 * usage.mainCpuMs / span).toFixed(1)}% of a core, rss ${usage.mainRssMb}MB, heap ${usage.mainHeapMb}MB`)
for (const name of ['main', 'renderer']) {
  const file = path.join(out, `${name}.cpuprofile`)
  if (!fs.existsSync(file)) continue
  const s = summarise(file)
  console.log(`\n${name}: ${s.busyMs.toFixed(0)}ms of script in ${s.totalMs.toFixed(0)}ms (${(100 * s.busyMs / s.totalMs).toFixed(1)}%)`)
  for (const [key, us] of s.top) console.log(`  ${(us / 1000).toFixed(0).padStart(6)}ms ${(100 * us / 1000 / s.busyMs).toFixed(1).padStart(5)}%  ${key}`)
}
if (process.argv.includes('--keep')) console.log(`\nkept ${home}`)
else fs.rmSync(home, { recursive: true, force: true })
