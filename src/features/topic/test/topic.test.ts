import { describe, it, expect, vi } from 'vitest'
import { DEFAULT_SETTINGS } from '@core/settings'
import { KEEP_ALIVE_PREFIX } from '@core/transcript'
import { startTopic, type TopicDeps } from '../main'
import {
  PANE_INTERVAL_MS, TOKEN_GUARD, buildInput, cleanLabel, mayAsk, fingerprint, saysSomething, typedRequests,
  type TopicView,
} from '../core'
import type { MainHost } from '../../../main/host'

const user = (text: string, extra: Record<string, unknown> = {}) => ({ type: 'user', message: { content: text }, timestamp: '2026-11-18T10:00:00Z', ...extra })

describe('typedRequests - only what the owner typed', () => {
  it('keeps typed requests and skips everything injected', () => {
    const out = typedRequests([
      user('finish the rendering pipeline please'),
      user('<task-notification>x</task-notification>'),
      user('Another Claude session sent a message: hi'),
      user(`${KEEP_ALIVE_PREFIX} your background jobs are still running. Reply "ok" and do nothing else.`),
      user('meta', { isMeta: true }),
      user('side', { isSidechain: true }),
      { type: 'user', message: { content: [{ type: 'tool_result', content: 'ok' }] } },
      { type: 'assistant', message: { content: 'no' } },
    ])
    expect(out.map((r) => r.text)).toEqual(['finish the rendering pipeline please'])
  })
  it('a short request cannot move the focus', () => {
    expect(saysSomething('continue')).toBe(false)
    expect(saysSomething('yes do that')).toBe(false)
    expect(saysSomething('now make the tile cache evict')).toBe(true)
  })
})

describe('the input and the reply', () => {
  it('shows the last three requests, each cut', () => {
    const input = buildInput('Rendering pipeline', ['a', 'b', 'c', 'x'.repeat(900)])
    expect(input.startsWith('Current label: Rendering pipeline\nRequests:\n1. b\n2. c\n3. ')).toBe(true)
    expect(input.length).toBeLessThan(500)
    expect(buildInput(null, ['a'])).toContain('(none)')
  })
  it('accepts a short label and refuses what is not one', () => {
    expect(cleanLabel('"Platform daily questions."\n')).toBe('Platform daily questions')
    expect(cleanLabel('Session topic: screenshot cropping for an article')).toBeNull()
    expect(cleanLabel('Distinguishing Multiple Session Windows Today')).toBeNull()
    expect(cleanLabel('')).toBeNull()
    expect(cleanLabel(42)).toBeNull()
  })
  it('never asks twice about the same requests, nor too often, nor under load', () => {
    const input = 'Current label: x'
    expect(mayAsk(undefined, input, 0, 0.5)).toBe(true)
    expect(mayAsk(undefined, input, 0, 2)).toBe(false)
    expect(mayAsk({ label: 'x', asked: fingerprint(input), askedAt: 0 }, input, 10 * PANE_INTERVAL_MS, 0)).toBe(false)
    expect(mayAsk({ label: 'x', asked: 'other', askedAt: 0 }, input, 1000, 0)).toBe(false)
    expect(mayAsk({ label: 'x', asked: 'other', askedAt: 0 }, input, PANE_INTERVAL_MS, 0)).toBe(true)
  })
})

function harness(opts: { scope?: string; tokens?: number; reply?: string; status?: string; cwdB?: string; named?: { account?: string; configDir?: string } } = {}) {
  let now = 1_000_000
  let settings = { ...DEFAULT_SETTINGS, features: { topicLine: opts.scope ?? 'shared' } } as never
  const set = (scope: string) => { settings = { ...DEFAULT_SETTINGS, features: { topicLine: scope } } as never }
  const pane = (id: string, cwd: string) => ({
    id, cwd, kind: 'agent', watcher: { transcriptPath: `/t/${id}` }, agent: { status: opts.status ?? 'idle' },
    lastReading: { title: 'Website explorations' }, account: null, configDir: null,
    // Pane a, on a login of its own.
    ...(id === 'a' ? opts.named : {}),
  })
  const asked: string[] = []
  const panes = new Map<string, unknown>([['a', pane('a', '/p/moonstone')], ['b', pane('b', opts.cwdB ?? '/p/moonstone')]])
  const ask = vi.fn<TopicDeps['ask']>(async () => ({ text: opts.reply ?? 'Web server access', inputTokens: opts.tokens ?? 1100 }))
  const deps: TopicDeps = {
    now: () => now,
    loadPerCore: () => 0.2,
    entries: async (file) => {
      if (!asked.includes(file.slice(3))) asked.push(file.slice(3))
      return [user('The web server is up and I just logged into it again')]
    },
    ask,
  }
  const push = vi.fn()
  const f = startTopic({ panes, push, settings: () => settings } as unknown as MainHost, deps)
  const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)) }
  return { f, set, panes, ask, asked, push, settle, later: (ms: number) => { now += ms }, view: () => f.snapshot!() as TopicView | null }
}

