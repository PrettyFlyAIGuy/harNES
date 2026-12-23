/**
 * QUESTS ARE NOT BEING SAVED, said at the top of the party for as long as it is
 * true: a full disk or a locked file is something only the owner can fix, and
 * finding out later is finding out too late. See main/questDb status.
 */

import { useState } from 'react'
import type { QuestSaving } from '@shared/ipc'

export function QuestSaveNotice({ saving }: { saving: QuestSaving | null | undefined }) {
  const [dismissed, setDismissed] = useState<string | null>(null)
  if (!saving || dismissed === saving.message) return null
  return (
    <div className="start-fail silk" role="alert">
      <div className="start-fail-sum">{saving.failing ? 'QUESTS NOT SAVED' : 'QUEST HISTORY'}</div>
      <div className="start-fail-row">{saving.message}</div>
      <div className="start-fail-btns">
        <button type="button" onClick={() => setDismissed(saving.message)}>DISMISS</button>
      </div>
    </div>
  )
}
