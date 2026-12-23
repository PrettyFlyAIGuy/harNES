import { it, expect } from 'vitest'
import { shellWorkList, type ShellView } from '../core'
import { questJournal, type MercList } from '@core/subagents'
it('publishes a failed shell with the same status and placement as its quest card',()=>{
  const list:MercList = shellWorkList([{id:'s1', description:'Build', state:'failed', exitCode:1} as ShellView])
  expect(questJournal([list]).stalled.map(e=>e.merc.agentId)).toEqual(['s1'])
  expect(list.word?.(list.mercs[0]!)).toContain('FAILED')
})
