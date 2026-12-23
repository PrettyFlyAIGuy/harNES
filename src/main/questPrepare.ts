/**
 * THE QUEST DATABASE'S SLOW WORK, IN A WORKER: checking, repairing, the first
 * import. This file is both ends: `elsewhere` starts it, and run as the worker
 * it does the one job it is given and ends. Ended early it leaves nothing half
 * done (questDb/prepare.ts).
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads'
import { FEATURE_SAVED_QUESTS } from '../features/data'
import { loadEngine } from './questDb/engine'
import { prepareFolder } from './questDb/files'
import { readLegacy } from './questDb/legacy'
import { inspect, prepare, type Job, type Prepared } from './questDb/prepare'
import type { QuestDbOptions } from './questDb/store'

type Ask = { questPrepare: true; home: string } & ({ job: Job } | { inspect: string })
type Answer = { repairing: true } | { done: Prepared } | { fault: string | null } | { error: { code: string; message: string } }

/**
 * THE OLD FILES AS THIS LAUNCH FOUND THEM. The board starts at once and saves
 * over quests.json and layout.json within seconds, letting go of what it does
 * not show, so before the first import they are kept as they were.
 */
function filesAtStart(home: string, db: string): string {
  const kept = path.join(path.dirname(db), 'first-import')
  if (fs.existsSync(kept)) return kept
  if (fs.existsSync(db)) return home
  prepareFolder(db)
  const temp = `${kept}.tmp`
  fs.rmSync(temp, { recursive: true, force: true })
  fs.mkdirSync(temp, { mode: 0o700 })
  for (const name of ['quests.json', 'layout.json']) {
    const from = path.join(home, name)
    if (fs.existsSync(from)) fs.copyFileSync(from, path.join(temp, name), fs.constants.COPYFILE_FICLONE)
  }
  fs.renameSync(temp, kept)
  return kept
}

export function elsewhere(home: string, db: string): NonNullable<QuestDbOptions['elsewhere']> {
  let running: Worker | null = null
  let from = home
  try {
    from = filesAtStart(home, db)
  } catch {
    // Then they are read where they are.
  }
  const ask = (what: Ask, on: (a: Answer) => boolean): Promise<void> => new Promise((resolve, reject) => {
    const w = new Worker(path.join(path.dirname(fileURLToPath(import.meta.url)), 'questPrepare.js'), { workerData: what })
    running = w
    let answered = false
    w.on('message', (a: Answer) => {
      if ('error' in a) {
        answered = true
        reject(Object.assign(new Error(a.error.message), { code: a.error.code }))
      } else if (on(a)) {
        answered = true
        resolve()
      }
    })
    w.on('error', (err) => reject(Object.assign(new Error(String(err)), { code: 'HARNES_ENGINE' })))
    w.on('exit', () => {
      if (running === w) running = null
      if (!answered) reject(new Error('the quest worker ended without an answer'))
    })
    w.unref()
  })
  return {
    async prepare(job, repairing) {
      let done: Prepared | null = null
      await ask({ questPrepare: true, home: from, job }, (a) => {
        if ('repairing' in a) repairing()
        if (!('done' in a)) return false
        done = a.done
        return true
      })
      if (from !== home) {
        fs.rmSync(from, { recursive: true, force: true })
        from = home
      }
      return done!
    },
    async inspect(file) {
      let fault: string | null = null
      await ask({ questPrepare: true, home, inspect: file }, (a) => {
        if (!('fault' in a)) return false
        fault = a.fault
        return true
      })
      return fault
    },
    stop: () => void running?.terminate(),
  }
}

if (!isMainThread && (workerData as Ask | null)?.questPrepare) {
  const what = workerData as Ask
  const say = (a: Answer) => parentPort!.postMessage(a)
  try {
    let engine: ReturnType<typeof loadEngine>
    try {
      engine = loadEngine()
    } catch (err) {
      throw Object.assign(new Error(String(err)), { code: 'HARNES_ENGINE' })
    }
    if ('inspect' in what) say({ fault: inspect(engine, what.inspect) })
    else say({ done: prepare(what.job, { engine, legacy: () => readLegacy(what.home, (k, v) => FEATURE_SAVED_QUESTS[k]?.(v) ?? null), repairing: () => say({ repairing: true }) }) })
  } catch (err) {
    say({ error: { code: String((err as { code?: unknown }).code ?? ''), message: String(err) } })
  }
}
