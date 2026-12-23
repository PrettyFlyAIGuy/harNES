import { describe, it, expect } from 'vitest'
import {
  lastHumanPromptAt,
  tailSlice,
  dropPartialFirstLine,
  parseJsonl,
  isSkippable,
  latestAssistant,
  latestCompactBoundary,
  titleFromEntries,
  fallbackTitle,
  projectSlug,
  completedTurns,
  TAIL_BYTES,
  KEEP_ALIVE_PREFIX,
  isHumanText,
  isKeepAlive,
  lastWakeAt,
  writesFiveMinuteCache,
  usesPromptCache,
} from '@core/transcript'

const line = (o: unknown) => JSON.stringify(o)

describe('tailSlice', () => {
  it('returns short input untouched', () => {
    expect(tailSlice('a\nb', TAIL_BYTES)).toBe('a\nb')
  })

  it('DROPS the leading partial line - a byte offset always lands mid-object', () => {
    const text = 'AAAA\nBBBB\nCCCC'
    // Slicing 8 bytes would start inside "BBBB"; that fragment must not survive.
    expect(tailSlice(text, 8)).toBe('CCCC')
  })

  it('returns empty rather than a fragment when no newline survives', () => {
    expect(tailSlice('AAAAAAAAAA', 4)).toBe('')
  })

  it('handles junk input', () => {
    expect(tailSlice(null as unknown as string)).toBe('')
  })
})

describe('dropPartialFirstLine', () => {
  it('drops a fragment exposed by an arbitrary byte offset', () => {
    expect(dropPartialFirstLine('BB\nCCCC\n')).toBe('CCCC\n')
  })

  it('drops everything when the blob holds no complete line', () => {
    expect(dropPartialFirstLine('no newline here')).toBe('')
  })

  it('handles junk', () => {
    expect(dropPartialFirstLine(null as unknown as string)).toBe('')
  })
})

describe('parseJsonl', () => {
  it('parses well-formed lines', () => {
    const text = [line({ type: 'user' }), line({ type: 'assistant' })].join('\n')
    expect(parseJsonl(text).map((e) => e.type)).toEqual(['user', 'assistant'])
  })

  it('skips a half-written final line instead of losing the file', () => {
    const text = [line({ type: 'user' }), line({ type: 'assistant' }), '{"type":"assi'].join('\n')
    expect(parseJsonl(text)).toHaveLength(2)
  })

  it('skips blank lines and non-objects', () => {
    const text = ['', line({ type: 'user' }), '  ', line([1, 2, 3]), line('str')].join('\n')
    expect(parseJsonl(text)).toHaveLength(1)
  })

  it('gives every entry a string type, even when the field is missing', () => {
    expect(parseJsonl(line({ foo: 1 }))[0]!.type).toBe('')
  })

  it('handles empty input', () => {
    expect(parseJsonl('')).toEqual([])
    expect(parseJsonl(null as unknown as string)).toEqual([])
  })
})

describe('isSkippable', () => {
  it('skips the entry types that carry no rail signal', () => {
    expect(isSkippable({ type: 'attachment' })).toBe(true)
    expect(isSkippable({ type: 'file-history-snapshot' })).toBe(true)
    expect(isSkippable({ type: 'assistant' })).toBe(false)
  })
})

describe('latestAssistant', () => {
  const entries = parseJsonl(
    [
      line({ type: 'assistant', message: { model: 'claude-opus-5', usage: { input_tokens: 1 }, stop_reason: 'tool_use' } }),
      line({ type: 'user', message: {} }),
      line({ type: 'assistant', message: { model: 'claude-fable-5', usage: { input_tokens: 9 }, stop_reason: 'end_turn' } }),
    ].join('\n'),
  )

  it('takes the NEWEST assistant turn', () => {
    const r = latestAssistant(entries)
    expect(r.model).toBe('claude-fable-5')
    expect(r.usage?.input_tokens).toBe(9)
    expect(r.stopReason).toBe('end_turn')
  })

  it('returns nulls when the slice has no assistant turn', () => {
    expect(latestAssistant(parseJsonl(line({ type: 'user' })))).toEqual({
      at: null,
      usage: null,
      model: null,
      effort: null,
      stopReason: null,
      uuid: null,
    })
  })

  it('reads the effort off the entry itself, where Claude Code records it', () => {
    const r = latestAssistant(parseJsonl(line({ type: 'assistant', effort: 'high', perTurnEffort: 'high', message: { model: 'claude-fable-5-2' } })))
    expect(r).toMatchObject({ model: 'claude-fable-5-2', effort: 'high' })
  })

  it('does not throw on malformed entries', () => {
    expect(() => latestAssistant([{ type: 'assistant' }])).not.toThrow()
    expect(latestAssistant(null as never).model).toBeNull()
  })
})

