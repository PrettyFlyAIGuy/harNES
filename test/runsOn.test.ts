import { describe, it, expect } from 'vitest'
import { effortName, modelKey, modelName, modelWords, runsOnLine, runsOnParts } from '@core/runsOn'

describe('modelName - the makers’ own names tidied, every other name as recorded', () => {
  it('tidies Claude names', () => {
    expect(modelName('claude-opus-5-5')).toBe('opus 5.5')
    expect(modelName('claude-sonnet-4-5')).toBe('sonnet 4.5')
    expect(modelName('claude-fable-5-2')).toBe('fable 5.2')
    expect(modelName('claude-haiku-4-5-20251001')).toBe('haiku 4.5')
    expect(modelName('claude-sonnet-4-20250514')).toBe('sonnet 4')
    expect(modelName('claude-3-5-sonnet-20241022')).toBe('3.5 sonnet')
    expect(modelName('opus')).toBe('opus')
  })
  it('leaves anyone else’s names alone', () => {
    for (const n of ['gpt-6-astra-preview', 'my-gpt-6.2', 'gpt-oss', 'qwen3-coder-local', 'glm-4.6', 'glm-test-model', 'Llama-3-70B', 'gpt-5.1-codex']) {
      expect(modelName(n)).toBe(n)
    }
  })
  it('tidies Codex’s own names, of exactly their shape', () => {
    const said = { 'gpt-6.2-astra': 'ASTRA 6.2', 'gpt-6.2-sol': 'SOL 6.2', 'gpt-6-luna': 'LUNA 6', 'gpt-6.2': 'GPT 6.2', 'gpt-6.2-terra-20261201': 'TERRA 6.2' }
    for (const [id, name] of Object.entries(said)) expect(modelWords(id)).toBe(name)
    // What a filter is kept by stays the recorded id.
    expect(modelKey('gpt-6.2-sol')).toBe('gpt-6.2-sol')
    expect(modelKey('claude-opus-5-5')).toBe('opus 5.5')
    // And the id is still there to read.
    expect(runsOnParts({ model: 'gpt-6.2-sol' })).toMatchObject({ model: 'SOL 6.2', full: 'gpt-6.2-sol' })
  })
  it('unknowns are null', () => {
    for (const n of ['inherit', '<synthetic>', '', '  ', null, undefined]) expect(modelName(n)).toBeNull()
  })
})

describe('effortName', () => {
  it('short words for the known levels, others as recorded', () => {
    expect(['low', 'medium', 'high', 'xhigh', 'max'].map(effortName)).toEqual(['LOW', 'MED', 'HIGH', 'XHIGH', 'MAX'])
    expect(effortName('turbo')).toBe('turbo')
    expect(effortName('')).toBeNull()
    expect(effortName(null)).toBeNull()
  })
})

describe('runsOnLine', () => {
  it('Claude in capitals, others as recorded, the provider first', () => {
    expect(runsOnLine({ model: 'claude-opus-5-5', effort: 'medium' })).toBe('OPUS 5.5\u2003MED')
    expect(runsOnLine({ model: 'gpt-6-astra', effort: 'medium' })).toBe('ASTRA 6\u2003MED')
    expect(runsOnLine({ model: 'qwen3-coder', effort: 'medium', provider: 'ollama' })).toBe('ollama\u2003qwen3-coder\u2003MED')
  })
  it('leaves out what is unknown, and is null when nothing is', () => {
    expect(runsOnLine({ model: 'inherit', effort: 'high' })).toBe('HIGH')
    expect(runsOnLine({ model: 'claude-opus-5-5' })).toBe('OPUS 5.5')
    expect(runsOnLine({ model: null, effort: null })).toBeNull()
    expect(runsOnLine({})).toBeNull()
  })
  it('parts keep the full recorded name for the tooltip', () => {
    expect(runsOnParts({ model: 'claude-opus-5-5-20260101', effort: 'xhigh', provider: 'bedrock' })).toEqual({
      model: 'bedrock\u2003OPUS 5.5', full: 'bedrock\u2003claude-opus-5-5-20260101', effort: 'XHIGH',
    })
  })
})
