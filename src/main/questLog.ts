/**
 * THE QUEST DATABASE'S PLACE ON THE BOARD: once a second, what every kind of
 * quest stands at goes to main/questDb, which writes what is new. The board
 * itself is still brought back from quests.json and layout.json; this is the
 * record beside them that keeps every quest for good. See docs/QUEST-DB.md.
 */

import fs from 'node:fs'
import path from 'node:path'
import { cleanRecords, isActive, isCleared, questKey, settleFacts, type QuestChange, type QuestRecord, type Teardown } from '@core/quests'
import type { FeatureData } from '@core/slices'
import { log } from './log'
import { readLegacy, type SavedRecordsOf } from './questDb/legacy'
import { QuestDb, type QuestDbOptions, type QuestDbStatus, type Wanted } from './questDb/store'
import { sameNews } from './questDb/facts'
import type { HelperRun } from './reportIndex'
import { closeStray, processesOf } from './questDb/strays'
import { parseQuestStore, type QuestStore } from './quests'
import { SessionWatcher, projectsRootFor } from './watcher'

export const QUEST_TICK_MS = 1_000
/** The most one tick may hold up the board: the first look at a long history is spread over several. */
const SLICE_MS = 12
/** More than any feature goes on listing after it let them go. */
const RELEASED_MAX = 5_000
const NOTHING: ReadonlySet<string> = new Set()
/** Looks, a second apart, an ended quest is missing from its feature's list before it counts as gone. */
const MISSING_LOOKS = 5

/** What a quest was asked, and its result. `promptCut`: characters of the prompt past what is given. */
export interface QuestTexts {
  prompt: string | null
  promptCut?: number
  result: string | null
  /** Bytes of the result at its source, when only part is given. */
  resultBytes?: number
}

/** Readers get this long after the board is back to speak for a quest left open, and each look at its process is this far apart. */
const STRAY_WAIT_MS = 60_000

/** Claude Code keeps its transcripts about 30 days: older ones are not looked for. */
const TEXTS_SINCE_MS = 31 * 24 * 60 * 60_000
/** A record still being read is asked for again after this long. */
const TEXTS_AGAIN_MS = 10_000
/** A record still being read is asked again this many times a run. */
const TEXTS_TRIES = 5

export interface QuestLogDeps {
  /** ~/.harnes. */
  home: string
  /** The demo board and smoke runs keep none. */
  off: boolean
  /** Where the slow work is done (questPrepare). Absent: here and now. */
  elsewhere?: QuestDbOptions['elsewhere']
  appStartedAt: number
  appVersion: string
  /** The setting (core/questWords). */
  saveWords(): boolean
  /** The saved board is back: until then its quests are still arriving. */
  settled(): boolean
  /** Every helper on record. `whole`: the list was read, so one missing has left. */
  helpers(): { records: QuestRecord[]; whole: boolean }
  /**
   * quests.json WAS NOT THERE, OR COULD NOT BE READ, when harNES started: put
   * these back instead. Called once, and only if the database has any.
   */
  putBack?(records: QuestRecord[], teardowns: Teardown[]): void
  /** Every feature's quests, finished ones too (FeatureHandle.questRecords). */
  featureRecords(): QuestRecord[]
  teardowns(): readonly Teardown[]
  /** The project folder of a pane on the board. */
  folderOf(paneId: string): string | null
  /** Features' saved data as records, for the import. */
  savedRecords: SavedRecordsOf
  /** What an ended quest was asked and what came of it (helperTexts, FeatureHandle.questTexts). */
  texts?(r: QuestRecord): Promise<QuestTexts | 'later' | null>
  /** Every run this quest's own record holds (helperRuns). */
  runs?(r: QuestRecord): Promise<HelperRun[] | null>
  /** When each of these processes started (epoch ms, null if unread); one that is gone is absent. Null: the look failed. */
  births?(pids: number[]): Promise<ReadonlyMap<number, number | null> | null>
  /** This pane's history is still being read, so its quests may yet be reported. */
  reading?(paneId: string): boolean
  now?(): number
  onStatus(s: QuestDbStatus): void
}

