import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { getAdapter } from '../src/agents'
import { agentKey } from '@core/subagents'
import { parseRollout } from '../src/agents/codex'
import { loadNoticeIndex, saveNoticeIndex } from '../src/main/noticeIndex'
import { readViaAdapter } from '../src/main/reading'
import { printBefore, readLinesFrom } from '../src/main/recordFile'
import { SessionWatcher, scanTaskNotices } from '../src/main/watcher'
import { clearDir } from './helpers/clearDir'
import { makePane } from './helpers/pane'

const readIdOf = async (f: string, through: number) => { const st = fs.statSync(f); return { dev: st.dev, ino: st.ino, print: await printBefore(f, through), printAt: through } }


let dir: string
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'follow-')) })
afterEach(async () => { vi.restoreAllMocks(); await clearDir(dir) })

const event = (type: string, extra: object = {}) => JSON.stringify({ type: 'event_msg', payload: { type, ...extra } })
const tokens = (n: number) => event('token_count', { info: { total_token_usage: { total_tokens: n }, model_context_window: 1000 } })
const noise = (text = 'x') => JSON.stringify({ type: 'response_item', payload: { type: 'message', text } })

describe('reading lines from where we stopped', () => {
  const read = async (file: string, start = 0) => {
    const lines: string[] = []
    const r = await readLinesFrom(file, start, (l) => lines.push(l))
    return { lines, end: r.end, rest: r.rest.toString() }
  }
  it('whole lines are handed over and the end is just past the last', async () => {
    const f = path.join(dir, 'a'); fs.writeFileSync(f, 'one\ntwo\npart')
    expect(await read(f)).toEqual({ lines: ['one', 'two'], end: 8, rest: 'part' })
  })
  it('picks up exactly where it stopped', async () => {
    const f = path.join(dir, 'a'); fs.writeFileSync(f, 'one\ntwo\n')
    expect(await read(f, 4)).toEqual({ lines: ['two'], end: 8, rest: '' })
  })
  it('counts bytes, so a character of several bytes does not shift the offset', async () => {
    const f = path.join(dir, 'a'); fs.writeFileSync(f, 'é✓\nnext\n')
    const first = await read(f)
    expect(first.lines).toEqual(['é✓', 'next'])
    expect(first.end).toBe(fs.statSync(f).size)
    expect((await read(f, Buffer.byteLength('é✓\n'))).lines).toEqual(['next'])
  })
  it('a character split across two chunks arrives whole', async () => {
    const f = path.join(dir, 'a')
    const line = `${'x'.repeat(256 * 1024 - 1)}é✓`
    fs.writeFileSync(f, `${line}\nend\n`)
    expect((await read(f)).lines).toEqual([line, 'end'])
  })
  it('a line longer than a chunk is not lost', async () => {
    const f = path.join(dir, 'a'); const long = 'y'.repeat(600 * 1024)
    fs.writeFileSync(f, `${long}\n`)
    expect((await read(f)).lines).toEqual([long])
  })
  it('an unreadable file throws', async () => {
    await expect(readLinesFrom(path.join(dir, 'gone'), 0, () => {})).rejects.toThrow()
  })
})

describe('the Codex reader against the whole-file parse', () => {
  it('fed line by line, ends where a whole parse does', () => {
    const lines = [
      JSON.stringify({ type: 'session_meta', payload: { model_provider: 'openai', context_window: 500 } }),
      JSON.stringify({ type: 'turn_context', payload: { model: 'gpt-x' } }),
      event('task_started', { turn_id: 't1', model_context_window: 900 }),
      noise(), tokens(40), event('task_complete', { turn_id: 't1' }),
      event('task_started', { turn_id: 't2' }), event('turn_aborted', { turn_id: 't2', reason: 'interrupted' }),
      '{"broken', '',
    ]
    const reader = getAdapter('codex').reader!()
    for (const l of lines) reader.feed(l)
    expect(reader.reading()).toEqual(parseRollout(lines.join('\n')))
    expect(reader.reading()).toMatchObject({ model: 'gpt-x', contextUsed: 40, tasksCompleted: 1, stopReason: 'interrupted' })
  })
})

