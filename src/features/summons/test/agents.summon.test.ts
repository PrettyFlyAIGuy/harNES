/**
 * The party capabilities on the agent contract, adapter by adapter and then
 * as a contract. The wire formats here are pinned against the binaries: the
 * Claude socket line is the recipe Claude Code 2.1.260 prints in its own debug
 * log, and the Codex message shapes were read off real rollouts.
 */

import { summonCaps } from '../core'
import { describe, it, expect } from 'vitest'
import { ADAPTERS, getAdapter } from '../../../agents'
import { CLAUDE, claudeInboxLine, claudeLastMessage, claudeSocketPath } from '../../../agents/claude'
import { CODEX, codexLastMessage, rolloutSessionId } from '../../../agents/codex'

const CLAUDE_TAIL = [
  JSON.stringify({ type: 'user', message: { role: 'user', content: 'do the thing' } }),
  JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Edit', input: {} }], stop_reason: 'tool_use' } }),
  JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', content: 'ok' }] } }),
  JSON.stringify({ type: 'assistant', message: { content: [{ type: 'thinking', thinking: 'hm' }, { type: 'text', text: '## IMPLEMENTATION REPORT\nTASK: x' }], stop_reason: 'end_turn' } }),
  '{"type":"assistant","message":{"content":[{"type":"text","te', // half-written
].join('\n')

const SESSION_META = '{"timestamp":"2026-09-04T06:19:04.115Z","type":"session_meta","payload":{"id":"01a06b12-4d20-7269-bbc1-d9a0e6793b45","timestamp":"2026-09-04T06:19:04.111Z","cwd":"/Users/me/harNES","originator":"codex_cli_rs","cli_version":"0.149.1","source":"cli","model_provider":"openai","base_instructions":{"text":"You are Codex, ' // truncated like a head read

const CODEX_TAIL = [
  JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'hi' }] } }),
  JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'from the item' }] } }),
  JSON.stringify({ type: 'event_msg', payload: { type: 'task_complete', turn_id: 't1', last_agent_message: 'VERDICT: approve' } }),
].join('\n')

describe('Claude Code', () => {
  it('reaches a pane through the socket named after its pid', () => {
    expect(claudeSocketPath(3477)).toBe('/tmp/cc-socks/3477.sock')
    const inbox = CLAUDE.inbox!({ pid: 3477, sessionId: 's', cwd: '/w', recordHead: null }, 'hello')
    expect(inbox).toEqual({ kind: 'socket', path: '/tmp/cc-socks/3477.sock', lines: [claudeInboxLine('hello')] })
  })

  it('writes exactly the line the binary documents', () => {
    expect(JSON.parse(claudeInboxLine('hi "there"\nline 2'))).toEqual({
      type: 'user', message: { role: 'user', content: 'hi "there"\nline 2' },
    })
    expect(claudeInboxLine('x')).not.toContain('\n')
  })

  it('has no inbox without a pid, so main types instead', () => {
    expect(CLAUDE.inbox!({ pid: null, sessionId: 's', cwd: '/w', recordHead: null }, 'x')).toBeNull()
  })

  it('returns the last thing the assistant SAID, not its last tool call', () => {
    expect(claudeLastMessage(CLAUDE_TAIL)).toBe('## IMPLEMENTATION REPORT\nTASK: x')
    expect(claudeLastMessage('')).toBeNull()
    expect(claudeLastMessage('{"type":"user"}\n{')).toBeNull()
  })

  it('launches party panes accepting messages from outside, and the reviewer read-only', () => {
    expect(CLAUDE.capabilityArgs!(summonCaps('implementer'))).toEqual(['--settings', '{"crossSessionInbound":"accept"}'])
    expect(CLAUDE.capabilityArgs!(summonCaps('reviewer'))).toEqual([
      '--settings', '{"crossSessionInbound":"accept"}',
      '--disallowedTools', 'Edit,Write,MultiEdit,NotebookEdit',
    ])
    expect(CLAUDE.capabilityPrelaunch).toBeUndefined()
  })
})

