import {
  DEFAULT_SETTINGS, SETTING_SPECS, applySetting, changedSettings, cleanSettings, resettableKeys,
  restoreDefaults, settingSpecs, settingValue, type SettingContribution,
} from '@core/settings'

const toggle: SettingContribution = {
  key: 'gadget', fallback: true, clean: (v) => (typeof v === 'boolean' ? v : true),
  row: { after: 'roster', tab: 'appearance', key: 'gadget', label: 'GADGET', detail: 'x', kind: 'toggle' },
}
const hidden: SettingContribution = { key: 'memo', fallback: {}, clean: (v) => (v && typeof v === 'object' ? v : {}) }
const list = [toggle, hidden]

describe('with no feature contributing, settings are exactly the host\'s', () => {
  it('no extra rows', () => expect(settingSpecs([])).toEqual(SETTING_SPECS))
  it('nothing kept', () => expect(cleanSettings({}).features).toEqual({}))
  it('an unknown key still changes nothing', () => {
    expect(applySetting(DEFAULT_SETTINGS, 'noSuchKey', 1)).toBe(DEFAULT_SETTINGS)
  })
})

describe('a setting the host does not know', () => {
  it('survives being read and saved, by a build without its feature', () => {
    const once = cleanSettings({ gadget: false, memo: { a: 1 } })
    expect(once.features).toEqual({ gadget: false, memo: { a: 1 } })
    const twice = cleanSettings(JSON.parse(JSON.stringify(once)))
    expect(twice.features).toEqual({ gadget: false, memo: { a: 1 } })
  })
  it('a top-level key from an older file moves in', () => {
    expect(cleanSettings({ gadget: false, features: { other: 1 } }).features).toEqual({ gadget: false, other: 1 })
  })
  it('the newest value wins when a file somehow has both', () => {
    expect(cleanSettings({ gadget: false, features: { gadget: true } }).features).toEqual({ gadget: false })
  })
  it('a host key is never mistaken for one', () => {
    expect(cleanSettings({ mercBandCap: 3 }).features).toEqual({})
  })
  it('keys retired long ago are not kept', () => {
    expect(cleanSettings({ summonModel: 'x', summonAgent: 'y' }).features).toEqual({})
  })
  it.each([[null], ['x'], [[1]], [5]])('a broken bag %j is an empty one', (features) => {
    expect(cleanSettings({ features }).features).toEqual({})
  })
  it('the renderer cannot replace the whole bag', () => {
    const s = cleanSettings({ gadget: false })
    expect(applySetting(s, 'features', {})).toBe(s)
  })
})

describe('reading', () => {
  it('a choice made', () => {
    expect(settingValue(cleanSettings({ gadget: false }), 'gadget', list)).toBe(false)
  })
  it('nothing chosen is the fallback', () => {
    expect(settingValue(DEFAULT_SETTINGS, 'gadget', list)).toBe(true)
  })
  it('a hand-edited value is cleaned on the way out', () => {
    expect(settingValue(cleanSettings({ gadget: 'yes' }), 'gadget', list)).toBe(true)
  })
  it('a host setting reads as it always has', () => {
    expect(settingValue(DEFAULT_SETTINGS, 'mercBandCap', list)).toBe(DEFAULT_SETTINGS.mercBandCap)
  })
})

describe('writing', () => {
  it('goes to the bag, cleaned, and leaves the rest', () => {
    const s = cleanSettings({ other: 1 })
    const next = applySetting(s, 'gadget', false, list)
    expect(next.features).toEqual({ other: 1, gadget: false })
    expect(applySetting(s, 'gadget', 'junk', list).features['gadget']).toBe(true)
    expect(s.features).toEqual({ other: 1 })
  })
  it('a host setting still goes where it did', () => {
    expect(applySetting(DEFAULT_SETTINGS, 'mercBandCap', 3, list).mercBandCap).toBe(3)
  })
})

describe('CONFIG', () => {
  it('a row lands after the one it names', () => {
    const keys = settingSpecs(list).map((s) => s.key)
    expect(keys[keys.indexOf('roster') + 1]).toBe('gadget')
    expect(keys).toHaveLength(SETTING_SPECS.length + 1)
  })
  it('a row naming nothing goes last, rather than being lost', () => {
    const lost = { ...toggle, row: { ...toggle.row!, after: 'gone' } }
    expect(settingSpecs([lost]).at(-1)!.key).toBe('gadget')
  })
  it('a row never carries the placing key into the menu', () => {
    expect(settingSpecs(list).find((s) => s.key === 'gadget')).not.toHaveProperty('after')
  })
  it('does not touch the host list', () => {
    const before = SETTING_SPECS.length
    settingSpecs(list)
    expect(SETTING_SPECS).toHaveLength(before)
  })
})

describe('RESTORE DEFAULTS', () => {
  it('counts a feature row and only a row', () => {
    expect(resettableKeys(list)).toContain('gadget')
    expect(resettableKeys(list)).not.toContain('memo')
  })
  it('marks one that moved', () => {
    expect(changedSettings(DEFAULT_SETTINGS, list)).toEqual([])
    expect(changedSettings(applySetting(DEFAULT_SETTINGS, 'gadget', false, list), list)).toEqual(['gadget'])
  })
  it('puts a row back, and leaves what has no row', () => {
    const s = cleanSettings({ gadget: false, memo: { a: 1 }, absent: 1 })
    const back = restoreDefaults(s, list)
    expect(settingValue(back, 'gadget', list)).toBe(true)
    expect(back.features).toEqual({ memo: { a: 1 }, absent: 1 })
    expect(s.features['gadget']).toBe(false)
  })
  it('a build without the feature leaves its choice alone', () => {
    const s = cleanSettings({ gadget: false })
    expect(restoreDefaults(s, []).features).toEqual({ gadget: false })
  })
  it('host rows still reset beside feature rows', () => {
    const s = cleanSettings({ mercBandCap: 1, gadget: false })
    expect(restoreDefaults(s, list).mercBandCap).toBe(DEFAULT_SETTINGS.mercBandCap)
  })
})
