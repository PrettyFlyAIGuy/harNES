export const CHANNEL = 'harnes:searchChats'
export type Provider = 'claude' | 'codex'
export type Speaker = 'user' | 'assistant'
export interface Line {
  role: Speaker
  text: string
  at: number | null
}
export interface Hit extends Line {
  project: string
  provider: Provider
  before?: Line
  after?: Line
  snippet: string
}
export interface Query {
  pane: string
  scope: 'project' | 'all'
  text: string
  speaker: Speaker | 'both'
}
export type Request = { op: 'search'; query: Query } | { op: 'more' | 'stop'; ticket: string }
export type Reply =
  | { ok: false; error: 'unavailable' | 'stale' | 'invalid' }
  | { ok: true; hits: Hit[]; ticket: string; done: boolean; scanned: number; skipped: number; unread: number }
export interface ChatsApi {
  searchChats(request: Request): Promise<Reply>
}