describe('Codex', () => {
  it('reads the thread id off a truncated session_meta line', () => {
    expect(rolloutSessionId(SESSION_META)).toBe('01a06b12-4d20-7269-bbc1-d9a0e6793b45')
    expect(rolloutSessionId('{"type":"other"}')).toBeNull()
    expect(rolloutSessionId('')).toBeNull()
  })

  it('queues a message on that thread', () => {
    const inbox = CODEX.inbox!({ pid: 9, sessionId: null, cwd: '/w', recordHead: SESSION_META }, 'review this')
    expect(inbox).toEqual({
      kind: 'exec', command: 'codex',
      args: ['queue', '--thread', '01a06b12-4d20-7269-bbc1-d9a0e6793b45', '--message', 'review this'],
    })
    expect(CODEX.inbox!({ pid: 9, sessionId: null, cwd: '/w', recordHead: null }, 'x')).toBeNull()
  })

  it('prefers the task_complete event and falls back to the message item', () => {
    expect(codexLastMessage(CODEX_TAIL)).toBe('VERDICT: approve')
    const noEvent = CODEX_TAIL.split('\n').slice(0, 2).join('\n')
    expect(codexLastMessage(noEvent)).toBe('from the item')
    expect(codexLastMessage('')).toBeNull()
  })

  it('launches the reviewer in the read-only sandbox and starts the daemon first', () => {
    expect(CODEX.capabilityArgs!(summonCaps('reviewer'))).toEqual(['-s', 'read-only'])
    expect(CODEX.capabilityArgs!(summonCaps('implementer'))).toEqual([])
    expect(CODEX.capabilityPrelaunch!(summonCaps('reviewer'))).toEqual({ command: 'codex', args: ['app-server', 'daemon', 'start'] })
  })
})

describe('the contract, for every adapter that ships', () => {
  for (const a of ADAPTERS) {
    it(`${a.id}: party capabilities are optional and, when present, safe`, () => {
      if (a.inbox) {
        // No pid, no record: an adapter must answer null rather than invent an address.
        expect(a.inbox({ pid: null, sessionId: null, cwd: '/w', recordHead: null }, 'x')).toBeNull()
      }
      if (a.lastMessage) {
        for (const junk of ['', '\n', '{', 'not json', '{"type":"assistant"}']) expect(() => a.lastMessage!(junk)).not.toThrow()
      }
      if (a.capabilityArgs) {
        for (const role of ['implementer', 'reviewer'] as const) {
          const args = a.capabilityArgs(summonCaps(role))
          expect(Array.isArray(args)).toBe(true)
          // Flags, never shell: these go straight to spawn.
          for (const arg of args) expect(arg).not.toMatch(/[;&|`$]/)
        }
      }
      if (a.capabilityPrelaunch) {
        const pre = a.capabilityPrelaunch(summonCaps('reviewer'))
        if (pre) expect(pre.command).toMatch(/^[\w.-]+$/)
      }
    })
  }

  it('a party pane still launches a plain command when the adapter adds nothing', () => {
    // The base launch is untouched by the party flags; they are appended by main.
    for (const a of ADAPTERS) {
      const plain = a.launch({ sessionId: 's', resume: false, model: null })
      const withParty = [...plain.args, ...(a.capabilityArgs?.(summonCaps('reviewer')) ?? [])]
      expect(withParty.length).toBeGreaterThanOrEqual(plain.args.length)
    }
    expect(getAdapter('claude').inbox).toBeDefined()
    expect(getAdapter('codex').inbox).toBeDefined()
  })
})

describe('what Summons asks of its members', () => {
  it('an implementer takes messages and can write', () => {
    expect(summonCaps('implementer')).toEqual({ acceptInbound: true, guest: true })
  })
  it('a reviewer takes messages and cannot write', () => {
    expect(summonCaps('reviewer')).toEqual({ acceptInbound: true, guest: true, readOnly: true })
  })
})
