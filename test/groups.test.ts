import { anyGroupActive, arrangeBySections, contestedExemptIds, dropTarget, groupOf, groupRuns, membersWith, previewSections, sectionOf, type PaneGroup, type RailSection } from '@core/groups'
import { railGroups } from '@core/stage'
import { engagementAt } from '@core/stage'

const group = (over: Partial<PaneGroup> = {}): PaneGroup => ({
  id: 'g', label: 'A', memberIds: ['a', 'b'], active: false, contestedExempt: [], ...over,
})

describe('with no groups, every rule is the ordinary one', () => {
  it('nothing belongs to a group', () => expect(groupOf([], 'a')).toBeNull())
  it('a pane stands alone', () => expect(membersWith([], 'a')).toEqual(['a']))
  it('nobody is exempt from the folder warning', () => expect([...contestedExemptIds([])]).toEqual([]))
  it('nothing keeps the Mac awake', () => expect(anyGroupActive([])).toBe(false))
  it('a pane has its own clock', () => {
    const members = [{ id: 'a', lastPromptAt: 5 }, { id: 'b', lastPromptAt: 9 }]
    expect(engagementAt(members[0]!, members, [])).toBe(5)
  })
})

describe('groups', () => {
  it('finds the group a pane is in', () => {
    const g = group()
    expect(groupOf([group({ id: 'other', memberIds: ['c'] }), g], 'b')).toBe(g)
    expect(groupOf([g], 'c')).toBeNull()
  })

  it('a pane moves with the rest of its group', () => {
    expect(membersWith([group()], 'b')).toEqual(['a', 'b'])
    expect(membersWith([group()], 'c')).toEqual(['c'])
  })

  it('collects exemptions across groups', () => {
    const ids = contestedExemptIds([group({ contestedExempt: ['b'] }), group({ id: 'h', contestedExempt: ['d'] })])
    expect([...ids].sort()).toEqual(['b', 'd'])
  })

  it('one active group is enough', () => {
    expect(anyGroupActive([group(), group({ id: 'h', active: true })])).toBe(true)
    expect(anyGroupActive([group()])).toBe(false)
  })

  it('a group shares one clock: the newest prompt either member had', () => {
    const members = [{ id: 'a', lastPromptAt: 5 }, { id: 'b', lastPromptAt: 9 }, { id: 'c', lastPromptAt: 1 }]
    expect(engagementAt(members[0]!, members, [group()])).toBe(9)
    expect(engagementAt(members[2]!, members, [group()])).toBe(1)
  })
})

describe('the rail draws runs', () => {
  const a = group({ id: 'A', memberIds: ['p1', 'p2'] })
  const b = group({ id: 'B', memberIds: ['p4', 'p5'] })
  it('adjacent members together, everything else alone, and never reordered', () => {
    const cards = ['p1', 'p2', 'p3', 'p5', 'p6', 'p4'].map((id) => ({ id }))
    expect(groupRuns(cards, [a, b]).map((r) => [r.group?.id ?? null, r.items.map((i) => i.id)])).toEqual([
      ['A', ['p1', 'p2']],
      [null, ['p3']],
      ['B', ['p5']],
      [null, ['p6']],
      ['B', ['p4']],
    ])
  })
  it('with no groups every card is its own run', () => {
    expect(groupRuns([{ id: 'x' }, { id: 'y' }], []).map((r) => r.items.length)).toEqual([1, 1])
  })
  it('two ungrouped neighbours stay apart', () => {
    expect(groupRuns([{ id: 'x' }, { id: 'y' }], [a])).toHaveLength(2)
  })
  it('no cards, no runs', () => expect(groupRuns([], [a])).toEqual([]))
})

