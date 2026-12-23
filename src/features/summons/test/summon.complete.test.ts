/**
 * After the summon (live test 2026-12-04, issues 6 and 7).
 *
 * SUMMON COMPLETE names who joined, says in one line what a summon is for and
 * what to do next, by the duo's own agents, and goes by itself. The partner
 * opens beside the pane that called, which keeps the stage and the keys.
 */

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { SUMMONED_MS, summonedWords, taskHint } from '../core'
import { SummonComplete, cellsLeft } from '../ui/SummonComplete'

const root = path.resolve(__dirname, '../../../..')
const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8')

describe('what SUMMON COMPLETE says', () => {
  it('names the duo by its own agents, the right way round', () => {
    const w = summonedWords('Claude', 'Codex')
    expect(w.title).toBe('SUMMON COMPLETE')
    expect(w.joined).toBe('CODEX JOINED THE PARTY!')
    expect(w.line).toBe(
      "Codex will review Claude's work independently. Write a TASK and a CHECK in the quest log, then START. ⌘L sends Claude's last reply to Codex.",
    )
    const back = summonedWords('Codex', 'Claude')
    expect(back.joined).toBe('CLAUDE JOINED THE PARTY!')
    expect(back.line).toContain("Claude will review Codex's work")
    expect(back.line).toContain("⌘L sends Codex's last reply to Claude.")
  })

  it('no agent name is written into the words themselves', () => {
    const w = summonedWords('Dev', 'Qa')
    for (const s of [w.joined, w.line]) expect(s).not.toMatch(/claude|codex/i)
    expect(taskHint('Dev', 'Qa')).not.toMatch(/claude|codex/i)
  })

  it('keeps the house rules: no middle dot between words', () => {
    const w = summonedWords('Claude', 'Codex')
    for (const s of [w.title, w.joined, w.line, taskHint('Claude', 'Codex')]) expect(s).not.toContain('·')
  })

  it('the TASK box carries the short form', () => {
    expect(taskHint('Claude', 'Codex')).toBe('What Claude should do. Codex reviews it.')
  })
})

describe('its countdown', () => {
  it('lights whole cells, all of them at the start and none at the end', () => {
    expect(cellsLeft(SUMMONED_MS)).toBe(10)
    expect(cellsLeft(SUMMONED_MS / 2)).toBe(5)
    expect(cellsLeft(1)).toBe(1)
    expect(cellsLeft(0)).toBe(0)
    expect(cellsLeft(-50)).toBe(0)
  })
  it('stays a few seconds, long enough to read once and then some', () => {
    expect(SUMMONED_MS).toBeGreaterThanOrEqual(5_000)
    expect(SUMMONED_MS).toBeLessThanOrEqual(12_000)
  })
})

describe('the box', () => {
  beforeAll(() => vi.stubGlobal('CSS', { escape: (s: string) => s }))
  afterAll(() => vi.unstubAllGlobals())
  const html = () => renderToStaticMarkup(createElement(SummonComplete, {
    paneId: 'p1', label: 'A', qaAgent: 'codex', dev: 'Claude', qa: 'Codex', onDone: () => {},
  }))

  it('draws the title, who joined and the line, with ⌘ drawn rather than typed', () => {
    const h = html()
    expect(h).toContain('SUMMON COMPLETE')
    expect(h).toContain('CODEX JOINED THE PARTY!')
    expect(h).toContain('class="cmdkey"')
    expect(h).not.toContain('⌘')
    expect(h).toContain('class="sm-done sg-A"')
  })

  it('takes nothing from the keyboard: nothing in it is a tab stop or autofocused', () => {
    const h = html()
    expect(h).not.toMatch(/autofocus/i)
    expect(h).toContain('tabindex="-1"')
  })

  it('has no left-edge accent bar: its frame goes all the way round', () => {
    const css = read('src/features/summons/styles.css')
    const block = /\.sm-done \{[^}]*\}/.exec(css)![0]
    expect(block).not.toMatch(/border-left\s*:/)
    expect(block).toMatch(/border:\s*2px solid/)
  })
})

describe('the partner opens beside', () => {
  it('a summon asks for a pane that does not take the stage', () => {
    expect(read('src/features/summons/main.ts')).toMatch(/host\.createSession\([^)]*\{[^}]*beside: true/s)
  })
  it('only the active pane takes the keyboard when its terminal mounts', () => {
    expect(read('src/renderer/components/Stage.tsx')).toMatch(/if \(!pinned\) held\.term\.focus\(\)/)
  })
})
