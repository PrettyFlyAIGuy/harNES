/** MANY AGENTS CUT OFF TOGETHER, as by a crash with twelve at work: one line over the party's list, always in sight, not twelve red cards (core/cutOff). */

import { CUT_OFF_MANY_SAY, cutOffManyHead } from '@core/cutOff'

export function CutOffNotice({ n, onDismiss }: { n: number; onDismiss: () => void }) {
  if (n === 0) return null
  return (
    <div className="start-fail cut-many silk" role="status">
      <div className="start-fail-sum" style={{ color: 'var(--hn-text)' }}>{cutOffManyHead(n)}</div>
      <div className="start-fail-row">{CUT_OFF_MANY_SAY}</div>
      <div className="start-fail-btns">
        <button type="button" onClick={onDismiss}>DISMISS</button>
      </div>
    </div>
  )
}
