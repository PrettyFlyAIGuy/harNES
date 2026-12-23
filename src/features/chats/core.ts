import { isHumanText } from '@core/transcript'
import type { Line, Provider } from './ipc'

export function parseRecord(raw: string): Record<string, unknown> | null {
  try {
    const record = JSON.parse(raw)
    return record && typeof record === 'object' && !Array.isArray(record) ? record : null
  } catch {
    return null
  }
}

function visibleText(value: unknown, kind: string): string {
  if (typeof value === 'string') return value
  if (!Array.isArray(value) || value.some((b) => b?.type === 'tool_result')) return ''
  return value
    .filter((b) => b?.type === kind && typeof b.text === 'string')
    .map((b) => b.text)
    .join('\n')
}

export function codexProject(meta: Record<string, unknown> | null): string | null {
  if (meta?.type !== 'session_meta') return null
  const p = meta.payload as Record<string, unknown> | undefined
  if (
    !p ||
    typeof p.cwd !== 'string' ||
    !p.cwd.startsWith('/') ||
    p.parent_thread_id ||
    (p.source !== undefined && !['cli', 'vscode', 'appServer', 'app_server'].includes(String(p.source))) ||
    ['subagent', 'guardian_review', 'memory_consolidation', 'tui_side_chat'].includes(String(p.thread_source)) ||
    p.originator === 'codex_exec' ||
    p.originator === 'codex-exec'
  )
    return null
  return p.cwd
}

/** Messages only. Exclude tool traffic, compaction summaries and injected turns.
 * Codex may write an event and a response item for the same assistant message. */
export function chatReader(provider: Provider) {
  let prior: { source: unknown; text: string } | undefined
  return (row: Record<string, unknown>): Line | null => {
    let role: Line['role']
    let text: string
    if (provider === 'claude') {
      if (
        row.isMeta ||
        row.isSidechain ||
        row.isCompactSummary ||
        (row.type !== 'user' && row.type !== 'assistant')
      )
        return null
      const message = row.message as Record<string, unknown> | undefined
      role = row.type
      if (message?.role && message.role !== role) return null
      text = visibleText(message?.content, 'text')
    } else {
      const p = row.payload as Record<string, unknown> | undefined
      if (!p) return null
      if (row.type === 'event_msg' && (p.type === 'user_message' || p.type === 'agent_message')) {
        role = p.type === 'user_message' ? 'user' : 'assistant'
        text = typeof p.message === 'string' ? p.message : ''
      } else if (row.type === 'response_item' && p.type === 'message' && p.role === 'assistant') {
        role = 'assistant'
        text = visibleText(p.content, 'output_text')
      } else return null
    }
    text = text.trim()
    if (
      !text ||
      (role === 'user' &&
        (!isHumanText(text) ||
          /^(?:This session is being continued from a previous conversation|<environment_context>|<user_instructions>|<subagent_notification>|<turn_aborted>)/.test(
            text,
          )))
    )
      return null
    if (
      provider === 'codex' &&
      role === 'assistant' &&
      prior &&
      prior.source !== row.type &&
      prior.text === text
    ) {
      prior = undefined
      return null
    }
    prior = role === 'assistant' ? { source: row.type, text } : undefined
    const at = typeof row.timestamp === 'string' ? Date.parse(row.timestamp) : NaN
    return { text, role, at: Number.isFinite(at) ? at : null }
  }
}

/** A literal phrase, case insensitive. Spaces in the query also match line breaks. */
export function phrase(text: string): RegExp {
  const words = text
    .trim()
    .split(/\s+/)
    .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  return new RegExp(words.join('\\s+'), 'iu')
}

export function excerpt(text: string, index: number, length: number, radius: number): string {
  const start = Math.max(0, index - radius)
  const end = Math.min(text.length, index + Math.min(500, length) + radius)
  return (start ? '…' : '') + text.slice(start, end) + (end < text.length ? '…' : '')
}
