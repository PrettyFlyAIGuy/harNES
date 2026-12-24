/**
 * The world map - one tile per PROJECT.
 *
 * Redesigned 2026-08-26 after using it: the first cut listed every session ever
 * recorded, which answered a question nobody asks. People do not go back to old
 * sessions. The map answers the two questions they DO ask:
 *
 *   1. What is running right now, everywhere?
 *   2. Where do I start one?
 *
 * So a world is a project, not a folder of history. Live sessions show as rows on
 * their tile; ENTER goes to a live one, or starts a fresh session in that project when
 * there is none. History is one dim line ("last: ..."), never a grid.
 */

import { GAP, NBSP } from '@core/gap'
import { useEffect, useMemo, useRef, useState } from 'react'
import { liveLevels, mostRecentLevel, openWords, worldSessionCount } from '@core/worldmap'

import { Cartridge, ago } from './LevelSelect'
import type { World } from '@shared/types'

export function WorldMap({
  worlds,
  onEnter,
  onStart,
  onClose,
}: {
  worlds: World[]
  /** Focus an already-running session. */
  onEnter: (sessionId: string) => void
  /** Load a new session in a project. */
  onStart: (cwd: string) => void
  onClose: () => void
}) {
  const [cursor, setCursor] = useState(0)
  const now = useMemo(() => Date.now(), [])
  /**
   * THE KEYBOARD CAN MOVE THE CURSOR OFF SCREEN, so an arrow brings the
   * selected cartridge back into view - Project Select's rule. Only for keys: a
   * hover already has the cart under the pointer, and scrolling then would pull
   * the shelf out from under it.
   */
  const selectedRef = useRef<HTMLButtonElement | null>(null)
  const byKey = useRef(false)
  useEffect(() => {
    if (!byKey.current) return
    byKey.current = false
    selectedRef.current?.scrollIntoView({ block: 'nearest', inline: 'center' })
    // The keyboard goes with the cursor, so Tab carries on from the cartridge you are on.
    selectedRef.current?.focus({ preventScroll: true })
  }, [cursor])

  /** Open a project: the pane running in it (its first), else a new one there. A click and Enter alike. */
  const open = (w: World | undefined) => {
    if (!w) return
    const live = liveLevels(w)[0]
    if (live) onEnter(live.sessionId)
    else if (w.path) onStart(w.path)
  }
  const openRef = useRef(open)
  openRef.current = open

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowRight') {
        e.preventDefault()
        byKey.current = true
        setCursor((c) => Math.min(c + 1, worlds.length - 1))
      } else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') {
        e.preventDefault()
        byKey.current = true
        setCursor((c) => Math.max(c - 1, 0))
      } else if (e.key === 'Enter') {
        // BACK, when it has the keyboard, presses itself.
        if (e.target instanceof HTMLButtonElement && !e.target.closest('.cart')) return
        e.preventDefault()
        openRef.current(worlds[cursor])
      } else if (e.key === 'Escape' || e.key === 'm' || e.key === 'M') {
        e.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [worlds, cursor, onClose])

  const openCount = worlds.reduce((n, w) => n + liveLevels(w).length, 0)
  const selected = worlds[Math.min(cursor, worlds.length - 1)]

  return (
    <div className="map">
      <div className="map-title">
        WORLD MAP
        <span className="qcard-meta" style={{ marginLeft: 16 }}>
          <span className="count">{openCount} OPEN</span>
          <span className="count">{worlds.length} PROJECTS</span>
          <span className="kw"><b>ARROWS</b> CHOOSE</span>
          {selected ? <span className="kw"><b>ENTER</b> {openWords(selected).verb}</span> : null}
        </span>
        <button type="button" className="kw map-back" onClick={onClose}><b>ESC</b> BACK</button>
      </div>

      {worlds.length === 0 && <div className="qcard-meta">No projects found.</div>}

      <div className="drawer">
        <div className="drawer-slot">
          {worlds.map((w, wi) => (
            <Cartridge
              key={w.projectSlug}
              name={w.name.toUpperCase()}
              path={w.path || w.projectSlug}
              cursor={wi === cursor}
              innerRef={wi === cursor ? (el) => { selectedRef.current = el } : undefined}
              live={liveLevels(w).length > 0}
              onClick={() => open(w)}
              onHover={() => setCursor(wi)}
              onFocus={() => setCursor(wi)}
            />
          ))}
        </div>
      </div>

      {selected && (
        <div className="drawer-detail">
          <span className="d-name">{selected.name.toUpperCase()}</span>
          <span className="d-meta">{selected.path || selected.projectSlug}</span>
          <span className="d-meta">
            {liveLevels(selected).length > 0
              ? liveLevels(selected)
                  .map((l) => `${l.slot ? `P${l.slot}${NBSP}` : ''}${l.standby ? 'STANDBY' : l.status.toUpperCase()}${l.mercs ? `${GAP}${l.mercs}${NBSP}${l.mercs === 1 ? 'merc' : 'mercs'} at work` : ''}${GAP}${l.label}`)
                  .join(GAP)
              : `last: ${mostRecentLevel(selected) ? ago(mostRecentLevel(selected)!.lastUsedMs, now) : 'never'}`}
            {GAP}
            {worldSessionCount(selected)}{NBSP}past{GAP}
            {openWords(selected).says}
          </span>
        </div>
      )}
    </div>
  )
}