export interface QuestLog {
  readonly db: QuestDb
  tick(): void
  /**
   * A record changed, was let go by its store, or was swept by the owner: said
   * as it happens (QuestStore onRecord, MainHost onQuestRecord), since what
   * comes and goes between two looks is in no list.
   */
  record(r: QuestRecord, why: QuestChange): void
  /** Everything said so far is on disk (QuestDb.keep): asked before anything is saved that lets go of a quest. */
  keep(): boolean
  /**
   * WHAT A FILE WRITTEN NOW HAS TO GO ON HOLDING: every quest let go since the last yes of `keep`, which is asked first.
   * Null: none, all of it is on disk.
   */
  owing(): QuestRecord[] | null
  /** Close off what an earlier run left open and nothing speaks for (questDb/strays). */
  closeStrays(): Promise<void>
  /** Look up one helper's earlier runs, and fetch one ended quest's words. One at a time, a tick apart: a first run may owe hundreds. */
  fetchTexts(): Promise<void>
  /** At quit, once per thing learned: written before it returns. */
  save(): void
  close(): void
}

export function createQuestLog(deps: QuestLogDeps): QuestLog {
  const db = new QuestDb({
    file: deps.off ? null : path.join(deps.home, 'questdb', 'quests.db'),
    appStartedAt: deps.appStartedAt,
    appVersion: deps.appVersion,
    ...(deps.now ? { now: deps.now } : {}),
    words: deps.saveWords(),
    legacy: () => readLegacy(deps.home, deps.savedRecords),
    project: (r) => (r.paneId ? deps.folderOf(r.paneId) : null),
    onStatus: deps.onStatus,
    ...(deps.elsewhere ? { elsewhere: deps.elsewhere, slice: SLICE_MS } : {}),
  })
  // The board must never pay for its record: whatever goes wrong here stays here.
  const guarded = (what: string, fn: () => void): void => {
    try {
      fn()
    } catch (err) {
      log.once('error', `quest-log:${what}`, 'quest-log-failed', { what, err: String(err) })
    }
  }
  let recover = deps.putBack !== undefined
  /**
   * FROM THE DATABASE, WHEN THE FILE IS LOST (deps.putBack). A new Mac has
   * neither, and nothing is said. Tried until the database has opened, and
   * before anything is told to it: a board without its helpers would read as
   * every one of them having left.
   */
  const recoverOnce = (): void => {
    // What an earlier run left waiting goes in first: it may say how these ended.
    if (!recover || !db.ready || !db.flush()) return
    recover = false
    const records = db.records('helper', { board: true })
    if (!records.length) return
    deps.putBack!(records, db.teardowns())
    log.warn('quests-recovered', { from: 'questdb', helpers: records.length })
  }
  guarded('recover', recoverOnce)
  const now = deps.now ?? Date.now
  /** Open when this run began, by key, less those a reader has since reported. Null until the database has opened. */
  let strays: Map<string, QuestRecord> | null = null
  let strayAt = 0
  let looking = false
  const closeStrays = async (): Promise<void> => {
    if (!deps.births || !strays?.size || looking || now() < strayAt) return
    looking = true
    strayAt = now() + STRAY_WAIT_MS
    try {
      const waiting = [...strays].filter(([, r]) => !(r.paneId !== null && deps.reading?.(r.paneId)))
      const births = await deps.births(waiting.flatMap(([, r]) => processesOf(r).map((p) => p.pid)))
      if (!births) return
      let closed = 0
      // As they stand NOW: one may have been reported since, in a list or as it happened.
      const open = new Map(db.stillOpen().map((r) => [questKey(r), r]))
      for (const [key] of waiting) {
        if (!strays.has(key)) continue
        const r = open.get(key)
        if (!r) {
          strays.delete(key)
          continue
        }
        const end = closeStray(withLook(r), births, deps.teardowns())
        if (!end) continue
        strays.delete(key)
        // By the one rule of what beats what (core/questFacts), as every reader's word is.
        // No feature lists it, or it would not be here: closed off, it is off the board too.
        db.release(settleFacts(r, end, now()))
        closed += 1
      }
      if (closed) log.info('quests-closed-off', { closed, left: strays.size })
    } catch (err) {
      log.once('warn', 'quest-log:strays', 'quest-log-failed', { what: 'strays', err: String(err) })
    } finally {
      looking = false
    }
  }
  /**
   * WHEN EACH OPEN QUEST WAS LAST FOUND ALIVE. A look is no event, so without
   * this a quest whose end was never seen, harNES having crashed, would be dated
   * by its first look. Saved twice a minute and at quit (QuestDb.note).
   */
  let looks: Record<string, [string | null, number | null, number | null]> = {}
  const LOOKS = 'looks'
  const lookOf = (r: QuestRecord): [string | null, number | null, number | null] => [r.attemptId, typeof r.extra?.['aliveAt'] === 'number' ? r.extra['aliveAt'] : null, r.lastObservedAt]
  const withLook = (r: QuestRecord): QuestRecord => {
    const l = looks[questKey(r)]
    if (!l || l[0] !== r.attemptId) return r
    const [, alive, seen] = lookOf(r)
    const later = (a: number | null, b: number | null) => (a === null || (b !== null && b > a) ? b : a)
    const at = later(alive, l[1])
    return { ...r, lastObservedAt: later(seen, l[2]), ...(at !== null ? { extra: { ...(r.extra ?? {}), aliveAt: at } } : {}) }
  }
  const noteLooks = (records: readonly QuestRecord[]): void => {
    if (!strays) return
    const open = records.filter((r) => isActive(r) && !madeUp(r))
    // Those an earlier run left open keep theirs until they are closed off.
    const kept = strays
    db.note(LOOKS, () => JSON.stringify({
      ...Object.fromEntries([...kept.keys()].filter((k) => looks[k]).map((k) => [k, looks[k]])),
      ...Object.fromEntries(open.map((r) => [questKey(r), lookOf(r)])),
    }))
  }
  let lastNow = -Infinity
  /** What each quest was when its store let it go, this run. */
  const released = new Map<string, QuestRecord>()
  /** Let go by its store, and not known to be on disk. */
  const letGo = new Map<string, QuestRecord>()
  const keep = (): boolean => {
    let kept = false
    guarded('keep', () => void (kept = db.keep()))
    if (kept) letGo.clear()
    return kept
  }
  /** Each feature's quests as last listed, and for how many looks one has been missing. */
  const listed = new Map<string, { r: QuestRecord; missing: number }>()
  /**
   * NO LONGER LISTED, AND NOT SAID: an ended quest its feature has nothing more
   * to show for has left the board. Not at the first look without it, which a
   * feature that failed once would cause. One at work is left to closeStrays.
   */
  let leftAt: number | null = Infinity
  const unlisted = (all: ReadonlyMap<string, QuestRecord>, last: boolean): void => {
    // ONES AN EARLIER RUN LEFT THERE, and no feature has listed since the board came back.
    if (leftAt !== null && db.ready && now() >= leftAt && deps.settled()) {
      leftAt = null
      for (const kind of ['shell', 'hired'] as const) {
        for (const r of db.records(kind, { board: true })) if (!listed.has(questKey(r)) && !released.has(questKey(r))) listed.set(questKey(r), { r, missing: 0 })
      }
    }
    for (const [k, r] of all) listed.set(k, { r, missing: 0 })
    for (const [k, was] of listed) {
      if (all.has(k)) continue
      if (released.has(k)) listed.delete(k)
      else if (!isActive(was.r) && ++was.missing >= (last ? 2 : MISSING_LOOKS)) {
        listed.delete(k)
        released.set(k, was.r)
        db.release(was.r)
      }
    }
  }
  const gather = (last = false): void => {
    // The clock was set back: do not wait for it to come round again.
    if (now() < lastNow) strayAt = Math.min(strayAt, now() + STRAY_WAIT_MS)
    lastNow = now()
    recoverOnce()
    if (!strays && db.ready && db.flush()) {
      try {
        looks = JSON.parse(db.noted(LOOKS) ?? '{}') as typeof looks
      } catch {
        // Then the first look has to do.
      }
      strays = new Map(db.stillOpen().map((r) => [questKey(r), r]))
      leftAt = now() + STRAY_WAIT_MS
      strayAt = now() + STRAY_WAIT_MS
    }
    db.setWords(deps.saveWords())
    const helpers = deps.helpers()
    // Not while they are still to be put back: the board lacks them, they have not left it.
    db.sync(helpers.records, helpers.whole && !recover ? { whole: 'helper' } : {})
    // ONE WORD A QUEST: a feature may list one twice (saved, and again with its receipt). The later stands.
    // And one its store has let go, still listed as it was then, is not back.
    const all = new Map(deps.featureRecords().map((r) => [questKey(r), r]))
    const others = [...all.values()].filter((r) => {
      const was = released.get(questKey(r))
      return !was || !sameNews(was, r, NOTHING)
    })
    db.sync(others)
    unlisted(all, last)
    if (strays?.size) for (const r of [...helpers.records, ...others]) strays.delete(questKey(r))
    noteLooks([...helpers.records, ...others])
    db.quits(deps.teardowns())
  }
  /** Quests whose words are to be fetched: those just ended first, then further back, a stretch at a time. */
  let owed: Wanted[] = []
  /** Asked, and their records were still being read. */
  let later: Array<{ q: Wanted; tries: number; at: number }> = []
  const asked = new Set<string>()
  let newest = 0
  let below: number | null = null
  let fetching = false
  /**
   * RUNS harNES WAS NOT THERE FOR. A helper started twice while it was closed is
   * read as it is on its last run; its record holds the ones before too, and how
   * they ended as far as its rows say. Every helper attempt that comes on record
   * is looked up once, whatever is saved of its words and whether or not it left
   * a report. How far that has got is kept in the database, so quitting skips none.
   */
  const RUNS = 'runs-through'
  let through: number | null = null
  let runsLater: Array<{ seq: number; key: string; attempt: string; tries: number; at: number }> = []
  const lookedUp = new Set<string>()
  let ofFile = db.files
  const noteThrough = (): void => {
    const upTo = Math.min(through ?? 0, ...runsLater.map((l) => l.seq - 1))
    db.note(RUNS, () => String(upTo))
  }
  /** Look one attempt's runs up. False: its record could not be read now. */
  const noteEarlier = async (r: QuestRecord): Promise<boolean> => {
    const runs = await deps.runs!(r)
    if (!runs) return false
    const at = runs.findIndex((x) => x.attempt === r.attemptId)
    // Known by another name than its record gives it: those that began before it did.
    const before = at >= 0 ? runs.slice(0, at) : runs.filter((x) => x.at !== null && r.startedAt !== null && x.at < r.startedAt - 1_000)
    const known = db.attempts(questKey(r))
    let since = -Infinity
    for (const run of before) {
      const from = since
      since = run.at ?? since
      if (known.some((a) => a.attemptId === run.attempt)) continue
      // On record under the name of its launch, which comes just before the run's own first row.
      if (run.at !== null && known.some((a) => !a.attemptId?.startsWith('uuid:') && a.record.startedAt !== null && a.record.startedAt > from && a.record.startedAt <= run.at! + 1_000)) continue
      const last = run.lastAt ?? null
      db.earlier({
        ...r, attemptId: run.attempt, state: run.done ? 'done' : 'ended-unknown', startedAt: run.at, endedAt: run.done ? last : null, lastObservedAt: null, exitCode: null, process: null,
        cause: run.done ? null : 'it was started again before harNES read how it ended', seenAttempt: null, clearedAttempt: null,
        evidence: [{ source: 'subagent', fileId: null, offset: null, eventId: run.attempt, eventAt: run.at }],
        extra: {
          ...Object.fromEntries((['agentId', 'slug', 'agentType'] as const).filter((k) => typeof r.extra?.[k] === 'string').map((k) => [k, r.extra![k]])),
          ...(!run.done && last !== null ? { endedAfter: last } : {}),
        },
      })
    }
    return true
  }
  const nextRuns = (): { seq: number; key: string; attempt: string; tries: number; r: QuestRecord } | null => {
    // ANOTHER FILE IS THERE NOW: it goes by its own mark, and lacks runs already looked up for the last one.
    if (ofFile !== db.files) {
      ofFile = db.files
      through = null
      runsLater = []
      lookedUp.clear()
    }
    if (through === null) through = Number(db.noted(RUNS) ?? 0) || 0
    const page = db.helperAttempts(through, 200)
    if (!page) return null
    // Another database is there now.
    if (page.last < through) through = 0
    const record = (key: string, attempt: string) => db.attempts(key).find((a) => a.attempt === attempt)?.record
    for (const e of page.list) {
      through = e.seq
      const r = e.older ? undefined : record(e.key, e.attempt)
      const id = `${e.key}|${r?.attemptId}`
      // Without a name yet it is told again when it has one. Claude Code keeps no record longer than this.
      if (!r?.attemptId || lookedUp.has(id) || (r.startedAt !== null && now() - r.startedAt > TEXTS_SINCE_MS)) continue
      lookedUp.add(id)
      return { ...e, tries: 0, r }
    }
    if (page.list.length < 200) through = Math.max(through, page.last)
    const i = runsLater.findIndex((l) => Math.abs(now() - l.at) >= TEXTS_AGAIN_MS)
    if (i < 0) return null
    const l = runsLater.splice(i, 1)[0]!
    const r = record(l.key, l.attempt)
    return r ? { ...l, r } : null
  }
  const lookUpRuns = async (): Promise<void> => {
    if (!deps.runs) return
    const was = through
    const next = nextRuns()
    if (next) {
      const { r, ...l } = next
      let ok = false
      try {
        ok = await noteEarlier(r)
      } catch (err) {
        log.once('warn', 'quest-log:runs', 'quest-log-failed', { what: 'runs', err: String(err) })
      }
      if (ofFile !== db.files) return
      if (!ok && l.tries + 1 < TEXTS_TRIES) runsLater.push({ ...l, tries: l.tries + 1, at: now() })
      else if (!ok) log.info('quest-runs-unread', { key: l.key })
    }
    if (next || through !== was) noteThrough()
  }
  /** Each quest is asked for once a run: most that have nothing never will. */
  const nextWanted = (): { q: Wanted; tries: number } | null => {
    const since = now() - TEXTS_SINCE_MS
    const fresh = db.wanting({ since, after: newest })
    if (fresh.length) {
      if (newest === 0) below = fresh[fresh.length - 1]!.seq
      newest = fresh[0]!.seq
      owed = [...fresh, ...owed]
    }
    if (!owed.length && below !== null) {
      const page = db.wantingBelow(below, since)
      owed = page.list
      below = page.next
    }
    for (let q = owed.shift(); q; q = owed.shift()) {
      const id = `${q.key}|${q.attempt}`
      if (asked.has(id)) continue
      asked.add(id)
      return { q, tries: 0 }
    }
    const i = later.findIndex((l) => Math.abs(now() - l.at) >= TEXTS_AGAIN_MS)
    return i < 0 ? null : later.splice(i, 1)[0]!
  }
  const fetchTexts = async (): Promise<void> => {
    if (fetching || !db.ready) return
    fetching = true
    try {
      await lookUpRuns()
      if (!deps.texts) return
      const next = nextWanted()
      if (!next) return
      const { q, tries } = next
      const got = await deps.texts(q.record)
      if (got === 'later' && tries + 1 < TEXTS_TRIES) later.push({ q, tries: tries + 1, at: now() })
      if (got === null || got === 'later') return
      const at = { key: q.key, attempt: q.record.attemptId }
      if (got.prompt) db.words({ ...at, role: 'prompt', text: got.prompt, ...(got.promptCut ? { fullBytes: Buffer.byteLength(got.prompt) + got.promptCut, truncated: true } : {}) })
      if (got.result) db.words({ ...at, role: 'result', text: got.result, ...(got.resultBytes ? { fullBytes: got.resultBytes } : {}) })
    } catch (err) {
      log.once('warn', 'quest-log:texts', 'quest-log-failed', { what: 'texts', err: String(err) })
    } finally {
      fetching = false
    }
  }
  const timer = deps.off ? null : setInterval(() => guarded('tick', () => {
    if (!deps.settled()) return
    gather()
    db.flush()
    void closeStrays()
    void fetchTexts()
  }), QUEST_TICK_MS)
  timer?.unref?.()
  return {
    db,
    closeStrays,
    fetchTexts,
    keep,
    owing: () => (keep() ? null : [...letGo.values()]),
    record: (r, why) => guarded('record', () => {
      if (madeUp(r)) return
      if (why === 'changed') letGo.delete(questKey(r))
      else letGo.set(questKey(r), r)
      if (why !== 'released') released.delete(questKey(r))
      const shown = listed.get(questKey(r))
      if (shown) shown.r = r
      if (why === 'released') {
        released.set(questKey(r), r)
        while (released.size > RELEASED_MAX) released.delete(released.keys().next().value as string)
        db.release(r)
      } else if (why === 'changed') db.sync([r])
      else {
        // No attempt known: a token of its own, as QuestStore.clear gives.
        db.sync([isCleared(r) ? r : { ...r, clearedAttempt: r.attemptId ?? `cleared:${now()}` }])
        // The owner's own act, and nothing else may hold it now.
        db.flush()
      }
    }),
    tick: () => guarded('tick', () => {
      gather()
      db.flush()
    }),
    save: () => guarded('save', () => {
      db.sayAll()
      gather()
      db.flush({ quitting: true })
    }),
    close: () => guarded('close', () => {
      if (timer) clearInterval(timer)
      db.close()
    }),
  }
}

