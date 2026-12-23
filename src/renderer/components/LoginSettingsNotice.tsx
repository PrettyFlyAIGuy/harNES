/** A NAMED LOGIN'S settings.json CANNOT BE READ, so harNES left it alone (main/loginSettings). Said once a login, where a failed start is. */
import { useState } from 'react'

/** Put away for this run. Outside the component: hiding the party list must not bring it back. */
const away = new Set<string>()

export function LoginSettingsNotice({ unread }: { unread: ReadonlyArray<{ login: string; file: string }> | undefined }) {
  const [, redraw] = useState(0)
  return (
    <>
      {(unread ?? []).filter((u) => !away.has(u.login)).map((u) => (
        <div key={u.login} className="start-fail silk" role="alert">
          <div className="start-fail-sum">LOGIN SETTINGS NOT READ</div>
          <div className="start-fail-row">The settings of the login {u.login.toUpperCase()} can&apos;t be read. harNES left them as they are.</div>
          <div className="start-fail-row" style={{ overflowWrap: 'anywhere' }}>{u.file}</div>
          <div className="start-fail-btns">
            <button type="button" onClick={() => { away.add(u.login); redraw((n) => n + 1) }}>DISMISS</button>
          </div>
        </div>
      ))}
    </>
  )
}
