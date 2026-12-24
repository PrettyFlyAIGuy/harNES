# Hooking up harNES

The details behind [Install](../README.md#install). How to play is in [the manual](booklet/README.md).

## What you need

- A Mac with Apple silicon and macOS 13 or later. harNES is made and tested on macOS 27 and built to run on macOS 11 or later, but Claude Code needs macOS 13 and Codex needs macOS 12.
- Claude Code or Codex, installed and signed in. harNES runs the agents you already have and has no account, key or login of its own.

harNES looks for `claude` and `codex` on your shell's `PATH` and in the usual install folders. If it says one WAS NOT FOUND, install it, or put its full path in CONFIG ▸ SESSIONS under CLAUDE COMMAND or CODEX COMMAND. Your own flags go there too.

If you started `claude` by hand in a terminal, harNES reopens that chat after a restart with the line from CONFIG. A flag you typed to turn permission prompts off is gone, while a CONFIG line that turns them off applies. A Codex pane starts a new chat; type `/resume` in it to go on with the last one.

## If you sign in with environment variables

Put an API key, Vertex or company gateway settings in the `env` block of `~/.claude/settings.json`. From the Dock, harNES takes only `PATH` from your shell, so it will not see them otherwise.

## New versions

harNES does not look for updates by itself. New versions are on [harNES.app](https://harnes.app/#insert) and on the [releases page](https://github.com/PrettyFlyAIGuy/harNES/releases). To hear about each one, choose Watch ▸ Custom ▸ Releases on GitHub.

## What macOS may ask you

harNES asks to send notifications, so its banners can reach you. macOS may also ask about a folder, such as Desktop or Documents, when an agent in a pane reads it; the question names harNES because the agent runs inside it.

harNES itself never uses the camera, the microphone or screen recording. If macOS asks for one of those, a program in one of your panes wants it.

## Where things are kept

harNES keeps its own files in `~/.harnes`: your saved board, a quest database, logs, pasted attachments and any custom themes. The database, `questdb/quests.db`, holds your quests' titles, prompts, commands and results. To stop it storing prompts, commands and results from new quests, turn off SAVE QUEST TEXT in CONFIG ▸ BACKGROUND. Your saved board still keeps titles and commands, and what the database already holds stays.

The agents keep their transcripts where they always did, under `~/.claude` and `~/.codex`, and harNES reads them to show status. A named Claude Code login keeps its own under `~/.harnes/profiles`. A new named login starts with a copy of your default login's settings, permission rules included.

Search chats reads those logs on your Mac, only when you search. It builds no index and saves no search history.

## The two extras that use your tokens

Both use your own Claude Code. The first start asks about both, and they stay off if you skip the intro. You can change either one later in CONFIG ▸ BACKGROUND.

- **AI pane labels:** a small Claude model writes a few words about a pane. Each update sends that pane's latest requests, never the whole conversation, and costs about a thousand tokens. The labels can cover every pane, or only those that share a project.
- **Keep cache warm:** harNES types a one-line message into a Claude Code pane about every 50 minutes while its jobs run, so its prompt cache does not expire. Claude answers each one, and both show in the chat.

## Building the app

After the steps in [Build from source](../README.md#build-from-source), `npm run install:app` builds, packages and signs the app and replaces `/Applications/harNES.app`. It signs with `HARNES_SIGN_IDENTITY` when set, else the first code-signing identity in your keychain, or ad hoc if there is none. macOS may then ask for permissions again after every build.

Launch harNES from Applications. Started from a terminal, it inherits your shell's environment.

## Uninstall

1. Quit harNES and delete it from Applications.
2. Delete `~/.harnes` and `~/Library/Application Support/harnes`. The first also holds any named Claude Code logins and their chats. Your usual `~/.claude` and `~/.codex` are not touched.
3. SEPARATE COPY leaves its work beside your project, in folders such as `my-app-wt1` on branches such as `harnes/wt1`. Save anything you want, then run `git worktree remove ../my-app-wt1` and `git branch -d harnes/wt1` in the project.
4. If you summoned Codex, its background service may still be running. `codex app-server daemon stop` ends it, also for any other Codex session that uses it.
