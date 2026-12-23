/**
 * Environment hygiene at spawn. The quest rail and per-pane logins depend on it.
 *
 * This is the most consequential twenty lines in the app. If a pane inherits the
 * session identity of the harness that launched it, the claude inside that pane
 * believes it is a SUBAGENT and turns off transcript saving - which blinds the
 * quest rail, the context bars and the status detection all at once, silently.
 *
 * The rule: strip IDENTITY, never preferences.
 */

/**
 * Vars that assert "you are part of an existing Claude session". Any one of these
 * leaking into a pane is enough to disable its transcript.
 */
export const IDENTITY_VARS = [
  'CLAUDECODE',
  'CLAUDE_CODE_CHILD_SESSION',
  'CLAUDE_CODE_SESSION_ID',
  'CLAUDE_CODE_ENTRYPOINT',
  'CLAUDE_CODE_SSE_PORT',
  'CLAUDE_CODE_PARENT_SESSION_ID',
  'CLAUDE_AGENT_ID',
  'CLAUDE_TASK_ID',
] as const

/**
 * Credentials that must be BLANKED rather than merely dropped.
 *
 * A stray API key outranks OAuth and silently flips which account - and whose bill -
 * a pane runs on. Setting them to empty is deliberate: it defeats inheritance from
 * a login shell, which deleting the key does not.
 */
export const CREDENTIAL_VARS = ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN'] as const

/**
 * Config-dir selection is harNES's alone.
 *
 * An inherited CLAUDE_CONFIG_DIR silently redirects where a pane's transcripts are
 * written - and therefore where the rail looks for them. Panes get the dir harNES
 * chose, or the real default; never whatever launched harNES.
 */
export const CONFIG_DIR_VAR = 'CLAUDE_CONFIG_DIR'

/** Preferences that are safe - and desirable - to carry into a pane. */
export const PRESERVED_PREFIX = 'CLAUDE_CODE_'
const PRESERVED_EXCEPTIONS = new Set<string>(['CLAUDE_CODE_MAX_OUTPUT_TOKENS', 'CLAUDE_CODE_USE_BEDROCK'])

export interface SpawnEnvOptions {
  /** Per-pane auth profile. Becomes CLAUDE_CONFIG_DIR. */
  configDir?: string | null
  /** Extra vars harNES itself wants set. */
  extra?: Record<string, string>
}

export type Env = Record<string, string | undefined>

/**
 * The three variables that can name a locale, in the order the C library reads
 * them. Any one of them being set means the user has an opinion; none of them
 * means nobody has spoken and we should.
 */
export const LOCALE_VARS = ['LC_ALL', 'LC_CTYPE', 'LANG'] as const

/** Present on every macOS install, which is the platform this ships on. */
export const DEFAULT_LOCALE = 'en_US.UTF-8'

/**
 * Build the environment for a pane.
 *
 * Returns a NEW object; the input is never mutated, because the caller's env is
 * usually `process.env` and mutating that would poison every later spawn.
 */
export function buildSpawnEnv(base: Env, opts: SpawnEnvOptions = {}): Record<string, string> {
  const out: Record<string, string> = {}

  for (const [key, value] of Object.entries(base ?? {})) {
    if (value === undefined) continue
    if (isIdentityVar(key)) continue
    if (key === CONFIG_DIR_VAR) continue // set explicitly below, never inherited
    if ((CREDENTIAL_VARS as readonly string[]).includes(key)) continue
    out[key] = value
  }

  // A UTF-8 LOCALE, WHEN THE PLATFORM HAS NOT SUPPLIED ONE.
  //
  // A GUI app launched from the Dock inherits launchd's environment, not a
  // shell's, and that environment has no LANG. Only PATH is borrowed from a
  // login shell here (see pty.loginShellPath); an agent is spawned directly,
  // so it runs in the C locale and so does everything it starts.
  //
  // That is not cosmetic. In the C locale bash's ${#var} counts BYTES, and a
  // status line carrying box glyphs, arrows and a meter measures about a fifth
  // longer than it draws - 144 against 119 real columns for a real one. Any
  // script that lays itself out against COLUMNS therefore believes it has
  // overflowed a pane it fits comfortably, and wraps to a second row with
  // empty space to its right.
  //
  // Set only when the inherited environment names none of the three: someone
  // who has chosen a locale keeps it, and this fills a hole rather than
  // holding an opinion.
  if (!LOCALE_VARS.some((key) => typeof out[key] === 'string' && out[key] !== '')) {
    out['LANG'] = DEFAULT_LOCALE
  }

  // Blank rather than absent - see CREDENTIAL_VARS.
  for (const key of CREDENTIAL_VARS) out[key] = ''

  // With no profile chosen the pane uses Claude Code's real default, which is what
  // an inherited value would otherwise silently override.
  if (opts.configDir) out[CONFIG_DIR_VAR] = opts.configDir

  for (const [key, value] of Object.entries(opts.extra ?? {})) {
    if (typeof value === 'string') out[key] = value
  }

  return out
}

export function isIdentityVar(key: string): boolean {
  if ((IDENTITY_VARS as readonly string[]).includes(key)) return true
  // Unknown CLAUDE_CODE_* vars are treated as identity unless known to be a
  // preference: a new identity var appearing upstream should fail SAFE (rail keeps
  // working) rather than silently blinding us.
  if (key.startsWith(PRESERVED_PREFIX) && !PRESERVED_EXCEPTIONS.has(key)) return true
  return false
}

/**
 * Would this environment blind the rail?
 *
 * Used as an assertion before spawning and in tests - if this ever returns true for
 * an env we built, the quest rail is about to go dark for that pane.
 */
export function wouldDisableTranscript(env: Env): boolean {
  for (const key of IDENTITY_VARS) {
    const v = env?.[key]
    if (typeof v === 'string' && v.length > 0) return true
  }
  return false
}

/**
 * The keychain service suffix Claude Code derives for a config dir.
 *
 * Must match the CLI's derivation exactly or a pane gets a different keychain entry
 * and silently asks the user to log in again. The hash function is injected so this
 * stays pure and testable; main passes node's crypto.
 */
/**
 * A profile name that can be a directory name AND a shelf button. Lowercase
 * letters, digits, dots, dashes, underscores; no path separators, no leading
 * dot (a hidden dir would vanish from the picker that lists it).
 */
export function validProfileName(name: unknown): name is string {
  return typeof name === 'string' && /^[a-z0-9][a-z0-9._-]{0,31}$/.test(name)
}

export function keychainSuffix(configDir: string, sha256Hex: (input: string) => string): string {
  const normalized = configDir.normalize('NFC')
  return sha256Hex(normalized).slice(0, 8)
}
