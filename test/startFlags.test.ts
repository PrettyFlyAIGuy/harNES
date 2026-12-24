/**
 * WHAT A START LINE DID, AND WHETHER IT WILL START (core/startFlags), against
 * records, help text and probe output copied from this machine's own Claude
 * Code 2.1.337 and Codex 0.174.0 (ids and paths scrubbed).
 */
import fs from 'node:fs'
import path from 'node:path'
import {
  cleanStartSeen, observedNow, refuses, usualOf,
  checkLines, claudeAccess, codexAccess, describeAccess, failureLine, flagNames, observedLine,
  parseHelp, readProbe, suggestFlag, unlisted, type StartObservation,
} from '@core/startFlags'
import { createRolloutReader } from '../src/agents/codex'

const fx = (name: string) => fs.readFileSync(path.join(__dirname, 'fixtures', 'startFlags', name), 'utf8')
const CLAUDE_HELP = parseHelp(fx('claude-help-2.1.337.txt'))
const CODEX_HELP = parseHelp(fx('codex-help-0.174.0.txt'))
const names = (h: typeof CLAUDE_HELP) => h.flatMap((f) => f.names)

describe('reading the mode a session recorded', () => {
  it('Claude: the permission-mode line near the top of the transcript', () => {
    expect(claudeAccess(fx('claude-head-bypass.jsonl').split('\n'))).toEqual({ mode: 'bypassPermissions' })
    expect(claudeAccess(fx('claude-head-auto.jsonl').split('\n'))).toEqual({ mode: 'auto' })
  })
  it('Claude: the newest wins, and a half-written line or none is no answer', () => {
    const lines = [...fx('claude-head-auto.jsonl').split('\n'), '{"type":"permission-mode","permissionMode":"plan"}', '{"type":"permission-mo']
    expect(claudeAccess(lines)).toEqual({ mode: 'plan' })
    expect(claudeAccess(['{"type":"mode","mode":"normal"}'])).toBeNull()
  })
  it('Codex: approval and sandbox from turn_context, kept apart', () => {
    const line = fx('codex-turn-on-request-danger-full-access.jsonl').trim()
    expect(codexAccess(JSON.parse(line).payload)).toEqual({ approval: 'on-request', sandbox: 'danger-full-access' })
    expect(codexAccess({ model: 'x' })).toBeNull()
  })
  it('Codex: the rollout reader carries it, and has none before the first turn', () => {
    const r = createRolloutReader()
    r.feed('{"type":"session_meta","payload":{"cwd":"/x"}}')
    expect(r.reading().access).toBeNull()
    r.feed(fx('codex-turn-never-danger-full-access.jsonl').trim())
    expect(r.reading().access).toEqual({ approval: 'never', sandbox: 'danger-full-access' })
  })
})

describe('what a mode means', () => {
  it('Claude bypass is elevated; auto and plan are not', () => {
    expect(describeAccess({ mode: 'bypassPermissions' })).toMatchObject({ text: 'permission prompts off', elevated: true, badge: 'NO PROMPTS' })
    expect(describeAccess({ mode: 'auto' })).toMatchObject({ elevated: false, badge: null })
    expect(describeAccess({ mode: 'somethingNew' })?.text).toBe('permission mode somethingNew')
  })
  it('Codex: no prompts, no sandbox, or both, each said', () => {
    expect(describeAccess({ approval: 'never', sandbox: 'danger-full-access' })).toEqual({ text: 'permission prompts off, sandbox off', phrase: 'run with permission prompts and sandbox off', elevated: true, badge: 'NO PROMPTS' })
    expect(describeAccess({ approval: 'on-request', sandbox: 'danger-full-access' })).toMatchObject({ elevated: true, badge: 'NO SANDBOX' })
    expect(describeAccess({ approval: 'on-request', sandbox: 'read-only' })).toMatchObject({ elevated: false, badge: null })
    // `codex exec`'s pairing: nothing to approve because nothing can be written.
    expect(describeAccess({ approval: 'never', sandbox: 'read-only' })).toMatchObject({ elevated: false })
    expect(describeAccess(null)).toBeNull()
  })
})

