/**
 * VERIFICATION HOOKS. Each one is switched on by a HARNES_SMOKE_* variable and
 * none of them fires in normal use. They exist so the app can be driven, filmed
 * and captured the same way twice, which is how the smoke run and the promo work.
 */

import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import type { BrowserWindow } from 'electron'
import inspector from 'node:inspector'
import { log } from './log'

type Env = Record<string, string | undefined>

export type Combo =
  | { kind: 'click'; x: number; y: number }
  | { kind: 'key'; code: string; modifiers: string[] }

/** "click:X,Y" or "cmd+shift+2". A click with bad numbers is nothing. */
export function parseCombo(combo: string): Combo | null {
  if (combo.startsWith('click:')) {
    const [x, y] = combo.slice(6).split(',').map(Number)
    return Number.isFinite(x) && Number.isFinite(y) ? { kind: 'click', x: x!, y: y! } : null
  }
  const parts = combo.split('+')
  return { kind: 'key', code: parts[parts.length - 1]!, modifiers: parts.slice(0, -1) }
}

/** "600:cmd+2;1800:cmd+3": real input on a timeline, so a take can be re-shot. */
export function parseScript(script: string | undefined): Array<{ at: number; combo: string }> {
  const steps: Array<{ at: number; combo: string }> = []
  for (const step of (script ?? '').split(';').filter(Boolean)) {
    const cut = step.indexOf(':')
    const at = Number(step.slice(0, cut))
    const combo = step.slice(cut + 1)
    if (Number.isFinite(at) && combo) steps.push({ at, combo })
  }
  return steps
}

/** "COUNTxINTERVAL_MS", for a burst of frames. */
export function parseBurst(spec: string | undefined): { count: number; interval: number } | null {
  const m = (spec ?? '').match(/^(\d+)x(\d+)$/)
  return m ? { count: Number(m[1]), interval: Number(m[2]) } : null
}

/**
 * Open straight onto a screen that normally needs a keypress, so it can be
 * captured. The renderer reads the hash because it has no environment of its
 * own, and a hash costs nothing to pass through both loaders. The site and the
 * promo both ship a picture of the level select; this is how it gets taken twice
 * the same way.
 */
export function windowHash(env: Env): string | undefined {
  return env['HARNES_SMOKE_PICKER'] ? 'picker' : env['HARNES_SMOKE_SCREEN'] || undefined
}

// "click:X,Y" sends a real click at a window coordinate. Keys alone could only
// ever exercise the keyboard path, so anything reachable by pointer and nothing
// else - a logo that is also a way back, a control with no shortcut - could not be
// verified in the running app at all, which is the only place this project accepts
// a UI claim as checked.
function sendCombo(win: BrowserWindow | null, text: string): void {
  const combo = parseCombo(text)
  if (!combo || !win) return
  if (combo.kind === 'click') {
    for (const type of ['mouseDown', 'mouseUp'] as const) {
      win.webContents.sendInputEvent({ type, x: combo.x, y: combo.y, button: 'left', clickCount: 1 } as never)
    }
    return
  }
  win.webContents.sendInputEvent({ type: 'keyDown', keyCode: combo.code, modifiers: combo.modifiers } as never)
  win.webContents.sendInputEvent({ type: 'keyUp', keyCode: combo.code, modifiers: combo.modifiers } as never)
}

export interface VerifyDeps {
  window(): BrowserWindow | null
  quit(): void
  systemId(): string
  createSession(cwd: string, account: string | null): Promise<string>
  togglePin(id: string): void
  setActive(id: string): void
  push(): void
}

