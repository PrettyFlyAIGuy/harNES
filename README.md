<p align="center">
  <a href="https://harnes.app/#gh-light-mode-only"><img src="docs/readme/img/hero-light.png" width="100%" alt="The harNES box front, printed like a 1985 console box on a navy starfield: the harNES wordmark, AGENT CONSOLE, PARTY SYSTEM, THE CONSOLE FOR CODING AGENTS. On a deep blue starfield, gold-ruled panels: a photo of a charcoal CRT and its keyboard, the CRT showing the harNES board with party cards marked HELP, FAILED and DONE, one agent pane and the quest log; beside it AGENT CONSOLE, PARTY SYSTEM, THE CONSOLE FOR CODING AGENTS. and the h_ badge with FREE AND OPEN SOURCE. A red band runs across the bottom: NOW YOU’RE CODING WITH POWER. CARTRIDGES NOT INCLUDED. BRING YOUR OWN PROJECTS."></a><a href="https://harnes.app/#gh-dark-mode-only"><img src="docs/readme/img/hero-dark.png" width="100%" alt="The harNES box front, printed like a 1985 console box on a navy starfield: the harNES wordmark, AGENT CONSOLE, PARTY SYSTEM, THE CONSOLE FOR CODING AGENTS. On a deep blue starfield, gold-ruled panels: a photo of a charcoal CRT and its keyboard, the CRT showing the harNES board with party cards marked HELP, FAILED and DONE, one agent pane and the quest log; beside it AGENT CONSOLE, PARTY SYSTEM, THE CONSOLE FOR CODING AGENTS. and the h_ badge with FREE AND OPEN SOURCE. A red band runs across the bottom: NOW YOU’RE CODING WITH POWER. CARTRIDGES NOT INCLUDED. BRING YOUR OWN PROJECTS."></a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/readme/img/start-dark.svg">
    <img src="docs/readme/img/start-light.svg" width="300" alt="PRESS START, over © 2026 harNES.">
  </picture>
</p>

<p align="center"><b>harNES is a free 8-bit AI agent console for the Mac, with open source code.</b><br>Lead your coding agents as a party and see at a glance which one needs you.</p>

<p align="center"><a href="https://harnes.app"><b>harNES.app</b></a> &nbsp;|&nbsp; <a href="https://harnes.app/#how">Instruction manual</a> &nbsp;|&nbsp; <a href="https://harnes.app/#faq">FAQ</a> &nbsp;|&nbsp; <a href="#build-from-source">Build from source</a></p>

Load a project as a cartridge and rally your party. Every agent pane on the board is the Claude Code or Codex you already installed, running with the permissions you already gave it. harNES draws the party around them: each agent gets a card with its status, so you can see who is working, who is stuck and who needs you without opening each one. When a pane calls for help, you'll know which one.

<p align="center"><b>Who is harNES for?</b><br>Anyone who codes with agents today and once blew on a cartridge to get a game to start. IYKYK.</p>

<p align="center"><img src="docs/readme/img/venn.png" width="850" alt="Venn diagram: people who code with agents, and people who blew on cartridges. harNES is where they overlap."></p>

## <picture><img src="docs/readme/img/sprite-summoner.png" width="42" height="39" align="absmiddle" alt=""></picture>The Instruction Manual