describe('the help text', () => {
  it('reads both layouts, aliases and values included', () => {
    const cfg = CODEX_HELP.find((f) => f.names.includes('--config'))
    expect(cfg).toEqual({ names: ['-c', '--config'], takes: 'value' })
    expect(CODEX_HELP.find((f) => f.names.includes('--dangerously-bypass-approvals-and-sandbox'))?.takes).toBe('none')
    expect(CLAUDE_HELP.find((f) => f.names.includes('--allowed-tools'))?.names).toEqual(['--allowedTools', '--allowed-tools'])
    expect(CLAUDE_HELP.find((f) => f.names.includes('--debug'))).toEqual({ names: ['-d', '--debug'], takes: 'optional' })
    expect(CLAUDE_HELP.find((f) => f.names.includes('--permission-mode'))?.takes).toBe('value')
  })
  it('never reads a description or a subcommand as a flag', () => {
    expect(names(CODEX_HELP)).not.toContain('-')
    expect(names(CODEX_HELP).every((n) => /^-{1,2}[A-Za-z0-9]/.test(n))).toBe(true)
    expect(names(CODEX_HELP)).not.toContain('exec')
    // Claude's --bare description names `--system-prompt[-file]` 40 columns in.
    expect(names(CLAUDE_HELP).filter((n) => n === '--system-prompt')).toHaveLength(1)
    expect(names(CLAUDE_HELP)).not.toContain('--system-prompt[-file]')
  })
  it('a hidden alias is not listed, which is why the list only advises', () => {
    expect(names(CODEX_HELP)).not.toContain('--yolo')
    expect(unlisted(['--yolo', '--search'], CODEX_HELP)).toEqual(['--yolo'])
  })
  it('flag names come without their values', () => {
    expect(flagNames(['-c', 'model="o3"', '--search', '--add-dir=/x', 'prompt'], CODEX_HELP)).toEqual(['-c', '--search', '--add-dir'])
    expect(flagNames(['--permission-mode', 'plan', '-d'], CLAUDE_HELP)).toEqual(['--permission-mode', '-d'])
  })
  it('did you mean: one dash for two, then the nearest spelling', () => {
    expect(suggestFlag('-yolo', ['--yolo', '--search'])).toBe('--yolo')
    expect(suggestFlag('--dangerously-skip-permision', names(CLAUDE_HELP))).toBe('--dangerously-skip-permissions')
    expect(suggestFlag('--serch', names(CODEX_HELP))).toBe('--search')
    expect(suggestFlag('--model', names(CODEX_HELP))).toBeNull()
    expect(suggestFlag('--frobnicate-everything', names(CODEX_HELP))).toBeNull()
  })
})

describe('what a probe says', () => {
  it('Codex refusing one dash: its own error, no tip', () => {
    expect(readProbe(2, '', fx('codex-probe-dash-yolo.stderr.txt'))).toEqual({ error: "error: unexpected argument '-y' found", tip: null, warnings: [] })
  })
  it('Codex refusing a misspelling: its own tip', () => {
    expect(readProbe(2, '', fx('codex-probe-yollo.stderr.txt'))).toMatchObject({ error: "error: unexpected argument '--yollo' found", tip: '--yolo' })
  })
  it('Claude refusing a value', () => {
    expect(readProbe(1, '', fx('claude-probe-bad-mode.stderr.txt')).error).toMatch(/^error: option '--permission-mode <mode>' argument 'bogus' is invalid/)
  })
  it('a pass is no error, but keeps its warnings', () => {
    expect(readProbe(0, 'Usage: claude', fx('claude-probe-effort-warning.stderr.txt'))).toEqual({
      error: null, tip: null, warnings: [expect.stringMatching(/^Warning: Unknown --effort value 'bogus'/)],
    })
    expect(readProbe(0, 'codex-cli 0.174.0', '')).toEqual({ error: null, tip: null, warnings: [] })
  })
})

