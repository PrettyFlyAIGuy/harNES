<p align="center">
  <a href="https://harnes.app/#gh-light-mode-only"><img src="docs/readme/img/hero-light.png" width="480" alt="The harNES box front, printed like a 1985 console box on a navy starfield: the harNES wordmark, AGENT CONSOLE, PARTY SYSTEM, THE CONSOLE FOR CODING AGENTS. On a deep blue starfield, gold-ruled panels: a photo of a charcoal CRT and its keyboard, the CRT showing the harNES board with party cards marked HELP, FAILED and DONE, one agent pane and the quest log; beside it AGENT CONSOLE, PARTY SYSTEM, THE CONSOLE FOR CODING AGENTS. and the h_ badge with FREE AND OPEN SOURCE. A red band runs across the bottom: NOW YOU’RE CODING WITH POWER. CARTRIDGES NOT INCLUDED. BRING YOUR OWN PROJECTS."></a><a href="https://harnes.app/#gh-dark-mode-only"><img src="docs/readme/img/hero-dark.png" width="480" alt="The harNES box front, printed like a 1985 console box on a navy starfield: the harNES wordmark, AGENT CONSOLE, PARTY SYSTEM, THE CONSOLE FOR CODING AGENTS. On a deep blue starfield, gold-ruled panels: a photo of a charcoal CRT and its keyboard, the CRT showing the harNES board with party cards marked HELP, FAILED and DONE, one agent pane and the quest log; beside it AGENT CONSOLE, PARTY SYSTEM, THE CONSOLE FOR CODING AGENTS. and the h_ badge with FREE AND OPEN SOURCE. A red band runs across the bottom: NOW YOU’RE CODING WITH POWER. CARTRIDGES NOT INCLUDED. BRING YOUR OWN PROJECTS."></a>
</p>

<p align="center"><b>harNES is an open source Mac app to run several Claude Code and Codex sessions and see which&nbsp;one&nbsp;needs&nbsp;you.</b></p>

<p align="center"><a href="#install">Install</a> &nbsp;|&nbsp; <a href="https://harnes.app/#how">Manual</a> &nbsp;|&nbsp; <a href="https://harnes.app/#trailer">Trailer</a> &nbsp;|&nbsp; <a href="https://harnes.app/#faq">FAQ</a> &nbsp;|&nbsp; <a href="https://harnes.app">harNES.app</a></p>

<p align="center">Want to add something? <a href="#join-the-party">Join the party</a>.</p>

<p align="center"><img src="docs/readme/img/demo.gif" width="850" alt="The harNES board with six coding agents at work: one turns to HELP and moves to the top, a click opens its question, and after the answer it goes back to work while a quest finishes in the quest log."></p>

## <picture><img src="docs/readme/img/sprite-mage.png" width="42" height="39" align="absmiddle" alt=""></picture>Install

