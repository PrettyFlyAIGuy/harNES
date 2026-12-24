/** ⌘Q IS NEVER STUCK (2026-12-23): anything that threw while the quit question was prepared left harNES deaf to every later quit. */
import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { createQuitGate, type QuitGateDeps } from '../src/main/quitGate'

const settled = () => new Promise((r) => setTimeout(r, 0))
const gate = (o: Partial<QuitGateDeps> = {}) => {
  const d = { ask: vi.fn(async () => false), plain: vi.fn(async () => false), quit: vi.fn(), failed: vi.fn(), ...o }
  return { d, g: createQuitGate(d) }
}

describe('a fault before the question', () => {
  // As confirmQuit prepares it, in order: each of these can throw, at once or later.
  const steps = ['freshHelperReadings', 'statusTick', 'revisions.publish', 'agentQuitReason', 'helperQuitReasons', 'features.quitReasons', 'showMessageBox']
  it.each(steps.flatMap((s) => [[s, 'at once'], [s, 'later']]))('%s throws, %s: the plain question; a no, and the next ⌘Q asks as ever', async (bad, when) => {
    let broken = true
    const ran: string[] = []
    const prepare = async (): Promise<boolean> => {
      for (const s of steps) {
        ran.push(s)
        if (when === 'later') await settled()
        if (s === bad && broken) { broken = false; throw new Error(s) }
      }
      return true
    }
    const { d, g } = gate({ ask: vi.fn(prepare) })
    g.request()
    for (let i = 0; i < 12; i++) await settled()
    expect(ran.at(-1)).toBe(bad)
    expect(d.failed).toHaveBeenCalledWith('ask', expect.any(Error))
    expect(d.plain).toHaveBeenCalledTimes(1)
    expect(d.quit).not.toHaveBeenCalled()
    g.request()
    for (let i = 0; i < 12; i++) await settled()
    expect(d.ask).toHaveBeenCalledTimes(2)
    expect(d.quit).toHaveBeenCalledTimes(1)
  })
  it('thrown before there is even a promise: the same', async () => {
    const { d, g } = gate({ ask: vi.fn(() => { throw new Error('x') }) })
    g.request(); await settled(); g.request(); await settled()
    expect(d.plain).toHaveBeenCalledTimes(2)
  })
  it('the plain one said yes to: it quits', async () => { const { d, g } = gate({ ask: async () => { throw new Error('x') }, plain: async () => true }); g.request(); await settled(); expect(d.quit).toHaveBeenCalledTimes(1) })
  it('the plain one cannot be asked either: it quits', async () => { const { d, g } = gate({ ask: async () => { throw new Error('x') }, plain: async () => { throw new Error('y') } }); g.request(); await settled(); expect(d.quit).toHaveBeenCalledTimes(1) })
  it('the quit itself throws: the next ⌘Q tries again', async () => { const { d, g } = gate({ ask: async () => true, quit: vi.fn(() => { throw new Error('z') }) }); g.request(); await settled(); g.request(); await settled(); expect(d.quit).toHaveBeenCalledTimes(2) })
})

describe('one at a time', () => {
  it('⌘Q again while it asks, or once it is quitting: nothing more', async () => {
    let say!: (go: boolean) => void
    const { d, g } = gate({ ask: vi.fn(() => new Promise<boolean>((r) => { say = r })) })
    g.request(); g.request(); await settled()
    expect(d.ask).toHaveBeenCalledTimes(1)
    say(true); await settled(); g.request(); await settled()
    expect(d.ask).toHaveBeenCalledTimes(1)
    expect(d.quit).toHaveBeenCalledTimes(1)
  })
  it.each(['before', 'after'])('the Mac logs out over an open question: it closes, and the log-out, heard %s it has closed, is asked about afresh', async (order) => {
    let n = 0
    const ask = vi.fn((closed: AbortSignal) => (++n > 1 ? Promise.resolve(true) : new Promise<boolean>((r) => closed.addEventListener('abort', () => setTimeout(() => r(false), 5)))))
    const { d, g } = gate({ ask })
    g.request(); await settled()
    g.macEnds()
    if (order === 'after') await new Promise((r) => setTimeout(r, 20))
    g.request()
    await new Promise((r) => setTimeout(r, 30))
    expect(ask).toHaveBeenCalledTimes(2)
    expect(d.quit).toHaveBeenCalledTimes(1)
  })
  it('the Mac ends with no question open: nothing to close', () => expect(() => gate().g.macEnds()).not.toThrow())
})

it('main: every quit goes through it, and nothing else holds one back', () => {
  const main = readFileSync(new URL('../src/main/index.ts', import.meta.url), 'utf8')
  expect(main).toMatch(/app\.on\('before-quit', \(e\) => \{\n {2}e\.preventDefault\(\)\n {2}quitGate\.request\(\)\n\}\)/)
  expect(main).toContain('ask: confirmQuit')
  expect(main).not.toMatch(/\bquitting = /)
})
