import { declinedTrust, endedText, endedUnasked, lastLines } from '@core/agentEnd'

it('a goodbye is exit 0; a signal or an error code is not', () => {
  expect(endedUnasked(0)).toBe(false)
  expect(endedUnasked(0, 0)).toBe(false)
  // node-pty gives a killed process as code 0 with its signal.
  expect(endedUnasked(0, 9)).toBe(true)
  for (const code of [1, 129, 143]) expect(endedUnasked(code)).toBe(true)
})
it('says how it ended in plain words', () => {
  expect(endedText('CLAUDE', 0, 9)).toBe('CLAUDE stopped unexpectedly: something on this Mac ended it.')
  expect(endedText('CLAUDE', 143)).toBe('CLAUDE stopped unexpectedly: something on this Mac ended it.')
  expect(endedText('CODEX', 0, 11)).toBe('CODEX stopped unexpectedly: it crashed.')
  expect(endedText('CODEX', 1)).toBe('CODEX stopped with an error.')
})
it('keeps the last lines with words in them, without frames', () => {
  expect(lastLines('one\n╭────╮\n│ two │\n╰────╯\n\n> \nthree\nfour\nfive\n')).toEqual(['two', 'three', 'four', 'five'])
  expect(lastLines('')).toEqual([])
})
it('"No, exit" to the trust question is a goodbye, in a pane that never had a turn', () => {
  const said = "Claude Code didn't start because this folder isn't trusted.\nRun claude again and choose Yes, or run it in another folder."
  expect(declinedTrust(1, said, false)).toBe(true)
  expect(declinedTrust(1, said, true)).toBe(false)
  expect(declinedTrust(1, 'Error: Session ID is already in use.', false)).toBe(false)
  expect(declinedTrust(143, said, false)).toBe(false)
})
