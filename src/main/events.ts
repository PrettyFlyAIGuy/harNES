/**
 * THE BOARD'S EVENTS, as a tiny bus a feature can listen on. Producers (the
 * status tick, the spell bridge, a feature that knows a job ended) say what
 * happened and never who listens, so a listener can be deleted without its
 * producers noticing. A listener that throws is logged and skipped.
 */

import type { HostEventName, HostEvents } from './host'
import { log } from './log'

export interface EventBus {
  on<K extends HostEventName>(name: K, fn: (e: HostEvents[K]) => void): () => void
  emit<K extends HostEventName>(name: K, e: HostEvents[K]): void
}

export function createEventBus(): EventBus {
  const listeners = new Map<HostEventName, Set<(e: never) => void>>()
  return {
    on(name, fn) {
      let set = listeners.get(name)
      if (!set) listeners.set(name, (set = new Set()))
      set.add(fn as (e: never) => void)
      return () => { set!.delete(fn as (e: never) => void) }
    },
    emit(name, e) {
      for (const fn of listeners.get(name) ?? []) {
        try {
          ;(fn as (e: HostEvents[typeof name]) => void)(e)
        } catch (err) {
          log.once('error', `event:${name}`, 'event-listener-failed', { event: name, err: String(err) })
        }
      }
    },
  }
}
