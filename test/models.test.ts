import { describe, it, expect } from 'vitest'
import {
  AUTO,
  claudeEfforts,
  cleanPartnerChoices,
  codexDefaultModel,
  codexModels,
  effortChoices,
  isToken,
  launchChoice,
  modelChoices,
  tomlTopString,
  type ModelCatalog,
} from '@core/models'

// Trimmed from a real `model/list` answer (codex-cli 0.162.1).
const LIST = {
  data: [
    {
      id: 'gpt-6.1-sol', model: 'gpt-6.1-sol', displayName: 'GPT-6.1-Sol', hidden: false, isDefault: true,
      defaultReasoningEffort: 'low',
      supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'].map((reasoningEffort) => ({ reasoningEffort, description: '' })),
    },
    {
      id: 'gpt-6-luna', model: 'gpt-6-luna', displayName: 'GPT-6-Luna', hidden: false, isDefault: false,
      defaultReasoningEffort: 'medium',
      supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'].map((reasoningEffort) => ({ reasoningEffort, description: '' })),
    },
    { id: 'gpt-reserve', model: 'gpt-reserve', displayName: 'GPT-Reserve', hidden: true, supportedReasoningEfforts: [] },
  ],
  nextCursor: null,
}

const HELP = `
  --disallowedTools <tools...>          Comma or space-separated list of tool
                                        names to deny (e.g. "Bash(git:*)
                                        Edit")
  --effort <level>                      Effort level for the current session
                                        (low, medium, high, xhigh, max)
  --environment <environment_id>        Create a new cloud session that runs on
`

describe('codexModels - the list Codex itself publishes', () => {
  it('reads each model with its own effort levels and default', () => {
    const ms = codexModels(LIST)
    expect(ms.map((m) => m.id)).toEqual(['gpt-6.1-sol', 'gpt-6-luna'])
    expect(ms[0]).toMatchObject({ label: 'GPT-6.1-Sol', defaultEffort: 'low' })
    expect(ms[0]!.efforts).toContain('ultra')
    expect(ms[1]!.efforts).not.toContain('ultra')
  })

  it('drops the models Codex hides from its own picker', () => {
    expect(codexModels(LIST).some((m) => m.id === 'gpt-reserve')).toBe(false)
  })

  it('finds the model Codex launches on by default', () => {
    expect(codexDefaultModel(LIST)).toBe('gpt-6.1-sol')
    expect(codexDefaultModel({ data: [] })).toBeNull()
    expect(codexDefaultModel(null)).toBeNull()
  })

  it('survives a malformed answer without losing the good entries', () => {
    expect(codexModels(null)).toEqual([])
    expect(codexModels({ data: 'nope' })).toEqual([])
    const mixed = codexModels({ data: [null, { model: 'bad name"; rm' }, LIST.data[1]] })
    expect(mixed.map((m) => m.id)).toEqual(['gpt-6-luna'])
  })
})

describe('claudeEfforts - read from the installed CLI', () => {
  it('reads the levels listed under --effort, across the wrapped line', () => {
    expect(claudeEfforts(HELP)).toEqual(['low', 'medium', 'high', 'xhigh', 'max'])
  })

  it('is empty for a CLI with no --effort, so the choice is hidden', () => {
    expect(claudeEfforts('  --model <model>   Model for the current session\n')).toEqual([])
    expect(claudeEfforts('')).toEqual([])
  })
})

describe('tomlTopString - what AUTO means for Codex', () => {
  const toml = 'model = "gpt-6.1-sol"\nmodel_reasoning_effort = "low" # cheap\n\n[profiles.deep]\nmodel_reasoning_effort = "max"\n'

  it('reads top-level strings', () => {
    expect(tomlTopString(toml, 'model')).toBe('gpt-6.1-sol')
    expect(tomlTopString(toml, 'model_reasoning_effort')).toBe('low')
  })

  it('never reads a key from inside a table - that is a different setting', () => {
    expect(tomlTopString('[profiles.deep]\nmodel = "x"\n', 'model')).toBeNull()
  })
})

describe('the choices a picker offers', () => {
  const catalog: ModelCatalog = {
    codex: { models: codexModels(LIST), efforts: [], auto: { model: 'gpt-6.1-sol', effort: 'low' }, live: true },
    claude: { models: [], efforts: ['low', 'medium', 'high', 'xhigh', 'max'], auto: { model: 'opus', effort: 'high' }, live: true },
  }

  it('puts AUTO first and takes the live list over the adapter fallback', () => {
    expect(modelChoices(catalog, 'codex', ['gpt-5', 'o3'])).toEqual([AUTO, 'gpt-6.1-sol', 'gpt-6-luna'])
  })

  it('falls back to the adapter list when the agent gave none', () => {
    expect(modelChoices(catalog, 'claude', ['opus', 'sonnet'])).toEqual([AUTO, 'opus', 'sonnet'])
    expect(modelChoices(null, 'claude', ['opus'])).toEqual([AUTO, 'opus'])
  })

  it("offers each model's own effort levels", () => {
    expect(effortChoices(catalog, 'codex', 'gpt-6-luna')).toEqual([AUTO, 'low', 'medium', 'high', 'xhigh', 'max'])
    expect(effortChoices(catalog, 'codex', 'gpt-6.1-sol')).toContain('ultra')
  })

  it('asks about the model AUTO resolves to', () => {
    expect(effortChoices(catalog, 'codex', AUTO)).toContain('ultra')
  })

  it("uses the agent's levels for a model that lists none", () => {
    expect(effortChoices(catalog, 'claude', 'opus')).toEqual([AUTO, 'low', 'medium', 'high', 'xhigh', 'max'])
  })

  it('offers only AUTO when nothing is known about the agent', () => {
    expect(effortChoices(null, 'codex', AUTO)).toEqual([AUTO])
  })
})

describe('what reaches the command line', () => {
  it('launches AUTO as no flag and a token as itself', () => {
    expect(launchChoice(AUTO)).toBeNull()
    expect(launchChoice('high')).toBe('high')
    expect(launchChoice('opus[1m]')).toBe('opus[1m]')
  })

  it('refuses anything that could break out of a -c override', () => {
    expect(isToken('high"; model="x')).toBe(false)
    expect(launchChoice('a b')).toBeNull()
    expect(launchChoice('')).toBeNull()
    expect(launchChoice(null)).toBeNull()
  })

  it('cleans remembered choices to AUTO rather than dropping the agent', () => {
    expect(cleanPartnerChoices({ codex: { model: 'gpt-6-luna', effort: 'bad"' } })).toEqual({
      codex: { model: 'gpt-6-luna', effort: AUTO },
    })
    expect(cleanPartnerChoices('nope')).toEqual({})
    expect(cleanPartnerChoices([1])).toEqual({})
  })
})