describe('a Codex pane reads only what its record gained', () => {
  const codex = getAdapter('codex')
  const pane = () => makePane({ id: 'c', agentId: 'codex', startedAt: Date.now() - 600_000 })
  const setup = (text: string) => {
    const f = path.join(dir, 'rollout.jsonl'); fs.writeFileSync(f, text)
    vi.spyOn(codex, 'locate').mockReturnValue(f)
    return f
  }
  const counted = () => {
    const real = codex.reader!
    let fed = 0
    vi.spyOn(codex as Required<typeof codex>, 'reader').mockImplementation(() => {
      const r = real()
      return { feed: (l: string) => { fed += 1; r.feed(l) }, reading: r.reading }
    })
    return () => fed
  }
  it('an appended line is the only one read', async () => {
    const f = setup(`${tokens(1)}\n${tokens(2)}\n`)
    const fed = counted()
    const p = pane()
    expect((await readViaAdapter(p))!.contextUsed).toBe(2)
    expect(fed()).toBe(2)
    fs.appendFileSync(f, `${tokens(3)}\n`)
    expect((await readViaAdapter(p))!.contextUsed).toBe(3)
    expect(fed()).toBe(3)
  })
  it('turns are not counted twice as the record grows', async () => {
    const f = setup(`${event('task_complete')}\n`)
    const p = pane()
    expect((await readViaAdapter(p))!.tasksCompleted).toBe(1)
    fs.appendFileSync(f, `${noise()}\n`)
    expect((await readViaAdapter(p))!.tasksCompleted).toBe(1)
    fs.appendFileSync(f, `${event('task_complete')}\n`)
    expect((await readViaAdapter(p))!.tasksCompleted).toBe(2)
  })
  it('an unchanged record is not read at all', async () => {
    setup(`${tokens(1)}\n`)
    const fed = counted()
    const p = pane()
    const a = await readViaAdapter(p)
    expect(await readViaAdapter(p)).toBe(a)
    expect(fed()).toBe(1)
  })
  it('a line half written waits, and counts once when it lands', async () => {
    const whole = event('task_complete')
    const f = setup(`${tokens(1)}\n${whole.slice(0, 10)}`)
    const p = pane()
    expect((await readViaAdapter(p))!.tasksCompleted).toBe(0)
    fs.appendFileSync(f, `${whole.slice(10)}\n`)
    expect((await readViaAdapter(p))!.tasksCompleted).toBe(1)
    fs.appendFileSync(f, `${noise()}\n`)
    expect((await readViaAdapter(p))!.tasksCompleted).toBe(1)
  })
  it('a last line with no newline, but whole, is read, and only once', async () => {
    const f = setup(event('task_complete'))
    const p = pane()
    expect((await readViaAdapter(p))!.tasksCompleted).toBe(1)
    fs.appendFileSync(f, '\n')
    expect((await readViaAdapter(p))!.tasksCompleted).toBe(1)
    fs.appendFileSync(f, `${event('task_complete')}\n`)
    expect((await readViaAdapter(p))!.tasksCompleted).toBe(2)
  })
  it('a record that shrank starts over', async () => {
    const f = setup(`${tokens(1)}\n${tokens(2)}\n${event('task_complete')}\n`)
    const p = pane()
    expect((await readViaAdapter(p))!.tasksCompleted).toBe(1)
    fs.writeFileSync(f, `${tokens(7)}\n`)
    expect(await readViaAdapter(p)).toMatchObject({ contextUsed: 7, tasksCompleted: 0 })
  })
  it('a record rewritten to a longer one starts over', async () => {
    const f = setup(`${tokens(1)}\n${event('task_complete')}\n`)
    const p = pane()
    expect((await readViaAdapter(p))!.tasksCompleted).toBe(1)
    fs.writeFileSync(f, `${tokens(8)}\n${noise('y'.repeat(200))}\n${tokens(9)}\n`)
    expect(await readViaAdapter(p)).toMatchObject({ contextUsed: 9, tasksCompleted: 0 })
  })
  it('a different record starts over', async () => {
    const f = setup(`${event('task_complete')}\n`)
    const p = pane()
    await readViaAdapter(p)
    const other = path.join(dir, 'other.jsonl'); fs.writeFileSync(other, `${tokens(5)}\n`)
    vi.spyOn(codex, 'locate').mockReturnValue(other)
    fs.rmSync(f)
    await readViaAdapter(p)
    expect(await readViaAdapter(p)).toMatchObject({ contextUsed: 5, tasksCompleted: 0 })
  })
  it('a reader that throws partway through a read does not count anything twice', async () => {
    const f = setup(`${event('task_complete')}\n`)
    const real = codex.reader!
    let bomb = false
    vi.spyOn(codex as Required<typeof codex>, 'reader').mockImplementation(() => {
      const r = real()
      return {
        feed: (l: string) => {
          r.feed(l)
          if (bomb) { bomb = false; throw new Error('boom') }
        },
        reading: r.reading,
      }
    })
    const p = pane()
    expect((await readViaAdapter(p))!.tasksCompleted).toBe(1)
    bomb = true
    fs.appendFileSync(f, `${event('task_complete')}\n${event('task_complete')}\n`)
    await readViaAdapter(p)
    expect((await readViaAdapter(p))!.tasksCompleted).toBe(3)
  })
  it('a reader that throws keeps the last reading and starts over next time', async () => {
    const f = setup(`${event('task_complete')}\n`)
    const p = pane()
    const a = await readViaAdapter(p)
    vi.spyOn(codex as Required<typeof codex>, 'reader').mockImplementationOnce(() => ({ feed: () => { throw new Error('boom') }, reading: () => ({}) as never }))
    fs.writeFileSync(f, `${tokens(1)}\n`)
    expect(await readViaAdapter(p)).toBe(a)
    expect(await readViaAdapter(p)).toMatchObject({ contextUsed: 1, tasksCompleted: 0 })
  })
})