1. **[Download the latest release](https://github.com/PrettyFlyAIGuy/harNES/releases/latest)** and open the .dmg. Or [build it from source](#build-from-source).
2. Drag **harNES** into Applications.
3. Open it and press START. Your party shows you in.

You need a Mac with Apple silicon, macOS 13 or later, and Claude Code or Codex, installed and signed in. Cartridges not included. Bring your own projects.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/readme/img/start-dark.svg">
    <img src="docs/readme/img/start-light.svg" width="300" alt="PRESS START, over © 2026 harNES.">
  </picture>
</p>

## <picture><img src="docs/readme/img/sprite-paladin.png" width="42" height="39" align="absmiddle" alt=""></picture>What's in the box

- Every agent gets a card with a status: WORKING, IDLE, HELP, FAILED or DONE. DONE means everything it started has finished and you haven't looked yet. harNES can't tell you if the work is right. A CTX bar shows how much context is left.
- The agents that need you rise to the top. ⌘G opens the one that has waited longest, and a Mac notification calls you when it's in a pane you can't see.
- Each pane is the normal Claude Code or Codex terminal, with the permissions you already gave it. harNES doesn't answer prompts for you.
- The quest log follows the helpers your agents hire: subagents, `codex exec` jobs and, for Claude Code, background commands. If one ends and its agent never hears about it, the log keeps it until you have seen it, even after a restart.
- MAC on the top bar says how your Mac is doing and who is using it, so you can catch the browsers and test runners an agent left behind.
- ⇧⌘F searches what you and your agents said, in the Claude Code and Codex chats still on your Mac.
- Your saved prompts are spells, cast with ⌘1 to ⌘6.
- SUMMON (alpha) brings in the other agent, in the same folder, to [review the work](docs/SUMMON.md).

The controls, the settings and the twelve classes are in [the manual](docs/booklet/README.md).

## <picture><img src="docs/readme/img/sprite-ninja.png" width="42" height="39" align="absmiddle" alt=""></picture>harNES, or just tmux?

Stay with tmux or plain terminal tabs if you run one or two agents, if you work over SSH or on Linux, or if your sessions have to keep running after you quit the app. Quitting harNES stops what its panes started, except Claude's own background jobs.

harNES is for the moment you lose track. A row of terminals won't tell you that the third one asked a question ten minutes ago. harNES watches the terminals and the records your agents already keep, and shows what it finds on a card, along with the helpers each agent started. You can go back any time: your chats stay where Claude Code and Codex keep them.

It is an app of its own and doesn't use tmux. The terminals are drawn with [xterm.js](https://xtermjs.org) and run through [node-pty](https://github.com/microsoft/node-pty), the same open source parts VS Code uses.

## What it doesn't do or gets wrong

- **No Intel, Windows or Linux**, and it doesn't look for updates by itself. To hear about new versions, choose Watch ▸ Custom ▸ Releases on GitHub.
- **Codex panes start a new chat after a restart.** To go on with the last one, type `/resume` in the pane. Claude Code panes reopen theirs.
- **Flags you typed yourself don't come back.** If you started `claude` by hand in a terminal, harNES reopens that chat after a restart with the line from CONFIG. A flag you typed to turn permission prompts off is gone, while a CONFIG line that turns them off applies.
- **Two Codex panes in one folder can confuse it.** A helper can land under UNKNOWN PANE, a card can say DONE while its helper still works, and SUMMON may miss answers.
- **Several Codex jobs from one command or script** can confuse the quest log. It may ask about a job whose agent already has the result, and DISMISS files it.
- **Quitting during a Codex job** can leave it saying WENT QUIET at the next start.
- **A background command the agent stopped** can in rare cases say FAILED instead of STOPPED.
- **A command you type with `!`** that moves to the background isn't in the quest log, and ⌘Q doesn't name it. Quitting stops it.
- **Pasting several lines into a new plain terminal** before its prompt appears can run them at once, so wait for the prompt. Agent panes don't have this problem.
- **It runs on Electron 33**, which no longer gets security updates. harNES loads only its own files and opens links in your browser. Moving to a current version comes first in the next update.

The smaller ones are in the [release notes](https://github.com/PrettyFlyAIGuy/harNES/releases).

A note from the maker: we built harNES with the agents it watches. If an agent asks a question and the board misses it, please [tell us](https://github.com/PrettyFlyAIGuy/harNES/issues).

## <picture><img src="docs/readme/img/sprite-summoner.png" width="42" height="39" align="absmiddle" alt=""></picture>The Instruction Manual

Every harNES comes with an instruction manual. Please read it before you begin. Flip through it at [harNES.app](https://harnes.app/#how), or read all eighteen pages [on GitHub](docs/booklet/README.md).

<p align="center"><a href="https://harnes.app/#how"><img src="docs/readme/img/booklet-riffle.gif" width="850" alt="The harNES instruction manual, opening: the cover, the box art on a navy starfield, turns to pages 2 and 3, then two more leaves turn. Click to read the manual at harNES.app."></a></p>

**Who is harNES for?** Anyone who codes with agents today and once blew on a cartridge to get a game to start. IYKYK.

<p align="center"><img src="docs/readme/img/venn.png" width="560" alt="Venn diagram: people who code with agents, and people who blew on cartridges. harNES is where they overlap."></p>

<a id="contributing"></a>

## <picture><img src="docs/readme/img/sprite-monk.png" width="42" height="39" align="absmiddle" alt=""></picture>Join the party

harNES is open source, and there's room in the party. Some things you can just send, and for others we'd like you to ask first.

**Just send it**

- **A bug fix.** Small ones are the best way to start.
- **A theme.** It's one JSON file, and you don't have to write code. [The themes folder](themes/README.md) shows how to send yours.
- **Better words.** Fix a typo, a mistake in the manual or a sentence nobody understands.

**Ask first**

PrettyFlyAIGuy has the final say on what goes into harNES. A no means the idea doesn't fit, however well it's made.

- **Anything new on the board**, a new feature or a changed look.
- **Another agent.** One file puts it in a pane with a card of its own. The first start, the quest log, chat search and SUMMON know only Claude Code and Codex so far, so let's plan that part together.

For these, [open an issue](https://github.com/PrettyFlyAIGuy/harNES/issues), tell us what you have in mind and wait for a yes before you build, so nobody spends a weekend on something that doesn't fit.

[CONTRIBUTING.md](CONTRIBUTING.md) has the setup and says [what fits harNES](CONTRIBUTING.md#what-fits-harnes). The look is written down in [the design system](docs/DESIGN-SYSTEM.md). If you've never sent a pull request before, start small.

If you found a bug and don't want to fix it yourself, telling us helps too. [Open an issue](https://github.com/PrettyFlyAIGuy/harNES/issues) with what you were doing and the status word on the card, and take out private paths and secrets first.

## <picture><img src="docs/readme/img/sprite-bard.png" width="42" height="39" align="absmiddle" alt=""></picture>Build from source

You need Node 22 and Xcode's command line tools (`xcode-select --install`).

```bash
git clone https://github.com/PrettyFlyAIGuy/harNES.git
cd harNES
nvm install                         # or any Node 22
npm install
npm run rebuild                     # build the native modules for Electron
npm run verify                      # typecheck, dependency boundaries and the tests
npm run build && npx electron .     # run from source
```

To put your own build in Applications, see [Hooking up harNES](docs/HOOKUP.md#building-the-app).

## Privacy

harNES has no account, no telemetry, no analytics and no update check. Your agents still talk to Anthropic or OpenAI the way they always do, and a summoned partner gets excerpts of the task, the replies and the changes. Two extras, AI pane labels and Keep cache warm, use your Claude Code tokens. The first start asks about both, and they stay off if you skip the intro.

harNES keeps its files, a database of your quests among them, in `~/.harnes` on your Mac. [SECURITY.md](SECURITY.md#what-harnes-does-on-its-own) lists what it does on its own. [Hooking up harNES](docs/HOOKUP.md) covers permissions, logins and how to uninstall it.

## License

harNES is free to use, at work too. The code is open source under the [GPL v3](LICENSE), which does not cover the characters, art, manual, name or logo. [LICENSE-ART](LICENSE-ART) says what you may do with those, and [LICENSING.md](LICENSING.md) says what covers which files.

## Fine print

harNES is provided as is, without warranty of any kind. In no event shall harNES be liable for tokens spent, branches forked, or questions left unanswered since lunch.

harNES is an independent project and is not affiliated with Nintendo, Apple, Anthropic or OpenAI. Claude Code and Codex, and their names and logos, belong to their owners. harNES runs them as you installed them.

<br>

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/readme/img/ending-dark.png"><img src="docs/readme/img/ending-light.png" width="850" alt="The twelve party members stand on a red line above the words THANKS FOR PLAYING."></picture></p>

<p align="center">Built by <a href="https://github.com/PrettyFlyAIGuy">PrettyFlyAIGuy</a></p>

<p align="center"><a href="https://harnes.app">harNES.app</a>&nbsp;&nbsp;&nbsp;|&nbsp;&nbsp;&nbsp;<a href="https://x.com/PrettyFlyAIGuy">X</a>&nbsp;&nbsp;&nbsp;|&nbsp;&nbsp;&nbsp;<a href="https://flyaiguy.com">flyAIguy.com</a></p>
