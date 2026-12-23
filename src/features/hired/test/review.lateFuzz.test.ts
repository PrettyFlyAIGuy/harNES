/** Random lives of a Claude background job against a truth model: which run it is on, what the owner did to it. */
import fs from 'node:fs'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import { isCleared, isSeen, type QuestRecord } from '@core/quests'
import { AskBook, askPlace } from '../../../main/askBook'
import { asMerc } from '../core'
import { Board } from './harness'
vi.mock('../../../main/pty', () => ({ ptyPid: () => null, processStarts: async () => new Map() }))
const KEY = 'claude-job:cj1'
const rng = (seed: number) => () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/perm-question/state-after.json'), 'utf8'))
const LIVES = Number(process.env['LIVES'] ?? 60), STEPS = 28
const total = { lates: 0, clicks: 0, died: 0, diedClicks: 0, no: 0, noClicks: 0 }
type Bad = { what: string; life: number; log: string[] }
async function life(n: number): Promise<{ bad: Bad[]; runs: number; names: number; ends: number }> {
  const r = rng(n * 104729 + Number(process.env['SEED'] ?? 1)), pick = <T,>(xs: T[]): T => xs[Math.floor(r() * xs.length)]!
  const b = new Board([{ id: 'p1', slot: 1, cwd: '/w/site', sessionId: 's1', pid: 100 }])
  const start = b.now, log: string[] = [], bad: Bad[] = []
  const iso = (t: number) => new Date(t).toISOString()
  const tr = path.join(b.claude, 'projects', 'job.jsonl')
  fs.mkdirSync(path.dirname(tr), { recursive: true })
  const say = (text: string) => fs.appendFileSync(tr, JSON.stringify({ type: 'user', timestamp: iso(b.now), message: { role: 'user', content: text } }) + '\n')
  say('count')
  // TRUTH
  let run = 1, phase: 'working' | 'asks' | 'rest' | 'over' = 'working', word = 'done', updated = b.now, terminal: number | null = null, live: string | null = 'busy', idleSince = 0
  const put = (o: object) => {
    const f = path.join(b.claude, 'jobs', 'cj1', 'state.json'); fs.mkdirSync(path.dirname(f), { recursive: true })
    const s: Record<string, unknown> = { ...fixture, createdAt: iso(start), updatedAt: iso(updated), linkScanPath: tr, respawnFlags: ['--plugin-dir', '/x/summon-link/p1'], needs: null, fan: null, inFlight: { tasks: 0, queued: 0, kinds: [], drainableMonitors: 0 }, ...o }
    delete s['lastTerminalAt']; delete s['firstTerminalAt']; if (terminal !== null) { s['lastTerminalAt'] = iso(terminal); s['firstTerminalAt'] = iso(terminal) }
    fs.writeFileSync(f, JSON.stringify(s))
  }
  const file = () => phase === 'over' ? put({ state: word, tempo: 'idle', output: { result: `answer of run ${run}` } }) : phase === 'asks' ? put({ state: 'blocked', tempo: 'blocked', needs: 'Which bed?' }) : phase === 'rest' ? put({ state: 'working', tempo: 'idle', detail: 'x' }) : put({ state: 'working', tempo: 'active', detail: `step ${updated}` })
  const proc = () => {
    const f = path.join(b.claude, 'sessions', '700.json')
    if (live === null) { fs.rmSync(f, { force: true }); b.procs = []; return }
    const birth = Math.floor(start / 1000) * 1000
    b.procs = [{ pid: 700, ppid: 1, command: 'claude --bg', birth }]
    fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify({ kind: 'bg', pid: 700, jobId: 'cj1', status: live, procStart: new Date(birth).toString() }))
  }
  file(); proc()
  let book = new AskBook()
  const handlers = () => { const m = new Map<string, (...a: unknown[]) => unknown>(); b.f.ipc!({ handle: (k: string, f: (...a: unknown[]) => unknown) => m.set(k, f), on: () => {} } as never); return m }
  const h = (re: RegExp) => [...handlers()].find(([k]) => re.test(k))![1]
  const job = () => b.view()['p1']?.find((j) => j.id === KEY)
  const rec = () => (b.f.persist!() as { records: QuestRecord[] }).records.find((x) => x.nativeId === KEY)
  const nameOf = new Map<string, number>(); let lastName = '', lastRun = 0, ends = 0, workSeen = 0
  let dismissedRun = 0, dismissedKind = '', lastSeenRun = 0
  const look = async (times = 1) => {
    for (let i = 0; i < times; i++) { b.now += 10_000; await b.f.scanNow() }
    const x = rec(); if (!x) { bad.push({ what: 'no record', life: n, log: [...log] }); return }
    const name = x.attemptId!, first = nameOf.get(name)
    // The person's mark on an earlier run must never lie on this one, once its file has said it went on.
    const j = job()
    if (!j && !(dismissedRun === run)) bad.push({ what: `HIDDEN run ${run} (${phase}${phase === 'over' ? ' ' + word : ''}, dismissed was run ${dismissedRun} ${dismissedKind})`, life: n, log: [...log, `name ${name}`] })
    if (j && dismissedRun === run) bad.push({ what: `BACK though dismissed (${phase}${phase === 'over' ? ' ' + word : ''}, was ${dismissedKind}, reads ${j.state})`, life: n, log: [...log, `name ${name}`] })
    if (isSeen(x) && lastSeenRun !== run) bad.push({ what: `SEEN carried to run ${run}`, life: n, log: [...log, `name ${name}`] })
    if (lastRun === run && lastName !== name && phase !== 'over') renames.push(`${phase}`)
    if (first !== undefined && first !== run && dealt.has(name)) bad.push({ what: `NAME of a dealt-with run ${first} again on ${run}`, life: n, log: [...log, `name ${name}`] })
    if (first === undefined) nameOf.set(name, run)
    lastName = name; lastRun = run
    const lists = [{ kind: 'hired-claude', mercs: j ? [{ ...asMerc(j, 'claude job'), attempt: j.attempt ?? null }] : [], open: (m: { state: string }) => m.state === 'asked' }]
    book.note(askPlace('p1', 's1'), lists as never, false, b.now)
  }
  /** Lost, and dealt with by the owner: written again it is a new run, since the mark was on the loss. */
  let lossDealt = false
  const takenUp = () => { if (lossDealt) { run++; lossDealt = false } }
  const isLoss = (state: string | undefined) => state === 'lost-contact' || state === 'outcome-unknown'
  /** The job moves on while nobody looks. */
  const progress = () => {
    takenUp()
    b.now += Math.floor(r() * 20_000) + 1_000
    if (phase === 'over') { run++; if (r() < 0.5) { phase = 'working'; say('and now'); live = 'busy' } else { say('short one'); terminal = b.now; word = 'done'; ends++ } }
    else if (phase === 'rest') { run++; phase = 'working'; say('go on'); live = 'busy' }
    else if (phase === 'asks') { phase = 'working'; live = 'busy' }
    else if (r() < 0.5) { phase = 'over'; word = 'done'; terminal = b.now; live = 'idle'; ends++ }
    updated = b.now; file(); proc()
  }
  let lates = 0, clicks = 0
  const renames: string[] = []; const dealt = new Set<string>()
  await look()
  for (let s = 0; s < STEPS; s++) {
    b.now += Math.floor(r() * 40_000) + 1_000
    const act = phase === 'over' ? pick(['again', 'again', 'direct', 'tidy', 'dismiss', 'seen', 'restart', 'gone', 'look', 'late', 'late']) : phase === 'rest' ? pick(['goon', 'goon', 'goonLate', 'dismiss', 'restart', 'gone', 'back', 'look', 'end', 'late', 'late']) : phase === 'asks' ? pick(['answer', 'answer', 'answer', 'restart', 'look', 'end', 'late', 'late']) : pick(['write', 'write', 'write', 'ask', 'end', 'end', 'interrupt', 'restart', 'lose', 'look', 'dismiss', 'late', 'late'])
    log.push(`${act}@${Math.round((b.now - start) / 1000)}`)
    const wrote = () => { takenUp(); updated = b.now; file() }
    if (act === 'write') { live = 'busy'; wrote() }
    else if (act === 'ask') { phase = 'asks'; terminal = b.now; live = 'waiting'; wrote() }
    else if (act === 'answer') { phase = 'working'; live = 'busy'; wrote() }
    else if (act === 'end') { if (phase === 'rest') { run++ } phase = 'over'; word = pick(['done', 'done', 'done', 'failed', 'stopped']); terminal = b.now; live = pick(['idle', null]); wrote(); ends++ }
    else if (act === 'interrupt') { phase = 'rest'; say('[Request interrupted by user]'); live = 'idle'; wrote(); proc(); await look(9) }
    else if (act === 'goon') { run++; phase = 'working'; say('go on'); live = 'busy'; wrote() }
    else if (act === 'goonLate') { run++; phase = 'working'; say('go on'); live = 'busy'; proc(); await look(); b.now += 5_000; wrote() }
    else if (act === 'again') { run++; phase = 'working'; say('and now'); live = 'busy'; wrote() }
    else if (act === 'direct') { run++; say('short one'); terminal = b.now; word = 'done'; wrote(); ends++ }
    else if (act === 'tidy') wrote()
    else if (act === 'gone') live = null
    else if (act === 'back') live = 'idle'
    else if (act === 'lose') { live = null; proc(); b.now += 31 * 60_000; await look(6); log.push(`lost:${job()?.state}`); if (r() < 0.6) { const j = job(); if (j) { await h(/hiredClear/)(null, ['p1'], [{ pane: 'p1', id: KEY, attempt: j.attempt }]); if (!job()) { dismissedRun = run; dismissedKind = 'lost'; dealt.add(j.attempt!) } } } await look(); /* written again: the owner dealt with the lost one */ b.now += 5_000; lossDealt ||= dismissedRun === run; live = 'busy'; wrote() }
    else if (act === 'dismiss') { const j = job(); if (j) { await h(/hiredClear/)(null, ['p1'], [{ pane: 'p1', id: KEY, attempt: j.attempt }]); if (!job()) { dismissedRun = run; dismissedKind = j.state; lossDealt ||= isLoss(j.state); dealt.add(j.attempt!); log.push(`(gone:${j.state})`) } } }
    else if (act === 'seen') { const j = job(); if (j) { await h(/hiredSeen/)(null, [j.key], [j.attempt]); if (isSeen(rec()!)) { lastSeenRun = run; lossDealt ||= isLoss(j.state); dealt.add(j.attempt!) } } }
    else if (act === 'restart') { b.restart(); book = new AskBook(JSON.parse(JSON.stringify(book.saved()))) }
    else if (act === 'late') {
      lates++
      // Told No just before harNES closed: written, and looked at once, so what is saved says at work and nothing is newer.
      const no = phase === 'working' && live !== null && r() < 0.35; if (no) { phase = 'rest'; say('[Request interrupted by user]'); live = 'idle'; wrote(); proc(); b.now += 10_000; await b.f.scanNow(); total.no++ }
      const saved = JSON.parse(JSON.stringify(b.f.persist!())); const closed = !no && r() < 0.5
      if (closed) progress()
      // Or its process died then, long enough ago to be told so at the first look.
      const died = phase === 'working' && r() < 0.35; if (died) { live = null; b.now += 31 * 60_000; total.died++ }
      b.saved = undefined; (b as unknown as { start(): void }).start(); proc()
      for (let i = no || phase === 'rest' ? 9 : r() < 0.5 ? 1 : 2; i > 0; i--) { b.now += 10_000; await b.f.scanNow() }
      const j = job(), click = pick(['none', 'dismiss', 'dismiss', 'seen'])
      if (j && click === 'dismiss') { await h(/hiredClear/)(null, ['p1'], [{ pane: 'p1', id: KEY, attempt: j.attempt }]); if (!job()) { clicks++; if (died) total.diedClicks++; if (no) total.noClicks++; dismissedRun = run; lossDealt ||= isLoss(j.state); dismissedKind = `${j.state} before the board` } }
      if (j && click === 'seen') { await h(/hiredSeen/)(null, [j.key], [j.attempt]); if (isSeen(rec()!)) { clicks++; if (died) total.diedClicks++; lossDealt ||= isLoss(j.state); lastSeenRun = run } }
      const after = r() < Number(process.env['MOVES'] ?? 0.35), late = r() < 0.5; if (after && !late) progress()
      log.push(`(${closed ? 'moved on while closed, ' : ''}row ${j?.state}, ${click}${after ? ', moved on' : ''}, board back)`)
      b.f.restore!(saved)
      if (after && late) progress()
      if (r() < 0.3) { const again = JSON.parse(JSON.stringify(b.f.persist!())); void again }
    }
    proc()
    await look()
  }
  b.dispose()
  total.lates += lates; total.clicks += clicks
  if (renames.length) bad.push({ what: `RENAMED within a run while ${[...new Set(renames)].join(',')}`, life: n, log })
  return { bad, runs: run, names: nameOf.size, ends }
}
it('random lives', async () => {
  const all: Bad[] = []; let runs = 0, names = 0, ends = 0
  for (let n = 0; n < LIVES; n++) { const x = await life(n); all.push(...x.bad); runs += x.runs; names += x.names; ends += x.ends }
  const kinds = new Map<string, Bad[]>()
  for (const x of all) { const k = x.what.replace(/\d+/g, '#'); kinds.set(k, [...(kinds.get(k) ?? []), x]) }
  expect([runs > 0, names > 0, ends > 0, total.lates > 0, total.clicks > 0, total.diedClicks > 0, total.noClicks > 0]).toEqual([true, true, true, true, true, true, true])
  if (process.env['LIVES']) console.log('FUZZ', LIVES, JSON.stringify(total), 'bad', all.length)
  for (const [k, xs] of kinds) { const m = xs.sort((a, c) => a.log.length - c.log.length)[0]!; console.log('FUZZ', xs.length, k, '| life', m.life, '|', m.log.join(' ')) }
  expect(all).toEqual([])
}, 600_000)
