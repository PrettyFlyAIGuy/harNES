/**
 * SOUND: a few short chiptune cues for what happens on the board while you are
 * looking at something else. Pure, so the rules are tested with no app, no
 * window and no speaker.
 *
 * THE CUES are recorded files in assets/, one per cue. player.ts plays them.
 * MERC DONE was removed: a saved switch for it is kept in the settings file and never
 * read.
 *
 * THE RULES (decide, below), in the order they are checked:
 *   - the master switch, then the cue's own switch;
 *   - QUIET, on or by schedule, mutes everything;
 *   - nothing while the board is coming back after launch;
 *   - nothing while the app is in the background: the macOS banner makes its
 *     own sound, and two sounds for one event is one too many;
 *   - nothing for the pane you are looking at (a spell you cast is exempt: you
 *     cast it, and it is always into the pane you are looking at);
 *   - the same cue for the same pane at most once every REPEAT_MS;
 *   - ONE SOUND PER BURST: within BURST_MS of a sound, only a more urgent cue
 *     plays, so six consoles finishing together are one DONE, and a failure arriving
 *     in that moment still gets through.
 */

import { settingValue, type SettingContribution, type Settings } from '@core/settings'

export const SOUND_KEY = 'sound'

export type Cue = 'asked' | 'failed' | 'done' | 'verdict' | 'lowhp' | 'spell'
/** In the order CONFIG lists them. */
export const CUES: readonly Cue[] = ['asked', 'failed', 'done', 'verdict', 'lowhp', 'spell']

/** Most urgent first: within a burst, only a cue earlier in this list than the last one plays. */
const URGENCY: readonly Cue[] = ['failed', 'asked', 'verdict', 'done', 'lowhp', 'spell']
export function urgency(cue: Cue): number {
  return URGENCY.length - URGENCY.indexOf(cue)
}

/** The same cue for the same pane no more often than this. */
export const REPEAT_MS = 15_000
/** Sounds this close together are one burst. */
export const BURST_MS = 1_500

// --- the volume --------------------------------------------------------------

/**
 * The gain at 100%. The files are mastered at about -16 LUFS (momentary max);
 * the old synthesized beeps peaked near -11 dBFS at 100%, about -28 to -32 LUFS
 * by the same measure (short beeps read a few dB quiet). 0.28 (-11 dB) puts the
 * files at 100% where the beeps were at 100%, so a saved VOLUME sounds about as
 * loud as it did, and the default 25% (gain 0.07, -23 dB) is no louder than
 * before. Linear in the setting, as the synth was.
 */
export const MAX_GAIN = 0.28

/** The gain for a VOLUME setting (0-100). */
export function volumeGain(volume: number): number {
  if (!Number.isFinite(volume) || volume <= 0) return 0
  return (Math.min(100, volume) / 100) * MAX_GAIN
}

// --- the settings ------------------------------------------------------------

export type QuietMode = 'off' | 'on' | 'schedule'
export const QUIET_MODES: QuietMode[] = ['off', 'on', 'schedule']

/** The settings key for one cue's switch. */
export const cueKey = (cue: Cue): string => `sound${cue[0]!.toUpperCase()}${cue.slice(1)}`

const CUE_ROWS: Readonly<Record<Cue, { label: string; on: boolean; detail: string }>> = {
  asked: { label: 'HELP', on: true, detail: 'A pane you cannot see needs your help: it is waiting for an answer.' },
  failed: { label: 'FAILED', on: true, detail: 'A pane you cannot see stopped on a failure.' },
  done: { label: 'DONE', on: false, detail: 'A pane you cannot see finished its turn.' },
  verdict: { label: 'REVIEW VERDICT', on: false, detail: 'A summon ended with the reviewer’s verdict. Plays wherever its panes are.' },
  lowhp: { label: 'LOW CTX', on: false, detail: 'A pane you cannot see is running low on context, its CTX bar.' },
  spell: { label: 'SPELL CAST', on: false, detail: 'A spell you cast was typed into its pane. Plays for the pane you are viewing too.' },
}

const bool = (fallback: boolean) => (v: unknown) => (typeof v === 'boolean' ? v : fallback)
const hour = (fallback: number) => (v: unknown) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(23, Math.round(v))) : fallback

export const DEFAULT_VOLUME = 25

