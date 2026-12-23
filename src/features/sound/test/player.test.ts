import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { CUES, volumeGain } from '../core'
import { CUE_FILES } from '../assets'
import { bytesOf } from '../player'

const flush = () => new Promise((r) => setTimeout(r, 0))
const assets = path.join(path.dirname(fileURLToPath(import.meta.url)), '../assets')
describe('the cue files', () => {
  it('every cue has its file, Ogg, small', () => {
    for (const cue of CUES) {
      const file = path.join(assets, `${cue}.ogg`)
      expect(fs.existsSync(file), cue).toBe(true)
      expect(fs.statSync(file).size, cue).toBeLessThan(16_000)
      expect(fs.readFileSync(file).subarray(0, 4).toString('latin1')).toBe('OggS')
    }
  })
  it('the bundle carries each file as it is on disk: files.generated.ts is up to date', async () => {
    for (const cue of CUES) {
      expect(CUE_FILES[cue]).toMatch(/^data:audio\/ogg;base64,/)
      const bytes = new Uint8Array(await bytesOf(CUE_FILES[cue]))
      expect(Buffer.from(bytes).equals(fs.readFileSync(path.join(assets, `${cue}.ogg`))), `${cue}: re-run assets/encode.sh --regen`).toBe(true)
    }
  })
})

/** A stand-in AudioContext that records what is played and how loud. */
function fakeAudio(over: { decode?: () => Promise<unknown>; start?: () => void; ctor?: () => void } = {}) {
  const played: Array<{ buffer: unknown; gain: number }> = []
  const decodes = vi.fn(over.decode ?? (async () => ({ duration: 0.5 })))
  class Fake {
    state = 'running'
    destination = {}
    constructor() { over.ctor?.() }
    resume = async () => {}
    decodeAudioData = decodes
    createGain() { return { gain: { value: 1 }, connect: () => {}, disconnect: () => {} } }
    createBufferSource() {
      const src = {
        buffer: null as unknown, onended: null as unknown, out: null as { gain: { value: number } } | null,
        connect(g: { gain: { value: number } }) { src.out = g },
        disconnect: () => {},
        start: () => { over.start?.(); played.push({ buffer: src.buffer, gain: src.out!.gain.value }) },
      }
      return src
    }
  }
  return { Fake, played, decodes }
}

describe('playing', () => {
  beforeEach(() => { vi.resetModules() })
  afterEach(() => { delete (globalThis as { window?: unknown }).window })
  const load = async (Fake: unknown) => {
    (globalThis as { window?: unknown }).window = { AudioContext: Fake }
    return import('../player')
  }

  it('plays the decoded file at the volume setting, decoding each file once', async () => {
    const a = fakeAudio()
    const { playCue } = await load(a.Fake)
    playCue('asked', 25)
    await flush()
    playCue('asked', 100)
    await flush()
    expect(a.played.map((p) => p.gain)).toEqual([volumeGain(25), volumeGain(100)])
    expect(a.decodes).toHaveBeenCalledTimes(1)
  })
  it('volume 0 plays nothing and opens no audio device', async () => {
    const ctor = vi.fn()
    const a = fakeAudio({ ctor })
    const { playCue } = await load(a.Fake)
    playCue('failed', 0)
    await flush()
    expect(ctor).not.toHaveBeenCalled()
    expect(a.played).toEqual([])
  })
  it('never throws: no Web Audio, a refused device, a file that will not decode, a failed start', async () => {
    const none = await load(undefined)
    expect(() => none.playCue('done', 50)).not.toThrow()
    vi.resetModules()
    const refused = await load(fakeAudio({ ctor: () => { throw new Error('no device') } }).Fake)
    expect(() => refused.playCue('done', 50)).not.toThrow()
    vi.resetModules()
    const bad = fakeAudio({ decode: async () => { throw new Error('bad file') } })
    const undecodable = await load(bad.Fake)
    expect(() => undecodable.playCue('done', 50)).not.toThrow()
    await flush()
    expect(bad.played).toEqual([])
    // A failed decode is tried again next time, not remembered as silence.
    undecodable.playCue('done', 50)
    await flush()
    expect(bad.decodes).toHaveBeenCalledTimes(2)
    vi.resetModules()
    const stuck = await load(fakeAudio({ start: () => { throw new Error('closed') } }).Fake)
    expect(() => stuck.playCue('done', 50)).not.toThrow()
    await flush()
  })
})
