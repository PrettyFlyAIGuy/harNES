/**
 * The features this build includes, seen as one. A hook that throws is logged and
 * skipped: an optional feature must never be able to take the board down, and a
 * tick that fails once a second logs once.
 */

import type { DecidedBy } from './deciding'
import type { PaneGroup } from '@core/groups'
import type { MercList } from '@core/subagents'
import type { QuestRecord, TeardownAttempt } from '@core/quests'
import type { PersistedLayout } from '@core/layout'
import type { FeatureData } from '@core/slices'
import { log } from './log'
import type { NeedsReason } from '@shared/types'
import { savedQuestRecords, type QuestTexts } from './questLog'
import type { FeatureHandle, HelpItem, MainFeature, MainHost, NoticeChoice } from './host'
import type { IpcRouter } from './ipc/router'
import type { RestoredMember } from './restore'

export interface Features {
  groups(): PaneGroup[]
  snapshots(): FeatureData
  persisted(): FeatureData
  /** Every feature's reasons not to quit yet. */
  quitReasons(): string[]
  /** Every feature's attempts at work as harNES quits. See FeatureHandle.atTeardown. */
  atTeardown(): TeardownAttempt[]
  /** Every feature's quests, ended ones too. See FeatureHandle.questRecords. */
  questRecords(): QuestRecord[]
  /** What a quest was asked and what came of it, from the feature that has it. See FeatureHandle.questTexts. */
  questTexts(r: QuestRecord): Promise<QuestTexts | 'later' | null>
  tick(): Promise<void>
  member(layout: PersistedLayout, paneId: string): RestoredMember
  loaded(layout: PersistedLayout): void
  restored(layout: PersistedLayout): void
  demo(now: number): void
  registerIpc(ipc: IpcRouter): void
  /** Every feature's lines for the Help menu. See FeatureHandle.helpItems. */
  helpItems(): HelpItem[]
  /** Every feature's work lists for a pane. See FeatureHandle.workLists. */
  workLists(paneId: string): MercList[]
  /** Any feature's first full read of this pane's history is still going. See FeatureHandle.reading. */
  reading(paneId: string): boolean
  /** What one feature has yet to read before it can say whether a quest's agent was told. See FeatureHandle.deciding. */
  deciding(key: string, id: string): DecidedBy | null
  /** How a NOTIFY banner should go up, every feature asked. See FeatureHandle.notice. */
  notice(n: { paneId: string; reason: NeedsReason | null }): NoticeChoice
  /** Every feature's extra launch arguments for a pane. See FeatureHandle.launchArgs. */
  launchArgs(launch: { paneId: string; agentId: string }): string[]
  /** The saved features' data with every feature's owner marks applied (FeatureHandle.ownerMarks), and a print of them. */
  ownerMarks(saved: FeatureData): { data: FeatureData; print: string }
}

