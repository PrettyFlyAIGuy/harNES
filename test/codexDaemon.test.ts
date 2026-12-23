// A Codex terminal served by the app-server daemon writes source "vscode"
// (header as Codex 0.179.0 writes it). Its pane must be tied to it, and an
// editor's own session, which says the same source, must not be.
import { describe, expect, it } from 'vitest'
import { CODEX } from '../src/agents/codex'

const head = (source: string, originator = 'codex-tui') => JSON.stringify({
  timestamp: '2026-12-22T01:52:45.450Z', type: 'session_meta',
  payload: { id: '01a29b72-3b60-7861-a802-8712c50f71f8', cwd: '/w/my-gamma', originator, cli_version: '0.179.0', source, thread_source: 'user' },
}) + '\n'
const locate = (source: string, originator?: string) => {
  const file = '/h/.codex/sessions/2026/12/21/rollout-2026-12-21T17-52-00-01a29b72-3b60-7861-a802-8712c50f71f8.jsonl'
  const name = file.split('/').pop()!
  const dirs: Record<string, Array<{ name: string; isDir: boolean }>> = { '/h/.codex/sessions': [{ name: '2026', isDir: true }], '/h/.codex/sessions/2026': [{ name: '12', isDir: true }], '/h/.codex/sessions/2026/12': [{ name: '21', isDir: true }], '/h/.codex/sessions/2026/12/21': [{ name, isDir: false }] }
  const fs = { list: (d: string) => dirs[d] ?? [], mtime: () => 1797904400000, head: () => head(source, originator), join: (...p: string[]) => p.join('/'), home: () => '/h' }
  return CODEX.locate!({ cwd: '/w/my-gamma', startedAt: 1797904300000, sessionId: 'x', configDir: null }, fs)
}
describe('a Codex pane finds its own record', () => {
  it('embedded server: source cli', () => { expect(locate('cli')).not.toBeNull() })
  it('app-server daemon: source vscode, originator codex-tui', () => { expect(locate('vscode')).not.toBeNull() })
  it('an editor session in the same folder is not the pane\'s', () => { expect(locate('vscode', 'codex_vscode')).toBeNull() })
})
