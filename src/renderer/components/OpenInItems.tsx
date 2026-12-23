/**
 * OPEN IN CODEX, OPEN IN CLAUDE: the ▾ pane menu's way to ⌥⌘N, one for each other
 * agent on this Mac. The key is on the first, the one it opens.
 */

import { ADAPTERS } from '../../agents'
import { CmdKey } from './CmdKey'

export function OpenInItems({ own, missing, onOpen }: { own: string; missing?: Record<string, boolean>; onOpen: (agentId: string) => void }) {
  const others = ADAPTERS.filter((a) => a.id !== own)
  return (
    <>
      {others.filter((a) => missing?.[a.id] !== true).map((a) => {
        const name = (a.start?.name ?? a.label).toUpperCase()
        return (
          <button key={a.id} type="button" className="stage-eject" onClick={() => onOpen(a.id)} title={`Open this folder in ${a.start?.name ?? a.label}, beside this pane`}>
            <span>OPEN IN {name}</span>
            {a === others[0] ? <span className="hk">⌥<CmdKey />N</span> : null}
          </button>
        )
      })}
    </>
  )
}
