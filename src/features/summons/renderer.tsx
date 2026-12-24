/**
 * SUMMONS ON THE BOARD: everything it draws and every key it answers. The
 * setting gates one thing here, starting a new one. Pairs that are open draw
 * whatever it says, because they go on working (core summonSettings).
 */

import { useCallback, useEffect, useState } from 'react'
import { partnerChoices, summonGroups, summonOf, summonsOn, summonViews, taskHint } from './core'
import type { RendererFeature, FeatureUi } from '../../renderer/feature'
import { SummonActions, SummonButton, SummonChip, SummonQuestCard, SummonRow, dismissTarget, sigilClass } from './ui/Summon'
import { SummonRite } from './ui/SummonRite'
import { SummonComplete } from './ui/SummonComplete'
import { getAdapter } from '../../agents'
import { getTerminal } from '../../renderer/components/Stage'
import type { SummonApi } from './ipc'
import './styles.css'

/** SEND TO PARTNER's key, for CONFIG's KEYBOARD SHORTCUTS. */
const KEY_HINTS = [['⌘L', 'SEND TO PARTNER']] as const

const api = () => window.harnes as unknown as SummonApi

export const summonsRenderer: RendererFeature = {
  key: 'summons',
  useFeature({ snap, activeSession }): FeatureUi {
    /** The agent a summoning rite is playing for, or null. See SummonRite. */
    const [rite, setRite] = useState<string | null>(null)
    // Stable, though the rite no longer depends on it being so. See SummonRite.
    const endRite = useCallback(() => setRite(null), [])

    // `#rite` plays the summoning on a loop, so the one screen that exists for
    // a second and a half can be captured and looked at. Verification hook,
    // same as #picker - see HARNES_SMOKE_PICKER in main.
    useEffect(() => {
      if (!window.location.hash.startsWith('#rite')) return
      const agent = window.location.hash.split(':')[1] || 'claude'
      const loop = () => setRite(agent)
      loop()
      const id = setInterval(loop, 1600)
      return () => clearInterval(id)
    }, [])

    /**
     * SUMMON COMPLETE, owed to the pane that called: set when the summon
     * answers with a duo, cleared when the box goes. Once per summon - only a
     * summon made here sets it, so a restored duo never replays it.
     */
    const [complete, setComplete] = useState<{ partyId: string; from: string; agentId: string } | null>(null)
    const endComplete = useCallback(() => setComplete(null), [])

    const parties = summonViews(snap.features)
    const on = summonsOn(snap.settings)
    // After the rite, never over it; and only while the duo still exists.
    const done = complete && !rite ? parties.find((p) => p.id === complete.partyId) ?? null : null
    const devAgent = done ? snap.sessions.find((x) => x.id === complete!.from)?.agentId ?? null : null
    const overlay = !rite && !(done && devAgent) ? null : (
      <>
        {rite ? <SummonRite agentId={rite} onDone={endRite} /> : null}
        {done && devAgent ? (
          <SummonComplete
            key={done.id}
            paneId={complete!.from}
            label={done.label}
            handoff={done.watch?.handoff}
            qaAgent={complete!.agentId}
            dev={agentWord(devAgent)}
            qa={agentWord(complete!.agentId)}
            still={!snap.settings.animations}
            onDone={endComplete}
          />
        ) : null}
      </>
    )
    if (!on && parties.length === 0) return { overlay }


    /**
     * DISMISS: unlink, then close the summoned pane the way EJECT does (main's
     * closeSession is EJECT's own call). Unlinked first, so the relay never
     * reads the pane's exit as a member walking out mid-quest.
     */
    const dismiss = async (p: (typeof parties)[number]) => {
      const t = dismissTarget(p, snap.sessions)
      await api().summonDismiss(p.id)
      if (t) await window.harnes.closeSession(t.paneId)
    }
    const activeParty = summonOf(parties, snap.stage.active)
    const views = new Map(summonGroups(parties).map((g) => [g.id, g]))

    return {
      overlay,
      keyHints: KEY_HINTS,
      groups: parties.map((p) => ({ ...views.get(p.id)!, className: `duo ${sigilClass(p.label)}`, tag: `SUMMON ${p.label}` })),
      // SUMMONS, only while a pair exists: LINKS read 00 on most boards. Last
      // among the counts, so LOAD's slot never moves when a pair opens or closes.
      hudStats:
        parties.length > 0
          ? [{ key: 'summons', label: 'SUMMONS', value: parties.length, className: 'summons', order: 20, title: 'Pairs of panes linked by a summon' }]
          : [],
      searchTerm: (id) => {
        const duo = summonOf(parties, id)
        return duo ? `SUMMON ${duo.label}` : null
      },
      railRow: (id) => {
        const duo = summonOf(parties, id)
        return duo ? <SummonRow party={duo} paneId={id} sessions={snap.sessions} /> : null
      },
      stageChip: (id) => {
        const duo = summonOf(parties, id)
        return duo ? <SummonChip party={duo} paneId={id} sessions={snap.sessions} /> : null
      },
      stageActions: !activeSession ? null : activeParty ? (
        <SummonActions
          party={activeParty}
          paneId={activeSession.id}
          onSend={() => void api().summonSend(activeSession.id)}
          onStop={() => void api().summonStop(activeParty.id)}
          target={dismissTarget(activeParty, snap.sessions)}
          onUnlink={() => void api().summonDismiss(activeParty.id)}
          onDismiss={() => void dismiss(activeParty)}
        />
      ) : !on ? null : (
        <SummonButton
          key={activeSession.id}
          pane={activeSession}
          catalog={snap.models}
          missing={snap.startMissing}
          remembered={partnerChoices(snap.settings)}
          onAdd={(agentId, choice, plan) => {
            // THE RITE STARTS WITH THE ASK, not with the answer. Spawning the
            // console is the slow part, so a rite that waited for it would play
            // AFTER the pane had already appeared - which is a cutscene about
            // something the viewer has watched happen. It runs alongside.
            if (snap.settings.animations) setRite(agentId)
            // Remembered per agent, so the window opens on this next time.
            void window.harnes.setSetting('partnerChoice', { ...partnerChoices(snap.settings), [agentId]: choice })
            const from = activeSession.id
            return api().summonAdd(from, agentId, choice, plan).then((partyId) => {
              if (partyId) {
                setComplete({ partyId, from, agentId })
                if (!snap.settings.showQuestRail) void window.harnes.setSetting('showQuestRail', true)
                // THE KEYS GO BACK TO THE PANE THAT CALLED. Pressing SUMMON
                // took them, and the window that had them is gone; the
                // partner opens beside without taking them.
                setTimeout(() => getTerminal(from)?.focus(), 0)
              }
              return partyId
            })
          }}
        />
      ),
      // The summon's card follows the selection like the rest of the quest log:
      // the pair the console on stage belongs to, or every pair with nothing on
      // stage. In both of the log's modes, since a linked pair is work going on.
      questCards: (activeSession ? (activeParty ? [activeParty] : []) : parties).map((p) => (
        <SummonQuestCard
          key={p.id}
          party={p}
          sessions={snap.sessions}
          taskHint={taskHintFor(p, snap.sessions)}
          onSetQuest={(task, check) => void api().summonSetQuest(p.id, task, check)}
          onStart={() => void api().summonStart(p.id)}
          onStop={() => void api().summonStop(p.id)}
          onUnlink={() => void api().summonDismiss(p.id)}
          onDismiss={() => void dismiss(p)}
          onWatch={plan => void api().summonWatch(p.id, plan)}
          onEditBrief={(brief, focus) => void api().summonEditBrief(p.id, brief, focus)}
          onWrapUp={() => void api().summonWrapUp(p.id)}
          onWatchCap={(n) => void api().summonWatchCap(p.id, n)}
        />
      )),
      // SEND TO PARTNER. Relay this pane's last reply to its duo partner.
      onKey: (e) => {
        if (e.metaKey && !e.ctrlKey && (e.key === 'l' || e.key === 'L') && activeParty && snap.stage.active) {
          e.preventDefault()
          void api().summonSend(snap.stage.active)
        }
      },
    }
  },
}

/** An agent's name as people say it in a sentence: Claude, Codex. */
function agentWord(agentId: string): string {
  const w = getAdapter(agentId).label.split(/\s+/)[0] ?? agentId
  return w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()
}

/** The empty TASK box's hint, by the duo's own agents. See core taskHint. */
function taskHintFor(party: { members: readonly { paneId: string; role: string }[] }, sessions: readonly { id: string; agentId: string }[]): string | undefined {
  const agent = (role: string) => {
    const id = party.members.find((m) => m.role === role)?.paneId
    return sessions.find((x) => x.id === id)?.agentId ?? null
  }
  const dev = agent('implementer')
  const qa = agent('reviewer')
  return dev && qa ? taskHint(agentWord(dev), agentWord(qa)) : undefined
}