export function startFeatures(list: readonly MainFeature[], host: MainHost): Features {
  const started: Array<{ key: string; handle: FeatureHandle }> = []
  const guard = <T>(key: string, hook: string, fn: () => T): T | undefined => {
    try {
      return fn()
    } catch (err) {
      log.once('error', `feature:${key}:${hook}`, 'feature-hook-failed', { feature: key, hook, err: String(err) })
      return undefined
    }
  }
  // Each feature gets its own `claimed`: it asks every OTHER feature, so a
  // feature can never hide its own rows. Read at call time, so a feature
  // started later still counts.
  const claimedBy = (asker: string) => (id: string): boolean =>
    started.some(({ key, handle }) => key !== asker && !!handle.claims && guard(key, 'claims', () => handle.claims!(id)) === true)
  // Every other feature that claims it says it has ended.
  const claimEndedBy = (asker: string) => (id: string): boolean => {
    const owners = started.filter(({ key, handle }) => key !== asker && !!handle.claims && guard(key, 'claims', () => handle.claims!(id)) === true)
    return owners.length > 0 && owners.every(({ key, handle }) => !!handle.claimEnded && guard(key, 'claimEnded', () => handle.claimEnded!(id)) === true)
  }
  for (const feature of list) {
    try {
      // The host itself underneath, so everything it has stays live; only `claimed`
      // is the feature's own.
      const own: MainHost = Object.assign(Object.create(host) as MainHost, {
        claimed: claimedBy(feature.key),
        claimEnded: claimEndedBy(feature.key),
      })
      started.push({ key: feature.key, handle: feature.start(own) })
    } catch (err) {
      log.error('feature-start-failed', { feature: feature.key, err: String(err) })
    }
  }
  const collect = (hook: 'snapshot' | 'persist'): FeatureData => {
    const out: FeatureData = {}
    for (const { key, handle } of started) {
      if (!handle[hook]) continue
      const value = guard(key, hook, () => handle[hook]!())
      if (value !== undefined) out[key] = value
    }
    return out
  }

  return {
    groups: () => started.flatMap(({ key, handle }) => (handle.groups && guard(key, 'groups', () => handle.groups!())) || []),
    snapshots: () => collect('snapshot'),
    quitReasons: () =>
      started.flatMap(({ key, handle }) => (handle.quitReasons && guard(key, 'quitReasons', () => handle.quitReasons!())) || []),
    persisted: () => collect('persist'),
    atTeardown: () =>
      started.flatMap(({ key, handle }) => (handle.atTeardown && guard(key, 'atTeardown', () => handle.atTeardown!())) || []),

    questRecords: () =>
      started.flatMap(({ key, handle }) => {
        const kept = handle.persist && guard(key, 'persist', () => handle.persist!())
        const more = handle.questRecords && guard(key, 'questRecords', () => handle.questRecords!())
        return [...(kept === undefined ? [] : savedQuestRecords({ [key]: kept })), ...(more ?? [])]
      }),

    async questTexts(r) {
      for (const { key, handle } of started) {
        if (!handle.questTexts) continue
        try {
          const got = await handle.questTexts(r)
          if (got) return got
        } catch (err) {
          log.once('error', `feature:${key}:questTexts`, 'feature-hook-failed', { feature: key, hook: 'questTexts', err: String(err) })
        }
      }
      return null
    },

    async tick() {
      await Promise.all(started.map(async ({ key, handle }) => {
        if (!handle.tick) return
        try {
          await handle.tick()
        } catch (err) {
          log.once('error', `feature:${key}:tick`, 'feature-hook-failed', { feature: key, hook: 'tick', err: String(err) })
        }
      }))
    },

    member(layout, paneId) {
      // A feature that groups it answers; otherwise every feature's pair-only
      // capabilities are gathered, so a pane in none keeps none of them.
      const derived = new Set<keyof NonNullable<RestoredMember['caps']>>()
      let caps: RestoredMember['caps']
      for (const { key, handle } of started) {
        const said = handle.member && guard(key, 'member', () => handle.member!(layout.features[key], paneId))
        if (!said) continue
        if (said.grouped) return said
        caps ??= said.caps
        for (const k of said.derived ?? []) derived.add(k)
      }
      return { grouped: false, ...(caps ? { caps } : {}), ...(derived.size ? { derived: [...derived] } : {}) }
    },

    loaded(layout) {
      for (const { key, handle } of started) {
        if (handle.loaded) guard(key, 'loaded', () => handle.loaded!(layout.features[key]))
      }
    },

    restored(layout) {
      for (const { key, handle } of started) {
        if (handle.restore) guard(key, 'restore', () => handle.restore!(layout.features[key]))
      }
    },

    demo(now) {
      for (const { key, handle } of started) {
        if (handle.demo) guard(key, 'demo', () => handle.demo!(now))
      }
    },

    launchArgs: (launch) =>
      started.flatMap(({ key, handle }) => {
        const args = handle.launchArgs && guard(key, 'launchArgs', () => handle.launchArgs!(launch))
        return Array.isArray(args) ? args.filter((a): a is string => typeof a === 'string') : []
      }),

    workLists: (paneId) =>
      started.flatMap(({ key, handle }) => (handle.workLists && guard(key, 'workLists', () => handle.workLists!(paneId))) || []),

    reading: (paneId) =>
      started.some(({ key, handle }) => !!handle.reading && guard(key, 'reading', () => handle.reading!(paneId)) === true),

    deciding(key, id) {
      const f = started.find((x) => x.key === key)?.handle
      return (f?.deciding && guard(key, 'deciding', () => f.deciding!(id))) ?? null
    },

    notice(n) {
      const out: NoticeChoice = { show: true, silent: false }
      for (const { key, handle } of started) {
        const said = handle.notice && guard(key, 'notice', () => handle.notice!(n))
        if (!said) continue
        if (said.show === false) out.show = false
        if (said.silent === true) out.silent = true
      }
      return out
    },

    ownerMarks(saved) {
      const data: FeatureData = { ...saved }
      const prints: string[] = []
      for (const { key, handle } of started) {
        if (!handle.ownerMarks) continue
        const got = guard(key, 'ownerMarks', () => handle.ownerMarks!(saved[key]))
        if (!got) continue
        data[key] = got.data
        prints.push(`${key}:${got.print}`)
      }
      return { data, print: prints.join('\n') }
    },

    helpItems: () =>
      started.flatMap(({ key, handle }) => (handle.helpItems && guard(key, 'helpItems', () => handle.helpItems!())) || []),

    registerIpc(ipc) {
      for (const { key, handle } of started) {
        if (handle.ipc) guard(key, 'ipc', () => handle.ipc!(ipc))
      }
    },
  }
}