describe('the saved notice index', () => {
  const id = (ch: string) => `a${ch.repeat(16)}`
  const key = (ch: string) => agentKey(id(ch))!
  const notice = (key: string) => JSON.stringify({ type: 'queue-operation', operation: 'enqueue', timestamp: '2026-12-11T00:00:00.000Z', content: `<task-notification>\n<task-id>${key}</task-id>\n<output-file>/o/${key}</output-file>\n<status>completed</status>\n</task-notification>` })
  const idx = () => path.join(dir, 'index')
  const file = () => path.join(dir, 't.jsonl')
  it('reads back what was saved', async () => {
    fs.writeFileSync(file(), 'a\nb\n')
    const facts = { notices: { k: { key: 'k', toolUseId: 't', status: 'failed' as const, at: 1700000000000, event: 'e', outputFile: '/f', via: 'enqueue' as const } }, launches: {}, team: {} }
    await saveNoticeIndex(idx(), file(), { through: 4, facts }, await readIdOf(file(), 4))
    expect(await loadNoticeIndex(idx(), file())).toMatchObject({ through: 4, facts })
  })
  it('an untyped index (notices-v3) reads as none, so one full scan rebuilds it', async () => {
    fs.writeFileSync(file(), 'a\nb\n')
    await saveNoticeIndex(idx(), file(), { through: 4, facts: { notices: {}, launches: {}, team: {} } }, await readIdOf(file(), 4))
    const [name] = fs.readdirSync(idx())
    const stored = JSON.parse(fs.readFileSync(path.join(idx(), name!), 'utf8'))
    fs.writeFileSync(path.join(idx(), name!), JSON.stringify({ ...stored, kind: 'notices-v3', facts: { done: ['k'], noticeAt: [], reports: [] } }))
    expect(await loadNoticeIndex(idx(), file())).toBeNull()
  })
  it('none saved is none', async () => {
    fs.writeFileSync(file(), 'a\n')
    expect(await loadNoticeIndex(idx(), file())).toBeNull()
  })
  it('a transcript added to still matches', async () => {
    fs.writeFileSync(file(), 'a\n')
    await saveNoticeIndex(idx(), file(), { through: 2, facts: { notices: {}, launches: {}, team: {} } }, await readIdOf(file(), 2))
    fs.appendFileSync(file(), 'b\n')
    expect(await loadNoticeIndex(idx(), file())).not.toBeNull()
  })
  it('a transcript shorter than it covers does not', async () => {
    fs.writeFileSync(file(), 'a\nb\n')
    await saveNoticeIndex(idx(), file(), { through: 4, facts: { notices: {}, launches: {}, team: {} } }, await readIdOf(file(), 4))
    fs.writeFileSync(file(), 'a\n')
    expect(await loadNoticeIndex(idx(), file())).toBeNull()
  })
  it('a transcript rewritten does not', async () => {
    fs.writeFileSync(file(), 'a\nb\n')
    await saveNoticeIndex(idx(), file(), { through: 4, facts: { notices: {}, launches: {}, team: {} } }, await readIdOf(file(), 4))
    fs.writeFileSync(file(), 'z\nz\nmore\n')
    expect(await loadNoticeIndex(idx(), file())).toBeNull()
  })
  it.each([['not json'], ['{}'], ['null'], ['{"v":1,"through":-1,"print":"x","done":[],"reports":[]}'], ['{"v":1,"through":2,"print":"x","done":[1],"reports":[]}']])(
    'a damaged file %s is none', async (text) => {
      fs.writeFileSync(file(), 'a\n')
      await saveNoticeIndex(idx(), file(), { through: 2, facts: { notices: {}, launches: {}, team: {} } }, await readIdOf(file(), 2))
      const [name] = fs.readdirSync(idx())
      fs.writeFileSync(path.join(idx(), name!), text)
      expect(await loadNoticeIndex(idx(), file())).toBeNull()
    })
  it('nothing temporary is left behind', async () => {
    fs.writeFileSync(file(), 'a\n')
    await saveNoticeIndex(idx(), file(), { through: 2, facts: { notices: {}, launches: {}, team: {} } }, await readIdOf(file(), 2))
    expect(fs.readdirSync(idx()).filter((n) => n.endsWith('.tmp'))).toEqual([])
  })
  it('scanning from an offset starts there, and says how far it got', async () => {
    fs.writeFileSync(file(), `${notice('a')}\n${notice('b')}\n`)
    const seen: string[] = []
    const end = await scanTaskNotices(file(), (l) => seen.push(l), Buffer.byteLength(`${notice('a')}\n`))
    expect(seen).toEqual([notice('b')])
    expect(end).toBe(fs.statSync(file()).size)
  })
  it('a scan that cannot read says so', async () => {
    expect(await scanTaskNotices(path.join(dir, 'gone'), () => {})).toBeNull()
  })
  it('printBefore is a hash of the bytes before the offset', async () => {
    fs.writeFileSync(file(), 'abcd')
    expect(await printBefore(file(), 2)).toBe(await printBefore(file(), 2))
    expect(await printBefore(file(), 2)).not.toBe(await printBefore(file(), 3))
    expect(await printBefore(file(), 9)).toBeNull()
  })

  describe('a watcher restarted over a long transcript', () => {
    const root = () => path.join(dir, 'projects')
    const open = (index: string | null) => new SessionWatcher('s', 'p', () => {}, root(), index)
    const transcript = () => path.join(root(), 'p', 's.jsonl')
    const facts = (w: SessionWatcher) => (w as unknown as { parent: { notices: Record<string, { status: string; outputFile: string | null }> } }).parent.notices
    const report = (w: SessionWatcher, key: string) => facts(w)[key]?.outputFile
    const done = (w: SessionWatcher) => Object.entries(facts(w)).filter(([, n]) => n.status === 'completed').map(([k]) => k).sort()
    const filler = `${'f'.repeat(300 * 1024)}\n`
    beforeEach(() => {
      fs.mkdirSync(path.join(root(), 'p', 's', 'subagents'), { recursive: true })
      fs.writeFileSync(path.join(root(), 'p', 's', 'subagents', 'agent-aaa.meta.json'), '{}')
      fs.writeFileSync(path.join(root(), 'p', 's', 'subagents', 'agent-aaa.jsonl'), '')
      fs.writeFileSync(transcript(), `${notice(id('1'))}\n${filler}`)
    })
    it('finds the old notice the first time, and again from the index without the early bytes', async () => {
      const first = open(idx())
      await first.read()
      expect(done(first)).toContain(key('1'))
      const spy = vi.spyOn(fs, 'createReadStream')
      const second = open(idx())
      await second.read()
      expect(done(second)).toContain(key('1'))
      expect(report(second, key('1'))).toBe(report(first, key('1')))
      for (const call of spy.mock.calls) expect((call[1] as { start: number }).start).toBeGreaterThan(0)
    })
    it('a notice written between runs is found', async () => {
      await open(idx()).read()
      fs.appendFileSync(transcript(), `${notice(id('2'))}\n${filler}`)
      const next = open(idx())
      await next.read()
      expect(done(next)).toEqual(expect.arrayContaining([key('1'), key('2')]))
    })
    it('matches a full scan', async () => {
      await open(idx()).read()
      fs.appendFileSync(transcript(), `${notice(id('2'))}\n${filler}`)
      const resumed = open(idx()); await resumed.read()
      const full = open(null); await full.read()
      expect(done(resumed)).toEqual(done(full))
    })
    it('a rewritten transcript forgets the old index', async () => {
      await open(idx()).read()
      fs.writeFileSync(transcript(), `${notice(id('3'))}\n${filler}${filler}`)
      const next = open(idx()); await next.read()
      expect(done(next)).toContain(key('3'))
      expect(done(next)).not.toContain(key('1'))
    })
    it('a scan that could not finish saves nothing', async () => {
      // There to stat, not to read: the scan cannot finish.
      fs.chmodSync(transcript(), 0o000)
      try {
        await open(idx()).read()
      } finally {
        fs.chmodSync(transcript(), 0o644)
      }
      expect(fs.existsSync(idx())).toBe(false)
    })
    it('nothing new since the index, nothing rewritten', async () => {
      await open(idx()).read()
      const [name] = fs.readdirSync(idx())
      const saved = path.join(idx(), name!)
      const long = new Date('2020-01-01')
      fs.utimesSync(saved, long, long)
      await open(idx()).read()
      expect(fs.statSync(saved).mtimeMs).toBe(long.getTime())
    })
    it('with nowhere to keep it, nothing is written', async () => {
      await open(null).read()
      expect(fs.existsSync(idx())).toBe(false)
    })
    it('an index that cannot be written costs nothing but the next scan', async () => {
      fs.writeFileSync(idx(), 'a file in the way')
      const w = open(idx())
      await w.read()
      expect(done(w)).toContain(key('1'))
    })
  })
})
