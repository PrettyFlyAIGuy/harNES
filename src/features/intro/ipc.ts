/** The intro's calls across the bridge. */

import type { AgentId, AgentStates } from './core'

export const INTRO_CH = {
  introReached: 'harnes:introReached',
  introEnd: 'harnes:introEnd',
  introAgents: 'harnes:introAgents',
  introTermOpen: 'harnes:introTermOpen',
  introTermType: 'harnes:introTermType',
  introTermRead: 'harnes:introTermRead',
  introTermWrite: 'harnes:introTermWrite',
  introTermResize: 'harnes:introTermResize',
  introTermClose: 'harnes:introTermClose',
} as const

/**
 * What came of typing a command: it is on the prompt (`typed`, or already `there`),
 * or it is not, because something else is on the prompt (`taken`), a program runs
 * (`busy`), or the shell never said that it waits (`unsure`).
 */
export interface TypeAnswer { said: 'typed' | 'there' | 'taken' | 'busy' | 'unsure'; line: string }

export interface IntroApi {
  /** The person's own pane is on the board: never at a start again, though the last words still show. */
  introReached(): Promise<void>
  /** It ended or was skipped: never at a start again. */
  introEnd(): Promise<void>
  /** Which agents are here, looked at now. */
  introAgents(): Promise<AgentStates>
  /** Open the intro's terminal: the person's shell, with nothing typed. False: it could not be. */
  introTermOpen(cols: number, rows: number): Promise<boolean>
  /** Type this agent's next command, its installer or its sign-in, and never run it. Only onto an empty prompt, and only when the person asked. */
  introTermType(agent: AgentId): Promise<TypeAnswer>
  /** What it printed since the last call. Answers when there is something, or after a while with nothing. `prompts`: how many prompts there have been. */
  introTermRead(): Promise<{ text: string; ended: boolean; prompts: number }>
  introTermWrite(data: string): Promise<void>
  introTermResize(cols: number, rows: number): Promise<void>
  /** Close it. With something still running it stays open and says what, unless `anyway`. */
  introTermClose(anyway: boolean): Promise<{ closed: boolean; running: string | null }>
}
