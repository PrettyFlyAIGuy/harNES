/** REVIEW: opening a RESULT that could not be read must not count as having read it (helpers and commands already hold to this). */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { campsFor } from '../renderer'
import type { HiredJob } from '../core'

afterEach(() => vi.unstubAllGlobals())
describe('RESULT on a job whose record could not be read', () => {
  it('leaves it needing you', async () => {
    const calls: unknown[] = []
    vi.stubGlobal('window', { harnes: { hiredSeen: async (...a: unknown[]) => void calls.push(a), hiredReport: async () => ({ text: null, file: null, asked: null, status: 'not-found' }) } })
    const j = { id: 'j1', key: 'hired||j1', attempt: 'turn:1', paneId: 'p1', task: 'Count ferns', state: 'failed', startedAt: 1, finishedAt: 2, file: '', model: null, provider: null, effort: null, lastCommand: null, answer: null, prompt: null, route: 'launch' } as unknown as HiredJob
    const camp = campsFor([j], new Map([['j1', j]]), null)[0]!
    const got = await camp.report(camp.mercs[0]!)
    expect(got).toMatchObject({ text: null, status: 'not-found' })
    expect(calls).toEqual([])
  })
})
