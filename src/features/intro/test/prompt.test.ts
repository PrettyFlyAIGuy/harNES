import { describe, expect, it } from 'vitest'
import { PromptWatch, submits } from '../prompt'
import { StandInShell } from './shell'

/** A shell whose output takes a while to arrive, and somebody at it. */
function rig(o: { question?: boolean; silent?: boolean } = {}) {
  const w = new PromptWatch()
  const pipe: string[] = []
  const shell = new StandInShell((s) => pipe.push(s), o)
  return {
    w, shell, pipe,
    arrive: (n = Infinity) => { for (; n > 0 && pipe.length; n--) w.printed(pipe.shift()!) },
    keys: (s: string) => { w.person(s); shell.send(s) },
  }
}

describe('a prompt with nothing on it', () => {
  it('is known by what the shell says, however it is cut into pieces', () => {
    const text = '\x1b[1m\x1b[7m%\x1b[27m\x1b[1m\x1b[0m     \r \r\r\x1b[0m\x1b[27m\x1b[24m\x1b[J~ % \x1b[K\x1b[?2004h'
    for (let cut = 0; cut <= text.length; cut++) {
      const w = new PromptWatch()
      w.printed(text.slice(0, cut))
      w.printed(text.slice(cut))
      expect([w.empty, w.prompts], `cut at ${cut}`).toEqual([true, 1])
    }
    const w = new PromptWatch()
    for (const c of text) w.printed(c)
    expect([w.empty, w.prompts]).toEqual([true, 1])
  })
  it('is not one while the shell starts, asks, or has never said', () => {
    const r = rig({ question: true })
    expect(r.w.empty).toBe(false)
    r.shell.goOn(); r.arrive()
    expect([r.shell.at, r.w.empty]).toEqual(['asking', false])
    const old = rig({ silent: true })
    old.shell.goOn(); old.arrive()
    expect([old.shell.at, old.w.empty, old.w.prompts]).toEqual(['prompt', false, 0])
  })
  it('one letter typed, or typed and deleted, and it is not empty', () => {
    const r = rig()
    r.shell.goOn(); r.arrive()
    expect(r.w.empty).toBe(true)
    r.keys('c')
    expect(r.w.empty).toBe(false)
    r.w.person('\x7f')
    expect(r.w.empty).toBe(false)
    r.keys('\x03'); r.arrive()
    expect(r.w.empty).toBe(true)
  })
  it('what was typed before the prompt came turns up on it', () => {
    const r = rig()
    r.keys('cla')
    r.shell.goOn(); r.arrive()
    expect([r.shell.line, r.w.empty]).toEqual(['cla', false])
  })
  it('the rest of an unfinished line is not a new prompt', () => {
    const r = rig()
    r.shell.goOn(); r.arrive()
    r.keys("echo 'a\r"); r.arrive()
    expect([r.shell.at, r.w.empty]).toEqual(['prompt', false])
    r.keys("b'\r"); r.shell.goOn(); r.arrive()
    expect(r.w.empty).toBe(true)
  })
  it('a pasted text of several lines is something on the prompt', () => {
    const r = rig()
    r.shell.goOn(); r.arrive()
    r.w.person('\x1b[200~one\rtwo\r\x1b[201~')
    expect(r.w.empty).toBe(false)
  })
  it('text the shell puts there itself counts; a prompt drawn again does not', () => {
    const a = new PromptWatch()
    a.printed('% \x1b[?2004hgit status')
    expect(a.empty).toBe(false)
    const b = new PromptWatch()
    b.printed('% \x1b[?2004h')
    b.printed('\r\x1b[0m\x1b[J~/code % \x1b[K')
    expect(b.empty).toBe(true)
  })
  it('what the terminal answers by itself is nobody typing', () => {
    const r = rig()
    r.shell.goOn(); r.arrive()
    for (const s of ['\x1b[?1;2c', '\x1b[12;40R', '\x1b[I', '\x1b[O', '\x1b]11;rgb:0000/0000/0000\x07']) r.w.person(s)
    expect(r.w.empty).toBe(true)
    r.w.person('\x1b[A')
    expect(r.w.empty).toBe(false)
  })
  it('knows its own line until somebody touches it', () => {
    const r = rig()
    r.shell.goOn(); r.arrive()
    r.w.typed('codex login'); r.shell.send('codex login'); r.arrive()
    expect([r.w.line, r.w.empty]).toEqual(['codex login', false])
    r.keys('\r'); r.shell.goOn(); r.arrive()
    expect([r.shell.ran, r.w.line, r.w.empty]).toEqual([['codex login'], null, true])
  })
  it('what ends a line', () => {
    expect([submits('\r'), submits('\x03'), submits('a'), submits('\x1b[1;1R')]).toEqual([true, true, false, false])
  })
})

it('somebody typing at any moment: harNES never adds to it, answers a question, or meets a program', () => {
  let s = 20261222
  const rnd = (n: number): number => { s = (s * 48271) % 2147483647; return s % n }
  let typed = 0
  for (let run = 0; run < 40_000; run++) {
    const r = rig({ question: run % 3 === 0 })
    const story: string[] = []
    for (let i = 0; i < 30; i++) {
      const what = rnd(10)
      if (what < 3) { const k = "ab'y "[rnd(5)]!; story.push(k); r.keys(k) }
      else if (what === 3) { story.push('RETURN'); r.keys('\r') }
      else if (what === 4 && rnd(3) === 0) { story.push('^C'); r.keys('\x03') }
      else if (what < 7) { story.push('shell'); r.shell.goOn() }
      else if (what < 9) { story.push('arrives'); r.arrive(1 + rnd(3)) }
      // Main waits for quiet first, so nothing is on its way (PROMPT_QUIET_MS).
      else if (r.pipe.length === 0 && r.w.empty) {
        // The moment harNES would write: the shell itself must be waiting, with nothing on it or on its way.
        expect([r.shell.at, r.shell.line, (r.shell as unknown as { open: boolean }).open], story.join(' ')).toEqual(['prompt', '', false])
        story.push('HARNES'); r.w.typed('x login'); r.shell.send('x login'); typed++
      }
    }
    // And whatever happened, an emptied prompt is one it can type on again.
    const settle = (): void => { for (let n = 0; n < 40 && (r.shell.at !== 'prompt' || r.pipe.length); n++) { if (r.shell.at === 'asking') r.keys('n'); r.shell.goOn(); r.arrive() } }
    settle(); r.keys('\x03'); settle()
    if (r.shell.line === '') expect(r.w.empty, `${story.join(' ')} then emptied`).toBe(true)
  }
  expect(typed).toBeGreaterThan(1_000)
})
