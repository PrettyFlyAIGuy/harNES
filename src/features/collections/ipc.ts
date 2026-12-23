/** The channels groups cross the bridge on, and what the window may call. */

export const COLLECTION_CH = {
  collectionsCreate: 'harnes:collectionsCreate',
  collectionsAssign: 'harnes:collectionsAssign',
  collectionsRename: 'harnes:collectionsRename',
  collectionsRemove: 'harnes:collectionsRemove',
  collectionsToggle: 'harnes:collectionsToggle',
  collectionsAnswerSuggestion: 'harnes:collectionsAnswerSuggestion',
  collectionsMove: 'harnes:collectionsMove',
  collectionsCreateMany: 'harnes:collectionsCreateMany',
  collectionsAssignMany: 'harnes:collectionsAssignMany',
  collectionsSetAllCollapsed: 'harnes:collectionsSetAllCollapsed',
  collectionsRemoveAll: 'harnes:collectionsRemoveAll',
  collectionsGroupByFolder: 'harnes:collectionsGroupByFolder',
} as const

export interface CollectionsApi {
  collectionsCreate(name: string, paneId: string): Promise<void>
  /** Into a group, or null for none. */
  collectionsAssign(paneId: string, id: string | null): Promise<void>
  collectionsRename(id: string, name: string): Promise<void>
  collectionsRemove(id: string): Promise<void>
  collectionsToggle(id: string): Promise<void>
  /** Move a group to just before another. */
  collectionsMove(id: string, beforeId: string): Promise<void>
  /** Take the folder suggestion or decline it. Either way it is not offered again. */
  collectionsAnswerSuggestion(accept: boolean): Promise<void>
  /**
   * A new group holding these panes, or none (it then stays, empty, until filled
   * or disbanded). No name means GROUP n. Answers the group's id, or null when
   * nothing was made.
   */
  collectionsCreateMany(name: string | null, paneIds: string[]): Promise<string | null>
  /** These panes into a group, or null for none. */
  collectionsAssignMany(paneIds: string[], id: string | null): Promise<void>
  /** COLLAPSE ALL (true) and EXPAND ALL (false). */
  collectionsSetAllCollapsed(collapsed: boolean): Promise<void>
  /** DISBAND ALL. The panes stay. */
  collectionsRemoveAll(): Promise<void>
  /** GROUP BY FOLDER, on loose cards only. See planByFolder. */
  collectionsGroupByFolder(): Promise<void>
}