describe('the focus line in main', () => {
  it('labels a shared pane, one call per pass', async () => {
    const h = harness()
    h.f.tick!()
    await h.settle()
    expect(h.ask).toHaveBeenCalledTimes(1)
    expect(h.view()).toEqual({ a: 'Web server access' })
    h.f.tick!()
    await h.settle()
    expect(h.view()).toEqual({ a: 'Web server access', b: 'Web server access' })
  })
  it('OFF takes every label away at once, for good; turned on again they are written anew', async () => {
    const h = harness({ scope: 'all' })
    h.f.restore!({ a: 'Old label', b: 'Another one' })
    expect(h.view()).toEqual({ a: 'Old label', b: 'Another one' })
    h.set('off')
    expect(h.view()).toEqual({})
    expect(h.f.persist!()).toEqual({})
    h.f.tick!()
    await h.settle()
    expect(h.ask).not.toHaveBeenCalled()
    h.set('all')
    expect(h.view()).toEqual({})
  })
  it('one being written when it is turned OFF is not drawn', async () => {
    const h = harness({ scope: 'all' })
    let answer = (_: { text: string; inputTokens: number }) => {}
    h.ask.mockImplementationOnce(() => new Promise((r) => { answer = r }))
    h.f.tick!()
    await h.settle()
    h.set('off')
    h.view()
    answer({ text: 'Web server access', inputTokens: 1100 })
    await h.settle()
    h.set('all')
    expect(h.view()).toEqual({})
  })
  it('SHARED shows one only while the pane shares its project, and keeps it for when it does again', () => {
    const h = harness({ cwdB: '/p/other' })
    h.f.restore!({ a: 'Old label', b: 'Another one' })
    expect(h.view()).toEqual({})
    // At launch the panes come back one by one, so nothing is forgotten.
    expect(h.f.persist!()).toEqual({ a: 'Old label', b: 'Another one' })
    ;(h.panes.get('b') as { cwd: string }).cwd = '/p/moonstone'
    expect(h.view()).toEqual({ a: 'Old label', b: 'Another one' })
    h.set('all')
    ;(h.panes.get('b') as { cwd: string }).cwd = '/p/other'
    expect(h.view()).toEqual({ a: 'Old label', b: 'Another one' })
  })
  // The label call runs on the default login: a named login's prompts must never reach it.
  it('a pane on a named login is never asked about, and an old label of its goes', async () => {
    for (const named of [{ configDir: '/h/.harnes/profiles/clientwork' }, { account: 'clientwork' }]) {
      const h = harness({ named })
      h.f.restore!({ a: 'Client secret work' })
      for (let i = 0; i < 4; i++) { h.f.tick!(); await h.settle(); h.later(PANE_INTERVAL_MS + 1) }
      expect(h.ask).toHaveBeenCalled()
      expect(h.asked).toEqual(['b'])
      expect(h.view()).toEqual({ b: 'Web server access' })
      expect(h.f.persist!()).toEqual({ b: 'Web server access' })
    }
  })
  it('leaves a pane alone on its project under SHARED', async () => {
    const h = harness({ cwdB: '/p/other' })
    h.f.tick!()
    await h.settle()
    expect(h.ask).not.toHaveBeenCalled()
  })
  it('makes no call while a pane is working, or when switched off', async () => {
    const working = harness({ status: 'working' })
    working.f.tick!()
    await working.settle()
    expect(working.ask).not.toHaveBeenCalled()
    const off = harness({ scope: 'off' })
    off.f.tick!()
    await off.settle()
    expect(off.ask).not.toHaveBeenCalled()
  })
  it('switches itself off when a call costs more than the guard', async () => {
    const h = harness({ tokens: TOKEN_GUARD + 1 })
    h.f.tick!()
    await h.settle()
    expect(h.view()).toBeNull()
    h.later(PANE_INTERVAL_MS * 10)
    h.f.tick!()
    await h.settle()
    expect(h.ask).toHaveBeenCalledTimes(1)
  })
  it('keeps the old line when the reply is not a label', async () => {
    const h = harness({ reply: 'Session topic: a long rambling sentence about it' })
    h.f.tick!()
    await h.settle()
    expect(h.view()).toEqual({})
  })
  it('never calls on the demo board, and restores saved lines', async () => {
    const h = harness()
    h.f.restore!({ a: 'Rendering pipeline', b: 'x'.repeat(80) })
    expect(h.view()).toEqual({ a: 'Rendering pipeline' })
    h.f.demo!(0)
    h.f.tick!()
    await h.settle()
    expect(h.ask).not.toHaveBeenCalled()
  })
})

describe('its CONFIG row', () => {
  it('is AI PANE LABELS, on BACKGROUND, off for a new board, and says it uses the owner\'s allowance', async () => {
    const { topicSettings } = await import('../core')
    const row = topicSettings.find((c) => c.key === 'topicLine')?.row
    expect(row?.label).toBe('AI PANE LABELS')
    expect(topicSettings.find((c) => c.key === 'topicLine')).toMatchObject({ fallback: 'off', before: 'shared' })
    expect(row?.tab).toBe('background')
    expect(row?.effect).toMatch(/your own Claude.*allowance/)
  })
})
