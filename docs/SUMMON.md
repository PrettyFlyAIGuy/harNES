# Summons

Two panes linked into a duo that works one task. One implements (DEV), the other reviews (QA), and harNES relays between them. Alpha, and on by default; the `SUMMONS (ALPHA)` row in CONFIG under SESSIONS switches it.

## How it is used

Open **SUMMON** on the active pane. Pick the reviewer model and effort if you want to change them. The original pane (DEV) keeps the keyboard. The partner (QA) opens alongside it in the same folder. Each agent uses its own login, so a named Claude Code login does not carry over to Codex. Codex runs in its read-only sandbox; Claude Code has its editing tools off but can still run commands.

- **WATCH** is selected for ongoing work. QA checks the current request and any available progress excerpt, then reviews completed replies until STOP. A new session waits for its first request. Early findings stay in the Quest Log while work is underway. After DEV finishes a turn, findings go back to DEV. Each review uses your agent allowance. Set the hourly limit in the Quest Log.
- **REVIEW ONCE** is selected when the pane is idle with a completed reply. QA checks the latest result once. If a request is still running, it waits for the next completed reply. Findings stay on the card for you.
- **CUSTOM QUEST** links the pair. In the Quest Log, enter a task and optionally a shell check. Choose START for the build, review and fix cycle. The manual WATCH option still watches future turns against that task.

The suggested brief comes from the most recent user request in the session record. Edit it to set a standing task, or add **REVIEW FOCUS** to narrow QA's attention. For example, use “Only flag missing customer steps.” During a watch, choose EDIT in the Quest Log to change upcoming reviews. To switch from an existing quest, press STOP, then AUTO and WATCH or REVIEW ONCE. The current conversation stays open.

### What crosses the link

The automatic modes look at the last 4 MiB of the session record and follow new complete entries. They can share a task excerpt (600 characters), optional focus (240), the latest visible progress on an unfinished request (800), a completed reply excerpt (3,200) and up to 24 changed file names. The preview reflects the session when the picker opened. The relay checks for the latest work when it starts. A watch follows new requests unless you set a standing task. It never builds a shell command from these excerpts. QA can read the shared folder.

Tool results, hidden reasoning, side conversations and peer notices are excluded from the automatic brief. Common credentials and email addresses are filtered on a best-effort basis. Review the excerpts before sharing sensitive work across providers. Use CUSTOM QUEST if you want to provide the context yourself. A session with no readable request or answer waits for new work. External pages and tools may be unavailable to QA.

Automatic briefs and excerpts are omitted from saved layouts. The agents can retain messages in their own records. Restarting harNES leaves the pair stopped. The Quest Log records the outcome, and harNES appends a summary to `~/.harnes/summon-outcomes.jsonl`.

`SEND ▶` (⌘L) relays the active pane's last reply to its partner by hand at any time, wrapped the same way.

## The quest

- START briefs DEV first. QA is briefed only once DEV's brief has been delivered, so a stop before that leaves QA unbriefed.
- If DEV can't take its brief yet, the card says WAITING FOR CLAUDE (or the implementer's agent) with the reason: a menu, unsent text of yours in its box, no prompt box yet, a box that is not empty, or a Codex pane still working. It waits until STOP; there is no time limit.
- harNES watches for finished turns. DEV's report is checked by the host, then relayed to QA with the check result stamped on it. QA's findings go back. The fix goes to QA for a final round. The verdict ends it.
- The phase pips (BRIEF, BUILD, REVIEW 1, FIX, REVIEW 2, VERDICT) follow along. A stopped quest lights the step it reached, in red, plus a STOPPED pip, and WHY gives the reason; it never lights VERDICT.
- The outcome shows ROUNDS, MESSAGES, TIME, FINDINGS, CONFIRMED (FIXED answers the check then confirmed) and CTX GROWTH: how far both members' context grew, which is not the same as tokens spent.
- NEW QUEST gives the same pair another task. Every START, WATCH and STOP opens a new run; anything still in flight from an earlier run is dropped, and a restarted QA gets one brief that cancels the earlier one.

## WATCH in a custom quest

For a pane that keeps working: a long task in many turns, or a recurring check-in. QA is a reviewer that keeps checking every turn, in its own pane where you can see it work.

