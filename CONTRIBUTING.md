# Contributing to harNES

Thanks for wanting to help. A small fix is as welcome as a big one, and you don't have to know the whole code to send it. If you're not sure where to start, open an issue and ask.

## What fits harNES

PrettyFlyAIGuy has the final say on what goes into harNES. Sometimes the answer will be no because an idea doesn't fit, however well it's made. You can still build it in a fork and share that. The GPL allows it, as long as the fork has its own name, logo, characters and art (see [LICENSE-ART](LICENSE-ART)).

Send bug fixes, themes, typos and corrections to the manual whenever you like. For a new feature, another agent, anything new on the board or a changed look, open an issue first and wait for a yes.

Corrections to the manual go in `docs/booklet/README.md`, and we redraw the pictured pages ourselves. They come in under the manual's own terms ([LICENSE-ART](LICENSE-ART)), and we may use them in it.

This is where harNES is headed:

- **Real agents in real terminals.** harNES runs the Claude Code or Codex you installed, with the permissions you gave it. It doesn't answer their prompts for you.
- **Your data stays on your Mac.** harNES counts and saves things about your party, and all of it stays local. There is no account, and nothing is sent to us. Your agents still talk to Anthropic or OpenAI the way they always do.
- **The board says only what it knows.** If harNES can't tell what happened, it says so, and it marks a guess with MAYBE.
- **Party cards stay simple.** You should see who needs you at a glance, so we add something to a card only when it helps with that.
- **The 8-bit look stays**, and so do the characters. You can change the colors with a theme.

## Setup

A Mac with Apple silicon, Node 22 (`nvm install` reads the version from `.nvmrc`)
and Xcode's command line tools (`xcode-select --install`). The agents you want to
run (`claude`, `codex`) on your PATH.

```sh
npm ci
npm run rebuild     # build the native modules for Electron
npm run demo        # a full board with no agents and no login
```

## Before you open a PR

```sh
npm run verify      # typecheck, architecture rules, tests
npm run build
npm run smoke       # launches the built app against saved boards
```

`npm run smoke` runs in a throwaway home with stub agents and a hidden window,
so it is safe beside a board you are working on.

## How the code is laid out

| Folder | What lives there | May import |
|---|---|---|
| `src/shared` | types that cross the process boundary | core types |
| `src/core` | pure logic with tests: no Electron, no React, no I/O | `shared` |
| `src/agents` | one adapter per agent | `core`, `shared` |
| `src/main` | Electron: panes, loops, IPC, the window | the three above |
| `src/renderer` | React: the three columns | `core`, `shared`, `agents`, `systems`, `sprites` |
| `src/features/<name>` | one optional feature, all of it | the host contract, never another feature |

`npm run lint:boundaries` enforces these layers; the exact rules are in
`.dependency-cruiser.cjs`. If it fails, the fix is to move
the code, not to change the rule. `.dependency-cruiser-known.json`, the list of
allowed exceptions, is empty, and it stays that way.

## The one rule for features

**A feature is a folder you can delete.** Remove `src/features/<name>/` and its
line in each list, and the app must still typecheck, pass its tests, build and
run. Its saved data must survive that, too. See [Adding a feature](#adding-a-feature).

Adding an agent or a theme needs no feature at all: see `EXTENDING.md`.

## License of your contribution

Code you send comes in under the GPL v3, like the rest of the code (see
[LICENSING.md](LICENSING.md)). You keep your copyright. By opening a pull request you
also agree that:

- you made the work, or have the right to give it on these terms;
- PrettyFlyAIGuy may use it in harNES and release it under other licenses too,
  now or later, without asking again.

If you can't agree to that, open an issue and describe the change instead.

## Changing code

- New logic goes in `src/core` with a test beside the behavior it pins.
- Fixing a bug: write the failing test first.
- Moving code: pin what it does, move it alone, no other edits in that commit.
- Keep commits small and name the behavior, not the file:
  `fix: a merc whose transcript never recorded its rest is not still working`.

## Adding a feature

An optional feature is a folder you can delete, and `npm run check:removal` proves it:
for `summons`, `collections`, `load`, `topic`, `hired`, `shells`, `warm`, `sound`, `intro`
and `chats` in turn, it makes a temporary copy, deletes the feature there, and checks
that the app still builds, passes its tests, starts and keeps its saved data.
Your own checkout is not touched. Summons, in `src/features/summons`, is the worked example; rail groups, in
`src/features/collections`, is the small one:

| File | What it holds |
|---|---|
| `core.ts` | Pure logic and the feature's saved-data and settings rules. No Electron, no React |
| `main.ts`, `manager.ts` | A `MainFeature` (see `src/main/host.ts`): what it needs from the host, what it offers back |
| `renderer.tsx`, `ui/` | A `RendererFeature` (see `src/renderer/feature.ts`): a hook answering with what to draw |
| `ipc.ts`, `preload.ts` | Its channels, and one bridge wrapper per call. Never a generic invoke |
| `styles.css`, `test/` | Its styles and its tests, which leave with it |

Each hook is optional. Add one line to each list in `src/features/`: `main.ts`,
`renderer.ts`, `preload.ts` and `data.ts`. The host never imports a feature's folder,
and features never import each other; `npm run lint:boundaries` enforces both. Do not
add fields to `Pane` or edits to `main/index.ts` for an optional feature.
