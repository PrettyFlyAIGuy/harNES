/** What stands in a prompt box, whose it is, and whether main's picture of it is whole: what a Return harNES presses on its own goes by. */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { boxHoldsOnly, composerState } from '@core/composer'
import { SETTLE_MS, createBoxes } from '../src/main/box'
import { createScreens } from '../src/main/screens'

const real = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/boxes.json'), 'utf8')) as {
  texts: Record<string, string>; boxes: Array<{ agent: string; text: string; holds: boolean; what: string; screen: string }>
}

const codex = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/codexBoxes.json'), 'utf8')) as {
  texts: Record<string, string>; boxes: Array<{ text: string; cols: number; low?: boolean; screen: string }>
}

const renamed = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/renamedBoxes.json'), 'utf8')) as { text: string; boxes: Array<{ what: string; empty: boolean; screen: string }> }

describe('the box holds this text and nothing else', () => {
  it.each(real.boxes.map((b) => [`${b.agent}: ${b.what}`, b] as const))('as really drawn, %s', (_n, b) => {
    expect(boxHoldsOnly(b.agent, b.screen, real.texts[b.text]!)).toBe(b.holds)
  })
  it.each(codex.boxes.map((b) => [`${b.text}, ${b.cols} wide${b.low ? ', in a low pane' : ''}`, b] as const))('harNES’s own messages in Codex: %s', (_n, b) => {
    const text = codex.texts[b.text]!
    expect(composerState('codex', b.screen)).toBe('text')
    expect(boxHoldsOnly('codex', b.screen, text)).toBe(true)
    // Somebody's word after it, another message, or a question above it: no.
    const lines = b.screen.split('\n')
    const last = lines.length - 3
    expect(boxHoldsOnly('codex', lines.map((l, i) => (i === last ? `${l} and` : l)).join('\n'), text)).toBe(false)
    expect(boxHoldsOnly('codex', b.screen, 'x'.repeat(300))).toBe(false)
    expect(boxHoldsOnly('codex', ` Do you want to proceed?\n › 1. Yes\n   2. No\n${b.screen}`, text)).toBe(false)
  })
  it.each(renamed.boxes.map((b) => [`${b.what}, ${b.empty ? 'empty' : 'with a text'}`, b] as const))('a session with a name in Claude Code: %s', (_n, b) => {
    expect(composerState('claude', b.screen)).toBe(b.empty ? 'empty' : 'text')
    expect(boxHoldsOnly('claude', b.screen, renamed.text)).toBe(!b.empty)
    expect(boxHoldsOnly('claude', b.screen, 'Keep going')).toBe(false)
    expect(boxHoldsOnly('claude', ` Do you want to proceed?\n ❯ 1. Yes\n   2. No\n${b.screen}`, renamed.text)).toBe(false)
  })
  it('what the message itself says is no question; the same words outside the box are', () => {
    const rule = '─'.repeat(60)
    const text = 'WATCH FINDINGS\nDid you approve the new address?\nDo you want to proceed with it?\n1. The title is missing.'
    const box = [rule, ...text.split('\n').map((l, i) => (i ? `  ${l}` : `› ${l}`)), rule, '  GPT-6.2-Sol default'].join('\n')
    expect(boxHoldsOnly('codex', box, text)).toBe(true)
    expect(boxHoldsOnly('codex', `Do you want to proceed?\n${box}`, text)).toBe(false)
    // A choice list drawn between two rules is not a box that holds a message.
    const list = [rule, '› 1. Yes', '  2. No', rule, '  enter to confirm'].join('\n')
    expect(composerState('codex', list)).toBe('none')
    expect(boxHoldsOnly('codex', list, text)).toBe(false)
  })
  it('not when it cannot be read to its end, or something stands before it', () => {
    const rule = '─'.repeat(30)
    expect(boxHoldsOnly('claude', `${rule}\n❯ hello there\n${rule}`, 'hello there')).toBe(true)
    expect(boxHoldsOnly('claude', `${rule}\n❯ hello there`, 'hello there')).toBe(false)
    expect(boxHoldsOnly('claude', `${rule}\n❯ run the tests hello there\n${rule}`, 'hello there')).toBe(false)
    expect(boxHoldsOnly('claude', `${rule}\n❯ [Pasted text #1 +4 lines] [Pasted text #2 +4 lines]\n${rule}`, 'a\n'.repeat(9))).toBe(false)
  })
})

