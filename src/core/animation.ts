/**
 * Battle animations - when a party member steps forward and swings.
 *
 * The Final Fantasy attack row, tuned by MEASUREMENT rather than taste. Across many
 * active hours of real sessions:
 *
 *   output bursts    several/sec      -> continuous motion, rejected outright
 *   tool calls       1.6/min/session  -> a lunge every ~9s on a 4-member party:
 *                                        motion becomes wallpaper and stops
 *                                        carrying information
 *   turn completions one per ~3.8min  -> ~one lunge/minute across the whole rail
 *
 * So the attack IS the completed turn - the character lands the blow when the job
 * finishes. Everything else is a static POSTURE (needs-you kneels like an FF
 * character at low HP), which costs zero motion budget and survives
 * prefers-reduced-motion, or a rare merc event.
 *
 * Pure: edge detection over snapshots plus a rate limiter. Rendering lives in the
 * rail; nothing here touches the DOM or the clock.
 */

import type { NeedsReason, Session, SessionStatus } from '@shared/types'

/** One attack swing, in ms. Played in steps() - NES frames, not tweens. */
export const LUNGE_MS = 360
/** A session may not lunge again for this long, however busy it is. */
export const SESSION_COOLDOWN_MS = 5_000
/**
 * Minimum gap between ANY two lunges on the rail. Several sessions finishing in
 * the same tick should read as one beat after another, not popcorn.
 */
export const GLOBAL_GAP_MS = 400

export type SummonEvent =
  | { kind: 'turn-complete'; sessionId: string }
  | { kind: 'merc-join'; sessionId: string; agentId: string }
  | { kind: 'merc-paid'; sessionId: string; agentId: string }

/**
 * Diff two snapshots into the events worth animating.
 *
 * A session absent from `prev` yields nothing: on the first snapshot after boot
 * there is no baseline, and greeting the user with a rail-wide volley of attacks
 * for work that finished hours ago would be a lie.
 */
export function detectPartyEvents(prev: Session[], next: Session[]): SummonEvent[] {
  const out: SummonEvent[] = []
  const prevById = new Map((prev ?? []).map((s) => [s.id, s]))

  for (const s of next ?? []) {
    const was = prevById.get(s.id)
    if (!was) continue // no baseline - never animate history
    // ITS HISTORY IS STILL BEING READ (a delayed restore): what turns up now
    // was there before, not news. The baseline is the first complete reading.
    if (was.readingHistory || s.readingHistory) continue

    // The attack: it WAS working and now it is not. That is a landed blow whether
    // it settled to idle or to needs-you(done).
    if (was.status === 'working' && s.status !== 'working') {
      out.push({ kind: 'turn-complete', sessionId: s.id })
    }

    const prevMercs = new Map((was.mercs ?? []).map((m) => [m.agentId, m]))
    for (const m of s.mercs ?? []) {
      const wasMerc = prevMercs.get(m.agentId)
      if (!wasMerc) {
        // A brand-new hire joining the party: one at work. A finished row
        // appearing is a record read late, never a hire.
        if (m.state === 'joined' || m.state === 'working') out.push({ kind: 'merc-join', sessionId: s.id, agentId: m.agentId })
        continue
      }
      // The merc collects its pay - one small lunge, once.
      // Only a real DONE: an end not on record, or a turn limit, collects nothing.
      if (wasMerc.state !== 'paid' && wasMerc.state !== 'left' && m.state === 'paid' && !m.outcome && !m.uncertain) {
        out.push({ kind: 'merc-paid', sessionId: s.id, agentId: m.agentId })
      }
    }
  }
  return out
}

/** The animation key an event plays under - what the rate limiter and rail share. */
export function eventKey(ev: SummonEvent): string {
  return ev.kind === 'turn-complete' ? ev.sessionId : `${ev.sessionId}/${ev.agentId}`
}

/**
 * The rate limiter. Even at the measured ~1 lunge/minute, bursts happen - several
 * sessions can settle in one poll tick - so both caps are load-bearing.
 */
export class AnimationDirector {
  private lastByKey = new Map<string, number>()
  private lastGlobal = -Infinity

  constructor(
    private readonly cooldownMs: number = SESSION_COOLDOWN_MS,
    private readonly globalGapMs: number = GLOBAL_GAP_MS,
  ) {}

  /** May this key play now? A yes claims the slot. */
  offer(key: string, now: number): boolean {
    const last = this.lastByKey.get(key)
    if (last !== undefined && now - last < this.cooldownMs) return false
    if (now - this.lastGlobal < this.globalGapMs) return false
    this.lastByKey.set(key, now)
    this.lastGlobal = now
    return true
  }

  reset(): void {
    this.lastByKey.clear()
    this.lastGlobal = -Infinity
  }
}

/** Sprite postures. Static state, not motion - they cost nothing and always show. */
export type SpritePose = 'idle' | 'attack' | 'kneel' | 'victory'

/**
 * The resting posture for a status.
 *
 * needs-you RAISES BOTH ARMS - the pack's victory frame, repurposed as a hail.
 * It used to kneel, which read as "wounded" when the actual message is "over
 * here": a kneeling figure asks to be left alone, an arms-up one asks to be
 * looked at. The rail pairs this with a jump (styles.css `.sprite-wrap.jump`),
 * and the raised arms are what makes the jump legible at 40px.
 *
 * The posture is deliberately doing the work on its own, because motion is
 * disabled under prefers-reduced-motion and the signal still has to arrive.
 *
 * Working deliberately stays 'idle': the dot, border and label already carry it,
 * and a permanent "ready stance" on every busy pane would be noise.
 */
export function poseFor(status: SessionStatus, reason: NeedsReason | null = null): SpritePose {
  return needsIntervention(status, reason) ? 'victory' : 'idle'
}

/**
 * Does this pane need a HUMAN, or has it merely finished?
 *
 * The three needs-you reasons are not the same claim and must not look the same:
 *
 *   asked  - blocked on a question. Nothing happens until you answer. INTERVENTION.
 *   failed - it stopped on an error and cannot continue on its own. INTERVENTION.
 *   done   - it finished a turn while you were looking elsewhere. Worth a colour
 *            and a word, but nothing is waiting: reading it can keep. NOT
 *            intervention, and it must never jump.
 *
 * Only intervention earns the raised arms and the jump. A signal that fires for
 * "finished" as loudly as for "blocked" is a signal you learn to ignore, and
 * then the one that mattered goes unread too.
 */
export function needsIntervention(status: SessionStatus, reason: NeedsReason | null): boolean {
  return status === 'needs-you' && (reason === 'asked' || reason === 'failed')
}

/**
 * How a sprite plays. A hail repeats for as long as it holds, which is a timer per
 * card, so it stops when nobody can see it: scrolled off the rail, window hidden, or
 * BATTLE ANIMATIONS off. It is still a hail: stopped, it holds the raised arm rather
 * than the first cel, which is nearly identical to idle.
 */
export function spritePlayback(input: { pose: string; animations: boolean; onScreen: boolean }): {
  playing: boolean
  loop: boolean
  still: 'first' | 'last'
} {
  const moves = input.pose === 'attack' || input.pose === 'victory'
  const hail = input.pose === 'victory'
  return {
    playing: moves && input.animations && input.onScreen,
    loop: hail,
    still: hail ? 'last' : 'first',
  }
}
