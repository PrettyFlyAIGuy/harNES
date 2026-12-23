#!/usr/bin/env node
// better-sqlite3 needs one build for Electron (the app) and one for the Node that
// runs the tests: neither can load the other's. npm install runs this afterwards.
//
//   node_modules/better-sqlite3/build/Release/better_sqlite3.node   Electron's. Ships.
//   node_modules/.cache/harnes-native/better_sqlite3-*.node         Node's. Tests only.
//
// Both are the project's own published builds. The ones a release or its tests are
// made with are checked against the sums below; anything else is refused.
//
//   node scripts/native-sqlite.mjs [--soft]     --soft: warn rather than fail (postinstall, pretest)
//
// Quick when both are there already. `npm run rebuild` runs it with node-pty's rebuild.
import { execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const load = createRequire(path.join(root, 'package.json'))
const soft = process.argv.includes('--soft')

// better-sqlite3 12.11.1, from https://github.com/WiseLibs/better-sqlite3/releases/tag/v12.11.1
const SUMS = {
  '12.11.1-electron-v130-darwin-arm64': '5714966101015b31b0f7c78c84c620f3606899729d6dd2e717343160f9ea6856',
  '12.11.1-node-v127-darwin-arm64': '1946ab352978b5b3493f99080dc04ed6d0a4157c511c7139cbf50b3d44d8d560',
}

try {
  const dir = path.dirname(load.resolve('better-sqlite3/package.json'))
  const { version } = load('better-sqlite3/package.json')
  const electron = load('electron/package.json').version
  const abiOf = load('node-abi').getAbi
  const installer = load.resolve('prebuild-install/bin.js')
  const built = path.join(dir, 'build', 'Release', 'better_sqlite3.node')
  const cache = path.join(root, 'node_modules', '.cache', 'harnes-native')
  const sum = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex')

  const get = (runtime, target, to) => {
    const abi = abiOf(target, runtime)
    const name = `${version}-${runtime}-v${abi}-${process.platform}-${process.arch}`
    const want = SUMS[name]
    // No known sum (another Node, another Mac): the one noted when it was fetched.
    const note = path.join(cache, `${name}.sum`)
    const known = want ?? (fs.existsSync(note) ? fs.readFileSync(note, 'utf8') : null)
    if (known && fs.existsSync(to) && sum(to) === known) return
    execFileSync(process.execPath, [installer, '--runtime', runtime, '--target', target], { cwd: dir, stdio: ['ignore', 'ignore', 'inherit'] })
    const got = sum(built)
    if (want && got !== want) {
      fs.rmSync(built, { force: true })
      throw new Error(`${name} is not the build that was checked: ${got}`)
    }
    if (!want) console.warn(`native-sqlite: ${name} has no known sum; used as downloaded`)
    if (to !== built) {
      fs.mkdirSync(path.dirname(to), { recursive: true })
      fs.copyFileSync(built, `${to}.tmp`)
      fs.renameSync(`${to}.tmp`, to)
    }
    fs.mkdirSync(cache, { recursive: true })
    fs.writeFileSync(note, got)
    console.log(`native-sqlite: ${name}`)
  }
  // Electron's last: both land in the same place, and that is the one to leave there.
  const forTests = path.join(cache, `better_sqlite3-${version}-node-v${process.versions.modules}.node`)
  const hadTests = fs.existsSync(forTests)
  get('node', process.versions.node, forTests)
  if (!hadTests) fs.rmSync(built, { force: true })
  get('electron', electron, built)
} catch (err) {
  console.error(`native-sqlite: ${err.message}\nnative-sqlite: run "npm run rebuild" once this is fixed; until then quests are not saved and test/questDb fails.`)
  if (!soft) process.exit(1)
}
