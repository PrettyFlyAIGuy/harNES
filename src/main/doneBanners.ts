/**
 * BANNERS FOR FINISHED PANES (NOTIFY: ALSO WHEN DONE). Agents started together
 * tend to finish together, so what finishes within JOIN_MS is one banner, and
 * a pane that has moved on by then (working again, or looked at) is left out.
 * Only asked about panes that finished while nobody was looking at harNES.
 */

export const JOIN_MS = 3_000

export interface DoneBannerDeps {
  /** The pane still says DONE, unseen. */
  stillDone(id: string): boolean
  /** One banner for these panes: one of them, or several joined. */
  show(ids: string[]): void
  later?(fn: () => void, ms: number): void
}

export function createDoneBanners(deps: DoneBannerDeps): { finished(id: string): void } {
  const waiting = new Set<string>()
  const later = deps.later ?? ((fn, ms) => void setTimeout(fn, ms))
  return {
    finished(id) {
      waiting.add(id)
      if (waiting.size > 1) return
      later(() => {
        const ids = [...waiting].filter((x) => deps.stillDone(x))
        waiting.clear()
        if (ids.length > 0) deps.show(ids)
      }, JOIN_MS)
    },
  }
}