/**
 * IS quests.json THERE AND WHOLE? Looked at before the store opens it, because
 * the store puts a file it cannot read aside. `missing` is also a new Mac.
 */
export function questsFileState(file: string): 'read' | 'missing' | 'unreadable' {
  try {
    return parseQuestStore(fs.readFileSync(file, 'utf8')) ? 'read' : 'unreadable'
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'unreadable'
  }
}

/** Put recovered helpers and quits into the board's own store, as a read of their sessions would. */
export function putBackHelpers(quests: QuestStore, records: readonly QuestRecord[], teardowns: readonly Teardown[]): void {
  const known = new Set(quests.teardowns().map((t) => t.at))
  for (const t of teardowns) {
    if (known.has(t.at)) continue
    quests.noteTeardown(t.at, t.appStartedAt, { ...(t.covered ? { covered: t.covered } : {}), ...(t.processes ? { processes: t.processes } : {}), ...(t.intended ? { intended: t.intended } : {}) })
    if (t.gone) quests.noteTeardownGone(t.at, t.gone, t.unverified ?? [])
  }
  const sessions = new Map<string, QuestRecord[]>()
  for (const r of records) {
    if (!r.sessionId) continue
    const k = JSON.stringify([r.sessionId, r.profile])
    sessions.set(k, [...(sessions.get(k) ?? []), r])
  }
  // Not a whole read: nothing the store already holds is dropped by it.
  for (const list of sessions.values()) quests.settle(list[0]!.sessionId!, list, false, list[0]!.profile)
}