describe('sections of the rail', () => {
  const card = (id: string, railPinned = false) => ({ id, kind: 'agent' as const, railPinned })
  const sec = (id: string, memberIds: string[], collapsed = false): RailSection => ({ id, memberIds, collapsed })
  const ids = (l: readonly { id: string }[]) => l.map((m) => m.id)
  const draw = (g: ReturnType<typeof railGroups>) => g.map((x) =>
    x.kind === 'section' ? `[${x.id}]` : x.kind === 'rule' ? '---' : x.kind === 'agents' ? (x.items as { id: string }[]).map((i) => i.id).join(',') : 'shell')

  describe('the order', () => {
    const cards = ['a', 'b', 'c', 'd'].map((i) => card(i))
    it('with none, the very same list comes back', () => {
      expect(arrangeBySections(cards, [])).toBe(cards)
    })
    it('each section\'s cards together, in the order of the sections, then the rest', () => {
      expect(ids(arrangeBySections(cards, [sec('x', ['d']), sec('y', ['b'])]))).toEqual(['d', 'b', 'a', 'c'])
    })
    it('seat order holds inside a section, whatever order they joined in', () => {
      expect(ids(arrangeBySections(cards, [sec('x', ['c', 'a'])]))).toEqual(['a', 'c', 'b', 'd'])
    })
    it('favorites stay on top, in a section or not', () => {
      expect(ids(arrangeBySections([card('a'), card('b', true)], [sec('x', ['a'])]))).toEqual(['b', 'a'])
      expect(ids(arrangeBySections([card('a'), card('b', true)], [sec('x', ['a', 'b'])]))).toEqual(['b', 'a'])
    })
  })

  describe('what is drawn', () => {
    const arranged = (list: ReturnType<typeof card>[], s: RailSection[]) => railGroups([...arrangeBySections(list, s)], { sections: s })
    it('with no sections the rail is as it ever was', () => {
      expect(draw(railGroups([card('a', true), card('b')]))).toEqual(['a', '---', 'b'])
    })
    it('a header over each, and a break before the rest', () => {
      expect(draw(arranged([card('a'), card('b'), card('c')], [sec('x', ['a']), sec('y', ['b'])]))).toEqual(['[x]', 'a', '[y]', 'b', '[null]', 'c'])
    })
    it('nothing ungrouped, no break', () => {
      expect(draw(arranged([card('a')], [sec('x', ['a'])]))).toEqual(['[x]', 'a'])
    })
    it('favorites above, with their rule, then sections', () => {
      expect(draw(arranged([card('a', true), card('b')], [sec('x', ['a', 'b'])]))).toEqual(['a', '---', '[x]', 'b'])
    })
    it('a section of only favorites draws no empty header', () => {
      expect(draw(arranged([card('a', true), card('b')], [sec('x', ['a'])]))).toEqual(['a', '---', 'b'])
    })
    it('a closed section keeps its header and hides its cards', () => {
      expect(draw(arranged([card('a'), card('b'), card('c')], [sec('x', ['a', 'b'], true)]))).toEqual(['[x]', '[null]', 'c'])
    })
    it('except the card on stage, which is never hidden', () => {
      const s = [sec('x', ['a', 'b'], true)]
      expect(draw(railGroups([card('a'), card('b')], { sections: s, keepOpen: 'b' }))).toEqual(['[x]', 'b'])
    })
    it('a closed section\'s favorite is still drawn with the favorites', () => {
      const s = [sec('x', ['a', 'b'], true)]
      expect(draw(arranged([card('a', true), card('b')], s))).toEqual(['a', '---', '[x]'])
    })
  })

  describe('a card being dragged', () => {
    const s = [sec('x', ['a', 'b']), sec('y', ['c'])]
    const none = () => false
    it('joins the section of the card it lands on', () => {
      expect(dropTarget(s, 'a', 'c', none)).toBe('y')
    })
    it('onto an ungrouped card it leaves them all', () => {
      expect(dropTarget(s, 'a', 'z', none)).toBeNull()
    })
    it('inside its own section nothing changes', () => {
      expect(dropTarget(s, 'a', 'b', none)).toBeUndefined()
      expect(dropTarget(s, 'p', 'q', none)).toBeUndefined()
    })
    it('a favorite, carried or landed on, says nothing about a section', () => {
      expect(dropTarget(s, 'a', 'z', (id) => id === 'z')).toBeUndefined()
      expect(dropTarget(s, 'a', 'c', (id) => id === 'a')).toBeUndefined()
    })
    it('the preview moves everything the drop will', () => {
      expect(previewSections(s, ['a', 'b'], 'y').map((g) => g.memberIds)).toEqual([[], ['c', 'a', 'b']])
    })
    it('and leaving moves them out', () => {
      expect(previewSections(s, ['a'], null).map((g) => g.memberIds)).toEqual([['b'], ['c']])
    })
    it('a duo\'s partner is drawn with the card being dragged, not left behind', () => {
      const cards = ['a', 'b', 'c'].map((i) => card(i))
      const p = previewSections(s, ['a', 'b'], 'y')
      expect(draw(railGroups([...arrangeBySections(cards, p)], { sections: p }))).toEqual(['[y]', 'a,b,c'])
    })
    it('finds a pane\'s section', () => {
      expect(sectionOf(s, 'c')?.id).toBe('y')
      expect(sectionOf(s, 'z')).toBeNull()
    })
  })
})
