import { randomUUID } from 'node:crypto'
import type { EventEmitter } from 'node:events'
import path from 'node:path'
import { sessionsRoot } from '../../agents/codex'
import { NODE_FS } from '../../agents/nodeFs'
import type { MainFeature, MainHost } from '../../main/host'
import { projectsRootFor } from '../../main/watcher'
import { profileDir } from '../../main/profiles'
import { CHANNEL, type Hit, type Query, type Reply, type Request } from './ipc'
import { scan, type Progress, type Roots } from './scan'

type Context = { folder: string; roots: Roots }
type Job = {
  ticket: string
  live(): boolean
  stream: ReturnType<typeof scan>
  progress: Progress
  reading: boolean
  timeout?: ReturnType<typeof setTimeout>
  /** Stops listening for the window closing. */
  release(): void
}

export function createChatSearch(trusted: (event: unknown) => boolean, context: (pane: string) => Context | null) {
  let current: Job | undefined
  function stop(job: Job | undefined) {
    if (!job) return
    if (current === job) current = undefined
    clearTimeout(job.timeout)
    job.release()
    void job.stream.return(undefined).catch(() => {})
  }
  const stale: Reply = { ok: false, error: 'stale' }
  const invalid: Reply = { ok: false, error: 'invalid' }
  return async (event: unknown, request: Request): Promise<Reply> => {
    let job: Job | undefined
    try {
      if (!trusted(event) || !request) return invalid
      if (request.op === 'search') {
        const q: Query = request.query
        if (
          !q ||
          typeof q.text !== 'string' ||
          q.text.length > 160 ||
          !q.text.trim() ||
          typeof q.pane !== 'string' ||
          !['both', 'user', 'assistant'].includes(q.speaker) ||
          !['project', 'all'].includes(q.scope)
        )
          return invalid
        const ctx = context(q.pane)
        if (!ctx) return stale
        stop(current)
        const ticket = randomUUID()
        const live = () => current?.ticket === ticket
        const valid = () => live() && trusted(event) && JSON.stringify(context(q.pane)) === JSON.stringify(ctx)
        const progress = { scanned: 0, skipped: 0, unread: 0 }
        current = {
          ticket,
          progress,
          reading: false,
          live: valid,
          stream: scan(ctx.roots, q, ctx.folder, progress, live),
          release: () => sender?.off?.('destroyed', closed),
        }
        const opened = current
        const closed = () => stop(opened)
        const sender = (event as { sender?: Pick<EventEmitter, 'on' | 'off'> }).sender
        sender?.on?.('destroyed', closed)
      } else {
        if (!current || current.ticket !== request.ticket) return stale
        if (request.op === 'stop') {
          const { ticket, progress } = current
          stop(current)
          return { ok: true, hits: [], ticket, done: true, ...progress }
        }
        if (request.op !== 'more') return invalid
      }
      job = current
      if (job.reading) return invalid
      clearTimeout(job.timeout)
      if (!job.live()) {
        stop(job)
        return stale
      }
      job.reading = true
      const until = performance.now() + 180
      const hits: Hit[] = []
      let done = false
      do {
        const next = await job.stream.next()
        if (next.done) {
          done = true
          break
        }
        if (next.value) hits.push(next.value)
      } while (hits.length < 24 && performance.now() < until)
      if (!job.live()) {
        stop(job)
        return stale
      }
      job.reading = false
      if (done) stop(job)
      else job.timeout = setTimeout(() => stop(job), 120_000)
      return { ok: true, hits, ticket: job.ticket, done, ...job.progress }
    } catch {
      stop(job)
      return { ok: false, error: 'unavailable' }
    }
  }
}

export function searchContext(host: MainHost, id: string): Context | null {
  // No pane is open (id ''): the standard login's chats, in every project (the window offers nothing narrower).
  if (id === '') {
    if (host.board.stage.active !== null || process.env.HARNES_DEMO) return null
    return { folder: '', roots: { claude: projectsRootFor(null), codex: sessionsRoot(NODE_FS) } }
  }
  const p = host.panes.get(id)
  if (!p || p.id !== host.board.stage.active || p.demo || process.env.HARNES_DEMO || !path.isAbsolute(p.cwd))
    return null
  // A named Claude profile must never fall back to the shared login.
  if (
    p.account !== null &&
    (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(p.account) || p.configDir !== profileDir(p.account))
  )
    return null
  if (p.account === null && p.configDir !== null) return null
  return {
    folder: p.cwd,
    roots: {
      claude: projectsRootFor(p.configDir),
      codex: p.configDir === null ? sessionsRoot(NODE_FS) : undefined,
    },
  }
}

export const chatsMain: MainFeature = {
  key: 'chats',
  start: (host) => ({
    ipc(ipc) {
      ipc.handle(
        CHANNEL,
        createChatSearch(
          (e) => !!host.trusted?.(e),
          (id) => searchContext(host, id),
        ),
      )
    },
  }),
}
