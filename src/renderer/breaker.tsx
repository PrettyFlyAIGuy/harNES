/**
 * THE TEST SWITCH: makes a named part fail, to see what the window does then.
 * Only in a build made with `vite build --mode breaktest`; Part and App ask for
 * it behind that constant, so a release holds none of it.
 *   window.dispatchEvent(new CustomEvent('harnes-break', { detail: { part, how } }))
 * `how`: 'draw' throws while drawing, 'effect' in an effect, 'loop' updates
 * itself for ever before it is painted, 'spin' for ever after (React stops only the first). No detail: nothing is broken any more.
 */
import { useEffect, useLayoutEffect, useState, useSyncExternalStore } from 'react'

export type How = 'draw' | 'effect' | 'loop' | 'spin'
let now: { part: string; how: How } | null = null
const heard = new Set<() => void>()
if (import.meta.env.MODE === 'breaktest') {
  window.addEventListener('harnes-break', (e) => {
    now = (e as CustomEvent<typeof now>).detail
    for (const f of [...heard]) f()
  })
}
const listen = (f: () => void) => { heard.add(f); return () => { heard.delete(f) } }

export function breaks(part: string): How | null {
  return now?.part === part ? now.how : null
}

export function Breaker({ part }: { part: string }) {
  const how = useSyncExternalStore(listen, () => breaks(part))
  const [n, again] = useState(0)
  if (how === 'draw') throw new Error('broken on purpose, saying "a line from a pane"')
  useEffect(() => { if (how === 'effect') throw new Error('broken on purpose in an effect') }, [how])
  useLayoutEffect(() => { if (how === 'loop') again(n + 1) }, [how, n])
  useEffect(() => { if (how === 'spin') again(n + 1) }, [how, n])
  return null
}
