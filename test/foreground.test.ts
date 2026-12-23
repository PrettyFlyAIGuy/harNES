import { describe, it, expect } from 'vitest'
import { agentInForeground, launchedNames, type AgentCommand, cwdsFromLsof, listingLines } from '@core/foreground'

const AGENTS: AgentCommand[] = [
  { id: 'claude', command: 'claude' },
  { id: 'codex', command: 'codex' },
]

describe('launchedNames - the front of the command line, and nothing else', () => {
  it('takes the program', () => {
    expect(launchedNames('/Users/me/.local/bin/claude')).toEqual(['claude'])
    expect(launchedNames('claude --model opus')).toEqual(['claude'])
  })

  it('looks past a runtime to the script it was given', () => {
    // An npm install makes the agent a script, so the process owning the
    // terminal is node. Without this the same agent is detected when installed
    // one way and invisible when installed the other.
    // `cli.js` names nothing; the directory is the package.
    expect(launchedNames('node /usr/local/lib/node_modules/@anthropic-ai/claude-code/cli.js'))
      .toEqual(['node', 'claude-code'])
    expect(launchedNames('node /Users/me/.npm/bin/claude.js --resume')).toEqual(['node', 'claude'])
    expect(launchedNames('bun /opt/codex/bin/codex')).toEqual(['bun', 'codex'])
  })

  it('skips the runtime’s own flags to find the script', () => {
    expect(launchedNames('node --max-old-space-size=8192 /bin/claude')).toEqual(['node', 'claude'])
  })

  it('says nothing about an empty line', () => {
    expect(launchedNames('')).toEqual([])
    expect(launchedNames('   ')).toEqual([])
  })
})

describe('agentInForeground', () => {
  it('finds an agent the user started by hand', () => {
    expect(agentInForeground(['/Users/me/.local/bin/claude'], AGENTS)).toBe('claude')
    expect(agentInForeground(['codex -m gpt-5-codex'], AGENTS)).toBe('codex')
  })

  it('reads a whole foreground group, because a pipeline puts several there', () => {
    expect(agentInForeground(['/bin/zsh', 'tee log.txt', 'claude'], AGENTS)).toBe('claude')
  })

  it('says nothing for an idle shell', () => {
    expect(agentInForeground(['/bin/zsh'], AGENTS)).toBeNull()
    expect(agentInForeground([], AGENTS)).toBeNull()
  })

  // THE FALSE POSITIVE THIS SHAPE EXISTS TO PREVENT. A party member appearing
  // because you opened a file named after an agent is worse than not noticing
  // the agent at all: one is a missing feature, the other is the rail lying.
  it('does not promote a pane for merely NAMING an agent', () => {
    expect(agentInForeground(['vim claude.md'], AGENTS)).toBeNull()
    expect(agentInForeground(['grep -r claude src'], AGENTS)).toBeNull()
    expect(agentInForeground(['git commit -m "codex"'], AGENTS)).toBeNull()
    expect(agentInForeground(['cat notes/codex.txt'], AGENTS)).toBeNull()
  })

  it('finds an agent installed from npm, where the file is boilerplate', () => {
    expect(
      agentInForeground(['node /opt/homebrew/lib/node_modules/@anthropic-ai/claude-code/cli.js'], AGENTS),
    ).toBe('claude')
  })

  it('answers in registry order, not process-table order', () => {
    expect(agentInForeground(['codex', 'claude'], AGENTS)).toBe('claude')
    expect(agentInForeground(['claude', 'codex'], AGENTS)).toBe('claude')
  })
})

/**
 * The pane named after your HOME. A shell opened in one directory and `cd`-ed
 * into a repo runs its agent in the repo, and reading the launch directory made
 * every such party member "harnesowner" with no gauge and no quest log, because
 * the transcript was looked for under the wrong project slug.
 */
describe('cwdsFromLsof', () => {
  it('reads the directory each process is standing in', () => {
    const out = cwdsFromLsof([
      'p36701',
      'fcwd',
      'n/Users/me/projects/harNES',
      'p4210',
      'fcwd',
      'n/Users/me',
    ])
    expect(out.get(36701)).toBe('/Users/me/projects/harNES')
    expect(out.get(4210)).toBe('/Users/me')
  })

  it('survives a process lsof could not answer for', () => {
    const out = cwdsFromLsof(['p1', 'fcwd', 'p2', 'fcwd', 'n/tmp/x'])
    expect(out.has(1)).toBe(false)
    expect(out.get(2)).toBe('/tmp/x')
  })

  it('is empty for empty or unparseable output', () => {
    expect(cwdsFromLsof([]).size).toBe(0)
    expect(cwdsFromLsof(['lsof: status error', 'pxyz', 'nrelative/path']).size).toBe(0)
  })
})

describe('listingLines - nothing matched is an answer, no listing is not', () => {
  it('reads a clean listing', () => {
    expect(listingLines(null, '  1 2\n\n 3 4\n')).toEqual(['  1 2', ' 3 4'])
  })

  it('treats exit 1 as "nothing matched", an empty answer', () => {
    expect(listingLines({ code: 1 }, '')).toEqual([])
  })

  it('treats a timeout as no answer, even with partial output', () => {
    // execFile's timeout kills the child: killed is set and the signal is SIGTERM.
    expect(listingLines({ killed: true, signal: 'SIGTERM', code: null }, '123 456\n')).toBeNull()
  })

  it('treats a spawn failure or other exit code as no answer', () => {
    expect(listingLines({ code: 'EAGAIN' }, undefined)).toBeNull()
    expect(listingLines({ code: 2 }, '')).toBeNull()
  })
})
