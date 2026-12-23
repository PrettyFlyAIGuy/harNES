/**
 * The agent registry.
 *
 * ONE PLACE TO ADD AN AGENT: write a module beside this one and list it below.
 * Nothing else in the app imports an adapter by name, so a fork that adds its
 * own agent touches two files - its own, and this line - and never has to merge
 * a change to anything it plugs into.
 */

import type { AgentAdapter } from './types'
import { CLAUDE } from './claude'
import { CODEX } from './codex'

export * from './types'

export const ADAPTERS: AgentAdapter[] = [CLAUDE, CODEX]

export const DEFAULT_AGENT_ID = CLAUDE.id

/** Look up an adapter, falling back to the flagship rather than throwing. */
export function getAdapter(id: string | null | undefined): AgentAdapter {
  return ADAPTERS.find((a) => a.id === id) ?? CLAUDE
}

export function agentIds(): string[] {
  return ADAPTERS.map((a) => a.id)
}