/** Armed when a window opens: captures of that window, then quit. */
export function startCaptureHooks(env: Env, deps: VerifyDeps): void {
  // Verification hook: capture the window to a PNG and quit. Used to produce
  // the promo's theme plates, where the three captures must differ ONLY by
  // palette - a hand-taken screenshot of a live board cannot promise that, and
  // the shot's whole claim is that nothing changed except the theme.
  //
  // capturePage rather than a screen grab: it needs no recording permission, it
  // cannot catch a menu bar or another window, and it renders at the window's
  // own scale rather than the display's.
  const shot = env['HARNES_SMOKE_SHOT']
  if (shot) {
    setTimeout(() => {
      void deps.window()?.webContents.capturePage().then((img) => {
        try {
          fs.writeFileSync(shot, img.toPNG())
          log.info('smoke-shot', { file: shot, systemId: deps.systemId() })
        } catch (err) {
          log.error('smoke-shot-failed', { file: shot, err: String(err) })
        }
        deps.quit()
      })
    }, Number(env['HARNES_SMOKE_SHOT_MS'] ?? 4_000))
  }

  /**
   * FILM HOOK - a PNG sequence instead of one plate, with a scripted input
   * timeline underneath it.
   *
   * The promo could take stills of the board and never take MOVING pictures of
   * it, which is why every claim about the product was illustrated rather than
   * shown: a still of a rail is a screenshot, and a rail whose selection moves
   * while a terminal streams underneath is the product working. capturePage in
   * a loop, for the same reasons the plate hook uses it - no recording
   * permission, no chance of catching another window, and the window's own
   * scale rather than the display's.
   *
   * Frames are captured SERIALLY, each one awaited before the next is asked
   * for. A setInterval would queue captures faster than the compositor can
   * answer them and the sequence would drift; this trades exact spacing for
   * frames that are all really there. Slight unevenness is invisible once the
   * sequence is encoded at a fixed rate.
   *
   * HARNES_SMOKE_SCRIPT drives it: "600:cmd+2;1800:cmd+3" sends real input
   * events on a timeline, so a take can be re-shot identically tomorrow. That
   * is the same promise the theme plates make - a promo shot that cannot be
   * reproduced is a screenshot someone happened to catch.
   */
  const film = env['HARNES_SMOKE_FILM']
  if (film) {
    const fps = Number(env['HARNES_SMOKE_FILM_FPS'] ?? 15)
    const durMs = Number(env['HARNES_SMOKE_FILM_MS'] ?? 8_000)
    const startMs = Number(env['HARNES_SMOKE_FILM_DELAY_MS'] ?? 3_000)

    for (const step of parseScript(env['HARNES_SMOKE_SCRIPT'])) {
      setTimeout(() => sendCombo(deps.window(), step.combo), step.at)
    }

    setTimeout(() => {
      void (async () => {
        fs.mkdirSync(film, { recursive: true })
        const frames = Math.max(1, Math.round((durMs / 1000) * fps))
        const budget = 1000 / fps
        for (let i = 0; i < frames; i++) {
          const t0 = Date.now()
          try {
            const img = await deps.window()!.webContents.capturePage()
            fs.writeFileSync(path.join(film, `f${String(i).padStart(5, '0')}.png`), img.toPNG())
          } catch (err) {
            log.error('smoke-film-failed', { i, err: String(err) })
            break
          }
          const rest = budget - (Date.now() - t0)
          if (rest > 0) await new Promise((r) => setTimeout(r, rest))
        }
        log.info('smoke-film', { dir: film, frames, fps, systemId: deps.systemId() })
        deps.quit()
      })()
    }, startMs)
  }
}

/**
 * PROFILE HOOK, for scripts/perf.mjs. HARNES_PERF_DIR names a folder; after
 * HARNES_PERF_DELAY_MS the main process and the window are CPU-profiled for
 * HARNES_PERF_MS, the two profiles are written there, and the app quits. Both
 * profilers are the ones already inside Electron, so this needs no dependency
 * and no debugging port.
 */
function startProfileHook(env: Env, deps: VerifyDeps): void {
  const dir = env['HARNES_PERF_DIR']
  if (!dir) return
  const delay = Number(env['HARNES_PERF_DELAY_MS'] ?? 12_000)
  const span = Number(env['HARNES_PERF_MS'] ?? 20_000)
  setTimeout(() => {
    const session = new inspector.Session()
    session.connect()
    const dbg = deps.window()?.webContents.debugger
    void (async () => {
      try {
        dbg?.attach('1.3')
        await dbg?.sendCommand('Profiler.enable')
        await dbg?.sendCommand('Profiler.start')
        session.post('Profiler.enable')
        session.post('Profiler.start')
        const before = process.cpuUsage()
        await new Promise((r) => setTimeout(r, span))
        const used = process.cpuUsage(before)
        const main = await new Promise<unknown>((resolve) => session.post('Profiler.stop', (_e, r) => resolve(r?.profile)))
        const renderer = (await dbg?.sendCommand('Profiler.stop'))?.profile
        fs.mkdirSync(dir, { recursive: true })
        fs.writeFileSync(path.join(dir, 'main.cpuprofile'), JSON.stringify(main))
        if (renderer) fs.writeFileSync(path.join(dir, 'renderer.cpuprofile'), JSON.stringify(renderer))
        fs.writeFileSync(path.join(dir, 'usage.json'), JSON.stringify({
          spanMs: span,
          mainCpuMs: Math.round((used.user + used.system) / 1000),
          mainRssMb: Math.round(process.memoryUsage().rss / 1048576),
          mainHeapMb: Math.round(process.memoryUsage().heapUsed / 1048576),
        }))
      } catch (err) {
        log.error('perf-profile-failed', { err: String(err) })
      }
      deps.quit()
    })()
  }, delay)
}

