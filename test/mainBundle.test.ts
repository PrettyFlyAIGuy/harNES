/**
 * THE MAIN PROCESS CAN BE BUNDLED, for the target vite.config.ts builds it for.
 * Typecheck and unit tests read each file as it is and never notice what only
 * the build refuses: a top-level await the target has no room for, or an import
 * of something a file no longer exports. Both reached a build on 2026-12-21.
 * esbuild alone, nothing written: under a second.
 */
import fs from 'node:fs'
import path from 'node:path'
import { build } from 'esbuild'

const root = path.join(__dirname, '..')
const config = fs.readFileSync(path.join(root, 'vite.config.ts'), 'utf8')
const mainPart = config.slice(config.indexOf('      main: {'), config.indexOf('      preload: {'))
const target = /target: '([\w.]+)'/.exec(mainPart)?.[1]

const bundle = (contents: string | null, entry: string) =>
  build({
    ...(contents === null ? { entryPoints: [path.join(root, entry)] } : { stdin: { contents, resolveDir: path.join(root, 'src/main'), loader: 'ts' as const } }),
    bundle: true, write: false, format: 'esm', platform: 'node', logLevel: 'silent',
    // Vite's own default when none is set, which is what let this through.
    target: target ?? ['es2020', 'chrome87', 'safari14'],
    alias: { '@core': path.join(root, 'src/core'), '@shared': path.join(root, 'src/shared') },
    packages: 'external',
    // Vite's `?raw` imports: the file as text. It must still be there.
    plugins: [{
      name: 'raw',
      setup(b) {
        b.onResolve({ filter: /\?raw$/ }, (a) => ({ path: path.resolve(a.resolveDir, a.path.slice(0, -4)), namespace: 'raw' }))
        b.onLoad({ filter: /./, namespace: 'raw' }, (a) => ({ contents: fs.readFileSync(a.path, 'utf8'), loader: 'text' }))
      },
    }],
  })

it('the starter and everything it loads', async () => {
  const out = await bundle(null, 'src/main/boot.ts')
  expect(out.errors).toEqual([])
  // It reached the app itself, not just the starter.
  expect(out.outputFiles[0]!.text).toContain('shutdown complete')
}, 60_000)

it('the preload', async () => {
  expect((await bundle(null, 'src/main/preload.ts')).errors).toEqual([])
}, 60_000)

it('and this check does see the two faults it is here for', async () => {
  await expect(bundle("import { noSuchThing } from './instance'\nconsole.log(noSuchThing)", '')).rejects.toThrow(/No matching export/)
  expect(target, 'vite.config.ts must name a target for the main process').toBeDefined()
  await expect(build({ stdin: { contents: 'await 1', loader: 'ts' }, bundle: true, write: false, format: 'esm', target: 'es2020', logLevel: 'silent' })).rejects.toThrow(/[Tt]op-level await/)
}, 60_000)