describe('whose it is', () => {
  const rule = '─'.repeat(30)
  const box = (t: string) => `${rule}\n❯ ${t}\n${rule}`
  it('nobody’s, while no key has gone in since the box was seen empty', () => {
    const b = createBoxes()
    expect(b.nobodys('a', null)).toBe(false)
    b.shown('a', 'claude', box(''), null, 1_000)
    b.shown('a', 'claude', box('run the tests'), null, 2_000)
    expect(composerState('claude', box('run the tests'))).toBe('text')
    expect(b.nobodys('a', null)).toBe(true)
    expect(b.nobodys('a', 1_500)).toBe(false)
    b.forget('a')
    expect(b.nobodys('a', null)).toBe(false)
  })
  it('an empty box right after a key says nothing: the key may not be drawn yet', () => {
    const b = createBoxes()
    b.shown('a', 'claude', box(''), 1_000, 1_000 + SETTLE_MS - 1)
    expect(b.nobodys('a', 1_000)).toBe(false)
    b.shown('a', 'claude', box(''), 1_000, 1_000 + SETTLE_MS)
    expect(b.nobodys('a', 1_000)).toBe(true)
  })
  it('a half-written line under a question stays its owner’s after the question got its Return', () => {
    const b = createBoxes()
    b.shown('a', 'claude', box(''), null, 1_000)
    // Typed at 2 s; the question comes over it; Return answers that at 9 s; the line is back at 20 s.
    b.shown('a', 'claude', ' Do you want to proceed?\n ❯ 1. Yes\n   2. No', 9_000, 15_000)
    b.shown('a', 'claude', box('and then the'), 9_000, 20_000)
    expect(b.nobodys('a', 9_000)).toBe(false)
  })
})

describe('a line of harNES’s own', () => {
  const rule = '─'.repeat(30)
  const box = (t: string) => `${rule}\n❯ ${t}\n${rule}`
  it('is there from its paste until its Return, or until the box is seen empty', () => {
    const b = createBoxes()
    b.own('a', true, 1_000)
    expect(b.holdsOwn('a')).toBe(true)
    // Not drawn yet: this empty box is the one from before the paste.
    b.shown('a', 'claude', box(''), 1_000, 1_100)
    b.shown('a', 'claude', box('harNES keep-alive'), 1_000, 5_000)
    expect(b.holdsOwn('a')).toBe(true)
    b.shown('a', 'claude', box(''), 6_000, 6_000 + SETTLE_MS)
    expect(b.holdsOwn('a')).toBe(false)
    b.own('a', true, 9_000)
    b.own('a', false, 9_100)
    expect(b.holdsOwn('a')).toBe(false)
  })
  it('an old one above the box is not the one in it', () => {
    expect(boxHoldsOnly('claude', `❯ hello there\n${box('fix the login')}`, 'hello there')).toBe(false)
  })
})

describe('the picture is whole', () => {
  it('only when the window has parsed the last output that was sent to it', () => {
    const s = createScreens()
    expect(s.printed('a', 0)).toBe(1)
    s.reported('a', 1)
    expect(s.current('a')).toBe(true)
    // The question goes out while the report of what came before it is on its way back.
    expect(s.printed('a', 100)).toBe(2)
    s.reported('a', 1)
    expect(s.current('a')).toBe(false)
    // Recent all the same: the pane is not blind.
    expect(s.live('a', 5_000)).toBe(true)
    s.reported('a', 2)
    expect(s.current('a')).toBe(true)
  })
  it('a window that has started over and parsed nothing yet is taken at its word', () => {
    const s = createScreens()
    s.printed('a', 0)
    s.reset()
    expect(s.current('a')).toBe(false)
    s.reported('a')
    expect(s.current('a')).toBe(true)
  })
})
