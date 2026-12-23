/**
 * THE LAST BOUNDARY, round the whole board (see Part for the ones inside it).
 *
 * RELOAD WINDOW OPENS THE BOARD AGAIN IN THE SAME PAGE. The terminals and all
 * they show live in the page, outside React; loading the page again would empty
 * them. A real reload is kept for when nothing else has worked.
 *
 *  1. A feature's own hook failed: the board opens by itself without that one.
 *  2. Anything else: the person presses.
 *  3. It stops again within a minute: the next press leaves every feature out.
 *  4. And again: the page is loaded afresh. The panes run on in main.
 */
import { Component, type ReactNode } from 'react'
import { rlog } from '../log'
import { FeatureStopped, dropStopped, errorForLog, featureOff, featuresBack, noteStopped } from '../stopped'

export const AGAIN_MS = 60_000

/** What the next press does, by how often it stopped lately. */
export type Step = 'again' | 'plain' | 'page'
export const nextStep = (times: number): Step => (times <= 1 ? 'again' : times === 2 ? 'plain' : 'page')

const SAY: Record<Step, string> = {
  again: 'RELOAD WINDOW opens the board again.',
  plain: 'It has stopped twice. RELOAD WINDOW now opens it without its extras, such as SUMMONS, CHATS and sounds.',
  page: 'It keeps stopping. RELOAD WINDOW now starts it afresh: your agents keep running, but their panes lose what they show until the agent prints again.',
}

interface Props { features: readonly string[]; children: (n: number) => ReactNode }

export class WindowGuard extends Component<Props, { failed: Step | 'without' | null; n: number }> {
  override state: { failed: Step | 'without' | null; n: number } = { failed: null, n: 0 }
  private stops: number[] = []

  static getDerivedStateFromError(e: unknown): { failed: Step | 'without' } {
    return { failed: e instanceof FeatureStopped ? 'without' : 'again' }
  }

  override componentDidCatch(e: unknown): void {
    if (e instanceof FeatureStopped) {
      rlog.error('part-stopped', { part: `feature:${e.feature}`, ...errorForLog(e.why) })
      // Off, so this cannot come round again: the board without it is another board.
      featureOff(e.feature)
      noteStopped({ key: 'features', say: `${e.label} STOPPED, so harNES goes on without that part. Your panes keep running.`, reload: this.withFeatures })
      this.open()
      return
    }
    const now = performance.now()
    this.stops = [...this.stops.filter((t) => now - t < AGAIN_MS), now]
    const step = nextStep(this.stops.length)
    rlog.error('part-stopped', { part: 'window', next: step, ...errorForLog(e) })
    this.setState({ failed: step })
  }

  private open(): void { this.setState((s) => ({ failed: null, n: s.n + 1 })) }

  /** The note's button: every feature gets another chance. */
  private withFeatures = (): void => {
    dropStopped('features')
    featuresBack()
    this.open()
  }

  private press = (): void => {
    const step = this.state.failed
    if (step === 'page') return window.location.reload()
    if (step === 'plain') {
      for (const key of this.props.features) featureOff(key)
      noteStopped({ key: 'features', say: 'harNES opened without its extras. Your panes keep running.', reload: this.withFeatures })
    }
    this.open()
  }

  override render(): ReactNode {
    const { failed, n } = this.state
    if (failed === null) return this.props.children(n)
    if (failed === 'without') return null
    return (
      <div className="window-stopped" role="alert">
        <div className="part-stopped">
          <span className="part-say">THE WINDOW STOPPED. Your panes keep running.</span>
          <span className="part-more">{SAY[failed]}</span>
          <button type="button" className="railbtn primary" autoFocus onClick={this.press}>RELOAD WINDOW</button>
        </div>
      </div>
    )
  }
}
