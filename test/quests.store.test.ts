/**
 * Against real files: the host's quest store,
 * checkpoints, migration from every saved shape, the restore baseline read
 * through a real watcher, and CLEAR keeping to its attempt.
 */
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { QuestStore, legacyHelperRecords, parseQuestStore } from '../src/main/quests'
import { SessionWatcher, stampAttempt } from '../src/main/watcher'
import { checkpointFile, loadCheckpoint, saveCheckpoint } from '../src/main/checkpoint'
import { loadNoticeIndex, saveNoticeIndex } from '../src/main/noticeIndex'
import { printBefore } from '../src/main/recordFile'
import { newRecord, questKey } from '@core/quests'
import { mercWord } from '@core/subagents'

const readIdOf = async (f: string, through: number) => { const st = fs.statSync(f); return { dev: st.dev, ino: st.ino, print: await printBefore(f, through), printAt: through } }


const SESSION = '710af846-e0bf-4bca-87a7-98bb8ed693b4'
const SLUG = '-w-app'
const A = 'ac173709894572e30' // key c173709894572e30
const KA = 'c173709894572e30'
const B = 'abbbbbbbbbbbbbbb1' // key bbbbbbbbbbbbbbb1
const KB = 'bbbbbbbbbbbbbbb1'

let root: string
let home: string
let subagents: string
const line = (o: unknown) => JSON.stringify(o) + '\n'
const turn = (stop: string, tool?: string, at: number = Date.now()) =>
  line({ type: 'assistant', timestamp: new Date(at).toISOString(), message: { model: 'claude-opus-5', stop_reason: stop, content: tool ? [{ type: 'tool_use', name: tool, id: 't1', input: {} }] : [{ type: 'text', text: 'ok' }], usage: { input_tokens: 1, output_tokens: 1 } } })

beforeEach(async () => {
  root = await fsp.mkdtemp(path.join(os.tmpdir(), 'quests-'))
  home = path.join(root, 'harnes')
  subagents = path.join(root, SLUG, SESSION, 'subagents')
  await fsp.mkdir(subagents, { recursive: true })
  await fsp.writeFile(path.join(root, SLUG, `${SESSION}.jsonl`), turn('end_turn'))
})
afterEach(async () => {
  await fsp.chmod(subagents, 0o755).catch(() => {})
  await fsp.rm(root, { recursive: true, force: true }).catch(() => {})
})

async function agent(id: string, lines: string[], meta: Record<string, unknown> = { agentType: 'general-purpose', description: id }): Promise<void> {
  await fsp.writeFile(path.join(subagents, `agent-${id}.meta.json`), JSON.stringify(meta))
  await fsp.writeFile(path.join(subagents, `agent-${id}.jsonl`), lines.join(''))
}
const noticeOf = (key: string, at: number = Date.now()) => line({ type: 'queue-operation', operation: 'enqueue', timestamp: new Date(at).toISOString(), content: `<task-notification><task-id>${key}</task-id><status>completed</status></task-notification>` })
const watch = (quests: QuestStore) => new SessionWatcher(SESSION, SLUG, () => {}, root, path.join(home, 'cache', 'notices'), quests)

describe('the store on disk', () => {
  it('saves whole and reads back the same', async () => {
    const file = path.join(home, 'quests.json')
    const a = new QuestStore({ file })
    a.importLegacy('s1', { read: ['k1'], cleared: { k2: '1:2|3:4' } })
    a.noteTeardown(5, 1)
    await a.save()
    const b = new QuestStore({ file })
    expect(b.data()).toEqual(a.data())
    expect(parseQuestStore(fs.readFileSync(file, 'utf8'))).toEqual(a.data())
  })

  it('PARTIAL WRITE: a torn file is put aside, never written over, and the store starts clean', async () => {
    const file = path.join(home, 'quests.json')
    const a = new QuestStore({ file })
    a.importLegacy('s1', { cleared: { k2: 'x' } })
    a.saveSync()
    const whole = fs.readFileSync(file, 'utf8')
    fs.writeFileSync(file, whole.slice(0, Math.floor(whole.length / 2)))
    const b = new QuestStore({ file, now: () => 42 })
    expect(b.all()).toEqual([])
    expect(fs.readFileSync(`${file}.bad-42`, 'utf8')).toBe(whole.slice(0, Math.floor(whole.length / 2)))
    b.importLegacy('s2', null)
    b.saveSync()
    expect(parseQuestStore(fs.readFileSync(file, 'utf8'))).not.toBeNull()
  })

  it('PARTIAL WRITE: a temp file left by a crash mid-save changes nothing', async () => {
    const file = path.join(home, 'quests.json')
    const a = new QuestStore({ file })
    a.importLegacy('s1', { cleared: { k2: 'x' } })
    a.saveSync()
    fs.writeFileSync(`${file}.999.tmp`, '{"v":2,"records":[{"v":2')
    expect(new QuestStore({ file }).data()).toEqual(a.data())
  })

  it('a teardown is recorded only when something was at work', () => {
    const s = new QuestStore()
    s.noteTeardown(5, 1)
    expect(s.teardowns()).toEqual([])
    s.settle('s1', [newRecord('helper', 'k', { sessionId: 's1', state: 'working' })], true)
    s.noteTeardown(9, 1)
    expect(s.teardowns()).toEqual([{ at: 9, appStartedAt: 1 }])
  })
})

