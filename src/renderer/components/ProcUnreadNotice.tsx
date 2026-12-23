/** THE MAC'S PROCESS LIST CANNOT BE READ (main/procHealth), said where "QUESTS NOT SAVED" is. Dismissed for this spell of it alone, and
 * said again if it gets worse (the list itself, where only the open files could not be read). */
import { useState } from 'react'
import type { ProcUnread } from '@shared/ipc'

/** Is this what was dismissed, or less? One that began since, or is worse, is said. */
export const hushed = (u: ProcUnread, d: { at: number; list: boolean } | null): boolean => d !== null && u.since <= d.at && (d.list || !u.list)

export function ProcUnreadNotice({ unread }: { unread: ProcUnread | null | undefined }) {
  const [dismissed, setDismissed] = useState<{ at: number; list: boolean } | null>(null)
  if (!unread || hushed(unread, dismissed)) return null
  return (
    <div className="start-fail silk" role="alert">
      <div className="start-fail-sum">QUESTS MAY BE WRONG</div>
      <div className="start-fail-row">{unread.message}</div>
      <div className="start-fail-btns">
        <button type="button" onClick={() => setDismissed({ at: Math.max(Date.now(), unread.since), list: unread.list === true })}>DISMISS</button>
      </div>
    </div>
  )
}
