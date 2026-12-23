/**
 * Saved boards for the smoke harness (scripts/smoke.mjs), each built inside a
 * throwaway HOME: folders, transcripts, a layout.json, and stub agents that
 * record how they were launched. Nothing here reads the real home, a real login
 * or the network, so the harness runs the same on a contributor's laptop and CI.
 */
import fs from 'node:fs'
import path from 'node:path'

export const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const slug = (cwd) => cwd.replace(/[^a-zA-Z0-9]/g, '-')

const STUB = `#!/bin/sh
# Records its argv, then stays alive the way an idle agent does.
printf '%s\\n' "$(basename "$0") $*" >> "$HOME/launches.log"
case "$*" in *daemon\\ start*|*queue*) exit 0 ;; esac
# The kind of child an agent leaves behind: it will not go on SIGTERM.
case "$*" in *--resume*|*--session-id*) "$HOME/bin/stubborn" & ;; esac
printf 'stub agent ready\\n'
exec sleep 60
`

const STUBBORN = `#!/bin/sh
trap '' TERM HUP
touch "$HOME/stubborn.started"
i=0
while [ $i -lt 60 ]; do sleep 1; i=$((i + 1)); done
`

function pane(home, n, { name, agentId = 'claude', model = 'opus' }) {
  const id = uuid(n)
  const cwd = path.join(home, 'work', name)
  fs.mkdirSync(cwd, { recursive: true })
  if (agentId === 'claude') {
    const dir = path.join(home, '.claude', 'projects', slug(cwd))
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, `${id}.jsonl`), `${JSON.stringify({
      type: 'user',
      uuid: `u-${n}`,
      timestamp: '2026-09-01T10:00:00.000Z',
      message: { role: 'user', content: `the first ask in ${name}` },
    })}\n`)
  }
  return {
    id, cwd, account: null, slot: n, railPinned: false, label: null,
    lastPromptAt: 1790000000000, archetype: null, agentId, model, effort: null,
  }
}

function duo(n, label, implementer, reviewer) {
  return {
    id: uuid(900 + n),
    label,
    members: [
      { paneId: implementer.id, role: 'implementer' },
      { paneId: reviewer.id, role: 'reviewer' },
    ],
    quest: { task: `fixture quest ${label}`, check: 'true' },
    phase: 'approved',
    round: 1,
    messages: [],
    startedAt: 1793500000000,
    endedAt: 1793500100000,
    stopReason: null,
    verdict: 'approve',
    findings: 0,
    fixed: 0,
    confirmed: 0,
    disputes: 0,
    checks: [],
    tokens: 0,
  }
}

function plainBoard(home) {
  const panes = [1, 2, 3].map((n) => pane(home, n, { name: `plain-${n}` }))
  return { panes, parties: [] }
}

function duosBoard(home) {
  const panes = [
    pane(home, 1, { name: 'solo' }),
    pane(home, 2, { name: 'duo-a' }),
    pane(home, 3, { name: 'duo-a-review' }),
    pane(home, 4, { name: 'duo-b' }),
    pane(home, 5, { name: 'duo-b-review', agentId: 'codex', model: null }),
  ]
  return { panes, parties: [duo(1, 'A', panes[1], panes[2]), duo(2, 'B', panes[3], panes[4])] }
}

function collectionsBoard(home) {
  const panes = [1, 2, 3, 4, 5, 6].map((n) => pane(home, n, { name: `grp-${n}` }))
  panes[1].railPinned = true
  return {
    panes,
    parties: [],
    features: {
      collections: {
        suggestionDeclined: true,
        collections: [
          { id: 'open', name: 'WORK', collapsed: false, paneIds: [panes[0].id, panes[1].id] },
          { id: 'shut', name: 'GAMES', collapsed: true, paneIds: [panes[2].id, panes[3].id] },
        ],
      },
    },
    collapsedMembers: 2,
  }
}

export const BOARDS = { plain: plainBoard, duos: duosBoard, collections: collectionsBoard }

/** Build `name` into `home`. Returns what was saved, for the harness to compare. */
export function buildBoard(name, home) {
  const board = BOARDS[name](home)
  const bin = path.join(home, 'bin')
  fs.mkdirSync(bin, { recursive: true })
  for (const agent of ['claude', 'codex']) {
    fs.writeFileSync(path.join(bin, agent), STUB, { mode: 0o755 })
  }
  fs.writeFileSync(path.join(bin, 'stubborn'), STUBBORN, { mode: 0o755 })
  // The app takes its PATH from a login shell, so the stubs go in through one.
  fs.writeFileSync(path.join(home, '.zshenv'), `export PATH="${bin}:/usr/bin:/bin"\n`)
  fs.mkdirSync(path.join(home, '.harnes'), { recursive: true })
  fs.writeFileSync(path.join(home, '.harnes', 'layout.json'), JSON.stringify({
    version: 1,
    window: null,
    systemId: 'nes-01',
    terminalFont: 'mono',
    projects: {},
    stage: { active: board.panes[0].id, pinned: [] },
    settings: {},
    spells: [],
    panes: board.panes,
    parties: board.parties,
    ...(board.features ? { features: board.features } : {}),
  }, null, 2))
  return board
}
