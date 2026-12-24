/**
 * THE START COMMAND (core/startCommand): a command line split without a shell,
 * your flags merged with harNES's, the notes and the permissions warning.
 */
import { mergeStart, parseStart, shellWords, startNotes } from '@core/startCommand'
import { DEFAULT_SETTINGS, applySetting, changedSettings, cleanSettings } from '@core/settings'
import { getAdapter } from '../src/agents'

const CLAUDE = getAdapter('claude').start!
const CODEX = getAdapter('codex').start!

describe('splitting a command line, as a shell would and without one', () => {
  it('quotes and escapes', () => {
    expect(shellWords(`claude --add-dir '/a b' --x "say \\"hi\\"" c\\ d`).words).toEqual(['claude', '--add-dir', '/a b', '--x', 'say "hi"', 'c d'])
    expect(shellWords('a "b').error).toMatch(/double quote/)
    expect(shellWords("a 'b").error).toMatch(/single quote/)
  })
  it('notices what only a shell could do', () => {
    expect(shellWords('codex | tee x').operators).toEqual(['|'])
    expect(shellWords('codex "|"').operators).toEqual([])
    expect(shellWords('claude --x $HOME').vars).toBe(true)
    expect(shellWords("claude --x '$HOME'").vars).toBe(false)
  })
})

describe('reading a start line', () => {
  it('blank or the binary alone is today\'s launch', () => {
    expect(parseStart('', CLAUDE)).toMatchObject({ binary: 'claude', flags: [], ignored: [], errors: [] })
    expect(parseStart('claude', CLAUDE).flags).toEqual([])
  })
  it('leaves out the flags harNES always sets, value and all, and a subcommand', () => {
    const p = parseStart('claude doctor --verbose --session-id abc --resume -p', CLAUDE)
    expect(p.flags).toEqual(['--verbose'])
    expect(p.ignored.map((i) => i.split(':')[0])).toEqual(['doctor', '--session-id', '--resume', '-p'])
    expect(parseStart('codex --cd=/x --search', CODEX).flags).toEqual(['--search'])
  })
  it('refuses a line that needs a shell', () => {
    expect(parseStart('claude --verbose && rm -rf x', CLAUDE).errors[0]).toMatch(/not through a shell/)
    expect(parseStart('claude --x $TOKEN', CLAUDE).errors[0]).toMatch(/not expanded/)
  })
})

describe('your flags and harNES\'s together', () => {
  it('yours first, harNES\'s last, no duplicates where harNES set the same flag on this launch', () => {
    const p = parseStart('claude --model haiku --verbose --effort=low', CLAUDE)
    expect(mergeStart(p, ['--session-id', 'S', '--model', 'opus'], CLAUDE)).toEqual({
      args: ['--verbose', '--effort=low', '--session-id', 'S', '--model', 'opus'], dropped: ['--model'],
    })
    // No model this launch: yours stands.
    expect(mergeStart(p, ['--session-id', 'S'], CLAUDE).args).toEqual(['--model', 'haiku', '--verbose', '--effort=low', '--session-id', 'S'])
  })
  it('Codex -c: only the effort key is harNES\'s, other overrides stand', () => {
    const p = parseStart('codex -c model_reasoning_effort="high" -c web_search=true', CODEX)
    expect(mergeStart(p, ['-c', 'model_reasoning_effort="low"'], CODEX).args).toEqual(['-c', 'web_search=true', '-c', 'model_reasoning_effort="low"'])
  })
})