/** Armed once at boot: driving the app. */
export function startVerifyHooks(env: Env, deps: VerifyDeps): void {
  startProfileHook(env, deps)
  // Smoke hook: launch straight into a session, for verifying the real pipeline
  // without driving the GUI. Never fires unless the env var is set.
  const smoke = env['HARNES_SMOKE_CWD']
  if (smoke) {
    // Comma-separated: verification can bring up several panes at once.
    const cwds = smoke.split(',').map((c) => c.trim()).filter(Boolean)
    cwds.forEach((cwd, i) => {
      setTimeout(() => {
        deps.createSession(cwd, env['HARNES_SMOKE_ACCOUNT'] ?? null)
          .then((id) => {
            if (!env['HARNES_SMOKE_PIN']) return
            // Pin the earlier panes and put the newest on stage, so the multi-pane
            // layout actually has something to lay out.
            if (i === 0) deps.togglePin(id)
            else deps.setActive(id)
            deps.push()
          })
          .catch((err) => console.error('[harNES] smoke session failed:', err))
      }, 800 + i * 2500)
    })
  }

  // Self-capture: the app screenshots its own window, so verification does not
  // depend on which Space or window happens to be frontmost.
  // Verification: drive a real input event before capturing, so overlays can be
  // exercised without depending on window focus or Spaces.
  const key = env['HARNES_SMOKE_KEY']
  if (key) {
    const delay = Number(env['HARNES_SMOKE_KEY_MS'] ?? 5000)
    setTimeout(() => {
      sendCombo(deps.window(), key)
    }, Number.isFinite(delay) ? delay : 5000)
  }

  // Verification: run renderer-side JS before capturing (drop/paste cannot be scripted from main).
  const js = env['HARNES_SMOKE_JS']
  if (js) {
    setTimeout(() => {
      void deps.window()?.webContents.executeJavaScript(js)
        .then((r) => console.error('[harNES] smoke-js:', r))
        .catch((err) => console.error('[harNES] smoke-js failed:', err))
    }, Number(env['HARNES_SMOKE_JS_MS'] ?? 4000))
  }

  // Verification: click a footer control by its label before capturing.
  const clickLabel = env['HARNES_SMOKE_CLICK']
  if (clickLabel) {
    const delay = Number(env['HARNES_SMOKE_CLICK_MS'] ?? 8000)
    setTimeout(() => {
      void deps.window()?.webContents.executeJavaScript(
        `(() => { const b = [...document.querySelectorAll('button')]
            .find(x => (x.textContent||'').includes(${JSON.stringify(clickLabel)}));
          if (b) { b.click(); return 'clicked: ' + b.textContent }
          return 'NOT FOUND: ' + ${JSON.stringify(clickLabel)} })()`,
      ).then((r) => console.error('[harNES]', r)).catch(() => {})
    }, Number.isFinite(delay) ? delay : 8000)
  }

  const shot = env['HARNES_SMOKE_SHOT']
  if (shot) {
    const delay = Number(env['HARNES_SMOKE_SHOT_MS'] ?? 6000)
    // Burst mode films instead of photographing: "COUNTxINTERVAL_MS" writes
    // <shot>-000.png .. so the frames can be assembled into a GIF.
    const burst = parseBurst(env['HARNES_SMOKE_BURST'])
    setTimeout(() => {
      if (!burst) {
        void deps.window()
          ?.webContents.capturePage()
          .then((img) => fsp.writeFile(shot, img.toPNG()))
          .then(() => console.error(`[harNES] captured ${shot}`))
          .catch((err) => console.error('[harNES] capture failed:', err))
        return
      }
      const { count, interval } = burst
      const prefix = shot.replace(/\.png$/, '')
      let i = 0
      const timer = setInterval(() => {
        const frame = i++
        if (frame >= count) {
          clearInterval(timer)
          console.error(`[harNES] burst done: ${count} frames at ${prefix}-NNN.png`)
          return
        }
        void deps.window()
          ?.webContents.capturePage()
          .then((img) => fsp.writeFile(`${prefix}-${String(frame).padStart(3, '0')}.png`, img.toPNG()))
          .catch(() => {})
      }, interval)
    }, Number.isFinite(delay) ? delay : 6000)
  }
}