describe('latestCompactBoundary', () => {
  it('finds a real compaction entry and its metadata', () => {
    const entries = parseJsonl(
      line({
        type: 'system',
        subtype: 'compact_boundary',
        compactMetadata: { trigger: 'auto', preTokens: 156_773 },
      }),
    )
    expect(latestCompactBoundary(entries)).toEqual({ trigger: 'auto', preTokens: 156_773 })
  })

  it('takes the newest of several', () => {
    const entries = parseJsonl(
      [
        line({ type: 'system', subtype: 'compact_boundary', compactMetadata: { trigger: 'auto', preTokens: 1 } }),
        line({ type: 'system', subtype: 'compact_boundary', compactMetadata: { trigger: 'auto', preTokens: 2 } }),
      ].join('\n'),
    )
    expect(latestCompactBoundary(entries)?.preTokens).toBe(2)
  })

  it('ignores other system entries', () => {
    expect(latestCompactBoundary(parseJsonl(line({ type: 'system', subtype: 'stop_hook_summary' })))).toBeNull()
  })

  it('is null when there has been no compaction', () => {
    expect(latestCompactBoundary([])).toBeNull()
  })
})

describe('lastHumanPromptAt - the backfill for a pane with no stamp', () => {
  const at = (iso: string, over: Record<string, unknown> = {}) => ({ type: 'user', timestamp: iso, ...over })
  const text = (t: string) => ({ message: { content: [{ type: 'text', text: t }] } })

  it('takes the newest user entry with plain text of its own', () => {
    const entries = [
      at('2026-10-01T00:00:00Z', text('fix the build')),
      { type: 'assistant', timestamp: '2026-10-01T00:01:00Z' },
      at('2026-10-02T00:00:00Z', { message: { content: 'and the tests' } }),
    ]
    expect(lastHumanPromptAt(entries)).toBe(Date.parse('2026-10-02T00:00:00Z'))
  })

  it('is not fooled by what else arrives as a user entry', () => {
    const human = at('2026-10-01T00:00:00Z', text('hello'))
    const toolResult = at('2026-10-03T00:00:00Z', { message: { content: [{ type: 'tool_result', content: 'ok' }] } })
    const meta = at('2026-10-04T00:00:00Z', { isMeta: true, ...text('compacted') })
    const side = at('2026-10-05T00:00:00Z', { isSidechain: true, ...text('subagent prompt') })
    const relay = at('2026-10-06T00:00:00Z', text('[PARTY MESSAGE] from=P2  role=reviewer  round=1/4'))
    const injected = at('2026-10-07T00:00:00Z', text('<teammate-message from="x">hi</teammate-message>'))
    expect(lastHumanPromptAt([human, toolResult, meta, side, relay, injected])).toBe(Date.parse('2026-10-01T00:00:00Z'))
  })

  it('reads the human text out of a later block, after a pasted file or image', () => {
    const e = at('2026-10-02T00:00:00Z', { message: { content: [{ type: 'image' }, { type: 'text', text: 'what is this' }] } })
    expect(lastHumanPromptAt([e])).toBe(Date.parse('2026-10-02T00:00:00Z'))
    // Markup of your own is still yours; only the known injected shapes are not.
    expect(lastHumanPromptAt([at('2026-10-02T00:00:00Z', text('<div> is this valid?'))])).toBe(Date.parse('2026-10-02T00:00:00Z'))
  })

  it('with no prompt in the tail, answers with the oldest entry: at least that long', () => {
    const entries = [
      { type: 'assistant', timestamp: '2026-09-01T00:00:00Z' },
      at('2026-09-02T00:00:00Z', { message: { content: [{ type: 'tool_result', content: 'ok' }] } }),
    ]
    expect(lastHumanPromptAt(entries)).toBe(Date.parse('2026-09-01T00:00:00Z'))
  })

  it('says unknown rather than guessing', () => {
    expect(lastHumanPromptAt([])).toBeNull()
    expect(lastHumanPromptAt([at('not a date', text('hi'))])).toBeNull()
    expect(lastHumanPromptAt([{ type: 'user', message: { content: [{ type: 'tool_result' }] } }])).toBeNull()
  })
})

describe('titleFromEntries', () => {
  it('reads the ai-title entry', () => {
    const entries = parseJsonl(
      line({ type: 'ai-title', aiTitle: 'Study notch animation implementation', sessionId: 'x' }),
    )
    expect(titleFromEntries(entries)).toBe('Study notch animation implementation')
  })

  it('prefers the most recent title - it is refined as the session runs', () => {
    const entries = parseJsonl(
      [line({ type: 'ai-title', aiTitle: 'first' }), line({ type: 'ai-title', aiTitle: 'second' })].join('\n'),
    )
    expect(titleFromEntries(entries)).toBe('second')
  })

  it('ignores blank titles', () => {
    expect(titleFromEntries(parseJsonl(line({ type: 'ai-title', aiTitle: '  ' })))).toBeNull()
  })

  it('is null when the session has no title yet', () => {
    expect(titleFromEntries([])).toBeNull()
  })
})

describe('fallbackTitle', () => {
  it('uses the working directory leaf', () => {
    expect(fallbackTitle('/Users/me/projects-a/harNES')).toBe('harNES')
    expect(fallbackTitle('/Users/me/projects-a/harNES/')).toBe('harNES')
  })

  it('degrades gracefully', () => {
    expect(fallbackTitle('')).toBe('new session')
    expect(fallbackTitle(null)).toBe('new session')
  })
})

