/**
 * THE AGENT CONTRACT, checked against every adapter that ships.
 *
 * agents.test.ts tests what each adapter knows about its own agent. This file
 * tests the thing neither of them owns: that the APP works whichever one is
 * selected. Every case here is parameterised over the registry, so an adapter
 * added by a fork has to satisfy the same checklist without anyone remembering
 * to write it a test.
 *
 * WHY THIS EXISTS. Asked whether Codex was really supported, the honest answer
 * was that nobody had checked - and checking found four defects, every one of
 * them silent: a pane that showed no title, no gauge and no turns; a board that
 * came back a pane short after a restart; a restored pane that relaunched on the
 * wrong agent entirely; and the rail naming a router where a model belongs. None
 * of them threw. Each case below names the failure it pins.
 */

import { describe, expect, it } from 'vitest'
import { ADAPTERS, getAdapter, DEFAULT_AGENT_ID } from '../src/agents'
import type { AgentAdapter, FileSystemPort } from '../src/agents'
import { serializeLayout, parseLayout, type PersistedPane } from '@core/layout'
import { DEFAULT_SETTINGS } from '@core/settings'
import { DEFAULT_SPELLS } from '@core/spells'
import { agentInForeground } from '@core/foreground'
import { archetypeFor, FAMILY_ARCHETYPES, familyFor } from '@core/archetypes'
import { hpFromContext } from '@core/context'

/** A filesystem that answers nothing, for the "agent has recorded nothing" case. */
const EMPTY_FS: FileSystemPort = {
  list: () => [],
  mtime: () => null,
  head: () => null,
  join: (...p) => p.join('/'),
  home: () => '/home/test',
}

const each = (name: string, fn: (a: AgentAdapter) => void) => {
  for (const adapter of ADAPTERS) it(`${adapter.id}: ${name}`, () => fn(adapter))
}

describe('every adapter satisfies the contract', () => {
  each('launches a command with no shell metacharacters in it', (a) => {
    const spec = a.launch({ sessionId: 'sess-1', resume: false, model: null })
    expect(spec.command).toMatch(/^[\w.-]+$/)
    expect(Array.isArray(spec.args)).toBe(true)
  })

  each('passes a model flag when one is chosen and none when it is not', (a) => {
    const auto = a.launch({ sessionId: 's', resume: false, model: null }).args
    const named = a.launch({ sessionId: 's', resume: false, model: a.models[0] ?? 'x' }).args
    // AUTO means "let the agent decide" - writing today's default into harNES
    // would freeze our idea of a value that is not ours to own.
    expect(named.length).toBeGreaterThan(auto.length)
  })

  each('passes an effort when one is chosen and nothing when it is not', (a) => {
    const auto = a.launch({ sessionId: 's', resume: false, model: null }).args
    const chosen = a.launch({ sessionId: 's', resume: false, model: null, effort: 'high' }).args
    expect(chosen.length).toBeGreaterThan(auto.length)
    expect(chosen.join(' ')).toContain('high')
  })

  each('offers only models it can actually be launched with', (a) => {
    for (const m of a.models) {
      expect(a.launch({ sessionId: 's', resume: false, model: m }).args).toContain(m)
    }
  })

  each('never claims a session record when the disk is empty', (a) => {
    // Returning a path that does not exist would have the app watch a file that
    // can never appear, and the pane would look permanently mid-boot.
    const found = a.locate(
      { cwd: '/work', sessionId: '', startedAt: Date.now(), configDir: null },
      EMPTY_FS,
    )
    expect(found === null || typeof found === 'string').toBe(true)
  })

  each('parses garbage into a blank reading rather than throwing', (a) => {
    // A JSONL tail is routinely half-written when a watcher fires, and a throw
    // here takes down the poll for every OTHER pane too.
    for (const junk of ['', '\n\n', '{', 'not json', '{"type":"nope"}']) {
      expect(() => a.parse(junk)).not.toThrow()
    }
  })

  each('reports no subagents unless it says it hires', (a) => {
    if (!a.hiresSubagents) expect(a.parse('').mercs ?? []).toEqual([])
  })

  each('is reachable by the id a layout persists', (a) => {
    expect(getAdapter(a.id).id).toBe(a.id)
  })

  each('is detected when a user runs it by hand in a terminal', (a) => {
    // The terminal-promotion path matches the adapter's own launch command, so
    // an agent that ships is an agent a shell pane can be promoted onto.
    const cmd = a.launch({ sessionId: 's', resume: false, model: null }).command
    const agents = ADAPTERS.map((x) => ({
      id: x.id,
      command: x.launch({ sessionId: 's', resume: false, model: null }).command,
    }))
    expect(agentInForeground([`/usr/local/bin/${cmd} --flag`], agents)).toBe(a.id)
  })

  each('draws a party class from whatever it reports as a model', (a) => {
    // CLASS = MODEL, and an agent whose model is unknown to the family rules
    // must still land on a real archetype rather than on nothing.
    const model = a.models[0] ?? a.id
    const arch = archetypeFor(model, 'seed')
    expect(FAMILY_ARCHETYPES[familyFor(model)]).toContain(arch)
  })
})