export const soundSettings: readonly SettingContribution[] = [
  {
    key: 'sound',
    fallback: true,
    clean: bool(true),
    row: {
      tab: 'sound', key: 'sound', label: 'SOUND',
      detail: 'Short chiptune cues for what happens in panes you cannot see.',
      effect: 'A pane on screen makes no sound, except for SPELL CAST and REVIEW VERDICT. In the background harNES is silent: the macOS banner has its own sound.',
      kind: 'toggle',
    },
  },
  {
    key: 'soundVolume',
    fallback: DEFAULT_VOLUME,
    clean: (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(100, Math.round(v))) : DEFAULT_VOLUME),
    row: {
      after: 'sound', tab: 'sound', key: 'soundVolume', label: 'VOLUME',
      detail: 'How loud every cue plays. Type a number.',
      effect: 'PLAY on any cue below plays it at this volume.',
      kind: 'number', min: 0, max: 100, step: 5, unit: '%',
    },
  },
  ...CUES.map((cue, i): SettingContribution => ({
    key: cueKey(cue),
    fallback: CUE_ROWS[cue].on,
    clean: bool(CUE_ROWS[cue].on),
    row: {
      after: i === 0 ? 'soundVolume' : cueKey(CUES[i - 1]!),
      tab: 'sound', key: cueKey(cue), label: CUE_ROWS[cue].label,
      detail: CUE_ROWS[cue].detail,
      effect: 'PLAY, or P, plays it now.',
      kind: 'toggle',
    },
  })),
  {
    key: 'soundQuiet',
    fallback: 'off',
    clean: (v) => (QUIET_MODES.includes(v as QuietMode) ? v : 'off'),
    row: {
      after: cueKey('spell'), tab: 'sound', key: 'soundQuiet', label: 'QUIET MODE',
      detail: 'Mutes every cue, and makes banners silent. ON holds until you turn it off. SCHEDULE mutes between QUIET FROM and QUIET UNTIL.',
      effect: 'Banners still appear; only the sound goes.',
      kind: 'choice', choices: QUIET_MODES, labels: { off: 'OFF', on: 'ON', schedule: 'SCHEDULE' },
    },
  },
  {
    key: 'soundQuietFrom',
    fallback: 22,
    clean: hour(22),
    row: {
      after: 'soundQuiet', tab: 'sound', key: 'soundQuietFrom', label: 'QUIET FROM',
      detail: 'The hour a SCHEDULE quiet starts, on a 24-hour clock.',
      effect: 'Only used while QUIET MODE is SCHEDULE.',
      kind: 'number', min: 0, max: 23, unit: ':00',
    },
  },
  {
    key: 'soundQuietUntil',
    fallback: 8,
    clean: hour(8),
    row: {
      after: 'soundQuietFrom', tab: 'sound', key: 'soundQuietUntil', label: 'QUIET UNTIL',
      detail: 'The hour a SCHEDULE quiet ends, on a 24-hour clock. Earlier than QUIET FROM runs through midnight.',
      effect: 'Only used while QUIET MODE is SCHEDULE.',
      kind: 'number', min: 0, max: 23, unit: ':00',
    },
  },
]

export interface SoundConfig {
  on: boolean
  volume: number
  cues: Record<Cue, boolean>
  quiet: QuietMode
  quietFrom: number
  quietUntil: number
}

export function soundConfig(settings: Settings): SoundConfig {
  const v = (key: string) => settingValue(settings, key, soundSettings)
  return {
    on: v('sound') as boolean,
    volume: v('soundVolume') as number,
    cues: Object.fromEntries(CUES.map((c) => [c, v(cueKey(c)) as boolean])) as Record<Cue, boolean>,
    quiet: v('soundQuiet') as QuietMode,
    quietFrom: v('soundQuietFrom') as number,
    quietUntil: v('soundQuietUntil') as number,
  }
}

/** Is QUIET holding at this hour (0-23)? A window whose end is before its start runs through midnight. */
export function quietNow(cfg: Pick<SoundConfig, 'quiet' | 'quietFrom' | 'quietUntil'>, hourOfDay: number): boolean {
  if (cfg.quiet === 'on') return true
  if (cfg.quiet !== 'schedule' || cfg.quietFrom === cfg.quietUntil) return false
  return cfg.quietFrom < cfg.quietUntil
    ? hourOfDay >= cfg.quietFrom && hourOfDay < cfg.quietUntil
    : hourOfDay >= cfg.quietFrom || hourOfDay < cfg.quietUntil
}

