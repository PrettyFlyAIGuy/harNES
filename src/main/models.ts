/**
 * The model catalogue: what each installed agent says it can run, asked of the
 * agent itself. See core/models for why nothing here is a hardcoded list.
 *
 * - CODEX: a short-lived `codex app-server` over stdio, asked `model/list` -
 *   its documented catalogue, the one its own /model picker reads. About a
 *   second, one process, gone when it answers.
 * - CLAUDE CODE: `claude --help`, for the effort levels the installed CLI
 *   takes. Its models are aliases and need no asking.
 * - AUTO: each agent's own config file, so the picker can say what AUTO will
 *   actually launch on.
 *
 * Every step fails soft. An agent that is not installed, is logged out, or
 * answers in a shape this does not know simply has no live list - the pickers
 * then offer AUTO and the adapter's fallback, and nothing fails to launch.
 */

import { steadyNow } from '@core/steadyClock'
import { execFile, spawn } from 'node:child_process'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  claudeEfforts,
  codexDefaultModel,
  codexModels,
  isToken,
  tomlTopString,
  type ModelCatalog,
} from '@core/models'

export interface ModelLog {
  info(msg: string, ctx?: Record<string, unknown>): void
  warn(msg: string, ctx?: Record<string, unknown>): void
}

/** How long one agent gets to answer before its list is given up for this round. */
const ASK_TIMEOUT_MS = 10_000
/** A refresh the renderer asks for is skipped if the last one is this recent. */
const FRESH_MS = 5 * 60_000

/**
 * `model/list` from a fresh `codex app-server`, every page of it.
 *
 * Its own process rather than the shared daemon: the daemon only runs while a
 * Codex summon does, and the catalogue is wanted before that - it is what you
 * choose the summon with. Killed the moment it has answered.
 */
export function askCodex(env: NodeJS.ProcessEnv, timeoutMs = ASK_TIMEOUT_MS, bin = 'codex'): Promise<{ data: unknown[] } | null> {
  return new Promise((resolve) => {
    let done = false
    let proc: ReturnType<typeof spawn>
    try {
      proc = spawn(bin, ['app-server'], { env, stdio: ['pipe', 'pipe', 'ignore'] })
    } catch {
      resolve(null)
      return
    }
    const finish = (v: { data: unknown[] } | null) => {
      if (done) return
      done = true
      clearTimeout(timer)
      try { proc.kill() } catch { /* already gone */ }
      resolve(v)
    }
    const timer = setTimeout(() => finish(null), timeoutMs)
    proc.on('error', () => finish(null))
    proc.on('exit', () => finish(null))

    const waiting = new Map<number, (m: Record<string, unknown>) => void>()
    let buf = ''
    proc.stdout?.on('data', (chunk: Buffer) => {
      buf += chunk.toString('utf8')
      let nl: number
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl)
        buf = buf.slice(nl + 1)
        let msg: Record<string, unknown>
        try { msg = JSON.parse(line) } catch { continue }
        const id = msg['id']
        if (typeof id === 'number' && waiting.has(id)) {
          waiting.get(id)!(msg)
          waiting.delete(id)
        }
      }
    })
    let next = 0
    const ask = (method: string, params: unknown) =>
      new Promise<Record<string, unknown>>((answer) => {
        const id = ++next
        waiting.set(id, answer)
        proc.stdin?.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
      })

    void (async () => {
      const init = await ask('initialize', { clientInfo: { name: 'harnes', title: 'harNES', version: '0' }, capabilities: null })
      if (init['error']) return finish(null)
      proc.stdin?.write(JSON.stringify({ jsonrpc: '2.0', method: 'initialized' }) + '\n')
      const data: unknown[] = []
      let cursor: string | null = null
      // Paged, though today's catalogue fits on one page. Capped so a server
      // that keeps handing back a cursor cannot keep this alive.
      for (let page = 0; page < 5; page++) {
        const r = await ask('model/list', cursor ? { cursor } : {})
        const result = r['result'] as { data?: unknown; nextCursor?: unknown } | undefined
        if (!result || !Array.isArray(result.data)) return finish(page === 0 ? null : { data })
        data.push(...result.data)
        cursor = typeof result.nextCursor === 'string' && result.nextCursor ? result.nextCursor : null
        if (!cursor) break
      }
      finish({ data })
    })()
  })
}

