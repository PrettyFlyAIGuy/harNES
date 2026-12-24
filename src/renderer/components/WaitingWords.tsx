/**
 * WHAT THEY TYPED IS NOT LOST, IT WAITS, and here it is to be seen: over the spell
 * bar, whose spells cannot go into a pane that asks either, so nothing of the
 * agent's is covered and no terminal changes its size. See renderer/keeper.
 */

import { useSyncExternalStore } from 'react'
import { onWaiting, waitingWords } from '../keeper'

/** `alone`: there is no spell bar to lie on; it stands at the foot of the pane. */
export function WaitingWords({ alone = false }: { alone?: boolean }) {
  const w = useSyncExternalStore(onWaiting, waitingWords)
  if (!w) return null
  return (
    <div className={`waiting ${alone ? 'alone' : ''}`} role="status">
      <span className="waiting-k">{w.asks ? 'WAITS FOR YOUR ANSWER' : 'WAITS FOR THE AGENT'}</span>
      {/* The end of it is what was typed last. */}
      <span className="waiting-say"><span>{w.text.slice(-160).replace(/\n/g, ' ')}</span></span>
      <span className="waiting-esc">ESC DROPS IT</span>
    </div>
  )
}