describe('what the row says', () => {
  it('keeps no list of permission flags: those lines carry only what harNES left out', () => {
    // What a pane ran with is read from its own record now (core/startFlags).
    expect(startNotes(parseStart('claude --dangerously-skip-permissions', CLAUDE), CLAUDE, null)).toEqual([])
    expect(startNotes(parseStart('codex --yolo', CODEX), CODEX, null)).toEqual([])
    expect(parseStart('codex --yolo', CODEX).flags).toEqual(['--yolo'])
  })
  it('notes: what was left out, a flag harNES may override, a binary not on the PATH, an unusable line', () => {
    expect(startNotes(parseStart('claude --session-id x --model opus', CLAUDE), CLAUDE, null)).toEqual([
      'Left out --session-id: harNES names the session.',
      '--model: used unless the pane has a model of its own (DEFAULT MODEL).',
    ])
    expect(startNotes(parseStart('claude-beta', CLAUDE), CLAUDE, false)).toEqual(['claude-beta is not on your PATH, so harNES starts claude.'])
    expect(startNotes(parseStart('/nowhere/claude --verbose', CLAUDE), CLAUDE, false)).toEqual(['There is no program at /nowhere/claude, so harNES starts claude.'])
    expect(startNotes(parseStart('claude "x', CLAUDE), CLAUDE, null)[0]).toMatch(/not closed\. harNES starts plain claude\./)
  })
})

describe('kept in the settings', () => {
  it('defaults to the binary alone, so a layout without it launches as before', () => {
    expect(DEFAULT_SETTINGS.claudeStart).toBe('claude')
    expect(DEFAULT_SETTINGS.codexStart).toBe('codex')
    expect(cleanSettings({}).claudeStart).toBe('claude')
  })
  it('one line, trimmed; blank goes back to the default; and it survives a save', () => {
    const s = applySetting(DEFAULT_SETTINGS, 'claudeStart', '  claude --verbose\n')
    expect(s.claudeStart).toBe('claude --verbose')
    expect(changedSettings(s)).toContain('claudeStart')
    expect(cleanSettings(JSON.parse(JSON.stringify(s))).claudeStart).toBe('claude --verbose')
    expect(applySetting(s, 'claudeStart', '   ').claudeStart).toBe('claude')
  })
})

// A read-only partner stays one whatever the START line says (launch review, item 7).
describe('a launch that must be read-only', () => {
  const run = (line: string, rules: typeof CLAUDE, own: string[]) => mergeStart(parseStart(line, rules), own, rules, true)
  const RO = ['-s', 'read-only']
  it('Codex: every flag that turns approvals or the sandbox off is dropped, value and all', () => {
    for (const bad of [
      '--yolo', '--dangerously-bypass-approvals-and-sandbox', '--full-auto', '--approve-for-me', '--dangerously-bypass-hook-trust',
      '-a never', '--ask-for-approval=never', '-anever', '-s danger-full-access', '-sdanger-full-access', '--sandbox=workspace-write',
      `-c sandbox_mode="danger-full-access"`, `--config approval_policy=never`, `-capproval_policy=never`,
    ]) expect(run(`codex --search ${bad} -m gpt-6`, CODEX, RO).args, bad).toEqual(['--search', '-m', 'gpt-6', ...RO])
  })
  it('Claude: the same, and a list of allowed tools goes whole', () => {
    const own = ['--session-id', 'S', '--disallowedTools', 'Edit,Write']
    for (const bad of [
      '--dangerously-skip-permissions', '--allow-dangerously-skip-permissions', '--permission-mode bypassPermissions', '--permission-mode=acceptEdits',
      '--permission-mode auto', '--allowedTools Bash Edit "Bash(git *)"', '--allowed-tools=Bash', '--disallowedTools Read Glob', `--settings '{"permissions":{}}'`,
    ]) expect(run(`claude --verbose ${bad} --model haiku`, CLAUDE, own).args, bad).toEqual(['--verbose', '--model', 'haiku', ...own])
  })
  it('what only narrows is kept, and an ordinary launch keeps everything', () => {
    expect(run('codex -a on-request -c web_search=true', CODEX, RO).args).toEqual(['-a', 'on-request', '-c', 'web_search=true', ...RO])
    expect(run('claude --permission-mode plan', CLAUDE, []).args).toEqual(['--permission-mode', 'plan'])
    expect(mergeStart(parseStart('codex --yolo', CODEX), [], CODEX).args).toEqual(['--yolo'])
    expect(mergeStart(parseStart('claude --dangerously-skip-permissions', CLAUDE), [], CLAUDE).args).toEqual(['--dangerously-skip-permissions'])
  })
})