describe('projectSlug', () => {
  it('matches the on-disk slug Claude Code uses', () => {
    expect(projectSlug('/Users/you/projects/harNES')).toBe('-Users-you-projects-harNES')
  })

  it('collapses every non-alphanumeric character', () => {
    expect(projectSlug('/a.b_c/d')).toBe('-a-b-c-d')
  })

  it('handles junk', () => {
    expect(projectSlug(null as unknown as string)).toBe('')
  })
})

describe('completedTurns', () => {
  it('counts finished turns only', () => {
    const entries = parseJsonl(
      [
        line({ type: 'assistant', message: { stop_reason: 'end_turn' } }),
        line({ type: 'assistant', message: { stop_reason: 'tool_use' } }),
        line({ type: 'assistant', message: { stop_reason: 'end_turn' } }),
        line({ type: 'user', message: {} }),
      ].join('\n'),
    )
    expect(completedTurns(entries)).toBe(2)
  })

  it('is zero for an empty slice', () => {
    expect(completedTurns([])).toBe(0)
    expect(completedTurns(null as never)).toBe(0)
  })
})

describe('keep-alives are never the owner speaking', () => {
  const at = (iso: string, over: Record<string, unknown> = {}) => ({ type: 'user', timestamp: iso, ...over })
  const text = (t: string) => ({ message: { content: [{ type: 'text', text: t }] } })
  const ping = `${KEEP_ALIVE_PREFIX} your background jobs are still running. Reply "ok" and do nothing else.`

  it('knows the mark, bare or inside a wrapper an inbox delivery puts round it', () => {
    expect(isKeepAlive(ping)).toBe(true)
    expect(isKeepAlive(`  ${ping}`)).toBe(true)
    expect(isKeepAlive(`<cross-session-message from="harnes">${ping}</cross-session-message>`)).toBe(true)
    expect(isKeepAlive(`Another Claude session sent a message: ${ping}`)).toBe(true)
    // The owner quoting it in a sentence of their own is still the owner.
    expect(isKeepAlive(`why does ${KEEP_ALIVE_PREFIX} show up here?`)).toBe(false)
    expect(isHumanText(ping)).toBe(false)
    expect(isHumanText('fix the build')).toBe(true)
  })

  it('lastHumanPromptAt skips a keep-alive, so the card age and the walk-away timer never renew themselves', () => {
    const human = at('2026-10-01T00:00:00Z', text('run the anneal'))
    const kept = at('2026-10-01T00:50:00Z', { message: { content: ping } })
    const keptBlocks = at('2026-10-01T01:40:00Z', text(ping))
    expect(lastHumanPromptAt([human, kept, keptBlocks])).toBe(Date.parse('2026-10-01T00:00:00Z'))
  })

  it('lastWakeAt counts real work arriving (a prompt or a job notice) and not a keep-alive', () => {
    const human = at('2026-10-01T00:00:00Z', text('run the anneal'))
    const notice = at('2026-10-01T00:30:00Z', text('<task-notification>done</task-notification>'))
    const kept = at('2026-10-01T01:20:00Z', { message: { content: ping } })
    const tool = at('2026-10-01T01:21:00Z', { message: { content: [{ type: 'tool_result', content: 'ok' }] } })
    expect(lastWakeAt([human, notice, kept, tool])).toBe(Date.parse('2026-10-01T00:30:00Z'))
    expect(lastWakeAt([kept])).toBeNull()
    expect(lastWakeAt([])).toBeNull()
  })

  it('latestAssistant carries the entry time; only a five-minute WRITE says the cache is short', () => {
    const r = latestAssistant(parseJsonl(line({ type: 'assistant', timestamp: '2026-10-01T00:00:00Z', message: { usage: { input_tokens: 1 } } })))
    expect(r.at).toBe(Date.parse('2026-10-01T00:00:00Z'))
    expect(writesFiveMinuteCache({ cache_creation: { ephemeral_5m_input_tokens: 900, ephemeral_1h_input_tokens: 0 } })).toBe(true)
    expect(writesFiveMinuteCache({ cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 4000 } })).toBe(false)
    expect(writesFiveMinuteCache({ cache_read_input_tokens: 90_000 })).toBe(false)
    expect(writesFiveMinuteCache(null)).toBe(false)
  })
  it('a turn used a prompt cache when it read or wrote one; an endpoint without one shows neither', () => {
    expect(usesPromptCache({ cache_read_input_tokens: 90_000 })).toBe(true)
    expect(usesPromptCache({ cache_creation_input_tokens: 1200 })).toBe(true)
    expect(usesPromptCache({ input_tokens: 40_000, output_tokens: 12 })).toBe(false)
    expect(usesPromptCache({ cache_read_input_tokens: 0, cache_creation_input_tokens: 0 })).toBe(false)
    expect(usesPromptCache(null)).toBe(false)
  })
})
