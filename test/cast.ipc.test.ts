/**
 * WHERE A SPELL MAY GO, and what is said when it may not.
 * Through main's own handler, which every way in ends at: the bar, ⌘1 to 6, the book.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CH } from '@shared/ipc'
import { createBoard } from '../src/main/board'
import { registerPanesIpc, type PanesIpcDeps } from '../src/main/ipc/panes'
import type { Lifecycle } from '../src/main/lifecycle'
import type { Pane } from '../src/main/panes'
import { createPrefs } from '../src/main/prefs'
import { makePane } from './helpers/pane'

function castHarness(list: Pane[]) {
  const handlers = new Map<string, (e: unknown, ...a: unknown[]) => unknown>()
  const add = (c: string, fn: (e: unknown, ...a: unknown[]) => unknown) => void handlers.set(c, fn)
  const prefs = createPrefs({})
  const life = { createSession: vi.fn(), createTerminal: vi.fn(), eject: vi.fn(), markPrompt: vi.fn(), standby: {}, wakeVisible: vi.fn() } as unknown as Lifecycle
  const writes: Array<[string, string]> = []
  const h = { refuse: false, current: true, live: true, writes, prefs, life, deps: null as unknown as PanesIpcDeps, call: (c: string, ...a: unknown[]) => handlers.get(c)!({}, ...a) }
  h.deps = {
    panes: new Map(list.map((p) => [p.id, p])), board: createBoard(), prefs, life,
    writePty: (id: string, data: string) => { if (h.refuse) return false; writes.push([id, data]); return true },
    resizePty: vi.fn(), ackOutput: vi.fn(), outputReady: vi.fn(), paintDemo: vi.fn(), sendOutput: vi.fn(),
    groups: () => [], readTail: async () => '', revealPath: vi.fn(), push: vi.fn(), cast: vi.fn(),
    screenCurrent: () => h.current, screenLive: () => h.live,
  } as unknown as PanesIpcDeps
  registerPanesIpc({ handle: add, on: add } as never, h.deps)
  return h
}

const EMPTY = '●  done\n\n────────────────────\n❯ \n────────────────────\n  ? for shortcuts'
const holding = (text: string) => `────────────────────\n❯ ${text}\n────────────────────\n  ? for shortcuts`
const MENU = 'Do you want to proceed?\n❯ 1. Yes\n  2. No\n\nEnter to confirm · Esc to cancel'
/** A permission prompt that prints no key hint. */
const QUESTION = 'Bash(rm -r fern)\nDo you want to proceed?\n❯ 1. Yes\n  2. No'
const GO = { id: 'go', name: 'CONTINUE', school: 'ACT', detail: '', prompt: 'Keep going.', submit: true }
const LOOK = { id: 'look', name: 'REVIEW', school: 'INSPECT', detail: '', prompt: 'Review the ferns.\n\nThen the moss.', submit: false }

