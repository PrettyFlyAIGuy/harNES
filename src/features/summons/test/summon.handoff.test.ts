import { describe, expect, it } from 'vitest'
import { cleanPlan, filtered, recentWork, reviewPaths } from '../handoff'
import { completedTurns } from '../watch'
import { reviewMode } from '../ui/ReviewSetup'
import { readRecordFrom } from '../workspace'
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const prompt = (content: unknown) => ({ type: 'user', message: { content } })
const reply = (text: string) => ({ type: 'assistant', uuid: 'end', message: { stop_reason: 'end_turn', content: [{ type: 'text', text }] } })
const lines = (...items: unknown[]) => items.map(i => JSON.stringify(i)).join('\n')

describe('recent work for an automatic Summon', () => {
  it('prefers an unfinished request to a different completed task', () => {
    const work = recentWork('claude', lines(prompt('Old issue'), reply('Old answer'), prompt('Check the articles'),
      prompt([{ type: 'tool_result', text: 'private results' }]), { ...prompt('side job'), isSidechain: true },
      { ...prompt('system metadata'), isMeta: true }, { ...reply('subagent result'), isSidechain: true }))
    expect(work.preview).toEqual({ state: 'working', brief: 'Check the articles', reply: '' })
    expect(work.turn).toBeUndefined()
  })
  it('ignores link notices, peer requests, tool text, compaction summaries and reasoning', () => {
    const work = recentWork('claude', lines(prompt('Audit the new page'), reply('Page checked.'),
      prompt('[PARTY MESSAGE] from=harNES  role=host  notice=link'), reply('Noted'),
      prompt('[PARTY MESSAGE] from=QA'), reply('peer answer'),
      { ...prompt('old summary'), isCompactSummary: true },
      { type: 'assistant', message: { content: [{ type: 'thinking', thinking: 'private' }] } }))
    expect(work.preview).toEqual({ state: 'finished', brief: 'Audit the new page', reply: 'Page checked.' })
    expect(recentWork('claude', lines(prompt('Earlier'), reply('Earlier'), { type: 'system', subtype: 'compact_boundary' })).preview.state).toBe('empty')
  })
  it('keeps a live reply delivered just before compaction without reviving it in a new preview', () => {
    const record = lines(prompt('Review links'), reply('Two missing'), { type: 'system', subtype: 'compact_boundary' }, prompt('Check dates'))
    const carry = { prompts: [] as string[], capture: true }
    const turns = completedTurns('claude', record, undefined, carry)
    expect(turns.map(t => t.text)).toEqual(['Two missing'])
    expect(carry.prompts).toEqual(['Check dates'])
    expect(recentWork('claude', record).preview).toEqual({ state: 'working', brief: 'Check dates', reply: '' })
  })
  it('pairs Codex user input with the final answer and ignores commentary', () => {
    const item = (text: string) => ({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } })
    const record = lines(item('Check links'), item('<environment_context>'),
      { type: 'response_item', payload: { role: 'assistant', content: [{ text: 'in progress' }] } },
      { type: 'event_msg', payload: { type: 'task_complete', turn_id: 'turn-1', last_agent_message: 'Two broken links' } })
    expect(recentWork('codex', 'broken\nnull\n' + record).preview).toEqual({ brief: 'Check links', state: 'finished', reply: 'Two broken links' })
  })
  it('filters credentials, private paths and terminal control sequences before clipping', () => {
    const raw = 'Fix this\nAPI_KEY=never-send\nAuthorization: Bearer something\nhttps://alice:pwd@example.com/path\nname@example.com\n-----BEGIN PRIVATE KEY-----\nmaterial\n-----END PRIVATE KEY-----\n\x1b[201~'
    expect(filtered(raw)).not.toMatch(/never-send|something|alice|name@|material|\x1b/)
    expect(reviewPaths(['.env.local','dev/.ssh/config','dev/secrets.json','dev/id_rsa','app.ts'])).not.toMatch(/env|ssh|secrets|rsa/)
    expect(reviewPaths(['app.ts'])).toContain('app.ts')
    expect(filtered('a'.repeat(5000))).toHaveLength(3200)
  })
  it('bounds edits and rejects invalid requests at the bridge', () => {
    const plan = { mode: 'review', auto: false, brief: 'b'.repeat(901), focus: 'x'.repeat(800) }
    expect(cleanPlan(plan)?.brief.length).toBe(600)
    expect(cleanPlan(plan)?.focus.length).toBe(240)
    expect(cleanPlan({ ...plan, mode: 'execute' })).toBeUndefined()
    expect(cleanPlan({ ...plan, focus: {} })).toBeUndefined()
  })
  it('defaults to one review for a completed idle pane, watch for live and empty panes', () => {
    expect(reviewMode(false, 'finished')).toBe('review')
    expect(reviewMode(true, 'finished')).toBe('watch')
    expect(reviewMode(false, 'working')).toBe('watch')
    expect(reviewMode(false, 'empty')).toBe('watch')
  })
  it('attaches at a complete line, then reads the partial turn exactly once', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'summon-join-'))
    try {
      const file = join(dir, 'session.jsonl')
      writeFileSync(file, lines(prompt('Check article'))+'\n{"next":')
      const initial = await readRecordFrom(file, null, true)
      expect(initial.text).toBe(lines(prompt('Check article'))+'\n')
      appendFileSync(file, '1}\n')
      const live = await readRecordFrom(file, initial.cursor)
      expect(live.text).toBe('{"next":1}\n')
      expect((await readRecordFrom(file, live.cursor)).text).toBe('')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})

describe('catch-up excerpts', () => {
  it('includes only visible progress from this request', () => {
    const work = recentWork('claude', lines(prompt('Check the help site'),
      { type: 'assistant', message: { content: [
        { type: 'thinking', thinking: 'private thought' },
        { type: 'text', text: 'Four articles checked.' },
        { type: 'tool_use', input: { content: 'private arguments' } },
      ] } }, prompt([{ type: 'tool_result', content: 'private output' }])))
    expect(work.preview).toEqual({state:'working',brief:'Check the help site',reply:'Four articles checked.'})
  })
  it('limits Codex progress to the visible commentary channel', () => {
    const item = (phase: string, text: string) => ({ type:'response_item',payload:{ type:'message',role:'assistant',phase,content:[{type:'output_text',text}] } })
    const work = recentWork('codex',lines(
      { type:'response_item',payload:{type:'message',role:'user',content:[{type:'input_text',text:'Check links'}]} },
      item('commentary','Reviewed 12 pages'),item('analysis','private')))
    expect(work.preview.reply).toBe('Reviewed 12 pages')
  })
  it('collects file names without reading the files',async()=>{
    const { dirtyPaths } = await import('../workspace')
    const paths = await dirtyPaths('/work',{
      git: async()=>({ok:true,out:' M src/one.ts\0?? .env\0'}),
      read: async()=>{throw Error('unexpected file read')},
    })
    expect(reviewPaths(paths)).toContain('src/one.ts')
    expect(reviewPaths(paths)).not.toContain('.env')
  })
})