describe('the row\'s lines', () => {
  const obs = (over: Partial<StartObservation> = {}): StartObservation => ({
    slot: 12, agentLabel: 'CODEX', launchedAt: 0, line: 'codex --yolo', access: null, ...over,
  })
  const YOLO = { approval: 'never', sandbox: 'danger-full-access' }
  it('before any new pane on this line has reported: no line (the probe speaks)', () => {
    expect(observedLine([], 'codex --yolo', 'Codex')).toBeNull()
    expect(observedLine(null, 'codex --yolo', 'Codex')).toBeNull()
  })
  it('working, elevated: amber, with no pane and no time', () => {
    const line = observedLine([obs({ access: YOLO }), obs({ slot: 3, access: YOLO })], 'codex --yolo', 'Codex')
    expect(line).toEqual({ text: '\u2713 Working: new Codex panes run with permission prompts and sandbox off.', tone: 'amber' })
    expect(line?.text).not.toMatch(/P12|12:09|\u00b7/)
  })
  it('working, normal: neutral wording', () => {
    expect(observedLine([obs({ line: 'claude', agentLabel: 'CLAUDE', access: { mode: 'default' } })], 'claude', 'Claude'))
      .toEqual({ text: '\u2713 Working: new Claude panes ask before acting.', tone: 'neutral' })
    expect(observedLine([obs({ line: 'codex', access: { approval: 'on-request', sandbox: 'read-only' } })], 'codex', 'Codex')?.text)
      .toBe('\u2713 Working: new Codex panes ask for permission when needed and run in a read-only sandbox.')
    expect(observedLine([obs({ line: 'claude', access: { mode: 'bypassPermissions' } })], 'claude', 'Claude'))
      .toEqual({ text: '\u2713 Working: new Claude panes run with permission prompts off.', tone: 'amber' })
  })
  it('panes started on an earlier line do not count', () => {
    expect(observedLine([obs({ line: 'codex', access: { approval: 'on-request', sandbox: 'read-only' } })], 'codex --yolo', 'Codex')).toBeNull()
    // Spacing is not an edit.
    expect(observedLine([obs({ access: YOLO })], ' codex   --yolo ', 'Codex')?.text).toMatch(/^\u2713 Working/)
  })
  it('a pane that recorded something different from the rest is the one named', () => {
    const list = [obs({ slot: 12, access: { approval: 'on-request', sandbox: 'danger-full-access' } }), obs({ slot: 3, access: YOLO }), obs({ slot: 4, access: YOLO })]
    expect(observedLine(list, 'codex --yolo', 'Codex')).toEqual({
      text: 'P12 CODEX recorded a different mode (asks for permission when needed, sandbox off), which this line does not explain.', tone: 'amber',
    })
  })
  it('a refused line is red and quotes the agent, with the suggestion', () => {
    const check = { line: 'codex -yolo', error: "error: unexpected argument '-y' found", suggestion: '--yolo', notes: [] }
    expect(checkLines(check, 'codex -yolo', 'Codex')).toEqual([
      { text: "Codex will not start with this line: unexpected argument '-y' found. Did you mean --yolo?", tone: 'red' },
    ])
    // An answer about another line is never shown.
    expect(checkLines(check, 'codex --yolo', 'Codex')).toEqual([])
  })
  it('a probed pass says the agent accepts the line, never that it works; advice is amber', () => {
    const pass = { line: 'codex --yolo', error: null, suggestion: null, notes: [], probed: true }
    expect(checkLines(pass, 'codex --yolo', 'Codex')).toEqual([{ text: '\u2713 Codex accepts this line. A new pane shows what it allows.', tone: 'neutral' }])
    expect(checkLines(pass, 'codex --yolo', 'Codex')[0]!.text).not.toMatch(/work|\u00b7/i)
    expect(checkLines({ line: 'claude -x', error: null, suggestion: null, notes: ['-x is not listed'], probed: true }, 'claude -x', 'Claude'))
      .toEqual([{ text: '\u2713 Claude accepts this line. A new pane shows what it allows.', tone: 'neutral' }, { text: '-x is not listed', tone: 'amber' }])
  })
  it('a line that was never put to the parser is not shown as accepted', () => {
    expect(checkLines({ line: 'codex', error: null, suggestion: null, notes: [] }, 'codex', 'Codex')).toEqual([])
    expect(checkLines({ line: 'codex --yolo', error: null, suggestion: null, notes: ['codex took too long to answer, so this line was not checked.'] }, 'codex --yolo', 'Codex'))
      .toEqual([{ text: 'codex took too long to answer, so this line was not checked.', tone: 'amber' }])
  })
  it('once a pane on the line has reported, its line replaces "accepts"', () => {
    const pass = { line: 'codex --yolo', error: null, suggestion: null, notes: [], probed: true }
    expect(checkLines(pass, 'codex --yolo', 'Codex', true)).toEqual([])
    const refused = { line: 'codex -yolo', error: "error: unexpected argument '-y' found", suggestion: '--yolo', notes: [], probed: true }
    expect(checkLines(refused, 'codex -yolo', 'Codex', true)[0]!.tone).toBe('red')
  })
  it('a launch that quit as it started is red, with what it printed', () => {
    const f = { slot: 3, agentLabel: 'CODEX', launchedAt: 0, line: 'codex -yolo', code: 2, lines: ["error: unexpected argument '-y' found"] }
    expect(failureLine(f, 'codex -yolo')).toEqual({ text: "P3 CODEX quit as it started with code 2: error: unexpected argument '-y' found", tone: 'red' })
    expect(failureLine(f, 'codex --yolo').text).toMatch(/\(the earlier line\)/)
  })
})