- WATCH uses the same TASK box and runs until STOP or WRAP UP. When it starts, DEV is told what a watch reads (below); QA is sent nothing until the first review.
- Each completed DEV turn is queued for review. harNES reads the record in order from a saved position, so it sees fast turns too. When more than 20 reviews are waiting, the oldest ordinary turns are dropped; fix reports never are. Turns from before WATCH started are not reviewed.
- Each review gets the standing task, that turn's final reply, the open findings, and the files changed since the last review (from git, scoped to the pane's folder, with caps on size; a folder that is not a git repository gets "No diff is available").
- QA answers `VERDICT: APPROVE` or `VERDICT: FINDINGS` with up to five findings. APPROVE is silent.
- Findings go to DEV as one batch with an ID, such as `QA-A2`, and DEV is asked to name that ID in its fix. The turn that names it is the fix report, and QA verifies that batch once, with no new findings. What is still open stays on the card; nothing more is sent for that batch.
- One review runs at a time. Later turns queue (PENDING on the card; past 20 the newest are kept, and fix reports are never dropped).
- MAX REVIEWS PER HOUR on the card is OFF by default. When it holds reviews back, the card says HELD.
- When QA's context passes 85% of its window, `/compact` is typed into it before its next review.
- The card shows WATCHING (or REVIEWING Rn, VERIFYING QA-A2, WRAPPING UP, HELD), TURNS, REVIEWED, PENDING, OPEN, CTX GROWTH, the LAST verdict with a one-line summary, and the open findings.
- WRAP UP replaces the queue with one final review of everything since the watch began. Its answer stays on the card and is not sent to DEV. Then the watch stops.

## What the DEV pane is told, and when

Automatic modes leave the active prompt alone when attaching. The hook can report the review status on the next prompt. The link and briefing notices below describe manual quests.

DEV is told it is linked, who its partner is, and that the owner summoned that partner to work with it: a teammate whose findings are a review to verify, fix or dispute with evidence, never ignore; and if DEV wants QA to look at something, it says so in its final message, because that is what QA reads. The words are in `notices.ts` and pinned by `summon.notices.test.ts`.

| When | What DEV hears |
|---|---|
| The link forms | Summon A, its role, the partner (agent and model), the expectation above, and that nothing is reviewed yet. |
| WATCH starts | The standing task; that QA sees only the final message of each finished turn plus a harNES snapshot of file changes, never tool calls or thinking; so end each turn with what changed, where and how it was checked; approvals are silent; findings arrive as `WATCH FINDINGS <batch id>`, answered FIXED, DISPUTED or DEFERRED naming the id. |
| START | The quest brief, which now opens with the same link line. |
| STOP, a finished wrap-up, a quest ending | One line: the watch (or quest) is off, and the partner stays linked. |
| UNLINK | One line: the partner is gone and sees nothing more. |
| After a compaction | The whole current state, once per compaction. |

No reply is needed to any of them. QA's quest brief and every WATCH review carry one matching line: it is working with DEV toward the same task, not only grading it.

**Two ways in.**

- **The link hook (Claude panes harNES launches).** Every Claude pane launched while SUMMONS is on gets `--plugin-dir ~/.harnes/summon-link/<pane id>`: a dormant plugin whose one script prints nothing until that pane is linked (`linkhook.ts`). Then it prints one line with every prompt (partner, role, mode; no findings or counts), a transition briefing once on the next prompt, and the whole state when the session starts, resumes, clears or compacts. Nothing is typed and nothing needs answering. A plugin rather than `--settings`, because that flag is already taken by a duo pane's inbox setting and may be in your start command, and Claude Code keeps only one. The script touches a `seen` file when it runs; harNES uses that to know the hook is live (it is not under `--bare` or disabled hooks). It skips a subagent's own prompts, and `~/.harnes/summon-link` is cleared at every start, so a crash leaves nothing stale.
- **Typed notices (everything else: Codex, a Claude pane started before this build or with hooks off).** Each is typed under the same guard as relayed messages, stamped `[PARTY MESSAGE] from=harNES  role=host  notice=<kind>`, and shows as WAITING FOR on the card while it waits. A newer notice replaces one still waiting; START, WATCH and STOP drop any notice from before; an end notice is skipped when DEV never heard the start. In WATCH, a turn whose prompts were all notices (read from the record, not guessed from length) is not queued for review; a turn with any prompt of yours in it is. No typed notice goes in mid-quest, since a quest reads DEV's next turn as its report.

**Known gaps.** With the hook, a WATCH started while DEV is mid-turn is seen at DEV's next prompt (its next user turn or the first findings), so that turn ends without the briefing. A Claude pane where the hook has not yet run (it runs at session start) is typed to. Codex hooks need per-hook trust (or `--dangerously-bypass-hook-trust`), so Codex DEV panes get typed notices.

## Controls

- **STOP**: one press. Ends the quest or the watch.
- **UNLINK**: two presses within four seconds. The relay stops and both panes stay.
- **DISMISS**: unlinks and closes the summoned pane, the way EJECT does. One press when that pane is idle, two when it is busy.
- On the card the buttons sit two by two: START or NEW QUEST with WATCH (or WRAP UP with STOP), above UNLINK and DISMISS.
- On a pane's ledger the duo's controls stay on one row. As the pane narrows, SEND loses its words, then the controls fold into one `A ▾` menu, and in the narrowest panes into the pane's own ▾ menu.

## The rules