describe('checkpoints', () => {
  const src = () => path.join(root, 't.jsonl')
  const dir = () => path.join(root, 'ck')
  const isN = (x: unknown): x is { n: number } => !!x && typeof (x as { n?: unknown }).n === 'number'

  it('read back while the file only grows', async () => {
    fs.writeFileSync(src(), 'a\nb\n')
    await saveCheckpoint(dir(), src(), 'test', 4, { n: 2 }, await readIdOf(src(), 4))
    fs.appendFileSync(src(), 'c\n')
    expect(await loadCheckpoint(dir(), src(), 'test', isN)).toMatchObject({ through: 4, facts: { n: 2 } })
  })
  it('a REPLACED file reindexes, even with the same bytes', async () => {
    fs.writeFileSync(src(), 'a\nb\n')
    await saveCheckpoint(dir(), src(), 'test', 4, { n: 2 }, await readIdOf(src(), 4))
    fs.rmSync(src())
    fs.writeFileSync(`${src()}.new`, 'a\nb\n')
    fs.renameSync(`${src()}.new`, src())
    expect(await loadCheckpoint(dir(), src(), 'test', isN)).toBeNull()
  })
  it('a TRUNCATED file reindexes', async () => {
    fs.writeFileSync(src(), 'a\nb\n')
    await saveCheckpoint(dir(), src(), 'test', 4, { n: 2 }, await readIdOf(src(), 4))
    fs.truncateSync(src(), 2)
    expect(await loadCheckpoint(dir(), src(), 'test', isN)).toBeNull()
  })
  it('PARTIAL WRITE: a torn checkpoint is none, and another kind of facts is none', async () => {
    fs.writeFileSync(src(), 'a\nb\n')
    await saveCheckpoint(dir(), src(), 'test', 4, { n: 2 }, await readIdOf(src(), 4))
    const f = checkpointFile(dir(), src())
    expect(await loadCheckpoint(dir(), src(), 'other', isN)).toBeNull()
    fs.writeFileSync(f, fs.readFileSync(f, 'utf8').slice(0, 30))
    expect(await loadCheckpoint(dir(), src(), 'test', isN)).toBeNull()
  })
  it('an untyped version-2 notice index is invalidated: one scan rebuilds it', async () => {
    fs.writeFileSync(src(), 'a\nb\n')
    const print = await printBefore(src(), 4)
    fs.mkdirSync(dir(), { recursive: true })
    fs.writeFileSync(checkpointFile(dir(), src()), JSON.stringify({ v: 2, print, through: 4, done: ['k'], noticeAt: [], reports: [] }))
    expect(await loadNoticeIndex(dir(), src())).toBeNull()
    await saveNoticeIndex(dir(), src(), { through: 4, facts: { notices: {}, launches: {}, team: {} } }, await readIdOf(src(), 4))
    expect(await loadNoticeIndex(dir(), src())).toMatchObject({ through: 4, facts: { notices: {} } })
  })
})

describe('DOUBLE MIGRATION: every saved shape imports once, and importing again changes nothing', () => {
  it('helpers: the v1 file, imported twice, and over records already there', () => {
    const v1 = { read: [KA], cleared: { [KB]: '10:1|20:2' } }
    expect(legacyHelperRecords(SESSION, v1)).toEqual(legacyHelperRecords(SESSION, v1))
    const s = new QuestStore()
    expect(s.importLegacy(SESSION, v1)).toBe(true)
    const once = s.data()
    expect(s.importLegacy(SESSION, v1)).toBe(false)
    expect(s.data()).toEqual(once)
    // A cleared stamp is a token, never the attempt: it keeps to the record's stamp until read.
    expect(s.get(questKey({ kind: 'helper', profile: null, sessionId: SESSION, nativeId: KB }))).toMatchObject({ clearedAttempt: stampAttempt('10:1|20:2'), attemptId: null })
  })

  it('helpers: the store saved and loaded, then the v1 file met again, is unchanged', async () => {
    const file = path.join(home, 'quests.json')
    const a = new QuestStore({ file })
    a.importLegacy(SESSION, { read: [KA] })
    a.saveSync()
    const b = new QuestStore({ file })
    expect(b.importLegacy(SESSION, { read: [KA, KB], cleared: { [KA]: 'x' } })).toBe(false)
    expect(b.data()).toEqual(a.data())
  })

})

