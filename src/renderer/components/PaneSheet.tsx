/** THE CHARACTER SHEET, drawn: the status window of an old role-playing game. What is in it is core/paneSheet. */

import type { PaneSheet as Sheet } from '@core/paneSheet'
import { HarnessMark } from './HarnessMark'
import { Sprite } from './Sprites'

/** Twice the card's 48px, so every pixel of the art is still a square. */
const SHEET_SPRITE_H = 96

export function PaneSheet({ sheet, seed }: { sheet: Sheet; seed: string }) {
  return (
    <div className="sheet">
      <span className="sheet-who">
        {sheet.class ? <Sprite model={null} seed={seed} archetype={sheet.class} height={SHEET_SPRITE_H} pose="idle" animations={false} /> : <span className="shell-slot">&gt;_</span>}
      </span>
      <div className="sheet-body">
        <div className="sheet-head silk">
          {sheet.agentId ? <HarnessMark agentId={sheet.agentId} /> : null}
          <span className="party-slot">P{sheet.slot}</span>
          <span className="sheet-name">{sheet.title}</span>
        </div>
        {sheet.label ? <div className="sheet-label">{sheet.label}</div> : null}
        <dl className="sheet-rows">
          {sheet.rows.map((r) => (
            <div key={r.k} className="sheet-row"><dt className="silk">{r.k}</dt><dd>{r.v}</dd></div>
          ))}
        </dl>
      </div>
    </div>
  )
}
