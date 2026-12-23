/**
 * ONE `sysctl` FOR THE WHOLE FEATURE: the open files and the memory, read
 * together. The files count and the MAC tile each ask for a reading no older
 * than they need; one that young is handed back, and a read under way is
 * joined, so two readers never start two processes.
 */

import { execFile } from 'node:child_process'
import { KERNEL_KEYS, parseKernel } from './mac'

export type KernelReading = ReturnType<typeof parseKernel>

export interface KernelReader {
  take(maxAgeMs: number): Promise<KernelReading | null>
}

export function createKernelReader(run: () => Promise<string | null>, now: () => number): KernelReader {
  let last: { at: number; r: KernelReading } | null = null
  let inflight: Promise<KernelReading | null> | null = null
  return {
    take(maxAgeMs) {
      if (last && now() - last.at < maxAgeMs) return Promise.resolve(last.r)
      inflight ??= (async () => {
        const at = now()
        const out = await run().catch(() => null)
        if (out === null) return null
        last = { at, r: parseKernel(out) }
        return last.r
      })().finally(() => {
        inflight = null
      })
      return inflight
    },
  }
}

/** Slow is not wrong: on an overloaded Mac even this can take seconds. */
const TIMEOUT_MS = 15_000

export const kernel: KernelReader = createKernelReader(
  () =>
    new Promise((resolve) => {
      try {
        // It exits 1 when a key is missing on this macOS; the others are still right.
        execFile('/usr/sbin/sysctl', [...KERNEL_KEYS], { timeout: TIMEOUT_MS, env: { ...process.env, LC_ALL: 'C' } }, (_err, stdout) => resolve(stdout || null))
      } catch {
        resolve(null)
      }
    }),
  () => performance.now(),
)