/** `claude --help`, or null when there is no claude to ask. */
export function claudeHelp(env: NodeJS.ProcessEnv, timeoutMs = ASK_TIMEOUT_MS, bin = 'claude'): Promise<string | null> {
  return new Promise((resolve) => {
    try {
      execFile(bin, ['--help'], { env, timeout: timeoutMs, maxBuffer: 1 << 20 }, (err, stdout) => {
        resolve(err ? null : String(stdout))
      })
    } catch {
      resolve(null)
    }
  })
}

const readText = (file: string): Promise<string | null> => fsp.readFile(file, 'utf8').catch(() => null)

/** Ask every agent at once. Never throws; an agent that cannot answer is left out. */
export async function readCatalog(env: NodeJS.ProcessEnv, log: ModelLog, bins: { claude?: string; codex?: string } = {}): Promise<ModelCatalog> {
  const t0 = steadyNow()
  const home = env['HOME'] || os.homedir()
  const codexHome = env['CODEX_HOME'] || path.join(home, '.codex')
  const [list, help, toml, claudeJson] = await Promise.all([
    // The binaries CLAUDE START and CODEX START name, so the catalogue is the one that starts.
    askCodex(env, ASK_TIMEOUT_MS, bins.codex ?? 'codex'),
    claudeHelp(env, ASK_TIMEOUT_MS, bins.claude ?? 'claude'),
    readText(path.join(codexHome, 'config.toml')),
    readText(path.join(home, '.claude', 'settings.json')),
  ])
  const catalog: ModelCatalog = {}

  if (list) {
    const models = codexModels(list)
    const own = (key: string) => {
      const v = toml ? tomlTopString(toml, key) : null
      return isToken(v) ? v : null
    }
    const model = own('model') ?? codexDefaultModel(list)
    catalog['codex'] = {
      models,
      efforts: [],
      auto: { model, effort: own('model_reasoning_effort') ?? models.find((m) => m.id === model)?.defaultEffort ?? null },
      live: true,
    }
  } else {
    log.warn('models-codex-unavailable', {})
  }

  if (help !== null) {
    let settings: Record<string, unknown> = {}
    try { settings = claudeJson ? (JSON.parse(claudeJson) as Record<string, unknown>) : {} } catch { /* unreadable: defaults */ }
    catalog['claude'] = {
      // Aliases: the adapter's own list is already always current.
      models: [],
      efforts: claudeEfforts(help),
      auto: {
        model: isToken(settings['model']) ? (settings['model'] as string) : null,
        effort: isToken(settings['effortLevel']) ? (settings['effortLevel'] as string) : null,
      },
      live: true,
    }
  } else {
    log.warn('models-claude-unavailable', {})
  }

  log.info('models-read', {
    ms: steadyNow() - t0,
    codex: catalog['codex']?.models.map((m) => m.id) ?? null,
    claudeEfforts: catalog['claude']?.efforts ?? null,
  })
  return catalog
}

/**
 * The catalogue, kept current. `refresh` is cheap to call often: it skips
 * when the last answer is recent and joins a read already under way.
 */
export function createModelCatalog(deps: {
  env: () => Promise<NodeJS.ProcessEnv>
  log: ModelLog
  onChange: () => void
  /**
   * Read the catalogue some other way. The demo board passes its own fixed
   * list (main/demo DEMO_CATALOG), so nothing it shows comes from the agents
   * installed on the machine that happens to be running it.
   */
  read?: () => Promise<ModelCatalog>
  /** The binaries to ask (see main/startCheck agentBinary). Absent: `claude` and `codex`. */
  bins?: () => { claude?: string; codex?: string }
}) {
  let catalog: ModelCatalog = {}
  let readAt = 0
  let inflight: Promise<void> | null = null
  return {
    get: (): ModelCatalog => catalog,
    refresh(force = false): Promise<void> {
      if (inflight) return inflight
      if (!force && steadyNow() - readAt < FRESH_MS) return Promise.resolve()
      inflight = (async () => {
        try {
          catalog = deps.read ? await deps.read() : await readCatalog(await deps.env(), deps.log, deps.bins?.() ?? {})
          readAt = steadyNow()
          deps.onChange()
        } catch (err) {
          deps.log.warn('models-read-failed', { err: String(err) })
        } finally {
          inflight = null
        }
      })()
      return inflight
    },
  }
}
