import { turnKeyOf } from '@core/turn'

describe('turnKeyOf', () => {
  it('names a finished Claude turn and any Codex count change', () => {
    expect(turnKeyOf({ stopReason: 'end_turn', tasksCompleted: 3, lastTurnId: 'u1' }, false)).toEqual({ turnKey: 'end_turn:3:u1', turnEnded: true })
    expect(turnKeyOf({ stopReason: 'tool_use', tasksCompleted: 3, lastTurnId: 'u2' }, false).turnEnded).toBe(false)
    expect(turnKeyOf({ stopReason: null, tasksCompleted: 4 }, true)).toEqual({ turnKey: ':4:', turnEnded: true })
    expect(turnKeyOf(null, false)).toEqual({ turnKey: '', turnEnded: false })
  })

  it('a Codex turn that reports its lifecycle is finished only at task_complete', () => {
    // Mid-turn: the adapter names the turn and gives no stop reason.
    expect(turnKeyOf({ stopReason: null, tasksCompleted: 0, lastTurnId: 't1' }, true).turnEnded).toBe(false)
    // Interrupted is not finished.
    expect(turnKeyOf({ stopReason: 'interrupted', tasksCompleted: 1, lastTurnId: 't2' }, true).turnEnded).toBe(false)
    expect(turnKeyOf({ stopReason: 'end_turn', tasksCompleted: 1, lastTurnId: 't1' }, true)).toEqual({ turnKey: 'end_turn:1:t1', turnEnded: true })
  })

  it('changes when a new turn ends with the same count and reason', () => {
    const a = turnKeyOf({ stopReason: 'end_turn', tasksCompleted: 3, lastTurnId: 'u1' }, false).turnKey
    const b = turnKeyOf({ stopReason: 'end_turn', tasksCompleted: 3, lastTurnId: 'u2' }, false).turnKey
    expect(a).not.toBe(b)
  })
})
