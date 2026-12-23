/**
 * DISMISS AND CLEAR, EACH WITH TEN SECONDS TO TAKE IT BACK (the lead, 2026-12-21).
 *
 * The rows go from the whole board at once: what the window draws and counts by
 * (AppSnapshot.questAsks) says `filed` for each. Every press is a step with its
 * own ten seconds; UNDO takes back the latest, then the one before it. Main is
 * told of a step when its time is up, whatever came after, so UNDO leaves every
 * record as it was, with nothing to reverse; and should the window die or
 * harNES quit in between, the rows come back rather than go unseen.
 */

import { askKey, type QuestAsks } from '@core/questView'
import type { QuestPick } from '@core/quests'

export const UNDO_MS = 10_000
/** After main is told, how long until its own lists must have let the rows go. One it refused is drawn again then. */
const TOLD_MS = 5_000

const keyOf = (p: QuestPick): string => askKey(p.camp, { agentId: p.id, session: p.session, profile: p.profile, attempt: p.attempt } as never)

interface Step { panes: string[]; picks: QuestPick[]; timer: ReturnType<typeof setTimeout> }

export class HiddenQuests {
  /** One for each press still in its ten seconds, oldest first. */
  private steps: Step[] = []
  private told = new Map<string, Step>()

  constructor(private readonly tell: (panes: string[], picks: QuestPick[]) => void, private readonly changed: () => void) {}

  /** These rows go, as one step. */
  hide(panes: string[], picks: QuestPick[]): void {
    if (picks.length === 0) return
    const step: Step = { panes, picks, timer: setTimeout(() => this.send(step), UNDO_MS) }
    this.steps.push(step)
    this.changed()
  }

  /** The latest step comes back. */
  undo(): void {
    const step = this.steps.pop()
    if (!step) return
    clearTimeout(step.timer)
    this.changed()
  }

  /** The window is going: main is told of every step now. */
  settle(): void {
    for (const step of [...this.steps]) this.send(step)
  }

  private send(step: Step): void {
    clearTimeout(step.timer)
    this.steps = this.steps.filter((x) => x !== step)
    for (const p of step.picks) this.told.set(keyOf(p), step)
    this.tell(step.panes, step.picks)
    setTimeout(() => {
      for (const [k, by] of this.told) if (by === step) this.told.delete(k)
      this.changed()
    }, TOLD_MS)
    this.changed()
  }

  /** How many rows UNDO would bring back: the latest step's. */
  get count(): number {
    return new Set(this.steps.at(-1)?.picks.map(keyOf)).size
  }

  /** What main said of each quest, with the hidden ones filed. */
  over(asks: QuestAsks | undefined): QuestAsks | undefined {
    if (this.steps.length === 0 && this.told.size === 0) return asks
    const out: Record<string, number | null | 'filed'> = { ...asks }
    for (const h of this.steps) for (const p of h.picks) out[keyOf(p)] = 'filed'
    for (const k of this.told.keys()) out[k] = 'filed'
    return out
  }
}
