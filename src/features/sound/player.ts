/**
 * Plays the cue files in Web Audio. Each file is decoded once, the first time
 * its cue plays, and kept as an AudioBuffer. Nothing here throws: a missing
 * audio device, a refused context or a file that will not decode means no sound,
 * never a crash. See core.ts for the volume scale and the rules.
 */

import { volumeGain, type Cue } from './core'
import { CUE_FILES } from './assets'

let ctx: AudioContext | null = null
const buffers = new Map<Cue, Promise<AudioBuffer | null>>()

function context(): AudioContext | null {
  if (ctx) return ctx
  try {
    const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!Ctor) return null
    ctx = new Ctor()
  } catch {
    ctx = null
  }
  return ctx
}

/** A data: URL's bytes, or (in the dev server, where an asset may be a URL) the fetched file's. */
export async function bytesOf(url: string): Promise<ArrayBuffer> {
  const m = /^data:[^,]*;base64,/.exec(url)
  if (m) {
    const bin = atob(url.slice(m[0].length))
    const out = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
    return out.buffer
  }
  const res = await fetch(url)
  return res.arrayBuffer()
}

function buffer(ac: AudioContext, cue: Cue): Promise<AudioBuffer | null> {
  let b = buffers.get(cue)
  if (!b) {
    b = bytesOf(CUE_FILES[cue])
      .then((bytes) => ac.decodeAudioData(bytes))
      .catch(() => {
        // Let a later play try again rather than staying silent for the run.
        buffers.delete(cue)
        return null
      })
    buffers.set(cue, b)
  }
  return b
}

/** Play a cue now, at a volume from 0 to 100. Never throws: a sound is never worth a crash. */
export function playCue(cue: Cue, volume: number): void {
  const gain = volumeGain(volume)
  if (gain <= 0) return
  const ac = context()
  if (!ac) return
  try {
    if (ac.state === 'suspended') void ac.resume().catch(() => {})
  } catch {
    // A closed context: decoding below fails quietly too.
  }
  void buffer(ac, cue).then((buf) => {
    if (!buf) return
    try {
      const g = ac.createGain()
      g.gain.value = gain
      g.connect(ac.destination)
      const src = ac.createBufferSource()
      src.buffer = buf
      src.connect(g)
      src.onended = () => { src.disconnect(); g.disconnect() }
      src.start()
    } catch {
      // A refused or closed audio device: the board still says it.
    }
  }).catch(() => {})
}
