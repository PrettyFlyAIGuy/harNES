/**
 * The offer to start from your folders: what it would make, before it makes it.
 *
 * It used to be one clipped line - GROUP BY FOLDER? B · WORK - with YES and NO,
 * which hid the folders it meant and sounded like a sort mode you were turning
 * on. Now each group it would create is a row, under the folder's real name,
 * and the button says how many groups it makes. Yours to take or dismiss;
 * never applied unasked, and not offered again once answered either way.
 */

import type { Suggestion } from '../core'

export function FolderOffer({ suggestion, onAccept, onDecline }: {
  suggestion: Suggestion[]
  onAccept: () => void
  onDecline: () => void
}) {
  const n = suggestion.length
  return (
    <div className="cg-offer silk" role="group" aria-label="Suggested folder groups">
      <div className="cg-offer-sum">SUGGESTED FOLDER GROUPS</div>
      {suggestion.map((g) => (
        <div className="cg-offer-row" key={g.label}>
          {/* THE NAME WHOLE, then the count: "projects-a, 4 panes". It wraps
              rather than clipping, so no folder is ever shortened to a guess. */}
          <span className="cg-offer-k">{g.label}</span>
          <span className="cg-offer-n">, {g.paneIds.length} {g.paneIds.length === 1 ? 'pane' : 'panes'}</span>
        </div>
      ))}
      <div className="cg-offer-btns">
        <button type="button" className="cg-offer-yes" onClick={onAccept}>CREATE {n} GROUP{n === 1 ? '' : 'S'}</button>
        <button type="button" className="cg-offer-no" onClick={onDecline}>DISMISS</button>
      </div>
    </div>
  )
}
