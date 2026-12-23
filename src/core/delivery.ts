/**
 * WHEN A QUEUED NOTICE REACHED ITS AGENT.
 *
 * Claude Code queues a `<task-notification>` in the session's transcript
 * (`queue-operation`, `enqueue`) and takes it off the queue again (`remove`).
 * An agent that is idle gets it as a user row of its own; one in the middle of
 * a turn, or a helper, gets it slipped into its context, with no such row.
 * The `remove` then says which:
 *
 *   absorbed_mid_turn    taken into the running turn of the agent it was for;
 *   delivered_to_agent   handed to the helper it was for.
 *
 * Measured on real records, every one of these has the matching copy in the receiving agent's
 * transcript. That copy
 * carries the ENQUEUE's time, though, and delivery came up to five days
 * later, so the remove, stamped when it happened, is the receipt. A `remove`
 * with any other reason, or none, proves nothing: a notice can be dropped.
 *
 * A receipt only. It is never a new notice: the enqueue already said how the
 * work ended, and when.
 */
const DELIVERED: ReadonlySet<unknown> = new Set(['absorbed_mid_turn', 'delivered_to_agent'])

/** The envelope a delivering `remove` row carries and when it was delivered, or null for any other row. */
export function queueDelivery(row: Record<string, unknown>): { content: string; at: number } | null {
  if (row['type'] !== 'queue-operation' || row['operation'] !== 'remove' || !DELIVERED.has(row['reason'])) return null
  const content = row['content']
  if (typeof content !== 'string' || !content.trimStart().startsWith('<task-notification>')) return null
  const at = typeof row['timestamp'] === 'string' ? Date.parse(row['timestamp']) : NaN
  return Number.isFinite(at) ? { content, at } : null
}
