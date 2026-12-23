/**
 * Does each agent actually work ON THIS MACHINE?
 *
 *   npx tsx scripts/verify-agents.ts
 *
 * The unit tests pin the rules; this answers the different question the rules
 * cannot - whether the agents installed here still record what the adapters
 * believe they record. That distinction is not academic. Every adapter test
 * passed while Codex support was broken outright, because the fixtures were
 * shaped from rollouts that were current when they were written and the real
 * format had moved on underneath them. A test suite cannot notice that. This
 * can, because it reads the files the agents wrote today.
 *
 * It SPENDS NOTHING and starts no agent: it takes the newest session each agent
 * has already recorded, hands the adapter exactly what the app would hand it for
 * a pane opened on that directory, and reports what came back. A row that reads
 * "no reading" is a pane that would sit blank in the rail.
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ADAPTERS, type AgentAdapter } from '../src/agents'
import { NODE_FS } from '../src/agents/nodeFs'
import { hpFromContext } from '../src/core/context'

const GREEN = '[32m'
const RED = '[31m'
const DIM = '[2m'
const OFF = '[0m'

interface Probe {
  /** The record the adapter was pointed at, if it found one. */
  file: string | null
  cwd: string
  detail: string[]
  ok: boolean
}

/** Newest file under a tree matching a predicate, with its mtime. */
function newest(root: string, keep: (name: string) => boolean, depth = 5): { file: string; mtime: number } | null {
  let best: { file: string; mtime: number } | null = null
  const walk = (dir: string, d: number): void => {
    if (d > depth) return
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      const full = path.join(dir, e.name)
      if (e.isDirectory()) walk(full, d + 1)
      else if (keep(e.name)) {
        try {
          const t = fs.statSync(full).mtimeMs
          if (!best || t > best.mtime) best = { file: full, mtime: t }
        } catch {
          /* unreadable is not a candidate */
        }
      }
    }
  }
  walk(root, 0)
  return best
}

/**
 * Ask an adapter to find and read a session it really wrote.
 *
 * The pane is dated one minute BEFORE the record, which is what a real pane
 * looks like: harNES starts, the agent writes its first line a moment later.
 */
function probe(adapter: AgentAdapter, cwd: string, startedAt: number, sessionId: string): Probe {
  const found = adapter.locate({ cwd, sessionId, startedAt, configDir: null }, NODE_FS)
  if (!found) return { file: null, cwd, detail: ['locate found no record for this directory'], ok: false }
  const full = path.isAbsolute(found) ? found : path.join(cwd, found)
  let text = ''
  try {
    text = fs.readFileSync(full, 'utf8')
  } catch {
    return { file: full, cwd, detail: ['located a file that cannot be read'], ok: false }
  }
  const r = adapter.parse(text)
  const detail: string[] = []
  detail.push(`model ${r.model ?? '—'}`)
  if (r.contextUsed != null && r.contextWindow) {
    const hp = hpFromContext(r.contextUsed, r.contextWindow, r.contextInferred ?? false)
    detail.push(`ctx ${r.contextUsed}/${r.contextWindow} → ${hp.remainingPct}% HP`)
  } else if (r.contextWindow) {
    detail.push(`window ${r.contextWindow}, no count yet`)
  } else {
    detail.push('no context')
  }
  detail.push(`turns ${r.tasksCompleted ?? 0}`)
  if (adapter.hiresSubagents) detail.push(`mercs ${(r.mercs ?? []).length}`)
  // A located record that yields NOTHING is the failure this exists to catch:
  // the pane looks healthy and every gauge on it is blank.
  const ok = Boolean(r.model || r.contextWindow || r.tasksCompleted)
  return { file: full, cwd, detail, ok }
}

function report(name: string, p: Probe | null, note?: string): boolean {
  if (!p) {
    console.log(`${DIM}· ${name}: nothing recorded on this machine to check against${OFF}`)
    if (note) console.log(`  ${DIM}${note}${OFF}`)
    return true // not a failure of the adapter; there is simply no evidence here
  }
  const mark = p.ok ? `${GREEN}✓${OFF}` : `${RED}✗${OFF}`
  console.log(`${mark} ${name}`)
  console.log(`  ${DIM}cwd${OFF}  ${p.cwd}`)
  console.log(`  ${DIM}file${OFF} ${p.file ? path.basename(p.file) : '—'}`)
  console.log(`  ${DIM}read${OFF} ${p.detail.join(' · ')}`)
  return p.ok
}

let failures = 0

// ---- Codex: discovers its record afterwards, by directory and time ----------
{
  const root = path.join(os.homedir(), '.codex', 'sessions')
  const found = newest(root, (n) => n.startsWith('rollout-') && n.endsWith('.jsonl'))
  let p: Probe | null = null
  if (found) {
    // The cwd has to come from the file, because that is the only thing tying a
    // rollout to a pane - and reading it is itself half of what is being tested.
    const head = NODE_FS.head(found.file, 16_000) ?? ''
    const m = /"cwd"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(head)
    const cwd = m ? JSON.parse(`"${m[1]}"`) : null
    if (cwd) p = probe(ADAPTERS.find((a) => a.id === 'codex')!, cwd, found.mtime - 60_000, '')
    else console.log(`${RED}✗${OFF} codex: newest rollout has no readable cwd — locate can never match a pane`)
  }
  if (!report('codex · newest rollout', p, 'run codex once, then re-run this')) failures++
}

// ---- Claude Code: assigns the id, so the path is known in advance -----------
{
  const root = path.join(os.homedir(), '.claude', 'projects')
  const found = newest(root, (n) => n.endsWith('.jsonl'))
  if (!found) {
    report('claude · newest transcript', null, 'run claude once, then re-run this')
  } else {
    // Claude Code's reader is the watcher, not the adapter - the adapter exists
    // to declare the launch. So what is checked here is the thing the watcher
    // depends on: that a session id maps to a file that exists and has content.
    const sessionId = path.basename(found.file, '.jsonl')
    const size = fs.statSync(found.file).size
    const ok = size > 0 && /^[0-9a-f-]{36}$/.test(sessionId)
    console.log(`${ok ? `${GREEN}✓${OFF}` : `${RED}✗${OFF}`} claude · newest transcript`)
    console.log(`  ${DIM}file${OFF} ${path.basename(found.file)}`)
    console.log(`  ${DIM}read${OFF} ${(size / 1024).toFixed(0)}KB · session id ${ok ? 'well-formed' : 'UNEXPECTED SHAPE'}`)
    if (!ok) failures++
  }
}

// ---- Are the binaries even here? -------------------------------------------
console.log()
for (const a of ADAPTERS) {
  const cmd = a.launch({ sessionId: '', resume: false, model: null }).command
  const hit = (process.env['PATH'] ?? '')
    .split(':')
    .map((d) => path.join(d, cmd))
    .find((f) => {
      try {
        fs.accessSync(f, fs.constants.X_OK)
        return true
      } catch {
        return false
      }
    })
  console.log(`${hit ? `${GREEN}✓${OFF}` : `${DIM}·${OFF}`} ${a.id} binary: ${hit ?? 'not on PATH'}`)
}

process.exit(failures > 0 ? 1 : 0)