/** Every run of a helper in its own record, oldest first. */
export async function helperRuns(r: QuestRecord, noticeDir: string | null, quests: QuestStore): Promise<HelperRun[] | null> {
  const slug = r.extra?.['slug']
  if (r.kind !== 'helper' || !r.sessionId || typeof slug !== 'string') return null
  const w = new SessionWatcher(r.sessionId, slug, () => {}, projectsRootFor(r.profile), noticeDir, quests)
  try {
    return await w.helperRuns(r.nativeId)
  } finally {
    w.dispose()
  }
}

/**
 * A helper's request and report, from its own record, the way the RESULT panel
 * reads them (watcher readReport): of that very attempt, nothing marked seen.
 */
export async function helperTexts(r: QuestRecord, noticeDir: string | null, quests: QuestStore): Promise<QuestTexts | 'later' | null> {
  const slug = r.extra?.['slug']
  if (!r.sessionId || typeof slug !== 'string') return null
  const w = new SessionWatcher(r.sessionId, slug, () => {}, projectsRootFor(r.profile), noticeDir, quests)
  try {
    const got = await w.readReport(r.nativeId, r.attemptId)
    if (got.status === 'pending') return 'later'
    if (got.status) return null
    return { prompt: got.asked ?? null, ...(got.askedCut ? { promptCut: got.askedCut } : {}), result: got.text }
  } finally {
    w.dispose()
  }
}

