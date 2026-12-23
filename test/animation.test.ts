import { spritePlayback } from '@core/animation'
import { describe, it, expect } from 'vitest'
import {
  detectPartyEvents,
  eventKey,
  AnimationDirector,
  poseFor,
  SESSION_COOLDOWN_MS,
  GLOBAL_GAP_MS,
  needsIntervention,
} from '@core/animation'
import type { Mercenary, Session } from '@shared/types'

function merc(agentId: string, state: Mercenary['state']): Mercenary {
  return { agentId, label: agentId, agentType: null, model: null, state, currentTool: null, tokens: 0, hasReport: false }
}

function session(over: Partial<Session> = {}): Session {
  return {
    id: 's1', slot: 1, title: 't', aiTitle: null, cwd: '/p', projectSlug: '-p', model: null,
    status: 'idle', needsReason: null, context: null, mercs: [], railPinned: false, configDir: null, archetype: null, kind: 'agent',
    ports: [], agentId: 'claude', peek: null, contested: false,
    ...over,
  }
}

describe('detectPartyEvents - the attack is the COMPLETED turn', () => {
  it('fires when a working session settles to idle', () => {
    const events = detectPartyEvents(
      [session({ status: 'working' })],
      [session({ status: 'idle' })],
    )
    expect(events).toEqual([{ kind: 'turn-complete', sessionId: 's1' }])
  })

  it('fires when a working session settles to needs-you - the blow still landed', () => {
    const events = detectPartyEvents(
      [session({ status: 'working' })],
      [session({ status: 'needs-you', needsReason: 'done' })],
    )
    expect(events.map((e) => e.kind)).toEqual(['turn-complete'])
  })

  it('does NOT fire on starting work, or while work continues', () => {
    expect(detectPartyEvents([session({ status: 'idle' })], [session({ status: 'working' })])).toEqual([])
    expect(detectPartyEvents([session({ status: 'working' })], [session({ status: 'working' })])).toEqual([])
  })

  it('does NOT fire on idle-to-idle or other non-working edges', () => {
    expect(detectPartyEvents([session({ status: 'idle' })], [session({ status: 'needs-you' })])).toEqual([])
  })

  it('NEVER animates on the first snapshot - no baseline means no history replay', () => {
    // Booting the app onto a rail full of finished sessions must not play a volley.
    const loaded = [
      session({ id: 'a', status: 'idle', mercs: [merc('m1', 'paid')] }),
      session({ id: 'b', status: 'needs-you' }),
    ]
    expect(detectPartyEvents([], loaded)).toEqual([])
  })

  it('handles junk input', () => {
    expect(detectPartyEvents(null as never, null as never)).toEqual([])
  })
})

describe('detectPartyEvents - the followers', () => {
  it('fires a join when a new hire appears', () => {
    const events = detectPartyEvents(
      [session()],
      [session({ mercs: [merc('m1', 'joined')] })],
    )
    expect(events).toEqual([{ kind: 'merc-join', sessionId: 's1', agentId: 'm1' }])
  })

  it('does not fire a join for a merc that arrives already departed', () => {
    expect(detectPartyEvents([session()], [session({ mercs: [merc('m1', 'left')] })])).toEqual([])
  })

  it('fires paid exactly on the working-to-paid edge', () => {
    const events = detectPartyEvents(
      [session({ mercs: [merc('m1', 'working')] })],
      [session({ mercs: [merc('m1', 'paid')] })],
    )
    expect(events).toEqual([{ kind: 'merc-paid', sessionId: 's1', agentId: 'm1' }])
  })

  it('does not re-fire paid while the merc stays paid', () => {
    expect(
      detectPartyEvents(
        [session({ mercs: [merc('m1', 'paid')] })],
        [session({ mercs: [merc('m1', 'paid')] })],
      ),
    ).toEqual([])
  })

  it('keys session and merc events so they rate-limit independently', () => {
    expect(eventKey({ kind: 'turn-complete', sessionId: 's1' })).toBe('s1')
    expect(eventKey({ kind: 'merc-paid', sessionId: 's1', agentId: 'm1' })).toBe('s1/m1')
  })
})

