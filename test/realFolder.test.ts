/** A project opened through a symlink, or with an accent in its path, is found again after a restart. */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { getAdapter } from '../src/agents'
import { projectSlug } from '@core/transcript'
import { createLifecycle } from '../src/main/lifecycle'
import { createBoard } from '../src/main/board'
import { createPrefs } from '../src/main/prefs'
import { isResumable } from '../src/main/layout'
import { realFolder, sessionSlug } from '../src/main/realFolder'
import { SessionWatcher } from '../src/main/watcher'
import type { Pane } from '../src/main/panes'

let home = ''
const put = (slug: string, id: string) => {
  const dir = path.join(home, '.claude/projects', slug)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, `${id}.jsonl`), '{}\n')
}
const saved = (cwd: string, id: string) => ({ id, cwd, account: null, agentId: 'claude' }) as never

beforeEach(() => {
  home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'harnes-real-')))
  vi.stubEnv('HOME', home)
  vi.stubEnv('CLAUDE_CONFIG_DIR', '')
  vi.spyOn(SessionWatcher.prototype, 'start').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  fs.rmSync(home, { recursive: true, force: true })
})

const folders = () => {
  const real = path.join(home, 'real'), link = path.join(home, 'link')
  fs.mkdirSync(real)
  fs.symlinkSync(real, link)
  const accent = path.join(home, 'café'.normalize('NFD'))
  fs.mkdirSync(accent)
  return [
    { cwd: link, slug: projectSlug(real) },
    { cwd: accent, slug: projectSlug(accent.normalize('NFC')) },
  ]
}

it('its card survives a restart', () => {
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true })
  for (const { cwd, slug } of folders()) {
    expect(slug).not.toBe(projectSlug(cwd))
    expect(isResumable(saved(cwd, 's1'))).toBe(false)
    put(slug, 's1')
    expect(isResumable(saved(cwd, 's1'))).toBe(true)
  }
})

it('a session filed under the path as given is still found, so no board loses a card', () => {
  for (const { cwd } of folders()) {
    put(projectSlug(cwd), 'old')
    expect(isResumable(saved(cwd, 'old'))).toBe(true)
    expect(sessionSlug(path.join(home, '.claude/projects'), cwd, 'old')).toBe(projectSlug(cwd))
  }
})

it('its pane watches the real transcript and keeps the folder it was opened with', async () => {
  for (const { cwd, slug } of folders()) {
    const panes = new Map<string, Pane>()
    const life = createLifecycle({
      panes, board: createBoard(), prefs: createPrefs({}), killPty: () => {}, push: () => {}, spawnPty: (async () => ({})) as never,
      ptyPid: () => null, loginShellPath: async () => '/bin', processTable: async () => new Map(), killTree: () => [], sendExit: () => {}, settled: () => true,
    })
    const id = await life.createSession(cwd, null)
    expect(panes.get(id)!.watcher!.transcriptPath).toBe(path.join(home, '.claude/projects', slug, `${id}.jsonl`))
    expect(panes.get(id)!.cwd).toBe(cwd)
  }
})

it('Codex: its record names the real folder', () => {
  const { cwd } = folders()[0]!
  const file = '/h/.codex/sessions/2026/12/21/rollout-a.jsonl'
  const head = JSON.stringify({ type: 'session_meta', payload: { id: 'x', cwd: realFolder(cwd) } }) + '\n'
  const port = {
    home: () => '/h', join: path.join,
    list: (d: string) => ((({ '/h/.codex/sessions': ['2026'], '/h/.codex/sessions/2026': ['12'], '/h/.codex/sessions/2026/12': ['21'], '/h/.codex/sessions/2026/12/21': ['rollout-a.jsonl'] }) as Record<string, string[]>)[d] ?? []).map((name) => ({ name, isDir: !name.includes('.') })),
    head: () => head, mtime: () => 5,
  }
  const ctx = { cwd, sessionId: 's', startedAt: 0, configDir: null }
  expect(getAdapter('codex').locate(ctx, port as never)).toBeNull()
  expect(getAdapter('codex').locate({ ...ctx, realCwd: realFolder(cwd) }, port as never)).toBe(file)
})

it('a folder that is not there keeps its path', () => expect(realFolder('/no/such/folder')).toBe('/no/such/folder'))
