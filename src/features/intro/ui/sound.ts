/**
 * THE INTRO'S SOUNDS, made on the spot from oscillators and noise. None is a file,
 * and none plays before the person has pressed something or while CONFIG says quiet
 * (core.ts introVolume).
 */

type Voice = (a: AudioContext, out: AudioNode, t: number) => void
type Note = [hz: number, at: number, long: number, vol?: number, type?: OscillatorType]

export interface Sounds {
  /** Somebody pressed something: sound is allowed from here on. */
  touch(): void
  mute(on: boolean): void
  start(): void; step(): void; click(): void; pop(i: number): void; yes(): void; not(): void
  bell(): void; lamp(): void; door(): void; clunk(): void; power(): void; done(): void
  close(): void
  /** How many have played, for the tests. */
  played(): number
}

/** Up in `att`, held to `hold`, then falling away to a hard stop at `long`. */
function env(a: AudioContext, out: AudioNode, t: number, vol: number, att: number, hold: number, tau: number, long: number): GainNode {
  const g = a.createGain()
  const from = t + Math.max(att, hold)
  g.gain.setValueAtTime(0, t)
  g.gain.linearRampToValueAtTime(vol, t + att)
  g.gain.setValueAtTime(vol, from)
  g.gain.setTargetAtTime(0, from, tau)
  g.gain.setValueAtTime(vol * Math.exp(-(long - Math.max(att, hold)) / tau), t + long)
  g.gain.linearRampToValueAtTime(0, t + long + 0.004)
  g.connect(out)
  return g
}
function osc(a: AudioContext, out: AudioNode, type: OscillatorType, hz: number, t: number, vol: number, att: number, hold: number, tau: number, long: number): void {
  const o = a.createOscillator()
  o.type = type
  o.frequency.setValueAtTime(hz, t)
  o.connect(env(a, out, t, vol, att, hold, tau, long))
  o.start(t)
  o.stop(t + long + 0.01)
}
let noiseBuffer: AudioBuffer | null = null
function noise(a: AudioContext, t: number, long: number, type: BiquadFilterType, hz: number, q: number): BiquadFilterNode {
  if (!noiseBuffer || noiseBuffer.sampleRate !== a.sampleRate) {
    noiseBuffer = a.createBuffer(1, Math.floor(a.sampleRate * 0.2), a.sampleRate)
    const d = noiseBuffer.getChannelData(0)
    // The same noise every time, so a sound never varies from press to press.
    for (let i = 0, s = 1985; i < d.length; i++) { s = (s * 16807) % 2147483647; d[i] = s / 1073741823.5 - 1 }
  }
  const n = a.createBufferSource()
  const f = a.createBiquadFilter()
  n.buffer = noiseBuffer
  f.type = type
  f.frequency.value = hz
  f.Q.value = q
  n.connect(f)
  n.start(t)
  n.stop(t + long + 0.01)
  return f
}

const START: Voice = (a, out, t) => {
  for (const [hz, at, long] of [[196, 0, 0.062], [261.63, 0.062, 0.067], [329.63, 0.129, 0.055], [392, 0.184, 0.06], [523.25, 0.244, 0.092]] as const) {
    osc(a, out, 'square', hz, t + at, 0.048, 0.002, long - 0.006, 0.004, long)
  }
}
const CLICK: Voice = (a, out, t) => {
  noise(a, t, 0.02, 'highpass', 3500, 0.5).connect(env(a, out, t, 0.056, 0.001, 0.003, 0.002, 0.018))
  noise(a, t, 0.08, 'bandpass', 760, 1.6).connect(env(a, out, t, 0.153, 0.002, 0.008, 0.0085, 0.06))
  osc(a, out, 'triangle', 790, t + 0.001, 0.013, 0.002, 0.01, 0.011, 0.07)
}
const STEP: Voice = (a, out, t) => {
  noise(a, t, 0.07, 'lowpass', 1700, 0.5).connect(env(a, out, t, 0.024, 0.006, 0.036, 0.0055, 0.064))
  osc(a, out, 'triangle', 132, t, 0.007, 0.006, 0.024, 0.008, 0.05)
}
const tune = (notes: readonly Note[]): Voice => (a, out, t) => {
  for (const [hz, at, long, vol = 0.02, type = 'square'] of notes) osc(a, out, type, hz, t + at, vol, 0.004, long * 0.4, long * 0.3, long * 2)
}

/** At 100% the loudest of these sits near the app's own cues at 100%. */
const LOUDEST = 2
/** The longest of them is over well before this. Then the sound device rests: left open it costs as much as the whole board. */
const REST_MS = 2_500

export function createSounds(volume: () => number): Sounds {
  let ac: AudioContext | null = null
  let touched = false
  let muted = false
  let count = 0
  let rest: ReturnType<typeof setTimeout> | undefined
  const sleep = (a: AudioContext): void => {
    const was = count
    // One that was asked for in that moment is heard all the same.
    void a.suspend().then(() => { if (count !== was) void a.resume().catch(() => {}) }).catch(() => {})
  }
  const say = (v: Voice): void => {
    const vol = volume()
    if (!touched || muted || vol <= 0) return
    try {
      ac ??= new AudioContext()
      const a = ac
      const go = (): void => {
        const out = a.createGain()
        out.gain.value = vol * LOUDEST
        out.connect(a.destination)
        v(a, out, a.currentTime + 0.02)
        count++
        clearTimeout(rest)
        rest = setTimeout(() => sleep(a), REST_MS)
      }
      if (a.state === 'suspended') void a.resume().then(go).catch(() => {})
      else go()
    } catch {
      // No audio device: the intro plays without.
    }
  }
  const notes = (...n: Note[]): void => say(tune(n))
  return {
    touch: () => { touched = true },
    mute: (on) => { muted = on },
    start: () => say(START),
    step: () => say(STEP),
    click: () => say(CLICK),
    pop: (i) => notes([330 + i * 40, 0, 0.04, 0.012]),
    yes: () => notes([523, 0, 0.07], [784, 0.07, 0.14]),
    not: () => notes([262, 0, 0.09], [196, 0.09, 0.16]),
    bell: () => notes([1568, 0, 0.5, 0.02, 'sine'], [2350, 0, 0.3, 0.008, 'sine']),
    lamp: () => notes([659, 0, 0.06], [988, 0.05, 0.12]),
    door: () => notes([98, 0, 0.1, 0.03], [131, 0.12, 0.1, 0.03], [165, 0.24, 0.12, 0.03]),
    clunk: () => { say(CLICK); notes([70, 0, 0.09, 0.09, 'triangle']) },
    power: () => notes([110, 0, 0.3, 0.04, 'triangle'], [440, 0.12, 0.08], [660, 0.2, 0.2]),
    done: () => notes([392, 0, 0.07], [523, 0.07, 0.07], [659, 0.14, 0.07], [784, 0.21, 0.3]),
    close: () => { clearTimeout(rest); void ac?.close().catch(() => {}); ac = null },
    played: () => count,
  }
}
