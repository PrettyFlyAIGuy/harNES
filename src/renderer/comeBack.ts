/** Long enough for the window to be in front again before a banner is sent. */
const SETTLE_MS = 600

/**
 * Run this once, when the person comes back to harNES from another app. Asked for
 * as that app is opened, so the window must lose the keyboard first. Gives the way
 * to call it off.
 */
export function whenBack(run: () => void, win: Pick<Window, 'addEventListener' | 'removeEventListener'> = window): () => void {
  let away = false
  let timer: ReturnType<typeof setTimeout> | null = null
  const stop = (): void => {
    win.removeEventListener('blur', left)
    win.removeEventListener('focus', back)
    if (timer) clearTimeout(timer)
    timer = null
  }
  function left(): void {
    away = true
    // Only passing through: not back yet.
    if (timer) clearTimeout(timer)
    timer = null
  }
  function back(): void {
    if (!away || timer) return
    timer = setTimeout(() => { stop(); run() }, SETTLE_MS)
  }
  win.addEventListener('blur', left)
  win.addEventListener('focus', back)
  return stop
}