// --- the rules ---------------------------------------------------------------

/** Something that might make a sound. `paneId` null: no pane (a summoned pair's verdict). */
export interface SoundEvent { cue: Cue; paneId: string | null; at: number }

/** What the board is like at that moment. */
export interface SoundContext {
  config: SoundConfig
  /** The hour of day, for a QUIET schedule. */
  hour: number
  /** The saved board has finished coming back. */
  settled: boolean
  /** harNES's window has focus. */
  focused: boolean
  /** The event's pane is on stage. */
  seen: boolean
}

export type SoundVerdict =
  | 'play' | 'off' | 'disabled' | 'quiet' | 'restoring' | 'background' | 'seen' | 'repeat' | 'burst'

export interface SoundMemory {
  /** `pane cue` to when it last played. */
  last: Map<string, number>
  /** The last sound that played: when, and how urgent. */
  burst: { at: number; urgency: number } | null
}

export const freshMemory = (): SoundMemory => ({ last: new Map(), burst: null })

/** Whether this event plays, and why not. Records it in `memory` when it does. */
export function decide(memory: SoundMemory, ev: SoundEvent, ctx: SoundContext): SoundVerdict {
  const { config } = ctx
  if (!config.on) return 'off'
  if (!config.cues[ev.cue]) return 'disabled'
  if (quietNow(config, ctx.hour)) return 'quiet'
  if (!ctx.settled) return 'restoring'
  if (!ctx.focused) return 'background'
  if (ctx.seen && ev.cue !== 'spell') return 'seen'
  const key = `${ev.paneId ?? ''} ${ev.cue}`
  const was = memory.last.get(key)
  if (was !== undefined && ev.at - was < REPEAT_MS) return 'repeat'
  const u = urgency(ev.cue)
  if (memory.burst && ev.at - memory.burst.at < BURST_MS && u <= memory.burst.urgency) return 'burst'
  memory.last.set(key, ev.at)
  memory.burst = { at: ev.at, urgency: u }
  // Forget what can no longer matter, so a long run does not grow this.
  if (memory.last.size > 256) for (const [k, t] of memory.last) if (ev.at - t >= REPEAT_MS) memory.last.delete(k)
  return 'play'
}

/** The cue a status change makes, if any. */
export function statusCue(t: { status: string; needsReason: string | null; wasStatus: string; wasReason: string | null; success?: boolean }): Cue | null {
  if (t.status !== 'needs-you') return null
  if (t.wasStatus === t.status && t.wasReason === t.needsReason) return null
  if (t.needsReason === 'asked') return 'asked'
  if (t.needsReason === 'failed') return 'failed'
  // DONE only from a turn that was running: a pane restored as done is old news.
  // And only for a success seen live: work that was lost, stopped by a quit, or
  // found over in history is not a completion (main/revision).
  if (t.needsReason === 'done' && t.wasStatus === 'working' && t.success !== false) return 'done'
  return null
}

/** HP fell into the low band since the last look. Unknown before is not a fall. */
export function hpFell(was: string | null | undefined, now: string | null | undefined): boolean {
  return now === 'low' && (was === 'ok' || was === 'warn')
}

// --- what the window is sent -------------------------------------------------

/** Cues waiting to be played, numbered, so the window plays each once. */
export interface SoundView { cues: Array<{ n: number; cue: Cue }> }

/** How many recent cues the snapshot carries. The window plays those numbered past the last it played. */
export const VIEW_KEEP = 4

/** The cues to play from a view: numbered after `seen`. A first look (seen null) plays none. */
export function newCues(view: SoundView | null, seen: number | null): { play: Cue[]; seen: number | null } {
  // A first look with nothing waiting starts the count at zero, so the very next cue plays.
  if (!view || view.cues.length === 0) return { play: [], seen: seen ?? 0 }
  const top = Math.max(...view.cues.map((c) => c.n))
  if (seen === null) return { play: [], seen: top }
  return { play: view.cues.filter((c) => c.n > seen).sort((a, b) => a.n - b.n).map((c) => c.cue), seen: Math.max(top, seen) }
}
