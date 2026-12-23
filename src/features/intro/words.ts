/**
 * WHAT THE INTRO SAYS, one line to a slot. The list it was agreed in is
 * test/words.md, and a test holds the two together: change both, or neither.
 * The bell's lines are in core/bannerHelp, beside CONFIG's.
 */

export const WORDS = {
  'story.1': 'ONCE, ONE TERMINAL\nWAS ENOUGH.',
  'story.2': 'THEN CAME\nTHE AGENTS.',
  'story.3': 'YOU ARE GOING\nTO NEED A PARTY.',
  'gates.looking.title': 'TWO GATES',
  'gates.looking': 'Wait here. I will see who is home.',
  'gates.both.title': 'BOTH ARE READY',
  'gates.both.1': 'The gates are open.',
  'gates.both.2': 'Claude Code and Codex will travel with you.',
  'gates.one.title': '{AGENT} IS READY',
  'gates.one.1': 'One agent is enough to start.',
  'gates.one.2': 'Want {other} too? Install it, then sign in.',
  'gates.one.signin': 'To bring {other} along, sign in too.',
  'gates.none.title': 'THE GATES ARE SHUT',
  'gates.none': 'No agent yet. Install one, then sign in.',
  'gates.signin.title': 'WHO GOES THERE?',
  'gates.signin': '{Agent} is here, but not signed in.',
  'gates.copied': 'Paste it in your terminal. I will keep watch.',
  'gates.tried': 'Nobody yet. I will keep watch.',
  'lamp.warm.title': 'KEEP CACHE WARM?',
  'lamp.warm.1': 'Chats waiting on jobs go cold in an hour.',
  'lamp.warm.2': 'harNES can send them a line every 50 minutes.',
  'lamp.warm.3': 'That burns some allowance. Cold costs more.',
  'lamp.labels.title': 'WHO DOES WHAT?',
  'lamp.labels.1': 'AI PANE LABELS show what each agent is doing.',
  'lamp.labels.2': 'Claude writes them, using your allowance.',
  'lamp.needs-claude': 'This one needs Claude Code. It is not here.',
  'lamp.lit.title': 'THIS ONE IS LIT',
  'lamp.warm.lit.1': 'Chats waiting on jobs stay warm.',
  'lamp.warm.lit.2': 'harNES sends them a line every 50 minutes.',
  'lamp.warm.lit.3': 'That burns a little of your allowance.',
  'shelf.title': 'PROJECT SELECT',
  'shelf.count': 'harNES found {n} projects. Here are the last {m}.',
  'shelf.count.all': 'You have worked on these {n}. Pick one.',
  'shelf.count.one': 'You have worked on this one before.',
  'shelf.terminal': 'A plain terminal in your home folder. No agent, just you.',
  'shelf.folder': 'Choose any folder on your Mac.',
  'shelf.first.title': 'CHOOSE YOUR PATH',
  'shelf.first.project': 'Pick a folder. Your agent goes to work in it.',
  'shelf.replay': 'Just a look back. Nothing will start.',
  'last.title': 'IT IS YOUR MOVE.',
  'last.asks.1': 'Your agent has a question. Answer it first.',
  'last.idle.1': 'Your agent is ready. Tell it what to do.',
  'last.2': 'The jobs it starts show up in QUEST LOG.',
  'last.3': 'SPELLS are your saved prompts, ready to cast.',
  'last.terminal': 'Your terminal is ready. Type a command.',
  'last.none.title': 'YOUR PARTY WAITS.',
  'last.none': 'Install an agent, and the quest begins.',
  'last.replay.title': 'THE TOUR ENDS HERE',
  'last.replay': 'Everything is right where you left it.',
  'tty.typed': 'Press ENTER to run it, then sign in.',
  'tty.sent': 'When it is installed, sign in.',
  'tty.wait': 'Your terminal is starting.',
  'tty.copy': 'Copy this line, paste it in, and press ENTER.',
  'tty.signin.typed': 'Press ENTER to sign in.',
  'tty.signin.sent': 'Sign in, and the gate opens.',
  'tty.taken.1': 'The line is not empty. Press Ctrl-C,',
  'tty.taken.2': 'then try again, or copy this line.',
  'tty.busy.1': 'Something is still running. Try again later,',
  'tty.busy.2': 'or copy this line.',
  'tty.over': 'This terminal is closed.',
  'tty.ready': '{Agent} is ready.',
  'tty.close?': '{name} is still running. Close it anyway?',
  'tty.failed.1': 'harNES could not open a terminal.',
  'tty.failed.2': 'Copy the command into your own.',
} as const
export type Slot = keyof typeof WORDS

/** The buttons, by what they say. */
export const BUTTONS = {
  install: 'INSTALL IT HERE', signin: 'SIGN IN HERE', copy: 'COPY', copied: 'COPIED', check: 'CHECK AGAIN', skip: 'SKIP FOR NOW', on: 'CONTINUE',
  light: 'LIGHT IT', dark: 'LEAVE IT DARK', keepLit: 'KEEP IT LIT', putOut: 'PUT IT OUT',
  load: 'LOAD CARTRIDGE', folder: 'CHOOSE A FOLDER…', terminal: 'OPEN A TERMINAL',
  begin: 'BEGIN YOUR QUEST', back: 'BACK TO WORK',
  close: 'CLOSE', keep: 'KEEP IT OPEN', anyway: 'CLOSE ANYWAY',
} as const
export const HEADINGS = ['A PROJECT', 'JUST A TERMINAL'] as const

/** A slot's line, with its names and numbers put in. */
export const line = (slot: Slot, put: Readonly<Record<string, string | number>> = {}): string =>
  WORDS[slot].replace(/\{([a-z]+)\}/gi, (all, k: string) => String(put[k] ?? all))
/** Its last two words stay together, where it may run over two lines. */
export const kept = (text: string): string => text.replace(/ (\S+)$/, '\u00a0$1')