describe('AnimationDirector - the busy-ness cap', () => {
  it('plays a first offer and refuses a repeat inside the cooldown', () => {
    const d = new AnimationDirector()
    expect(d.offer('s1', 0)).toBe(true)
    expect(d.offer('s1', SESSION_COOLDOWN_MS - 1)).toBe(false)
    expect(d.offer('s1', SESSION_COOLDOWN_MS)).toBe(true)
  })

  it('staggers DIFFERENT sessions with the global gap - no popcorn', () => {
    // The measured reality: several sessions can settle in one poll tick.
    const d = new AnimationDirector()
    expect(d.offer('s1', 1000)).toBe(true)
    expect(d.offer('s2', 1000)).toBe(false)
    expect(d.offer('s2', 1000 + GLOBAL_GAP_MS)).toBe(true)
  })

  it('a refused offer does not burn the key cooldown', () => {
    const d = new AnimationDirector()
    d.offer('s1', 1000)
    expect(d.offer('s2', 1100)).toBe(false) // blocked by global gap only
    expect(d.offer('s2', 1000 + GLOBAL_GAP_MS)).toBe(true) // still allowed to play
  })

  it('resets cleanly', () => {
    const d = new AnimationDirector()
    d.offer('s1', 0)
    d.reset()
    expect(d.offer('s1', 1)).toBe(true)
  })
})

describe('poseFor - posture is state, not motion', () => {
  it('RAISES ARMS when a human is actually needed - a hail, not a wound', () => {
    // This used to kneel. A kneeling figure reads as hurt and asks to be left
    // alone; the message is "over here", so the party member stands and waves.
    // The raised arms are what make the jump legible at 48px, and what carries
    // the state alone when prefers-reduced-motion disables the motion.
    expect(poseFor('needs-you', 'asked')).toBe('victory')
    expect(poseFor('needs-you', 'failed')).toBe('victory')
  })

  it('does NOT hail for a finished turn - "done" is unread, not blocked', () => {
    // Nothing is waiting on you when a turn merely ended. A signal that fires as
    // loudly for "finished" as for "blocked" is one you learn to ignore, and then
    // the one that mattered goes unread too.
    expect(poseFor('needs-you', 'done')).toBe('idle')
    expect(poseFor('needs-you', null)).toBe('idle')
  })

  it('separates intervention from every other state', () => {
    expect(needsIntervention('needs-you', 'asked')).toBe(true)
    expect(needsIntervention('needs-you', 'failed')).toBe(true)
    expect(needsIntervention('needs-you', 'done')).toBe(false)
    expect(needsIntervention('working', null)).toBe(false)
    expect(needsIntervention('idle', null)).toBe(false)
  })

  it('stands at idle AND while working - the dot already carries working', () => {
    expect(poseFor('idle')).toBe('idle')
    expect(poseFor('working')).toBe('idle')
  })
})

describe('spritePlayback - a timer only while somebody can see it', () => {
  const on = { animations: true, onScreen: true }
  it('a hail plays and repeats', () => {
    expect(spritePlayback({ pose: 'victory', ...on })).toEqual({ playing: true, loop: true, still: 'last' })
  })
  it('an attack plays once', () => {
    expect(spritePlayback({ pose: 'attack', ...on })).toEqual({ playing: true, loop: false, still: 'first' })
  })
  it('standing still starts no timer', () => {
    expect(spritePlayback({ pose: 'idle', ...on }).playing).toBe(false)
  })
  it('off screen it stops', () => {
    expect(spritePlayback({ pose: 'victory', animations: true, onScreen: false }).playing).toBe(false)
  })
  it('with animations off it stops, and a hail still holds the raised arm', () => {
    expect(spritePlayback({ pose: 'victory', animations: false, onScreen: true })).toMatchObject({ playing: false, still: 'last' })
  })
})