describe('what an earlier start showed', () => {
  it('both agents read alike before a pane has run, and once one has', () => {
    const pass = (line: string) => ({ line, error: null, suggestion: null, notes: [], probed: true })
    const before = (['claude --x', 'codex --x'] as const).map((l) => checkLines(pass(l), l, l.startsWith('claude') ? 'Claude' : 'Codex')[0]!)
    expect(before[0]!.text.replace('Claude', 'Codex')).toBe(before[1]!.text)
    expect(before.map((b) => b.tone)).toEqual(['neutral', 'neutral'])
    const seen = (line: string, access: object) => observedLine([{ slot: 0, agentLabel: '', launchedAt: 0, line, access }], line, line.startsWith('claude') ? 'Claude' : 'Codex')!
    const both = [seen('claude --x', { mode: 'bypassPermissions' }), seen('codex --x', { approval: 'never', sandbox: 'danger-full-access' })]
    for (const b of both) expect(b).toMatchObject({ tone: 'amber', text: expect.stringMatching(/^\u2713 Working: new (Claude|Codex) panes run with /) })
  })
  it('a line the agent refuses now is not said to work', () => {
    const no = { line: 'codex --gone', error: 'error: no', suggestion: null, notes: [] }
    expect(refuses(no, 'codex  --gone')).toBe(true)
    expect(refuses(no, 'codex')).toBe(false)
    expect(refuses({ ...no, error: null }, 'codex --gone')).toBe(false)
  })
  it('one agent not installed, or refusing the line: nothing is said to work there, and the other keeps its line', () => {
    const list = (line: string, access: object) => [{ slot: 0, agentLabel: '', launchedAt: 0, line, access }]
    const codex = list('codex --yolo', { approval: 'never', sandbox: 'danger-full-access' })
    const claude = list('claude', { mode: 'bypassPermissions' })
    expect(observedNow(codex, 'codex --yolo', 'Codex', { missing: true, check: null })).toBeNull()
    expect(observedNow(claude, 'claude', 'Claude', { missing: false, check: null })).toMatchObject({ tone: 'amber' })
    const no = { line: 'codex --yolo', error: 'error: no', suggestion: null, notes: [] }
    expect(observedNow(codex, 'codex --yolo', 'Codex', { missing: false, check: no })).toBeNull()
  })
  it('of several, the usual mode; on a tie the newest', () => {
    const o = (slot: number, mode: string) => ({ slot, agentLabel: 'CLAUDE', launchedAt: 10 - slot, line: 'claude', access: { mode } })
    expect(usualOf([o(1, 'plan'), o(2, 'auto'), o(3, 'auto')])!.slot).toBe(2)
    expect(usualOf([o(1, 'plan'), o(2, 'auto')])!.slot).toBe(1)
    expect(usualOf([])).toBeNull()
  })
  it('a saved one that is not clear is left out', () => {
    const ok = { codex: { line: 'codex --yolo', access: { approval: 'never', sandbox: 'danger-full-access' } } }
    expect(cleanStartSeen({ ...ok, claude: { line: 'claude', access: {} }, other: ok.codex })).toEqual(ok)
    for (const bad of [null, 'x', [], { codex: 1 }, { codex: { line: 3, access: { mode: 'x' } } }, { codex: { line: 'codex', access: { mode: 'a b\n' } } }]) expect(cleanStartSeen(bad)).toEqual({})
  })
})