Every harNES comes with an instruction manual. Please read it before you begin. Flip through it at [harNES.app](https://harnes.app/#how), or browse all eighteen pages, with the manual as text, in [docs/booklet](docs/booklet/README.md).

<p align="center"><a href="https://harnes.app/#how"><img src="docs/readme/img/booklet-riffle.gif" width="850" alt="The harNES instruction manual, opening: the cover, the box art on a navy starfield, turns to pages 2 and 3, then two more leaves turn. Click to read the manual at harNES.app."></a></p>

## <picture><img src="docs/readme/img/sprite-paladin.png" width="42" height="39" align="absmiddle" alt=""></picture>What's in the box

<p align="center"><img src="docs/booklet/src/assets/img/board.png" width="850" alt="The harNES demo board, with invented project names: the HUD across the top, party cards on the left, two agent panes on the stage, the quest log on the right and the control bar along the foot."></p>

- **Party cards.** Every pane has a card on the party rail with a status: WORKING, IDLE, HELP when it is waiting for your reply, FAILED when a turn ends in an error or the agent stops, or DONE when everything it started finished while you were away. YOUR TURN on the HUD tells you whose turn it is: how many panes need you and who is next. DONE means its work went quiet and you haven't looked since, not that it worked. The panes that need you rise to the top of the party, and LATER puts one away until tomorrow. A macOS banner tells you when a pane you cannot see calls for HELP or has FAILED, and short chiptune cues can play too; QUIET MODE silences cues and banner sounds, now or on a schedule.
- **Real terminals.** Each agent pane is the normal Claude Code or Codex terminal, and harNES does not answer prompts for you. It draws its panes with [xterm.js](https://xtermjs.org) and runs each agent in a real macOS terminal session through [node-pty](https://github.com/microsoft/node-pty), the same open source parts VS Code uses. You don't need tmux. If an agent dies, its pane stays, and OPEN IT AGAIN brings the agent back. Only a new pane whose agent quits as it starts goes, and the party says why. If harNES sees a pane running without approval prompts or without a sandbox, its card says NO PROMPTS or NO SANDBOX.
- **Files and pictures.** Drop a file on a pane or its card, or paste it, and the agent gets it. DROP INTO names the pane before you let go.
- **The stage.** Click a card to bring its pane to the stage. Hold a pane there with ⌘\ and up to four can share it.
- **The quest log.** Follow the mercs each pane hires (its subagents and `codex exec` jobs) and, for Claude Code panes, the background commands too. The log follows the pane you select and names it under its heading, and shows two things: what NEEDS YOU, and what is AT WORK, with clocks on what is running. A quest whose agent has its result leaves by itself. One that ended without its agent hearing back waits under NEEDS YOU until you have seen it. Open RESULT to read what a job was asked and what it answered.
- **Mac health on the HUD.** MAC tells you in a word how your Mac is, from OK to OVERLOADED, LOW MEMORY or FILES FILLING UP. Click it to see who is using the Mac and what you can do, so a pile of leftover headless browsers or test runners can't quietly freeze it. Browsers and media jobs an agent left running show up in the quest log, where END ALL stops them.
- **Ports.** PORTS on a pane shows what it is serving. Click a port to open it in your browser, or ✕ to stop it.
- **Staying awake.** STAY AWAKE keeps the Mac from idle sleep while an agent works. Set it in CONFIG ▸ BACKGROUND.
- **Your own flags.** CLAUDE COMMAND and CODEX COMMAND in CONFIG hold the line that starts each agent, so you can add flags or a full path.
- **Organizing the party.** FIND (⌘F) narrows the rail by project, agent, model or status. VIEW orders and filters the cards, FULL and COMPACT set their size, GROUPS gathers them under bars you can fold, and a star keeps a favorite on top.
- **World map.** Press ⌘M for a shelf with a cartridge for every project and the live ones lit. Pick one to go to its running pane, or to start a new one.
- **Search chats.** Press ⇧⌘F to find a phrase in what you and your agents said, in this project or all of them. Closed chats count while their logs are still on your Mac, and harNES saves no search history.
- **Cartridges.** Load any project folder from the shelf, or drop one on the empty stage. Sort, star or hide cartridges there. In a Git project, a SEPARATE COPY gives the pane its own folder and branch, made from the commit that is checked out. If a copy can't be made, the pane says SEPARATE COPY FAILED and works in the shared folder.
- **Spells.** Saved prompts on a bar, cast with ⌘1 to ⌘6. A spell waits for you to press Enter unless it is marked SENDS, as CONTINUE is out of the box. Write your own in the spellbook.
- **Summon a partner** (alpha). Bring in the other agent (Codex for a Claude Code pane, Claude Code for a Codex pane) as a reviewer to [catch up on the current task](docs/SUMMON.md). Codex reviews in its read-only sandbox; Claude Code reviews with its editing tools off but can still run commands. WATCH follows work in progress. REVIEW ONCE checks one result. Add an optional focus, or choose CUSTOM QUEST to write a task and run a check.
- **Saving your party.** harNES saves the board as you play. After a restart, agent cards come back in order with their labels, stars and groups, and a Claude Code pane reopens its conversation, or starts a new one if Claude Code no longer has it. A Codex pane starts a fresh one. Panes start as you open them; RESTORE PARTY in CONFIG can start them all at once, or none.
- **Twelve classes and three themes.** Each pane joins as one of twelve pixel-art classes. Pick DARK, LIGHT or HANDHELD, or add your own theme as a JSON file.

## <picture><img src="docs/readme/img/sprite-ninja.png" width="42" height="39" align="absmiddle" alt=""></picture>How to Use the Controls

Hold the modifier shown, then press the key. Ordinary typing goes to the agent.

| Keys | Does |
|---|---|
| ⌘N | Open PROJECT SELECT, the shelf where every project is a cartridge, and load one. On an empty board, Enter or Space does the same. |
| ⇧⌘N | Open another pane in the selected pane's folder, with the same agent and login. With no pane open, it opens in your home folder. |
| ⌥⌘N | Open the selected pane's folder in the other agent, beside it: Codex from Claude, Claude from Codex. |
| ⌘M | Open the WORLD MAP: every project, with the live ones lit. |
| ⌘[ / ⌘] | Switch to the previous or next pane. ⌃⇧Tab and ⌃Tab do the same. |
| ⌘↑ / ⌘↓ | Move the selected pane up or down the party rail. |
| ⌘\ | Hold a pane open in the terminal, or release it. Up to four panes can share the terminal. |
| ⌘F | Find a pane in the FIND box. Every word must match. |
| ⇧⌘F | Search chats: find a phrase in what you and your agents said. |
| ⌘P | Star the selected pane, or unstar it. |
| ⌘B / ⌘J | Show or hide the party rail or the quest log. |
| ⌘G | NEXT: open the pane in NEEDS YOU that has waited longest. From a pane that is already there, go to the one after it. |
| ⌘K | Open the spellbook. |
| ⌘1 to ⌘6 | Cast the spell in that slot of the spell bar. |
| ⌘T / ⇧⌘T | Open a plain terminal at home, or in the selected pane's folder. |
| ⌘+ / ⌘− / ⌘0 | Make the terminal type larger or smaller, or put it back. |
| ⌘L | In a summon, send the selected pane's last reply to its partner. |
| ⌘, | CONFIG. |
| ⌘W | Press twice on the same pane within three seconds to eject it. If it says STILL WORKING - PRESS AGAIN, press once more within five seconds. That stops what the pane started, except Claude's background jobs. With a screen open, such as CONFIG, it closes that screen instead. |
| ⌘Q | Quit. harNES asks first if a helper, a Codex job, a background command, or a summon's quest or review is still running. Closing the window only hides it: panes keep running, and the Dock icon brings it back. |

Page 9 of [the manual](docs/booklet/README.md#page-9-how-to-use-the-controls) shows the main ones on a keyboard.

A held letter repeats in a pane, as in any terminal. Accents still type with their usual keys, such as ⌥E then E. To get the macOS accent menu back, run `defaults write -app harNES ApplePressAndHoldEnabled -bool true` and restart harNES.

## <picture><img src="docs/readme/img/sprite-mage.png" width="42" height="39" align="absmiddle" alt=""></picture>Hooking Up harNES

You need:

- a Mac with Apple silicon and macOS 13 or later. harNES is made and tested on macOS 27 and built to run on macOS 11 or later, but Claude Code needs macOS 13 and Codex needs macOS 12;
- Claude Code or Codex, installed and signed in. harNES runs the agents you already have; it has no account, key or login of its own.

If you sign in to Claude Code with environment variables, such as an API key, Vertex or a company gateway, put them in the `env` block of `~/.claude/settings.json`. From the Dock, harNES takes only `PATH` from your shell, so it will not see them otherwise.

**[Download the latest release](https://github.com/PrettyFlyAIGuy/harNES/releases/latest)**, drag **harNES** into Applications, and press START. Or [build it from source](#build-from-source).

**New versions.** harNES does not look for updates by itself. They are on [harNES.app](https://harnes.app/#insert) and on the [releases page](https://github.com/PrettyFlyAIGuy/harNES/releases). To hear about each one, choose Watch ▸ Custom ▸ Releases on GitHub.

harNES looks for `claude` and `codex` on your shell's `PATH` and in the usual install folders. If it says one WAS NOT FOUND, install it, or put its full path in CONFIG ▸ SESSIONS under CLAUDE COMMAND or CODEX COMMAND.

## <picture><img src="docs/readme/img/sprite-bard.png" width="42" height="39" align="absmiddle" alt=""></picture>Build from source

Use Node 22 (see `.nvmrc`). You also need Xcode's command line tools: `xcode-select --install`.

```bash
git clone https://github.com/PrettyFlyAIGuy/harNES.git
cd harNES
nvm install                         # or any Node 22
npm install
npm run rebuild                     # build the native modules for Electron
npm run verify                      # typecheck, dependency boundaries and the tests
npm run build && npx electron .     # run from source
```

`npm run install:app` builds, packages and signs the app and replaces `/Applications/harNES.app`. It signs with `HARNES_SIGN_IDENTITY` when set, else the first code-signing identity in your keychain, or ad hoc if there is none (macOS may then ask for permissions again after every build). harNES is written to be launched from Applications: a terminal launch hands the app your shell's environment.

The first time harNES starts, your party shows you in: it looks for your agents, tests the notification bell, offers two extras that use some of your allowance, and loads your first project. Every screen waits for your press, and Esc skips the tour. Help ▸ Play the Intro shows it again.

On an empty board, press <kbd>Enter</kbd> or <kbd>Space</kbd> to open PROJECT SELECT.

More: [EXTENDING.md](EXTENDING.md) (themes, agents, sprites), [CONTRIBUTING.md](CONTRIBUTING.md) and [docs/DESIGN-SYSTEM.md](docs/DESIGN-SYSTEM.md).

## Privacy

harNES itself has no telemetry, no analytics and no update check. Your agents still talk to Anthropic or OpenAI the way they always do. If you summon a partner, harNES passes it excerpts of your task, the replies and the changes to review. [SECURITY.md](SECURITY.md#what-harnes-does-on-its-own) lists what harNES does on its own.

Two features use your own Claude Code tokens. On a new board both are off until you turn them on in CONFIG ▸ BACKGROUND:

- **AI pane labels**, where a small Claude model writes a few words about a pane. Each update sends that pane's latest requests (never the whole conversation) through your own Claude Code, about a thousand tokens. They can cover every pane, or only those that share a project.
- **Keep cache warm**, which types a one-line message into a Claude Code pane about every 50 minutes while its jobs run, so its prompt cache does not expire. Claude answers each one, and both show in the chat.

**What macOS may ask you.** harNES asks to send notifications, so its banners can reach you. macOS may also ask about a folder, such as Desktop or Documents, when an agent in a pane reads it; the question names harNES because the agent runs inside it. harNES itself never uses the camera, the microphone or screen recording. If macOS asks for one of those, a program in one of your panes wants it.

**Search chats** reads the Claude Code and Codex logs already on your Mac, only when you search. It builds no index and saves no search history.

harNES keeps its own files in `~/.harnes`: your saved board, a quest database, logs, pasted attachments and any custom themes. The database, `questdb/quests.db`, holds your quests' titles, prompts, commands and results. To stop it storing prompts, commands and results from new quests, turn off SAVE QUEST TEXT in CONFIG ▸ BACKGROUND; your saved board still keeps titles and commands, and what the database already holds stays. The agents keep their transcripts where they always did, under `~/.claude` and `~/.codex` (a named Claude Code login keeps its own under `~/.harnes/profiles`), and harNES reads them to show status. A new named login starts with a copy of your default login's settings, permission rules included.

## Uninstall

1. Quit harNES and delete it from Applications.
2. Delete `~/.harnes` and `~/Library/Application Support/harnes`. The first also holds any named Claude Code logins and their chats. Your usual `~/.claude` and `~/.codex` are not touched.
3. SEPARATE COPY leaves its work beside your project, in folders such as `my-app-wt1` on branches such as `harnes/wt1`. Save anything you want, then run `git worktree remove ../my-app-wt1` and `git branch -d harnes/wt1` in the project.
4. If you summoned Codex, its background service may still be running. `codex app-server daemon stop` ends it, for any other Codex session using it too.

## License

harNES is free to use, at work too. Here is what else you can do:

- **Show it.** Post screenshots, videos, streams and articles about harNES, paid or not.
- **Pass it on.** Give people unmodified copies of the released app, free of charge.
- **Build it.** Run it from source for yourself, art included.
- **Send changes back.** A public fork you use for that may keep the art too.
- **Change the code.** It is open source under the [GPL v3](LICENSE). If you share your version, share its source under the GPL too, and give it its own name, logo, characters and art. The license does not cover ours.

The Claude and OpenAI logos, the fonts, and the sounds made with ElevenLabs stay under their owners' terms. [LICENSING.md](LICENSING.md) says what covers which files.

## Links

- **Website:** [harNES.app](https://harnes.app), with the instruction manual and the FAQ.
- **The whole manual on GitHub:** [docs/booklet](docs/booklet/README.md).
- **Report a problem:** [open an issue](https://github.com/PrettyFlyAIGuy/harNES/issues). Say what you were doing, name the agent and cartridge, and copy the status word from the card. Remove private paths, account names and secrets before pasting any terminal text.
- **Maker:** [PrettyFlyAIGuy](https://github.com/PrettyFlyAIGuy) on GitHub and [X](https://x.com/PrettyFlyAIGuy).

A note from the maker: we built harNES with the agents it watches. If an agent asks a question and the board misses it, please tell us.

## Fine print

<sub>harNES is provided as is, without warranty of any kind. In no event shall harNES be liable for tokens spent, branches forked, or questions left unanswered since lunch.</sub>

<sub>harNES is an independent project and is not affiliated with Nintendo, Anthropic or OpenAI. Claude Code and Codex, and their names and logos, belong to their owners. harNES runs them as you installed them.</sub>

<p align="center"><a href="https://harnes.app"><b>harNES.app</b></a><br><sub>Built by <a href="https://github.com/PrettyFlyAIGuy">PrettyFlyAIGuy</a>. Follow on <a href="https://x.com/PrettyFlyAIGuy">X</a>.</sub><br><sub>Thanks for playing.</sub></p>
