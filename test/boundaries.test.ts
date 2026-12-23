/**
 * A RULE THAT HAS NEVER FIRED PROVES NOTHING. Each architecture rule in
 * .dependency-cruiser.cjs is given a tree that breaks it and a tree that does
 * not, so a typo in a path regex cannot quietly switch a rule off.
 */
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

const ROOT = path.resolve(__dirname, '..')
const BIN = path.join(ROOT, 'node_modules', '.bin', 'depcruise')

type Tree = Record<string, string>

const run = promisify(execFile)

async function violations(tree: Tree): Promise<string[]> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harnes-boundaries-'))
  try {
    fs.copyFileSync(path.join(ROOT, '.dependency-cruiser.cjs'), path.join(dir, '.dependency-cruiser.cjs'))
    fs.writeFileSync(path.join(dir, 'tsconfig.base.json'), '{"compilerOptions":{"baseUrl":"."}}')
    for (const [file, text] of Object.entries(tree)) {
      fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true })
      fs.writeFileSync(path.join(dir, file), text)
    }
    const { stdout } = await run(BIN, ['src', '--config', '.dependency-cruiser.cjs', '--output-type', 'json', '--no-progress'], {
      cwd: dir,
      maxBuffer: 16 * 1024 * 1024,
    })
    const summary = JSON.parse(stdout).summary as { violations: Array<{ rule: { name: string } }> }
    return summary.violations.map((v) => v.rule.name)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

const imports = (target: string): string => `import { x } from '${target}'\nexport const y = x\n`
const LEAF = 'export const x = 1\n'

describe.concurrent('the architecture rules fire', { timeout: 60_000 }, () => {
  const broken: Array<[string, Tree]> = [
    ['core-is-pure', { 'src/core/a.ts': imports('../main/b'), 'src/main/b.ts': LEAF }],
    ['shared-is-types', { 'src/shared/a.ts': imports('../renderer/b'), 'src/renderer/b.ts': LEAF }],
    ['agents-stay-below-the-host', { 'src/agents/a.ts': imports('../main/b'), 'src/main/b.ts': LEAF }],
    ['renderer-never-imports-main', { 'src/renderer/a.ts': imports('../main/b'), 'src/main/b.ts': LEAF }],
    ['main-never-imports-renderer', { 'src/main/a.ts': imports('../renderer/b'), 'src/renderer/b.ts': LEAF }],
    ['features-do-not-know-each-other', {
      'src/features/one/a.ts': imports('../two/b'), 'src/features/two/b.ts': LEAF,
    }],
    ['features-use-the-host-contract', {
      'src/features/one/a.ts': imports('../../main/index'), 'src/main/index.ts': LEAF,
    }],
    ['host-goes-through-the-feature-lists', {
      'src/main/a.ts': imports('../features/one/main'), 'src/features/one/main.ts': LEAF,
    }],
    ['feature-core-is-pure', { 'src/features/one/core.ts': imports('../../main/a'), 'src/main/a.ts': LEAF }],
    ['feature-data-is-pure', { 'src/features/data.ts': imports('./one/main'), 'src/features/one/main.ts': LEAF }],
    ['feature-ui-stays-in-the-window', { 'src/features/one/ui/a.tsx': imports('../../../main/a'), 'src/main/a.ts': LEAF }],
    ['feature-main-stays-in-main', { 'src/features/one/main.ts': imports('../../renderer/a'), 'src/renderer/a.tsx': LEAF }],
    ['no-circular', { 'src/core/a.ts': imports('./b'), 'src/core/b.ts': imports('./a') }],
  ]

  it.each(broken)('%s', async (rule, tree) => {
    expect(await violations(tree)).toContain(rule)
  })
})

describe.concurrent('the architecture rules allow what the design relies on', { timeout: 60_000 }, () => {
  it('host files may import each other downward', async () => {
    expect(await violations({
      'src/shared/t.ts': LEAF,
      'src/core/a.ts': imports('../shared/t'),
      'src/agents/b.ts': imports('../core/a'),
      'src/main/c.ts': imports('../agents/b'),
      'src/renderer/d.ts': imports('../core/a'),
    })).toEqual([])
  })

  it('a feature may import its own files, core, and the host contract', async () => {
    expect(await violations({
      'src/core/a.ts': LEAF,
      'src/main/host.ts': LEAF,
      'src/features/types.ts': LEAF,
      'src/features/one/core.ts': imports('../../core/a'),
      'src/features/one/main.ts': imports('./core') + imports('../../main/host').replace(/x/g, 'h').replace('y', 'z'),
      'src/features/one/ui.ts': imports('../types'),
    })).toEqual([])
  })

  it('the feature lists are the one place the host names a feature', async () => {
    expect(await violations({
      'src/features/one/main.ts': LEAF,
      'src/features/main.ts': imports('./one/main'),
      'src/main/a.ts': imports('../features/main'),
    })).toEqual([])
  })

  it('a type-only cycle is not a cycle at runtime', async () => {
    expect(await violations({
      'src/core/a.ts': "import type { B } from './b'\nexport type A = B | 1\n",
      'src/core/b.ts': "import type { A } from './a'\nexport type B = A | 2\n",
    })).toEqual([])
  })
})