describe('RESTORE DURING BACKFILL: nothing saved is changed or shown until the read is whole', () => {
  const saved = () => newRecord('helper', KA, { sessionId: SESSION, paneId: 'p1', state: 'working', title: 'Port the rail', lastObservedAt: Date.now() - 60_000, ownerLabel: 'P1 APP' })

  it('an unreadable folder holds the record; once readable and gone, it is LOST CONTACT, not DONE', async () => {
    const quests = new QuestStore()
    quests.settle(SESSION, [saved()], true)
    await agent(B, [turn('end_turn')])
    await fsp.chmod(subagents, 0o000)
    const w = watch(quests)
    const first = await w.read()
    // HELD, NOT HIDDEN: drawn as the record had it, saying when it was last checked.
    const held = first.mercs.find((m) => m.label === 'Port the rail')!
    expect(held.checkedAt).toBe(quests.get(questKey(saved()))!.lastObservedAt)
    expect(quests.get(questKey(saved()))!.state).toBe('working')

    await fsp.chmod(subagents, 0o755)
    const after = await w.read()
    const row = after.mercs.find((m) => m.label === 'Port the rail')!
    expect(mercWord(row)).toBe('LOST CONTACT')
    expect(row.checkedAt).toBeUndefined()
    expect(row.state).not.toBe('paid')
    expect(quests.get(questKey(saved()))!.state).toBe('lost-contact')
  })

  it('a recorded quit covering it reads STOPPED, at the quit', async () => {
    const quests = new QuestStore()
    const rec = { ...saved(), attemptId: 'uuid:port-1' }
    quests.settle(SESSION, [rec], true)
    // The quit listed it at work with its pane's process, which it found gone.
    const proc = { pid: 11, birth: 1 }
    quests.noteTeardown(rec.lastObservedAt! + 1000, rec.lastObservedAt! - 1000, { covered: quests.atWork(() => true, () => proc), processes: [proc] })
    quests.noteTeardownGone(rec.lastObservedAt! + 1000, [proc])
    await agent(B, [turn('end_turn')])
    const row = (await watch(quests).read()).mercs.find((m) => m.label === 'Port the rail')!
    expect(mercWord(row)).toBe('STOPPED')
    expect(row.stopped).toEqual({ at: rec.lastObservedAt! + 1000, by: 'harNES' })
  })

  it('a helper still there is read, not settled from the record', async () => {
    const quests = new QuestStore()
    quests.settle(SESSION, [saved()], true)
    await agent(A, [turn('tool_use', 'Bash')], { agentType: 'g', description: 'Port the rail' })
    const row = (await watch(quests).read()).mercs.find((m) => m.label === 'Port the rail')!
    expect(row.state).toBe('working')
    expect(quests.get(questKey(saved()))!.state).toBe('working')
  })
})

describe('A NEW ATTEMPT AFTER CLEAR comes back; the swept one does not', () => {
  it('cleared at one stamp, hidden; works and finishes again, listed', async () => {
    const t0 = Date.now() - 60_000
    await fsp.writeFile(path.join(root, SLUG, `${SESSION}.jsonl`), turn('end_turn', undefined, t0) + noticeOf(A, t0 + 1000))
    await agent(A, [turn('end_turn', undefined, t0)], { agentType: 'g', description: 'first run' })
    const quests = new QuestStore()
    const w = watch(quests)
    expect((await w.read()).mercs.map((m) => m.state)).toEqual(['paid'])
    expect(w.clearFinished()).toBe(1)
    expect((await w.read()).mercs).toEqual([])
    expect((await w.read()).mercs).toEqual([])

    await new Promise((r) => setTimeout(r, 15))
    await fsp.appendFile(path.join(subagents, `agent-${A}.jsonl`), turn('tool_use', 'Bash'))
    expect((await w.read()).mercs.map((m) => m.state)).toEqual(['working'])
    await fsp.appendFile(path.join(subagents, `agent-${A}.jsonl`), turn('end_turn'))
    await fsp.appendFile(path.join(root, SLUG, `${SESSION}.jsonl`), noticeOf(A))
    const rows = (await w.read()).mercs
    expect(rows.map((m) => m.state)).toEqual(['paid'])
  })

  it('a legacy CLEAR from the v1 file hides only the attempt it was made on', async () => {
    const t0 = Date.now() - 60_000
    await fsp.writeFile(path.join(root, SLUG, `${SESSION}.jsonl`), turn('end_turn', undefined, t0) + noticeOf(A, t0 + 1000))
    await agent(A, [turn('end_turn', undefined, t0)], { agentType: 'g', description: 'old' })
    const st = (n: string) => fs.statSync(path.join(subagents, n))
    const stamp = `${st(`agent-${A}.meta.json`).size}:${st(`agent-${A}.meta.json`).mtimeMs}|${st(`agent-${A}.jsonl`).size}:${st(`agent-${A}.jsonl`).mtimeMs}`
    const mercsDir = path.join(home, 'cache', 'mercs')
    fs.mkdirSync(mercsDir, { recursive: true })
    fs.writeFileSync(path.join(mercsDir, `${SESSION}.json`), JSON.stringify({ v: 1, read: [], cleared: { [KA]: stamp } }))
    const w = watch(new QuestStore())
    expect((await w.read()).mercs).toEqual([])
    await new Promise((r) => setTimeout(r, 15))
    await fsp.appendFile(path.join(subagents, `agent-${A}.jsonl`), turn('tool_use', 'Bash'))
    expect((await w.read()).mercs.map((m) => m.state)).toEqual(['working'])
  })
})
