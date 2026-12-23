#!/usr/bin/env node
// THE STANDARD, AS A CHECK: a feature is a folder you can delete. This really does
// it, in a throwaway copy, then proves the app is whole and the feature's saved data
// survives being opened without it and comes back when it returns.
//
//   node scripts/check-removal.mjs summons
//
// Run `npm run build` first: the "saved with the feature" and "reopened with the
// feature" steps launch this checkout's build. Nothing here touches a real board.
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const name = process.argv[2]
const root = process.cwd()
if (!name || !fs.existsSync(path.join(root, 'src/features', name))) {
  console.error('usage: check-removal.mjs <feature>, naming a folder in src/features')
  process.exit(2)
}

const work = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'harnes-removal-')))
const copy = path.join(work, 'app')
let failed = false

function step(label, command, args, cwd = copy) {
  // The whole test run prints over a megabyte, where spawnSync would end it and call it failed.
  const r = spawnSync(command, args, { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })
  const ok = r.status === 0
  console.log(`${ok ? '  ok' : 'FAIL'}  ${label}`)
  if (!ok) {
    failed = true
    if (r.error) console.log(String(r.error))
    console.log(`${r.stdout}${r.stderr}`.split('\n').filter((l) => /^\s*FAIL|^\s*\w*Error:|error TS\d|^\s*error |passed( \(\d+\))?$/.test(l)).slice(0, 40).join('\n'))
  }
  return ok
}

/** Delete the folder, and in each list the imports from it and the lines using them. */
export function removeFromList(text, feature) {
  const lines = text.split('\n')
  const from = new RegExp(`from '\\./${feature}/`)
  const names = lines
    .filter((l) => from.test(l))
    .flatMap((l) => (/\{([^}]*)\}/.exec(l)?.[1] ?? '').split(',').map((n) => n.trim().replace(/^type\s+/, '')))
    .filter(Boolean)
  return lines
    .filter((l) => !from.test(l) && !names.some((n) => new RegExp(`\\b${n}\\b`).test(l)))
    .join('\n')
}

for (const rel of execFileSync('git', ['ls-files', '-co', '--exclude-standard'], { encoding: 'utf8' }).split('\n').filter(Boolean)) {
  if (!fs.existsSync(rel)) continue
  fs.mkdirSync(path.dirname(path.join(copy, rel)), { recursive: true })
  fs.copyFileSync(rel, path.join(copy, rel))
}
fs.symlinkSync(path.join(root, 'node_modules'), path.join(copy, 'node_modules'))
fs.rmSync(path.join(copy, 'src/features', name), { recursive: true })
for (const entry of fs.readdirSync(path.join(copy, 'src/features'))) {
  const file = path.join(copy, 'src/features', entry)
  if (entry.endsWith('.ts')) fs.writeFileSync(file, removeFromList(fs.readFileSync(file, 'utf8'), name))
}

console.log(`without ${name}:`)
const left = spawnSync('grep', ['-rl', `features/${name}`, 'src', 'test'], { cwd: copy, encoding: 'utf8' }).stdout.trim()
if (left) { failed = true; console.log(`FAIL  still named in:\n${left}`) } else console.log('  ok  nothing still imports it')
const typed = step('typechecks', 'npm', ['run', 'typecheck'])
step('boundaries hold', 'npm', ['run', 'lint:boundaries'])
step('tests pass', 'npx', ['vitest', 'run'])
const built = typed && step('builds', 'npm', ['run', 'build'])
// NOTHING LAUNCHES A COPY THAT DID NOT BUILD. Electron pointed at a folder with
// no main script does not fail quietly: it puts a modal "Error launching app"
// dialog on the screen for every smoke step. So a failed typecheck or build
// ends this feature's run here.
const copyMain = path.join(copy, 'dist-electron/main/index.js')
if (!built || !fs.existsSync(copyMain)) {
  console.log(`FAIL  no build without ${name}${typed ? '' : ' (typecheck failed, build not tried)'}; the smoke steps were not run`)
  console.log(`kept for inspection: ${work}`)
  process.exit(1)
}

const smoke = path.join(root, 'scripts/smoke.mjs')
const saved = path.join(work, 'saved.json')
const back = path.join(work, 'back.json')
step('a plain board runs', 'node', [smoke, '--board', 'plain', '--app', copy, '--expect', 'removed'], root)

console.log('the round trip:')
// The saved board that holds this feature's data.
const board = { summons: 'duos', collections: 'collections' }[name] ?? 'plain'
if (step(`a board saved with ${name}`, 'node', [smoke, '--board', board, '--keep-layout', saved], root)) {
  // Choices the feature owns, which a build without it must carry and not read.
  const layout = JSON.parse(fs.readFileSync(saved, 'utf8'))
  const choices = { ...layout.settings.features, probe: { kept: true } }
  layout.settings.features = choices
  fs.writeFileSync(saved, JSON.stringify(layout))
  step(`opens without ${name}`, 'node', [smoke, '--board', board, '--app', copy, '--expect', 'removed', '--layout', saved, '--keep-layout', back], root)
  if (fs.existsSync(back)) {
    const after = JSON.parse(fs.readFileSync(back, 'utf8'))
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
    const data = same(after.features?.[name], layout.features?.[name])
    const settings = same(after.settings?.features, choices)
    console.log(`${data ? '  ok' : 'FAIL'}  its saved data came through untouched`)
    console.log(`${settings ? '  ok' : 'FAIL'}  its settings came through untouched`)
    if (!data || !settings) failed = true
    step(`and comes back with ${name}`, 'node', [smoke, '--board', board, '--layout', back], root)
  }
}

if (failed) {
  console.log(`kept for inspection: ${work}`)
  process.exit(1)
}
fs.rmSync(work, { recursive: true, force: true })
console.log(`${name} can be removed.`)
