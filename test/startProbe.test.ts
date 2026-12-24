/**
 * ASKING THE AGENT ABOUT A START LINE (main/startProbe), with the processes
 * faked from real output: Codex 0.174.0 refuses `-yolo` and accepts `--yolo`
 * though its help leaves it out; Claude 2.1.337 accepts any flag with --help.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { checkLines, observedNow } from '@core/startFlags'
import { createStartProbe, NONSENSE_FLAG, type RunResult } from '../src/main/startProbe'

const fx = (name: string) => fs.readFileSync(path.join(__dirname, 'fixtures', 'startFlags', name), 'utf8')
let dir: string
beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'probe-'))
  for (const b of ['claude', 'codex']) {
    fs.writeFileSync(path.join(dir, b), '#!/bin/sh\nexit 0\n')
    fs.chmodSync(path.join(dir, b), 0o755)
  }
})
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

const ok = (stdout = ''): RunResult => ({ code: 0, stdout, stderr: '' })

/** A fake Codex: clap's rules, as observed. */
function codexRun(args: string[]): RunResult {
  if (args.join(' ') === '--version') return ok('codex-cli 0.174.0\n')
  if (args.join(' ') === '--help') return ok(fx('codex-help-0.174.0.txt'))
  if (args.includes('-yolo')) return { code: 2, stdout: '', stderr: fx('codex-probe-dash-yolo.stderr.txt') }
  if (args.includes('--yollo')) return { code: 2, stdout: '', stderr: fx('codex-probe-yollo.stderr.txt') }
  if (args.includes(NONSENSE_FLAG)) return { code: 2, stdout: '', stderr: `error: unexpected argument '${NONSENSE_FLAG}' found` }
  return ok('codex-cli 0.174.0\n')
}
/** A fake Claude: commander, which lets unknown flags through. */
function claudeRun(args: string[]): RunResult {
  if (args.join(' ') === '--version') return ok('2.1.337 (Claude Code)\n')
  if (args.includes('bogus')) return { code: 1, stdout: '', stderr: fx('claude-probe-bad-mode.stderr.txt') }
  return ok(fx('claude-help-2.1.337.txt'))
}

function probe(slow = false) {
  const calls: string[][] = []
  const p = createStartProbe({
    run: async (cmd, args) => {
      calls.push([path.basename(cmd), ...args])
      if (slow && args.includes('--search')) return { code: null, stdout: '', stderr: '' }
      return path.basename(cmd) === 'codex' ? codexRun(args) : claudeRun(args)
    },
    path: async () => dir,
    mtime: () => 1,
  })
  return { p, calls }
}

describe('a line the agent refuses', () => {
  it('codex -yolo: the agent\'s own error, and the two-dash spelling it accepts', async () => {
    const { p, calls } = probe()
    expect(await p.check('codex', 'codex -yolo')).toEqual({
      line: 'codex -yolo', error: "error: unexpected argument '-y' found", suggestion: '--yolo', notes: [],
    })
    // Flags first and --version last, so Codex reads them all; no shell, no subcommand.
    expect(calls).toContainEqual(['codex', '-yolo', '--version'])
    expect(calls).toContainEqual(['codex', '--yolo', '--version'])
  })
  it('a misspelling: the agent\'s own tip', async () => {
    expect((await probe().p.check('codex', 'codex --yollo')).suggestion).toBe('--yolo')
  })
  it('Claude: --help goes first, so no flag of yours can swallow it', async () => {
    const { p, calls } = probe()
    const c = await p.check('claude', 'claude --permission-mode bogus')
    expect(c.error).toMatch(/argument 'bogus' is invalid/)
    expect(calls).toContainEqual(['claude', '--help', '--permission-mode', 'bogus'])
  })
})

describe('a line the agent accepts', () => {
  it('codex --yolo: nothing to say, though its help does not list it', async () => {
    expect(await probe().p.check('codex', 'codex --yolo')).toEqual({ line: 'codex --yolo', error: null, suggestion: null, notes: [], probed: true })
  })
  it('Claude accepts anything, so an unlisted flag is amber advice with a suggestion', async () => {
    const c = await probe().p.check('claude', 'claude --dangerously-skip-permision')
    expect(c.error).toBeNull()
    expect(c.notes).toEqual(['--dangerously-skip-permision is not listed in claude --help, and claude does not check. Did you mean --dangerously-skip-permissions?'])
    expect((await probe().p.check('claude', 'claude --dangerously-skip-permissions')).notes).toEqual([])
  })
  it('a program that is not there: harNES starts codex, so the line gets no tick; what is wrong with its flags is still said', async () => {
    const { p } = probe()
    const c = await p.check('codex', '/nowhere/codex --yolo')
    expect(c).toMatchObject({ found: false, probed: true, error: null })
    expect(checkLines(c, '/nowhere/codex --yolo', 'Codex')).toEqual([])
    expect((await p.check('codex', '/nowhere/codex')).found).toBe(false)
    expect((await p.check('codex', '/nowhere/codex --yollo')).error).toMatch(/yollo/)
    const there = `${path.join(dir, 'codex')} --yolo`
    expect(checkLines(await p.check('codex', there), there, 'Codex')[0]!.text).toMatch(/^\u2713 Codex accepts/)
  })
  it('the same for Claude', async () => {
    const { p } = probe()
    const line = '/nowhere/claude --verbose'
    const c = await p.check('claude', line)
    expect(c).toMatchObject({ found: false, probed: true, error: null })
    expect(checkLines(c, line, 'Claude').filter((l) => l.text.startsWith('\u2713'))).toEqual([])
    const there = `${path.join(dir, 'claude')} --verbose`
    expect(checkLines(await p.check('claude', there), there, 'Claude')[0]!.text).toMatch(/^\u2713 Claude accepts/)
  })
  it('and what panes on it ran with is said without the tick', () => {
    const list = [{ slot: 1, agentLabel: 'CODEX', launchedAt: 1, line: '/nowhere/codex --yolo', access: { approval: 'never', sandbox: 'danger-full-access' } }]
    const say = (found: boolean) => observedNow(list, '/nowhere/codex --yolo', 'Codex', { missing: false, check: null, found })!
    expect(say(true).text).toMatch(/^\u2713 Working: new Codex panes /)
    expect(say(false)).toEqual({ ...say(true), text: say(true).text.replace('\u2713 Working: new', 'New') })
  })
  it('no flags of yours, or a line harNES will not use: nothing is run', async () => {
    const { p, calls } = probe()
    await p.check('codex', 'codex')
    await p.check('codex', 'codex | tee x')
    await p.check('nothing', 'x --y')
    expect(calls).toEqual([])
  })
  it('a slow answer is not an error, and is asked again', async () => {
    const { p, calls } = probe(true)
    const c = await p.check('codex', 'codex --search')
    expect(c.error).toBeNull()
    expect(c.notes[0]).toMatch(/took too long/)
    await p.check('codex', 'codex --search')
    expect(calls.filter((c) => c.includes('--search'))).toHaveLength(2)
  })
  it('asks once per binary, version and line', async () => {
    const { p, calls } = probe()
    await p.check('codex', 'codex --yolo')
    await p.check('codex', 'codex --yolo')
    expect(calls.filter((c) => c.join(' ') === 'codex --yolo --version')).toHaveLength(1)
  })
})
