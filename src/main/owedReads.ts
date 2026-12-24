/**
 * NO SESSION IS LEFT HALF READ. harNES keeps a list of the sessions
 * it follows (QuestStore.follow), saved as it changes. One leaves the list only
 * once it has been read to its end (main/lastRead) and every feature has had time
 * to do the same. So whatever is on it at a start and followed by nobody then was
 * cut off: harNES crashed, its pane did not come back, RESTORE PARTY is off. Each
 * is read once to its end, whether or not a quest of it is on record.
 *
 * One at a time, in the background, from its checkpoint (how far it was read). One
 * that cannot be read stays on the list and is asked again, now and at the next start.
 */
import path from 'node:path'
import { DEFAULT_AGENT_ID, getAdapter } from '../agents'
import { Retry } from '@core/retry'
import { paneLabel } from '@core/quests'
import { fallbackTitle } from '@core/transcript'
import type { PersistedLayout } from '@core/layout'
import type { Deciding } from './deciding'
import type { EventBus } from './events'
import { readToEnd } from './lastRead'
import { log } from './log'
import { leftSession, type Pane } from './panes'
import { harnesHome, profileDir } from './profiles'
import type { FollowedSession, QuestStore } from './quests'
import { adapterFileOf, boardReads, ownerOf, readAdapterSession } from './reading'
import { sessionSlug } from './realFolder'
import { projectsRootFor } from './watcher'

/** How long after its last read a session stays on the list: the features read it in scans of their own. */
export const SETTLE_MS = 3 * 60_000

export interface OwedReadsDeps {
  quests: QuestStore
  panes: ReadonlyMap<string, Pane>
  events: Pick<EventBus, 'emit'>
  changed?: () => void
  /** When its owner closed this pane, if they did (main/closedPanes). */
  closedAt?: (paneId: string) => number | undefined
  noticeDir?: string | null
  /** Waits (tests). */
  sleep?: (ms: number) => Promise<void>
}

export interface OwedReads {
  /** The saved board's own sessions, before any of it is brought back: a board from before the list was kept has only these. */
  expect(layout: Pick<PersistedLayout, 'panes'>): void
  /** The board has settled: read what nobody follows. */
  start(): Promise<void>
  /** How far this session is, for a quest of its that no pane reads (main/deciding). Null: read, or none of these. */
  deciding(sessionId: string): Deciding | null
}

const sleepFor = (ms: number): Promise<void> => new Promise((r) => void setTimeout(r, ms).unref?.())

export function createOwedReads(deps: OwedReadsDeps): OwedReads {
  const { quests, panes } = deps
  const sleep = deps.sleep ?? sleepFor
  const noticeDir = deps.noticeDir === undefined ? path.join(harnesHome(), 'cache', 'notices') : deps.noticeDir

  /** Is a pane on the board reading it now? Its own watchers do the rest. */
  const followed = (s: FollowedSession): boolean =>
    (s.file !== undefined && boardReads(s.file)) ||
    [...panes.values()].some((p) => [p.watcher, ...(p.retired ?? [])].some((w) => w?.sessionId === s.sessionId && (w.profile ?? null) === s.profile) 
      // Another agent's conversation (Codex): the pane it was in may be on a new one.
      || (s.file !== undefined && adapterFileOf(p) === s.file))

  /** Those not read yet, each with the furthest it ever got; null: not started. */
  let owed: Map<string, { through: number; failed: boolean }> | null = null

  return {
    deciding(sessionId) {
      if (!owed) return { state: 'reading', at: 'not begun' }
      const s = owed.get(sessionId)
      if (!s) return null
      if (s.failed) return { state: 'blocked', at: `${s.through}` }
      return { state: 'reading', at: s.through > 0 ? `${s.through}` : `before it ${[...owed.values()].reduce((n, x) => n + x.through, 0)} ${owed.size}` }
    },
    expect(layout) {
      for (const p of layout.panes) {
        if (getAdapter(p.agentId ?? DEFAULT_AGENT_ID).identity !== 'assign') continue
        const guessed = p.resumeId === null
        const profile = p.account ? profileDir(p.account) : null
        const sessionId = p.resumeId ?? p.binding?.sessionId ?? (p.resumeId === undefined ? p.id : null)
        if (!sessionId || quests.follows(sessionId, profile)) continue
        const root = projectsRootFor(profile)
        quests.follow({ sessionId, profile, slug: sessionSlug(root, p.cwd, sessionId), paneId: p.id, label: paneLabel(p.slot, fallbackTitle(p.cwd), p.label), cwd: p.cwd, guessed })
      }
    },

    async start() {
      const retry = new Retry()
      let list = quests.followedSessions().filter((s) => !followed(s))
      if (list.length) log.info('owed-reads', { n: list.length })
      owed = new Map(list.map((s) => [s.sessionId, { through: 0, failed: false }]))
      const left = new Set<string>()
      for (const s of list) {
        // The board has its turn between sessions.
        await new Promise((r) => setImmediate(r))
        const root = projectsRootFor(s.profile)
        const transcript = path.join(root, s.slug, `${s.sessionId}.jsonl`)
        const pane = panes.get(s.paneId)
        // Its owner had closed that pane: what is read of it now belongs to that close (main/closedPanes).
        const closed = pane ? undefined : deps.closedAt?.(s.paneId)
        // THE FEATURES READ IT TOO: as a session its pane moved on from, or as a pane's that is gone.
        if (s.file === undefined) {
          if (pane) leftSession(pane, { transcriptPath: transcript, ownerUnproven: s.guessed })
          else deps.events.emit('pane-ejected', { paneId: s.paneId, label: s.label, sessions: [{ transcript, profile: s.profile, owner: s.guessed ? 'guessed' : 'proved' }], cwd: s.cwd, ...(closed === undefined ? { by: 'itself' as const } : { by: 'owner' as const, at: closed, stopped: [] }) })
        }
        if (!pane && !left.has(s.paneId)) {
          left.add(s.paneId)
          quests.detachPane(s.paneId, s.label, undefined, 'itself', closed)
        }
      }
      while (list.length) {
        const again: FollowedSession[] = []
        for (const s of list) {
          const key = `${s.profile ?? ''}|${s.sessionId}`
          if (followed(s)) { owed!.delete(s.sessionId); continue }
          if (!retry.due(key, Date.now())) {
            again.push(s)
            continue
          }
          const pane = panes.get(s.paneId)
          const owner = s.guessed
            ? { paneId: null, generation: null, proof: 'ambiguous' as const, label: s.label, profile: s.profile }
            // A pane that is back owns its earlier conversations still; one that is not, detached.
            : { paneId: s.paneId, generation: pane ? ownerOf(pane).generation : null, proof: 'transcript' as const, label: s.label, profile: s.profile }
          const whole = s.file !== undefined
            ? await readAdapterSession({ file: s.file, agentId: s.agentId ?? DEFAULT_AGENT_ID, owner }, quests)
            : await readToEnd({ sessionId: s.sessionId, slug: s.slug, root: projectsRootFor(s.profile), owner, noticeDir }, quests, deps.changed, (n) => { const o = owed!.get(s.sessionId); if (o && n > o.through) o.through = n })
          const o = owed!.get(s.sessionId)
          if (o) o.failed = !whole
          if (whole) {
            owed!.delete(s.sessionId)
            retry.ok(key)
            quests.unfollowLater(s.sessionId, s.profile, SETTLE_MS)
          } else {
            retry.fail(key, Date.now())
            again.push(s)
          }
          deps.changed?.()
        }
        list = again
        if (list.length) await sleep(1_000)
      }
    },
  }
}