- Roles are fixed. QA is launched read-only where the agent allows it (Claude Code without Edit, Write, MultiEdit and NotebookEdit; Codex in `-s read-only`).
- A quest has at most 2 review rounds and 6 messages.
- Every relayed message carries a stamp saying who, which role, which round, and that it is not the user. A line that looks like a claim of the user's consent is marked as unverified before delivery.
- The host runs the CHECK after every report and fix. A check that fails after a fix round stops the quest.
- A quest stops on: approve, two rounds done, the same finding disputed twice, the check failing after a fix, a near-identical message from the same sender, the message cap, a member leaving, or STOP. Every stop other than approve leaves the remaining findings on the card.
- Chatter is ignored: only DEV's turn while it builds and QA's while it reviews count. In WATCH, a reply naming a different review number, or a QA turn nobody asked for, is ignored.

## Restart and quit

- After a restart or a crash, a running quest comes back STOPPED ("harNES restarted mid-task"). A watch comes back STOPPED too ("harNES restarted while watching; press WATCH to start again"), with its last completed review and open findings still on the card. Nothing is queued, in flight or replayed.
- The quit dialog counts a running quest, and a watch while a review is in flight or WRAP UP is under way, as work still running.
- With RESTORE PARTY on ON DEMAND, both panes of a duo start at once.

## How messages get in

Adapters declare, as data, how to reach their agent (`agents/types.ts`):

| Agent | Way in | Read-only reviewer | Before launch |
|---|---|---|---|
| Claude Code | `/tmp/cc-socks/<pid>.sock`, one JSON line: `{"type":"user","message":{"role":"user","content":…}}` | `--disallowedTools Edit,Write,MultiEdit,NotebookEdit` | duo panes get `--settings '{"crossSessionInbound":"accept"}'` |
| Codex | `codex queue --thread <session id> --message …` through the app-server daemon | `-s read-only` | `codex app-server daemon start` |
| anything else | typed into the PTY as a bracketed paste, then Enter | as the adapter says | as the adapter says |

Only a pane born into a duo is addressed through its inbox. A pane that was already on the board is typed to, because a bypass-permissions Claude holds socket messages from an unverified sender for approval, and a review nobody can see arriving is a duo that looks hung. Any inbox failure also falls back to typing.

Typing is guarded (`composer.ts`). It goes only into a prompt box positively identified as empty (Claude's ruled box or the older boxed one, Codex's `›` row, and their placeholders), never over unsent text of yours, and never into a menu, a choice list or a permission question. Claude may be typed to while it works, because Claude Code queues the message; Codex waits for quiet. Right before Enter it checks again. One gap: if STOP lands between the paste and the Enter, the pasted text is left unsent in the box (logged as `summon-deliver-cancelled`).

## Where it lives, and how to remove it

Everything is in `src/features/summons`. It touches the host through the feature contracts (`main/host.ts`, `renderer/feature.ts`) and one line in each list in `src/features/`; agents answer through `capabilityArgs` and `capabilityPrelaunch`, and the link hook's flag comes through the `launchArgs` contract. No field was added to `Pane` for it. `node scripts/check-removal.mjs summons` deletes the folder in a temporary copy and proves the app is whole without it. See "Adding a feature" in [CONTRIBUTING.md](../CONTRIBUTING.md#adding-a-feature).

| File | What |
|---|---|
| `core.ts` | The quest's rules, pure: record, wrapper, briefings, parsers, loop detector, stop rules, the `step()` state machine, the outcome, persistence cleaning, the rail grouping. |
| `watch.ts` | WATCH, pure: the turn cursor, the review queue, the batches and their IDs, the cap, the card's status. |
| `workspace.ts` | The git snapshots and the file changes a WATCH review gets. |
| `composer.ts` | Reads a pane's screen to find an empty prompt box before anything is typed. |
| `notices.ts` | What DEV is told about its link, and the hook's one line, pure. |
| `linkhook.ts` | The dormant per-pane plugin and the status files its script prints. |
| `manager.ts` | The relay: summon, link, quest, watch, start, stop, manual send, turn detection off the readings, delivery, the check, the outcome log. |
| `main.ts`, `ipc.ts`, `preload.ts` | The IPC handlers and the quit-dialog reasons. |
| `renderer.tsx`, `ui/` | The SUMMON button and window, the SUMMON COMPLETE box, the summoning animation, the ledger chip and controls, the rail badge and duo row, the quest card. |
| `demo.ts` | The demo board's duos. `HARNES_DEMO_SUMMON` (`off`, `none`, `linked`, `building`, `approved`, `waiting`, `watching`, `watch-stopped`) moves Link A through its life for screenshots. |

## Tests

In `src/features/summons/test/`: `summon.test.ts` (the rules, every stop, persistence), `summon.manager.test.ts` (the relay against a fake board), `summon.watch.test.ts`, `summon.workspace.test.ts` (a real throwaway git repository), `summon.composer.test.ts`, `summon.round3.test.ts`, `summon.notices.test.ts` (the notices, the hook script run for real), `agents.summon.test.ts` (the wire formats and the contract for every adapter), and the UI and layout tests beside them.
