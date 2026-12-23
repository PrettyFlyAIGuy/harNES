/** Codex has two generations of delegation records. Project both onto one
 * row per child thread. Never display prompts, tool arguments or reply text. */
import type { Mercenary } from '@shared/types'
import { sortMercs } from '@core/subagents'

type Fields = Record<string, unknown>
function record(value: unknown): Fields | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Fields : null
}

function label(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, 96) : null
}

function decode(value: unknown): Fields | null {
  if (typeof value !== 'string') return record(value)
  try { return record(JSON.parse(value)) } catch { return null }
}

export class CodexActivity {
  private readonly paths = new Map<string, string>()
  private readonly children = new Map<string, Mercenary>()
  /** A thread first known only by its path keeps that as its id, so it stays one quest on record: thread id to path. */
  private readonly known = new Map<string, string>()
  // V2 sends a queued message and a follow-up as the same activity.
  // Keep only call IDs, since tool output may precede the recorded activity.
  private readonly queued = new Set<string>()
  private readonly pending = new Map<string, { tool: string; args: Fields }>()

  private at: number | null = null

  /** Most lines describe unrelated tools, some with very large outputs. */
  matches(line: string): boolean {
    return /"(?:sub_agent_activity|SubAgentActivity|CollabAgentToolCall|collab_[a-z_]+|multi_agent\.subagent_notification|spawn_agent|wait_agent|wait|send_input|send_message|resume_agent|close_agent)"/.test(line) ||
      (this.pending.size > 0 && line.includes('"function_call_output"'))
  }

  feed(type: 'event_msg' | 'response_item', payload: Fields, at: number | null): void {
    this.at = at
    if (type === 'event_msg') this.event(payload)
    else this.response(payload)
  }