const setup = (over: Partial<Pane> = {}) => {
  const p = makePane({ id: 'a', slot: 3, buffer: EMPTY, ...over })
  const h = castHarness([p])
  h.prefs.setSpells([GO, LOOK])
  const typed = () => h.writes.map((w) => w[1])
  /** Cast, let the pane show the text, and let the time a send waits pass. */
  const cast = async (id: string, opts?: { send?: boolean }, meanwhile: () => void = () => { p.buffer = holding('Keep going.') }) => {
    const r = h.call(CH.castSpell, 'a', id, opts) as Promise<unknown>
    await vi.advanceTimersByTimeAsync(10)
    meanwhile()
    await vi.advanceTimersByTimeAsync(20_000)
    return r
  }
  return { p, h, typed, cast }
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('a plain terminal', () => {
  it('gets nothing, from any way in, and is told why', async () => {
    const { cast, typed, h } = setup({ kind: 'shell', running: null })
    for (const id of ['go', 'look']) expect(await cast(id)).toEqual({ ok: false, why: 'no-pane', say: 'Select an agent pane to cast.' })
    expect(typed()).toEqual([])
    expect(h.life.markPrompt).not.toHaveBeenCalled()
  })
  it('with an agent running in it is an agent\'s pane, by a paste a shell would not run; with no prompt box in sight, nothing', async () => {
    const live = setup({ kind: 'shell', running: 'claude' })
    expect(await live.cast('look', undefined, () => {})).toMatchObject({ ok: true })
    expect(live.typed()[0]).toMatch(/^\u001b\[200~.*\u001b\[201~$/s)
    const left = setup({ kind: 'shell', running: 'claude', buffer: '~/fern % ' })
    expect(await left.cast('go')).toMatchObject({ ok: false, why: 'failed' })
    expect(left.typed()).toEqual([])
  })
})

describe('a pane that is asking something', () => {
  it.each([['a menu', MENU], ['a permission question with no key hint', QUESTION]])('%s: no spell is typed, sending or not', async (_n, buffer) => {
    for (const id of ['go', 'look']) {
      const { cast, typed } = setup({ buffer })
      expect(await cast(id, undefined, () => {})).toEqual({ ok: false, why: 'menu', say: 'P3 is waiting for an answer. Answer it first.' })
      expect(typed()).toEqual([])
    }
  })
  it('a menu that opens between the text and Return: Return is never pressed', async () => {
    const { cast, typed, h, p } = setup()
    const r = await cast('go', undefined, () => { p.buffer = MENU })
    expect(r).toMatchObject({ ok: true, sent: false })
    expect(typed()).toEqual(['Keep going.'])
    expect(h.life.markPrompt).not.toHaveBeenCalled()
  })
})

describe('a question harNES has not seen yet', () => {
  it('that comes between the key press and the write: nothing is typed', async () => {
    for (const id of ['go', 'look']) {
      const { h, p, typed } = setup()
      // The agent has printed; the window's picture of it is on its way.
      h.current = false
      const r = h.call(CH.castSpell, 'a', id) as Promise<unknown>
      await vi.advanceTimersByTimeAsync(120)
      expect(typed()).toEqual([])
      p.buffer = QUESTION
      h.current = true
      await vi.advanceTimersByTimeAsync(20_000)
      expect(await r).toMatchObject({ ok: false, why: 'menu' })
      expect(typed()).toEqual([])
    }
  })
  it('that comes between the text and Return: Return waits for the picture, and is not pressed', async () => {
    const { h, p, typed } = setup()
    const r = h.call(CH.castSpell, 'a', 'go') as Promise<unknown>
    await vi.advanceTimersByTimeAsync(10)
    p.buffer = holding('Keep going.')
    h.current = false
    await vi.advanceTimersByTimeAsync(400)
    p.buffer = QUESTION
    h.current = true
    await vi.advanceTimersByTimeAsync(20_000)
    expect(await r).toMatchObject({ ok: true, sent: false })
    expect(typed()).toEqual(['Keep going.'])
  })
  it('a screen that cannot be read: nothing is typed', async () => {
    const { h, typed } = setup()
    h.current = false
    h.live = false
    const r = h.call(CH.castSpell, 'a', 'look') as Promise<unknown>
    await vi.advanceTimersByTimeAsync(20_000)
    expect(await r).toMatchObject({ ok: false, why: 'failed' })
    expect(typed()).toEqual([])
  })
  it('that only the card knows of (HELP): nothing is typed, unless an empty prompt box is in sight', async () => {
    const help = { triaged: { status: 'needs-you', needsReason: 'asked' } } as Partial<Pane>
    const unseen = setup({ ...help, buffer: '  Allow the ferns to be moved\n  (y/n)' })
    expect(await unseen.cast('look')).toMatchObject({ ok: false, why: 'menu' })
    expect(unseen.typed()).toEqual([])
    // "Shall I go on?" over an empty box: a prompt answers it, and nothing can be approved by one.
    const asked = setup(help)
    expect(await asked.cast('go')).toMatchObject({ ok: true, sent: true })
    // Finished or failed is not a question.
    expect(await setup({ triaged: { status: 'needs-you', needsReason: 'done' } } as Partial<Pane>).cast('look')).toMatchObject({ ok: true })
  })
})

describe('two spells in a row', () => {
  it('do not run together: a space goes between them', async () => {
    const { cast, typed, p } = setup()
    await cast('look', undefined, () => { p.buffer = holding('Then the moss.') })
    await cast('look')
    expect(typed()).toEqual(['Review the ferns.\n\nThen the moss.', ' Review the ferns.\n\nThen the moss.'])
  })
  it('a box seen empty gets none, whatever was typed there before', async () => {
    const { cast, typed } = setup({ draftAt: 5 })
    await cast('look')
    expect(typed()[0]).toMatch(/^Review/)
  })
  it('the second one sending is asked about, like any unsent text', async () => {
    const { cast } = setup()
    await cast('look', undefined, () => {})
    expect(await cast('go')).toMatchObject({ ok: false, why: 'draft' })
  })
})

describe('unsent text in the box', () => {
  it('a sending spell inserts nothing and asks', async () => {
    const { cast, typed } = setup({ draftAt: 5 })
    expect(await cast('go')).toEqual({ ok: false, why: 'draft', say: 'This pane has unsent text.' })
    expect(typed()).toEqual([])
  })
  it('INSERT WITHOUT SENDING types it and presses nothing', async () => {
    const { cast, typed, h } = setup({ draftAt: 5 })
    expect(await cast('go', { send: false })).toEqual({ ok: true, sent: false })
    expect(typed()).toEqual(['Keep going.'])
    expect(h.life.markPrompt).not.toHaveBeenCalled()
  })
  it('a spell that only types adds to it, as before', async () => {
    const { cast, p } = setup({ draftAt: 5 })
    expect(await cast('look')).toEqual({ ok: true, sent: false })
    expect(p.draftAt).toBe(5)
  })
  it('what a spell leaves unsent is stamped by the clock drafts are timed by', async () => {
    const { p, cast } = setup()
    const { steadyNow } = await import('@core/steadyClock')
    steadyNow()
    vi.setSystemTime(Date.now() - 2 * 3_600_000)
    const before = steadyNow()
    await cast('look')
    expect(p.draftAt!).toBeGreaterThanOrEqual(before)
  })
})

describe('a paste of the owner\'s own', () => {
  it('of several lines is unsent text, though it holds line breaks', async () => {
    const { h, p, cast, typed } = setup()
    h.call(CH.write, 'a', '\u001b[200~half a\rthought\u001b[201~')
    expect(h.life.markPrompt).not.toHaveBeenCalled()
    expect(p.draftAt).not.toBeNull()
    typed().length = 0
    expect(await cast('go')).toMatchObject({ ok: false, why: 'draft' })
    h.call(CH.write, 'a', '\r')
    expect(h.life.markPrompt).toHaveBeenCalledWith('a')
  })
})

describe('sending', () => {
  it('Return goes by itself, once the end of the prompt can be seen, and only then is it sent', async () => {
    const { h, p, typed } = setup()
    const r = h.call(CH.castSpell, 'a', 'go') as Promise<unknown>
    await vi.advanceTimersByTimeAsync(3_000)
    expect(typed()).toEqual(['Keep going.'])
    p.buffer = holding('Keep going.')
    await vi.advanceTimersByTimeAsync(2_000)
    expect(await r).toEqual({ ok: true, sent: true })
    expect(typed()).toEqual(['Keep going.', '\r'])
    expect(h.life.markPrompt).toHaveBeenCalledWith('a')
  })
  it('never seen to arrive: left on the line, and said so', async () => {
    const { cast, typed } = setup()
    expect(await cast('go', undefined, () => {})).toMatchObject({ ok: true, sent: false, say: expect.stringContaining('not sent') })
    expect(typed()).toEqual(['Keep going.'])
  })
  it('the owner typed meanwhile: their line is not sent for them', async () => {
    const { cast, typed, p } = setup()
    const r = await cast('go', undefined, () => { p.buffer = holding('Keep going. but'); p.ownerInputs = (p.ownerInputs ?? 0) + 1 })
    expect(r).toMatchObject({ ok: true, sent: false })
    expect(typed()).toEqual(['Keep going.'])
  })
})

describe('the result is what happened', () => {
  it('a write the terminal refused is a failure', async () => {
    const { cast, h, p } = setup()
    h.refuse = true
    expect(await cast('look')).toEqual({ ok: false, why: 'failed', say: "Couldn't insert the prompt. Check the pane." })
    expect(p.draftAt).toBeNull()
    expect(h.deps.cast).not.toHaveBeenCalled()
  })
  it('a pane or a spell that is gone is one too', async () => {
    const { h, cast } = setup()
    expect(await h.call(CH.castSpell, 'nope', 'go')).toMatchObject({ ok: false, why: 'no-pane' })
    expect(await cast('nothing')).toMatchObject({ ok: false, why: 'failed' })
  })
  it('a second press while the first is still going in is not cast on top of it', async () => {
    const { h, typed, p } = setup()
    const first = h.call(CH.castSpell, 'a', 'go') as Promise<unknown>
    expect(await h.call(CH.castSpell, 'a', 'go')).toMatchObject({ ok: false, why: 'busy' })
    p.buffer = holding('Keep going.')
    await vi.advanceTimersByTimeAsync(5_000)
    expect(await first).toMatchObject({ sent: true })
    expect(typed()).toEqual(['Keep going.', '\r'])
  })
})

describe('line breaks', () => {
  it('are kept: typed for Claude, pasted for Codex, and neither is a Return', async () => {
    const claude = setup()
    await claude.cast('look')
    expect(claude.typed()).toEqual(['Review the ferns.\n\nThen the moss.'])
    const codex = setup({ agentId: 'codex', buffer: '› Ask Codex to do anything\n  gpt-6.2' })
    await codex.cast('look')
    expect(codex.typed()).toEqual(['\u001b[200~Review the ferns.\r\rThen the moss.\u001b[201~'])
  })
})

describe('a line harNES left unsent in the box', () => {
  it('keeps out a spell that sends, which would send both; one that only goes on the line is let in', async () => {
    const { h, cast, typed } = setup()
    h.deps.boxHoldsOwn = () => true
    expect(await cast('go')).toEqual({ ok: false, why: 'draft', say: 'This pane has unsent text.' })
    expect(typed()).toEqual([])
    expect(await cast('look')).toMatchObject({ ok: true, sent: false })
  })
})

describe('a spell whose own words read like a question', () => {
  const OWN = { ...GO, id: 'own', prompt: '1. Read the README\n2. Approve the change if the tests pass.\nDo you want to proceed? Yes.' }
  const inBox = holding(OWN.prompt.split('\n').join('\n  '))
  it('is sent; a question beside it still stops it', async () => {
    const sent = setup()
    sent.h.prefs.setSpells([OWN])
    expect(await sent.cast('own', undefined, () => { sent.p.buffer = inBox })).toEqual({ ok: true, sent: true })
    expect(sent.typed().at(-1)).toBe('\r')
    for (const screen of [`${QUESTION}\n${inBox}`, QUESTION]) {
      const asked = setup()
      asked.h.prefs.setSpells([OWN])
      expect(await asked.cast('own', undefined, () => { asked.p.buffer = screen })).toMatchObject({ sent: false, say: expect.stringContaining('asked something first') })
      expect(asked.typed()).not.toContain('\r')
    }
  })
  it('and not while only part of it is there', async () => {
    const { h, p, cast, typed } = setup()
    h.prefs.setSpells([OWN])
    await cast('own', undefined, () => { p.buffer = holding('1. Read the README') })
    expect(typed()).not.toContain('\r')
  })
})