/** Shown before its record was read: its attempt so far is made up. */
const madeUp = (r: QuestRecord): boolean => r.extra?.['provisional'] === true && isActive(r)

/**
 * The quests in what features save. One shown before its record was read
 * (`provisional`) has only a made-up attempt so far, and waits for its own.
 */
export function savedQuestRecords(saved: FeatureData): QuestRecord[] {
  return Object.values(saved).flatMap((v) => {
    const records = v && typeof v === 'object' ? (v as Record<string, unknown>)['records'] : null
    return Array.isArray(records) ? cleanRecords(records).filter((r) => !madeUp(r)) : []
  })
}

/** The features' data with quests they have let go, for as long as those are on disk nowhere else (QuestLog.owing). `kinds`: which feature's data holds which kind. */
export function withQuests(data: FeatureData, owing: readonly QuestRecord[], kinds: Readonly<Record<string, QuestRecord['kind']>>): FeatureData {
  const out = { ...data }
  for (const [key, kind] of owing.length ? Object.entries(kinds) : []) {
    const slice = (out[key] ?? {}) as { records?: QuestRecord[] }
    const records = Array.isArray(slice.records) ? slice.records : []
    const has = new Set(records.map(questKey))
    const more = owing.filter((r) => r.kind === kind && !has.has(questKey(r)))
    if (more.length) out[key] = { ...slice, records: [...records, ...more] }
  }
  return out
}
