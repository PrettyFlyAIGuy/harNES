/**
 * The stage area - the active pane plus up to three pinned ones.
 *
 * `visiblePanes` is the single source of truth for what is on screen (core/stage).
 * This component only lays out what that returns; it never decides visibility
 * itself. That separation keeps a moved cursor from ever moving a pane.
 */

import { useEffect, useRef, useState } from 'react'
import { Part } from './Part'
import { Stage } from './Stage'
import { GRID_GAP, drawnOrder, gridFor, isHeld, visiblePanes, type StageState } from '@core/stage'
import type { TerminalFontSetting } from '@core/theme'
import type { Session, StagePane, Terminal } from '@shared/types'

export function StageArea({
  sessions,
  terminals,
  stage,
  systemId,
  terminalFont,
  terminalFontSize,
  onFocus,
  onStart,
  spellBar,
  zoom,
  eject,
  paneChip,
  paneTopic,
  paneActions,
  menuItems,
  starting,
}: {
  /** Panes booting with nothing on screen yet. See Stage.starting. */
  starting?: ReadonlySet<string>
  sessions: Session[]
  /** The plain shells. They share the stage with the party and nothing else. */
  terminals: Terminal[]
  stage: StageState
  systemId: string
  terminalFont: TerminalFontSetting
  terminalFontSize: number
  onFocus: (id: string) => void
  /** What PRESS START does when the party is empty. */
  onStart: () => void
  /** Given to the ACTIVE pane only. See Stage.spellBar. */
  spellBar?: React.ReactNode
  /** Given to the ACTIVE pane only. See Stage.zoom. */
  zoom?: React.ReactNode
  /** Given to the ACTIVE pane only. See Stage.eject. */
  eject?: React.ReactNode
  /** A summon's chip, per pane: both members of a duo show theirs. */
  paneChip?: (id: string) => React.ReactNode
  paneTopic?: (id: string) => string | null
  /** A summon's controls. Given to the ACTIVE pane only. */
  paneActions?: React.ReactNode
  /** The active pane's own ▾ menu items. See Stage.menuItems. */
  menuItems?: React.ReactNode
}) {
  const drawn = useRef<string[]>([])
  const ids = drawnOrder(drawn.current, visiblePanes(stage))
  useEffect(() => { drawn.current = ids })
  const gridRef = useRef<HTMLDivElement | null>(null)
  /** The stage's width, for gridFor's one-column fallback. */
  const [width, setWidth] = useState(0)
  useEffect(() => {
    const g = gridRef.current
    if (!g) return
    const read = () => setWidth((w) => (w === g.clientWidth ? w : g.clientWidth))
    const ro = new ResizeObserver(read)
    ro.observe(g)
    read()
    return () => ro.disconnect()
  }, [ids.length > 0])
  const split = ids.length > 1
  /**
   * ONE LEDGER HEIGHT FOR A SPLIT. Each pane's ledger draws its own rows (the
   * active one has controls, a pinned one does not), so their natural heights
   * differ and the terminals started at different lines. The tallest ledger's
   * content sets --ledger-h on the grid, and every ledger is at least that tall.
   * Measured from the content box (.ledger-inner), which the min-height never
   * stretches, so this cannot feed back on itself.
   */
  useEffect(() => {
    const grid = gridRef.current
    if (!grid || !split) return
    const sync = () => {
      let tallest = 0
      for (const inner of grid.querySelectorAll<HTMLElement>('.ledger.split > .ledger-inner')) {
        tallest = Math.max(tallest, inner.getBoundingClientRect().height)
      }
      const next = `${Math.ceil(tallest)}px`
      if (grid.style.getPropertyValue('--ledger-h') !== next) grid.style.setProperty('--ledger-h', next)
    }
    // A ledger's inner box lives as long as its pane does, and gaining or losing
    // a row resizes it; the pane list itself re-runs this effect.
    const ro = new ResizeObserver(sync)
    for (const inner of grid.querySelectorAll<HTMLElement>('.ledger.split > .ledger-inner')) ro.observe(inner)
    sync()
    return () => ro.disconnect()
  }, [split, ids.join('|')])
  // BOTH LISTS. The stage holds ids, and an id is a party member or a terminal;
  // looking in only one of them is how a pane you just opened renders as a hole.
  const onStage: StagePane[] = [...sessions, ...terminals]
  const panes = ids
    .map((id) => onStage.find((s) => s.id === id))
    .filter((s): s is StagePane => Boolean(s))

  if (panes.length === 0) {
    return (
      <Stage
        session={null}
        systemId={systemId}
        terminalFont={terminalFont}
        terminalFontSize={terminalFontSize}
        onStart={onStart}
      />
    )
  }

  const grid = gridFor(panes.length, width)

  return (
    <div
      ref={gridRef}
      style={{
        flex: 1,
        minWidth: 0,
        // minHeight: 0 or this cannot shrink below its content, and a terminal
        // grid measured for the wrong font pushes the whole centre column past
        // the bottom of the window - over the credit line and half the footer.
        // The per-pane cells below already had it; the wrapper holding them did
        // not, which is why the stylesheet looked correct while the layout was
        // not: an inline style is invisible to a CSS review.
        minHeight: 0,
        display: 'grid',
        gridTemplateColumns: grid.columns,
        gridTemplateRows: grid.rows,
        gap: GRID_GAP,
      }}
    >
      {panes.map((s, i) => (
        <div
          key={s.id}
          // Which pane this cell holds, for anything drawn over one (a feature's overlay).
          data-stage-pane={s.id}
          onMouseDown={() => s.id !== stage.active && onFocus(s.id)}
          style={{
            minWidth: 0,
            minHeight: 0,
            display: 'flex',
            // Three panes: the active one spans the top row so it stays dominant.
            gridColumn: panes.length === 3 && i === 0 && grid.cols === 2 ? 'span 2' : undefined,
            // A pinned pane is present but subordinate - the active one leads.
            opacity: s.id === stage.active ? 1 : 'var(--hn-resting, 0.78)',
          }}
        >
          <Part name="pane" what={`P${s.slot}`} className="stage" runs="What runs in it keeps running.">
          <Stage
            session={s}
            systemId={systemId}
            terminalFont={terminalFont}
            terminalFontSize={terminalFontSize}
            pinned={s.id !== stage.active}
            split={split}
            held={s.id === stage.active && isHeld(stage)}
            spellBar={s.id === stage.active ? spellBar : undefined}
            zoom={s.id === stage.active ? zoom : undefined}
            eject={s.id === stage.active ? eject : undefined}
            paneChip={paneChip?.(s.id)}
            topic={paneTopic?.(s.id) ?? null}
            paneActions={s.id === stage.active ? paneActions : undefined}
            menuItems={s.id === stage.active ? menuItems : undefined}
            starting={(s.kind === 'agent' && (s as Session).standby === true) || (starting?.has(s.id) ?? false)}
          />
          </Part>
        </div>
      ))}
    </div>
  )
}
