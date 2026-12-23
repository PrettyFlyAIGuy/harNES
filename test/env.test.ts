import { describe, it, expect } from 'vitest'
import {
  validProfileName,
  buildSpawnEnv,
  isIdentityVar,
  wouldDisableTranscript,
  keychainSuffix,
  IDENTITY_VARS,
  CREDENTIAL_VARS,
} from '@core/env'

describe('isIdentityVar', () => {
  it('names every known identity var', () => {
    for (const v of IDENTITY_VARS) expect(isIdentityVar(v)).toBe(true)
  })

  it('treats an UNKNOWN CLAUDE_CODE_* var as identity - failing safe', () => {
    // A new identity var appearing upstream must not silently blind the rail.
    expect(isIdentityVar('CLAUDE_CODE_SOMETHING_NEW')).toBe(true)
  })

  it('keeps known preferences', () => {
    expect(isIdentityVar('CLAUDE_CODE_MAX_OUTPUT_TOKENS')).toBe(false)
  })

  it('leaves unrelated vars alone', () => {
    expect(isIdentityVar('PATH')).toBe(false)
    expect(isIdentityVar('HOME')).toBe(false)
  })
})

describe('buildSpawnEnv', () => {
  const dirty = {
    PATH: '/usr/bin',
    HOME: '/Users/me',
    CLAUDECODE: '1',
    CLAUDE_CODE_CHILD_SESSION: '1',
    CLAUDE_CODE_SESSION_ID: 'abc-123',
    CLAUDE_CODE_ENTRYPOINT: 'cli',
    ANTHROPIC_API_KEY: 'sk-should-not-survive',
    CLAUDE_CODE_OAUTH_TOKEN: 'oauth-should-not-survive',
  }

  it('strips every identity var - this is what keeps the rail alive', () => {
    const env = buildSpawnEnv(dirty)
    for (const v of IDENTITY_VARS) expect(env[v]).toBeUndefined()
    expect(wouldDisableTranscript(env)).toBe(false)
  })

  it('BLANKS credentials rather than dropping them, to defeat shell inheritance', () => {
    const env = buildSpawnEnv(dirty)
    for (const v of CREDENTIAL_VARS) {
      expect(env[v]).toBe('')
      expect(v in env).toBe(true)
    }
  })

  it('keeps ordinary environment intact', () => {
    const env = buildSpawnEnv(dirty)
    expect(env['PATH']).toBe('/usr/bin')
    expect(env['HOME']).toBe('/Users/me')
  })

  it('NEVER inherits CLAUDE_CONFIG_DIR - it silently redirects transcripts', () => {
    // Inheriting it sends a pane's transcripts somewhere the rail is not looking.
    const env = buildSpawnEnv({ ...dirty, CLAUDE_CONFIG_DIR: '/someone/elses/profile' })
    expect('CLAUDE_CONFIG_DIR' in env).toBe(false)
  })

  it('uses the harNES-chosen dir even when a different one was inherited', () => {
    const env = buildSpawnEnv(
      { ...dirty, CLAUDE_CONFIG_DIR: '/someone/elses/profile' },
      { configDir: '/harnes/profiles/acct_a' },
    )
    expect(env['CLAUDE_CONFIG_DIR']).toBe('/harnes/profiles/acct_a')
  })

  it('injects the per-pane config dir', () => {
    expect(buildSpawnEnv(dirty, { configDir: '/tmp/profiles/acct_a' })['CLAUDE_CONFIG_DIR']).toBe(
      '/tmp/profiles/acct_a',
    )
  })

  it('omits the config dir when there is no profile', () => {
    expect('CLAUDE_CONFIG_DIR' in buildSpawnEnv(dirty)).toBe(false)
  })

  it('applies extras last so harNES can override', () => {
    expect(buildSpawnEnv(dirty, { extra: { PATH: '/custom' } })['PATH']).toBe('/custom')
  })

  it('NEVER mutates the caller env - it is usually process.env', () => {
    const original = { ...dirty }
    buildSpawnEnv(dirty, { configDir: '/x' })
    expect(dirty).toEqual(original)
  })

  it('drops undefined values rather than stringifying them', () => {
    const env = buildSpawnEnv({ FOO: undefined, BAR: 'ok' })
    expect('FOO' in env).toBe(false)
    expect(env['BAR']).toBe('ok')
  })

  it('survives an empty or missing base env', () => {
    expect(() => buildSpawnEnv({})).not.toThrow()
    expect(() => buildSpawnEnv(null as never)).not.toThrow()
  })
})

describe('wouldDisableTranscript', () => {
  it('detects a leaked identity - the exact failure that blinds the rail', () => {
    expect(wouldDisableTranscript({ CLAUDE_CODE_CHILD_SESSION: '1' })).toBe(true)
    expect(wouldDisableTranscript({ CLAUDECODE: '1' })).toBe(true)
  })

  it('ignores an empty value', () => {
    expect(wouldDisableTranscript({ CLAUDECODE: '' })).toBe(false)
  })

  it('passes a clean env', () => {
    expect(wouldDisableTranscript({ PATH: '/usr/bin' })).toBe(false)
    expect(wouldDisableTranscript({})).toBe(false)
  })
})

describe('keychainSuffix', () => {
  const fakeHash = (s: string) => `hash(${s})0123456789abcdef`

  it('takes the first 8 characters of the hash', () => {
    expect(keychainSuffix('/tmp/x', fakeHash)).toHaveLength(8)
  })

  it('normalizes to NFC so equivalent paths share one keychain entry', () => {
    const composed = 'café' // single codepoint é
    const decomposed = 'café' // e + combining accent
    expect(keychainSuffix(composed, fakeHash)).toBe(keychainSuffix(decomposed, fakeHash))
  })

  it('gives different dirs different suffixes', () => {
    expect(keychainSuffix('/a', fakeHash)).not.toBe(keychainSuffix('/b', fakeHash))
  })
})

describe('locale - the pane gets a UTF-8 one or the platform is lying about widths', () => {
  it('supplies LANG when the inherited environment names no locale at all', () => {
    // A Dock-launched app inherits launchd's environment, which has none.
    const env = buildSpawnEnv({ PATH: '/usr/bin' })
    expect(env['LANG']).toBe('en_US.UTF-8')
  })

  it('keeps a locale the user already chose, whichever of the three names it', () => {
    expect(buildSpawnEnv({ LANG: 'de_DE.UTF-8' })['LANG']).toBe('de_DE.UTF-8')
    // LC_ALL and LC_CTYPE outrank LANG in the C library, so either one being
    // set means the question is already answered and LANG must stay empty.
    expect(buildSpawnEnv({ LC_ALL: 'C' })['LANG']).toBeUndefined()
    expect(buildSpawnEnv({ LC_CTYPE: 'en_GB.UTF-8' })['LANG']).toBeUndefined()
  })

  it('treats an empty value as unset, because an empty LANG selects the C locale', () => {
    expect(buildSpawnEnv({ LANG: '' })['LANG']).toBe('en_US.UTF-8')
  })
})

describe('validProfileName', () => {
  it('accepts a name that can be a directory and a shelf button', () => {
    for (const ok of ['work', 'personal', 'acct-2', 'a.b_c', 'x']) expect(validProfileName(ok)).toBe(true)
  })
  it('refuses anything that would escape the profiles dir or hide from the picker', () => {
    for (const bad of ['', '.hidden', '../x', 'a/b', 'Work', 'has space', 'a'.repeat(33), null, 42])
      expect(validProfileName(bad)).toBe(false)
  })
})
