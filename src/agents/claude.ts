/**
 * Claude Code — the flagship, and the reason most of harNES exists.
 *
 * It is the richest adapter and the only one that fills every field, so it is
 * also the honest test of the contract: if the interface cannot express what
 * Claude Code offers, the interface is too small.
 *
 * IT ASSIGNS. --session-id lets harNES name the session before it exists, so
 * locating the record is a path join rather than a search. Everything the
 * `discover` path in the Codex adapter has to be careful about is simply absent
 * here, which is why the distinction lives in the contract.
 *
 * The reading itself still comes from main/watcher.ts, which does far more than
 * parse - it tails files, watches directories, and assembles mercenaries from a
 * second tree. Pulling that behind `parse(text)` would mean pretending a
 * directory is a string. So this adapter declares the launch and the identity,
 * and the watcher stays the reader; the seam is honest about which half moved.
 */

import type { AgentAdapter, AgentReading, Inbox, InboxContext } from './types'
import type { PaneCaps } from '@shared/types'

/**
 * Where Claude Code >= 2.1.224 listens for messages from outside.
 *
 * ONE SOCKET PER SESSION, named by the CLI's pid. harNES spawns `claude` as the
 * PTY process itself, so the PTY's pid is the pid the socket is named after -
 * no search, no `claude agents` round trip. Verified on 2.1.260: the binary's
 * own debug log prints this exact recipe.
 */
export const CLAUDE_SOCKET_DIR = '/tmp/cc-socks'

export function claudeSocketPath(pid: number): string {
  return `${CLAUDE_SOCKET_DIR}/${pid}.sock`
}

/**
 * The line the socket takes. The auth line is optional on macOS and Linux -
 * the socket is mode 600, so the peer is already the user - and harNES does
 * not hold the session's token in any case.
 */
export function claudeInboxLine(text: string): string {
  return JSON.stringify({ type: 'user', message: { role: 'user', content: text } })
}

/**
 * The last thing the assistant SAID, from a transcript tail.
 *
 * The final entry of a turn is an assistant message whose content carries text
 * blocks; the tool calls before it carry none. Walking back to the newest
 * entry with text is what returns the reply rather than a tool name. Parsed
 * line by line, tolerating the half-written last line every live JSONL has.
 */
export function claudeLastMessage(text: string): string | null {
  if (typeof text !== 'string' || !text) return null
  const lines = text.split('\n')
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!.trim()
    if (!line || !line.includes('"assistant"')) continue
    let d: Record<string, unknown>
    try {
      d = JSON.parse(line) as Record<string, unknown>
    } catch {
      continue
    }
    if (d['type'] !== 'assistant') continue
    const message = d['message'] as Record<string, unknown> | undefined
    const content = message?.['content']
    if (!Array.isArray(content)) continue
    const parts = content
      .filter((c): c is { type: string; text: string } =>
        Boolean(c) && typeof c === 'object' && (c as { type?: unknown }).type === 'text' && typeof (c as { text?: unknown }).text === 'string')
      .map((c) => c.text.trim())
      .filter(Boolean)
    if (parts.length > 0) return parts.join('\n\n')
  }
  return null
}

export const CLAUDE: AgentAdapter = {
  id: 'claude',
  label: 'CLAUDE CODE',
  identity: 'assign',
  hiresSubagents: true,
  // A pasted path to a picture becomes `[Image #1]`, as in any terminal.
  attachesPictures: true,
  /**
   * ALIASES, not version numbers, and that is what keeps this list from going
   * stale: `opus` means whatever the CLI currently calls Opus, so a new release
   * needs no edit here. FABLE was missing, which was conspicuous - this app maps
   * it to the caster family by name and then never offered it.
   *
   * The list is not a whitelist of what the app can run. AUTO is the default and
   * passes no flag at all, so the CLI's own default applies; `loadModel` is a
   * plain string precisely so a model nothing here has heard of still works.
   */
  models: ['opus', 'sonnet', 'haiku', 'fable'],

  launch: ({ sessionId, resume, model, effort }) => ({
    command: 'claude',
    args: [
      // --resume and --session-id are mutually exclusive: one continues a
      // conversation, the other names a new one.
      ...(resume ? ['--resume', sessionId] : ['--session-id', sessionId]),
      ...(model ? ['--model', model] : []),
      ...(effort ? ['--effort', effort] : []),
    ],
  }),

  locate: ({ configDir, sessionId, cwd }) => {
    // Kept for shape. The watcher owns discovery for Claude Code because it also
    // has to watch the subagents directory beside this file, and it derives the
    // project slug itself.
    void configDir
    void cwd
    return sessionId ? `${sessionId}.jsonl` : null
  },

  // The watcher supplies the real reading; this exists so the adapter satisfies
  // the interface rather than being a special case above it.
  parse: (): AgentReading => ({}),

  inbox: (ctx: InboxContext, text: string): Inbox | null =>
    ctx.pid && ctx.pid > 0 ? { kind: 'socket', path: claudeSocketPath(ctx.pid), lines: [claudeInboxLine(text)] } : null,

  lastMessage: claudeLastMessage,

  /**
   * ACCEPT, because the receiver would otherwise HOLD. A pane running with
   * bypass permissions holds messages from an unverified sender for approval,
   * and a relayed review sitting in a queue nobody can see is a party that
   * looks hung. Set per pane, so nothing changes for any other session. Read-only
   * takes the editing tools away: it sees the diff, it does not touch the tree.
   */
  /** See core/startCommand. Checked against `claude --help` 2.1.x. */
  start: {
    binary: 'claude',
    name: 'Claude',
    product: 'Claude Code',
    owned: [
      { names: ['--session-id'], value: true, why: 'harNES names the session.' },
      { names: ['--resume', '-r'], value: false, why: 'harNES resumes the pane\'s own session.' },
      { names: ['--continue', '-c'], value: false, why: 'harNES resumes the pane\'s own session.' },
      { names: ['--fork-session'], value: false, why: 'harNES keeps one session per pane.' },
      { names: ['--print', '-p'], value: false, why: 'a pane is an interactive session.' },
    ],
    sometimes: [
      { names: ['--model'], value: true, why: 'used unless the pane has a model of its own (DEFAULT MODEL).' },
      { names: ['--effort'], value: true, why: 'used unless a summon sets the effort.' },
      { names: ['--settings'], value: true, why: 'used unless a summon needs its own.' },
      { names: ['--disallowedTools', '--disallowed-tools'], value: true, many: true, why: 'used unless a summon\'s reviewer is read-only.' },
    ],
    unsafe: [
      { names: ['--permission-mode'], value: true, values: ['bypassPermissions', 'acceptEdits', 'auto'], why: 'a read-only reviewer asks before it acts.' },
      { names: ['--allowedTools', '--allowed-tools'], value: true, many: true, why: 'a read-only reviewer asks before it acts.' },
      { names: ['--settings'], value: true, why: 'it can set any of these.' },
    ],
    // `--help` FIRST: Claude checks every flag's value before it prints help, and
    // in first place it cannot be swallowed as the value of one of yours.
    probe: { before: ['--help'], after: [] },
  },

  // Bash stays, so never "read-only".
  readOnlyWords: { label: 'QA, EDITS OFF', detail: 'Its editing tools are off. It can still run commands.' },

  capabilityArgs: (caps: PaneCaps): string[] => [
    ...(caps.acceptInbound ? ['--settings', '{"crossSessionInbound":"accept"}'] : []),
    ...(caps.readOnly ? ['--disallowedTools', 'Edit,Write,MultiEdit,NotebookEdit'] : []),
  ],
}
