# Security

## Reporting a problem

Please report security problems privately, not in a public issue. Use GitHub's
private vulnerability reporting: open the repository's **Security** tab and
choose **Report a vulnerability**.

Say what you found, which version of harNES you ran (the release you downloaded, or
`package.json` if you built it), your macOS version, and the steps that show the problem.
Remove private paths, account names and secrets from anything you paste.

You will get a reply when the report has been read. A fix goes into the next
release, and the advisory names you if you want it to.

## What harNES does on its own

harNES has no telemetry, no analytics and no update check, and its fonts ship
inside the app. These are the things it does without asking you each time:

- **Checks ports on this Mac.** When a pane opens a port, harNES sends one
  request to it at `127.0.0.1` to see if it is a web page. It does not leave
  your Mac.
- **Reads `PATH` from your login shell**, by starting that shell once.
- **Asks your agents what they offer.** Shortly after launch, and when you open
  CONFIG or PROJECT SELECT, it runs `codex app-server` and `claude --help` to
  read models and settings, then closes them. When you edit CLAUDE COMMAND
  or CODEX COMMAND, it asks that agent to check the flags.
- **Asks if your agents are signed in.** At the first start, and when you choose
  Play the Intro, it runs `claude --version`, `claude auth status` and
  `codex login status`. While the intro waits at an agent's gate, it asks again
  every three seconds until that agent is signed in, or every fifteen once you
  have left it alone for a minute. It types an install or sign-in command only
  when you press the button for it, and you press Enter to run it.
- **Sets up each named Claude Code login from your default one.** A login with no
  `settings.json` or `CLAUDE.md` of its own gets a copy of yours from
  `~/.claude`, and the settings include your permission allow rules. After that
  harNES only sets its own status line in those settings, replacing one you have
  set there and leaving everything else as it is. It never writes to a settings
  file it cannot read. Your `plugins`, `agents`,
  `skills` and `commands` folders are linked, not copied, so a change made to
  them in either login shows up in both. harNES itself only reads `~/.claude`
  for this. If a named login's folder can't be used, harNES says why and does
  not start the pane. It never falls back to another login.
- **Adds a small plugin to each Claude Code pane** while SUMMONS (ALPHA) is on.
  It runs a short script when a session starts and on each prompt, and prints
  nothing until the pane is linked to a partner.
- **Writes labels, if you turn on AI PANE LABELS.** The first start asks, and it
  stays off if you skip the intro. When on, it sends a pane's latest requests to
  a small Claude model through your own Claude Code, and uses your tokens. The
  requests are handed over on Claude Code's command line, which other accounts
  on the same Mac can read while it runs. Panes on a named login are left out:
  they get no label and nothing is sent for them.
- **Keeps the cache warm, if you turn on KEEP CACHE WARM or KEEP WARM AFTER.**
  The first start asks about KEEP CACHE WARM, which stays off if you skip the
  intro. KEEP WARM AFTER is off by default. harNES types a one-line message into
  a Claude Code pane about every 50 minutes: while its jobs run, at most 12
  times in a row, or for as long after your last prompt as you set. Claude
  answers, and that uses your tokens.
- **Starts Codex's background service when you summon Codex.** harNES does not
  stop it afterward. `codex app-server daemon stop` does.
- **Saves your quests.** Titles, prompts, commands and results go into a
  database on your Mac, `~/.harnes/questdb/quests.db`. Its folder is closed to
  other accounts on the Mac, but the file is not encrypted. SAVE QUEST TEXT in
  CONFIG, turned off, stops it storing prompts, commands and results from new
  quests. What it already holds stays, and the saved board still keeps titles
  and commands.

The labels, the keep-alive, SUMMONS (ALPHA) and SAVE QUEST TEXT each have a
switch in CONFIG.

## What a summoned partner can do

It is sent the task, excerpts of the pane's replies and the names of changed
files, and it works in the same folder. In a custom WATCH it is also sent the
Git diff. If you write a CHECK, harNES runs that command in your shell, as you.

What harNES passes to a Codex partner is handed over on the command line of
`codex queue`, which other accounts on the same Mac can read while it runs.

A Codex partner starts in Codex's read-only sandbox. A Claude Code partner has
its editing tools turned off, but it keeps Bash, so it can still run commands
that change files. That is not a sandbox. If your CLAUDE COMMAND or CODEX
COMMAND line turns permission prompts or the sandbox off, harNES drops that flag for the
partner; your own panes keep it. If your own `~/.claude/settings.json` turns
prompts off, that still applies to a Claude Code partner.

## What is in scope

harNES runs on your Mac and reads the transcripts your agents already write
under `~/.claude` and `~/.codex`. It keeps its own files in `~/.harnes`, a
folder it closes to other accounts at every start. Reports about how harNES reads, stores
or exposes those files, the terminals it starts, or the app's own code are in
scope.

Problems in Claude Code or Codex themselves belong to Anthropic and OpenAI.