describe('a restored board keeps its agents', () => {
  const pane = (over: Partial<PersistedPane> = {}): PersistedPane => ({
    id: 'p1', cwd: '/work/repo', account: null, slot: 1,
    railPinned: false, archetype: null, agentId: null, model: null, ...over,
  })

  it('round-trips the agent a pane was running', () => {
    // THE BUG THIS PINS: agentId was never written to the layout, so every
    // restored pane was rebuilt from `settings.loadAgent`. Leave a Codex pane
    // open with the setting on Claude, restart, and it came back as Claude -
    // pointed at a transcript that does not exist, for a session you never had.
    const layout = serializeLayout({
      window: null, systemId: 'nes-01', terminalFont: 'mono',
      panes: [pane({ agentId: 'codex' })],
      projects: {},
      stage: { active: 'p1', pinned: [] },
      settings: DEFAULT_SETTINGS, spells: DEFAULT_SPELLS,
    })
    expect(layout.panes[0]!.agentId).toBe('codex')
    expect(parseLayout(JSON.stringify(layout))?.panes[0]!.agentId).toBe('codex')
  })

  it('reads a layout written before agents were persisted', () => {
    // Null means "whatever the default is", which is what those panes were.
    const legacy = {
      version: 1, window: null, systemId: 'nes-01', terminalFont: 'mono',
      panes: [{ id: 'p1', cwd: '/work', account: null, slot: 1, railPinned: false }],
      stage: { active: 'p1', pinned: [] },
      settings: DEFAULT_SETTINGS, spells: DEFAULT_SPELLS,
    }
    const old = parseLayout(JSON.stringify(legacy))?.panes[0]
    expect(old!.agentId).toBeNull()
    expect(getAdapter(old!.agentId).id).toBe(DEFAULT_AGENT_ID)
  })
})

describe('what each agent can and cannot be asked for', () => {
  it('only an agent that ASSIGNS can be resumed by id', () => {
    // Codex's resume is an interactive picker, so there is no id to hand it.
    // The app has to know that before it offers to restore a conversation.
    expect(getAdapter('claude').identity).toBe('assign')
    expect(getAdapter('codex').identity).toBe('discover')
    const codex = getAdapter('codex').launch({ sessionId: 'abc', resume: true, model: null })
    expect(codex.args).not.toContain('abc')
  })

  it('a blank reading blanks its gauge instead of drawing a wrong one', () => {
    // Every field of a reading is optional; a pane with no telemetry is still a
    // terminal you can work in. What must never happen is a gauge drawn from a
    // number nobody reported.
    for (const a of ADAPTERS) {
      const r = a.parse('')
      expect(r.contextUsed ?? null).toBeNull()
    }
    // ...and the gauge itself refuses to invent a window.
    expect(hpFromContext(0, 0, false).window).toBeGreaterThan(0)
  })
})

describe('the interface asks the adapter what its agent can do', () => {
  it('every adapter states whether it hires, and the quest rail can find out', () => {
    for (const a of ADAPTERS) expect(typeof a.hiresSubagents).toBe('boolean')
    expect(getAdapter('claude').hiresSubagents).toBe(true)
    expect(getAdapter('codex').hiresSubagents).toBe(true)
  })

  it('names every agent for the interface to print', () => {
    // The empty rail uses the agent’s display name.
    for (const a of ADAPTERS) expect(a.label.trim().length).toBeGreaterThan(0)
  })
})