  private update(id: unknown, status: unknown, name?: unknown, model?: unknown, role?: unknown): void {
    if (typeof id !== 'string' || !id.trim() || id.length > 128) return
    if (id.startsWith('/')) {
      const thread = this.paths.get(id)
      if (!thread) return
      id = thread
    }
    if (typeof id !== 'string') return
    // Some tool results give only a canonical path. Merge the provisional
    // row when Codex supplies the thread ID, never two rows for one spawn.
    if (typeof name === 'string' && this.paths.get(name) === name && id !== name && !this.known.has(id) && !this.children.has(id)) this.known.set(id, name)
    const thread = id
    id = this.known.get(id) ?? id
    const prior = this.children.get(id as string)
    const statusFields = record(status)
    const key = typeof status === 'string' ? status : statusFields?.status ?? Object.keys(statusFields ?? {})[0]
    let state: Mercenary['state']
    let outcome: Mercenary['outcome']
    switch (key) {
      case 'pending_init': state = 'joined'; break
      case 'started': case 'running': case 'interacted': state = 'working'; break
      case 'completed': state = 'paid'; break
      case 'errored': case 'failed': state = 'left'; outcome = { state: 'failed', at: this.at }; break
      case 'interrupted': case 'shutdown': case 'not_found':
        // Closing a thread after it finished must not erase its result.
        if (prior?.state === 'paid' || prior?.state === 'left') return
        state = 'left'
        outcome = { state: 'stopped', at: this.at }
        break
      default: return
    }
    if (typeof name === 'string' && name.startsWith('/') && name.length <= 256) this.paths.set(name, thread)
    const path = label(name)?.replace(/^\/root\//, '')
    const live = state === 'joined' || state === 'working'
    const wasLive = prior?.state === 'joined' || prior?.state === 'working'
    const startedAt = live && !wasLive ? this.at : prior?.startedAt ?? null
    const finishedAt = live ? null : prior?.finishedAt ?? this.at
    this.children.set(id as string, {
      agentId: id as string, label: path || prior?.label || `Agent ${String(id).slice(-6)}`,
      agentType: label(role) ?? prior?.agentType ?? null,
      model: label(model) ?? prior?.model ?? null,
      startedAt, finishedAt,
      // A follow-up is a new attempt: named by when it was set going, which the record gives.
      attempt: `uuid:${id as string}@${startedAt ?? 0}`,
      // Asked again while at work, as far as this record goes: a new run if the agent had been restarted in between.
      ...(live && wasLive && key === 'interacted' && this.at !== null ? { asks: [...(prior?.asks ?? []), this.at].slice(-2_000) } : prior?.asks && (wasLive || !live) ? { asks: prior.asks } : {}),
      // Its end is read from its parent's own record: the parent was told it there.
      ...(live ? {} : { receipt: { state: 'delivered' as const, at: finishedAt } }),
      state, outcome, currentTool: null, tokens: 0, tokensHidden: true, hasReport: false, statusOnly: true,
    })
  }

  private event(payload: Fields): void {
    // Legacy JSONL writes starts as events, but completion as a TurnItem.
    // Paginated sessions can put the whole lifecycle in TurnItems.
    const item = payload.type === 'item_completed' ? record(payload.item) : payload
    if (!item) return
    switch (item.type) {
      case 'sub_agent_activity': case 'SubAgentActivity':
        if (item.kind === 'interacted' && this.queued.has(String(item.event_id ?? item.id))) break
        this.update(item.agent_thread_id ?? item.agent_path, item.kind, item.agent_path, item.model)
        break
      case 'collab_agent_tool_call': case 'CollabAgentToolCall': {
        const states = record(item.agents_states) ?? {}
        const refs = Array.isArray(item.receiver_agents) ? item.receiver_agents.map(record) : []
        for (const [id, status] of Object.entries(states)) {
          const ref = refs.find(r => r?.thread_id === id)
          this.update(id, status, ref?.agent_nickname, item.model, ref?.agent_role)
        }
        break
      }
      case 'collab_agent_spawn_end':
        this.update(item.new_thread_id, item.status, item.new_agent_nickname, item.model, item.new_agent_role)
        break
      case 'collab_agent_interaction_end': case 'collab_resume_end':
        this.update(item.receiver_thread_id, item.status, item.receiver_agent_nickname)
        break
      case 'collab_waiting_end':
        this.statuses(item.statuses)
        break
      case 'collab_close_end':
        this.update(item.receiver_thread_id, 'shutdown')
        break
    }
  }

  private statuses(statuses: unknown): void {
    for (const [id, status] of Object.entries(record(statuses) ?? {})) this.update(id, status)
  }

  /** Older CLI rollouts persist only the tool call and its matching output.
   * An unanswered or rejected spawn is never evidence of a new child. */
  private response(p: Fields): void {
    if (p.type === 'message' && p.role === 'user' && Array.isArray(p.content)) {
      // Legacy completion notifications are user-role records. Require
      // Codex's classification AND an existing child. Quoting a notification
      // inside an ordinary prompt must never change the board.
      const kinds = record(p.internal_chat_message_metadata_passthrough)?.content_item_kinds
      if (!Array.isArray(kinds)) return
      for (const [index, block] of p.content.entries()) {
        if (kinds[index] !== 'multi_agent.subagent_notification' || block?.type !== 'input_text' ||
            typeof block.text !== 'string') continue
        const body = /^<subagent_notification>([\s\S]*)<\/subagent_notification>$/.exec(block.text.trim())
        const note = decode(body?.[1])
        const ref = note?.agent_path
        if (typeof ref === 'string' && (this.paths.has(ref) || this.children.has(ref))) {
          this.update(ref, note?.status)
        }
      }
      return
    }
    const call = p.call_id
    if (typeof call !== 'string' || !call) return
    if (p.type === 'function_call' && typeof p.name === 'string') {
      if (p.name === 'send_message') {
        // The matching activity may arrive after the tool result.
        this.queued.add(call)
        if (this.queued.size > 512) this.queued.delete(this.queued.values().next().value!)
      }
      if (['spawn_agent', 'wait', 'wait_agent', 'close_agent', 'resume_agent', 'send_input'].includes(p.name)) {
        const args = decode(p.arguments)
        this.pending.set(call, { tool: p.name, args: {
          id: label(args?.id), task_name: label(args?.task_name), agent_type: label(args?.agent_type), model: label(args?.model),
        } })
        if (this.pending.size > 512) this.pending.delete(this.pending.keys().next().value!)
      }
      return
    }
    if (p.type !== 'function_call_output') return
    const match = this.pending.get(call)
    if (!match) return
    this.pending.delete(call)
    const result = decode(p.output)
    if (!result || result.error) return
    const { tool, args } = match
    if (tool === 'spawn_agent') {
      // A typed event can precede its tool output. A late acknowledgement
      // must not undo a completion or replace the path with a fallback name.
      const id = result.agent_id
      if (typeof id !== 'string' || this.children.has(id) || this.paths.has(id)) return
      if (id.startsWith('/root/') && id.length <= 128) {
        this.paths.set(id, id)
        this.update(id, 'running', id, args.model, args.agent_type)
      } else if (!id.startsWith('/')) {
        this.update(id, 'running', result.nickname ?? args.task_name, args.model, args.agent_type)
      }
    } else if (tool === 'wait' || tool === 'wait_agent') {
      this.statuses(result.status)
    } else if (this.children.has(String(args.id))) {
      if (tool === 'close_agent') this.update(args.id, 'shutdown')
      else this.update(args.id, 'running')
    }
  }

  rows(): Mercenary[] {
    return sortMercs([...this.children.values()])
  }
}
