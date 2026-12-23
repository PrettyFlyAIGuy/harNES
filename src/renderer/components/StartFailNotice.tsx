/**
 * A LAUNCH THAT QUIT AS IT STARTED, said at the top of the party.
 *
 * Before this, a START line the agent refused opened a pane that was gone a
 * moment later, card and all, with nothing anywhere saying why. The pane still
 * goes (there is no process left in it), but the rail says which one it was
 * and the first thing the agent printed, in red because the agent refused to
 * start. CONFIG says the same under the row, until a later pane gets going.
 * See main/startReport.
 */

import type { StartFailure } from '@core/startFlags'

export function StartFailNotice({ failures, onConfig, onDismiss, onTry }: {
  failures: Record<string, StartFailure> | undefined
  onConfig: () => void
  onDismiss: (agentId: string) => void
  onTry?: (paneIds: string[]) => void
}) {
  const list = Object.entries(failures ?? {}).filter(([, f]) => !f.kept).sort((a, b) => b[1].launchedAt - a[1].launchedAt)
  if (list.length === 0) return null
  return (
    <>
      {list.map(([agentId, f]) => (
        <div key={agentId} className="start-fail silk" role="alert">
          <div className="start-fail-sum">{f.login ? `${f.login.slots.map((n) => `P${n}`).join(', ')} NOT STARTED` : <>P{f.slot} {f.agentLabel} {f.missing ? 'WAS NOT FOUND' : 'QUIT AS IT STARTED'}</>}</div>
          {(f.lines.length ? f.lines.slice(0, 1) : [`It exited with code ${f.code}.`]).map((l) => (
            <div key={l} className="start-fail-row">{l}</div>
          ))}
          {f.login ? <div className="start-fail-row" style={{ overflowWrap: 'anywhere' }}>{f.login.file}</div> : null}
          <div className="start-fail-btns">
            {!f.login ? <button type="button" className="start-fail-yes" onClick={onConfig}>OPEN CONFIG</button>
              : f.login.panes.length > 0 ? <button type="button" className="start-fail-yes" onClick={() => onTry?.(f.login!.panes)}>TRY AGAIN</button> : null}
            <button type="button" onClick={() => onDismiss(agentId)}>DISMISS</button>
          </div>
        </div>
      ))}
    </>
  )
}
