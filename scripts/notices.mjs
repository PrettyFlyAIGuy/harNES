#!/usr/bin/env node
// THIRD-PARTY-NOTICES.txt: the license of everything harNES ships that it did
// not write. The npm packages are package.json's dependencies and theirs, read
// from node_modules, so a new dependency is picked up by the next build; the
// fonts are src/renderer/fonts. Run by `npm run build`; electron-builder puts
// the file in the app's Resources folder.
//
//   node scripts/notices.mjs           write it
//   node scripts/notices.mjs --check   fail if it is out of date
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const out = path.join(root, 'THIRD-PARTY-NOTICES.txt')
const json = (f) => JSON.parse(fs.readFileSync(f, 'utf8'))

/** Used while installing or building, never shipped: they and what only they need are left out. */
const NOT_SHIPPED = new Set(['prebuild-install', 'loose-envify'])

const packages = new Map()
function add(name) {
  if (packages.has(name) || NOT_SHIPPED.has(name)) return
  const dir = path.join(root, 'node_modules', name)
  const pkg = json(path.join(dir, 'package.json'))
  const file = fs.readdirSync(dir).find((f) => /^(licen[cs]e|copying)(\.|$)/i.test(f))
  if (!file) throw new Error(`notices: ${name} has no license file; add its text by hand before shipping it`)
  packages.set(name, { title: `${name} ${pkg.version}`, license: String(pkg.license ?? ''), text: fs.readFileSync(path.join(dir, file), 'utf8') })
  for (const dep of Object.keys(pkg.dependencies ?? {})) add(dep)
}
for (const name of Object.keys(json(path.join(root, 'package.json')).dependencies)) add(name)
// The app runs inside Electron, though npm lists it as a development tool. Its
// own dependencies only download it.
const electron = path.join(root, 'node_modules/electron')
packages.set('electron', { title: `electron ${json(path.join(electron, 'package.json')).version}`, license: 'MIT', text: fs.readFileSync(path.join(electron, 'LICENSE'), 'utf8') })

const fontsDir = path.join(root, 'src/renderer/fonts')
const fonts = fs.readdirSync(fontsDir).sort().filter((f) => fs.statSync(path.join(fontsDir, f)).isDirectory()).map((family) => {
  const files = fs.readdirSync(path.join(fontsDir, family)).filter((f) => f.endsWith('.woff2'))
  return { title: `Font: ${files.map((f) => f.replace('.woff2', '')).join(', ')}`, license: 'OFL-1.1', text: fs.readFileSync(path.join(fontsDir, family, 'OFL.txt'), 'utf8') }
})

const rule = '='.repeat(78)
const parts = [...[...packages.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, p]) => p), ...fonts]
const text = [
  'THIRD-PARTY NOTICES',
  '',
  'LICENSING.md says how harNES itself is licensed. It ships with the software and',
  'fonts listed here, each under its own license, given in full below.',
  '',
  ...parts.map((p) => `  ${p.title}${p.license ? ` (${p.license})` : ''}`),
  ...(packages.has('better-sqlite3') ? ['', 'better-sqlite3 contains SQLite, which its authors have placed in the public domain.'] : []),
  'Electron contains Chromium, Node.js and what they are made of. Their notices are in',
  'LICENSES.chromium.html, beside this file in the app (harNES.app/Contents/Resources),',
  'and in node_modules/electron/dist when harNES is built from source.',
  '',
  'Some sound effects made with ElevenLabs (elevenlabs.io): REVIEW VERDICT and LOW CTX.',
  "ElevenLabs' own terms apply to them.",
  '',
  ...parts.flatMap((p) => [rule, p.title, rule, '', p.text.replace(/\r\n/g, '\n').trim(), '']),
].join('\n')

const have = fs.existsSync(out) ? fs.readFileSync(out, 'utf8') : ''
if (process.argv.includes('--check')) {
  if (have !== text) {
    console.error('THIRD-PARTY-NOTICES.txt is out of date: run node scripts/notices.mjs')
    process.exit(1)
  }
} else if (have !== text) fs.writeFileSync(out, text)
