/**
 * MAY harNES SAVE THE WORDS OF QUESTS (docs/QUEST-DB.md)? On by default: Claude
 * Code deletes its transcripts after about 30 days, and a title, a command or a
 * result that was not saved by then cannot be had again.
 */

import { settingValue, type SettingContribution, type Settings } from './settings'

export const questSettings: readonly SettingContribution[] = [
  {
    key: 'saveQuestWords',
    fallback: true,
    clean: (v) => v !== false,
    row: {
      tab: 'background',
      key: 'saveQuestWords',
      label: 'SAVE QUEST TEXT',
      detail:
        'Keep each quest\'s prompt, command and result in a private database on this Mac. Claude Code deletes its own records after about 30 days.',
      effect: 'OFF: the database stops storing prompts, commands and results. It keeps what it has, and the saved board still holds titles and commands.',
      kind: 'toggle',
    },
  },
]

export function savesQuestWords(settings: Settings): boolean {
  return settingValue(settings, 'saveQuestWords', questSettings) !== false
}
