# The quest database

`~/.harnes/questdb/quests.db` keeps every quest harNES has seen. Code: `src/main/questDb/`, joined to the board by `src/main/questLog.ts`.

The board is still brought back from `quests.json` and `layout.json`, as before. Those two drop finished work; this does not. If `quests.json` is missing or cannot be read when harNES starts, its helpers are put back from here and `quests-recovered` is logged. Shells and hired jobs are not: they come back with `layout.json`.

## What is saved, and how to stop it

By default the database holds the title, prompt, command, result and cause of each quest, cut at 64 KB each or less. It is not encrypted. Its folder is private to your Mac account. harNES does not send it anywhere.

SAVE QUEST TEXT is in CONFIG, on the BACKGROUND tab, and is on by default. Set to OFF, no new quest text goes into the database, titles and causes included. What it already holds stays. `quests.json` and `layout.json` can still hold titles and commands. What happened to each quest is always saved, with folder paths, pane labels and model names.

## How a change gets in

1. **It is said.** Once a second harNES hands over how every quest stands, and each store says every change as it happens (`onRecord`, `onQuestRecord`), so an attempt that ends and is replaced between two looks is not missed.
2. **It joins a queue,** with the time it was seen, if it differs from what was last said of that quest.
3. **It is written,** one transaction a second, each quest by itself. It leaves the queue only when the transaction has landed.
4. **If it cannot be written,** the queue is kept in `questdb/waiting.jsonl`, for this run or the next. Each line has a checksum and is taken in once.

**Nothing is let go before it is here.** Three files leave out what is over: how far a transcript was read (of a command that ended it keeps only the id), `quests.json`, and `layout.json`. Before one of them is written, `keep()` puts everything said so far on disk, in the database or in the waiting file. If that cannot be done (a full disk, a damaged record), how far a transcript was read is not saved, and it is read again at the next start. The other two are saved all the same, and go on holding what was let go (`owing()`) until it can.

A helper started more than once while harNES was closed is on the board as its last run. The runs before it are read from its own record, once for each attempt that comes on record, whether or not quest text is saved and whether or not a report was left. A run that handed back or ended its turn is `done`, with that time. One that was cut off is `ended-unknown`, with its last word as `endedAfter`. A record that cannot be read after five tries is passed over and logged (`quest-runs-unread`). How far this has got is kept in `meta`, so quitting skips none. A run that arrives while its quest is not in the database is written all the same, off the board, and the quest follows it.

## Tables

| Table | Holds | Changes |
|---|---|---|
| `events` | What harNES learned, in the order it learned it (`seq`) | Insert only. Triggers refuse the rest |
| `attempts` | Where each attempt stands now | Follows from `events` alone. `rebuild()` makes it again |
| `texts` | Title, prompt, command, result, cause, and other free text (`x:<key>`) | Can be erased, never edited |
| `texts_fts` | FTS5 index over `texts` | Follows `texts` by trigger |
| `meta` | The database's id and version, what was imported, what was taken from a waiting file, and notes for the next run (last looks, how far earlier runs were looked up) | Overwritten |

- `occurred_at` is when it happened, null if nothing says. `observed_at` is when harNES saw it.
- `attempt` is a fixed name for the row: the real attempt id, or `~1`, `~2` when there was none yet. `attempt_id` is the real id once known.
- No quest text is in `events` or `attempts`, only which words came (`said`) and which are gone (`unsaid`). `attempts.words` names the event whose words stand now. Folder paths, pane labels and model names are in both.
- `sum` is a checksum of the row.
- Every connection that writes needs `PRAGMA recursive_triggers = ON`. Without it, `INSERT OR REPLACE` overwrites an event.

## Event ids

`type|quest key|attempt|basis`

| Fact | Basis |
|---|---|
| Quest first seen | `first` |
| A change of state with evidence that has an id (a notice, a process look) | `ev:<that id>:<hash of the change>` |
| A change with none | `after:<the attempt's last event>:<hash>` |
| Seen, CLEAR, DISMISS (one row's CLEAR) | `tok:<the attempt it was made on>` |
| Quit | `<run start>:<quit time>` |

An id that is already there, for a difference that is real, is the same thing happening again. It gets `|again:<the attempt's last event>`.

## What is not an event

A later look that found the same thing. The keys that move with every look are listed in `facts.ts` (`HEARTBEATS`); their values are saved with the next real event. Another `extra` key that changes one quest 20 times is quiet for that quest until harNES quits, when its last value is written.

## Adding a kind of quest

Keep its records under `records` in what the feature's `persist()` answers. Say each change with `host.onQuestRecord()`. If the feature saves how far it has read and not what it read there, it asks `host.questsKept()` first, and saves only on yes. One it lets go is said with why `released`; an ended one that is simply no longer listed counts as gone after five looks. What is worked out and in no record, such as a receipt, goes in `questRecords()`. Answer `questTexts(record)` with what an ended quest was asked and what came of it. The host asks for one quest at a time, at most one a second, and goes back 31 days for any still missing. Answer `'later'` while the record is still being read: it asks again after ten seconds or more, five times at most in a run. Any other answer is final for that run.

## Getting it ready

At every start, before the database is opened for use, a worker checks its structure, and repairs it or takes in the older files if that is needed (`prepare.ts`, `src/main/questPrepare.ts`). The board does not wait. Changes queue meanwhile, and go to the waiting file after ten seconds.

A new or repaired database is built beside it as `building-<pid>.db`, checked, and put in place with one rename. The damaged one stays where it is until then, so a repair cut short is simply begun again.

`~/.harnes/questdb-at.json` notes which database harNES last wrote to and how far it had got. It is kept outside the folder, so that an older copy put back is seen to be one. It is written about once a minute while changes are being saved, and at quit. So after a crash, a copy less than about a minute older can pass unnoticed.

## When something is wrong

| What | What happens |
|---|---|
| One quest's row is damaged | Worked out again from its events. If some of those are damaged too, what can be read is kept and the notice says so |
| A page is damaged, or it is not a quest database | Repaired: every event that can still be read goes into a new one. The damaged one is kept as `quests.unreadable-<time>.db`, as it was |
| A `quests.unreadable-` file was never taken in | The notice says where it is |
| The file is deleted | A new one starts with the quests on the board. What was in the old one is not brought back |
| Another quest database is put in its place | It is used, gets the quests on the board, and the notice says so |
| An older copy of the same database is put back | The same, and a `db.older` event marks the place and how many changes are missing. If the `-wal` still holds everything since, nothing is lost and nothing is said |
| A `-wal` is left beside a database it does not belong to | Moved aside as `quests.leftover-<time>.db-wal`, and not read |
| Events were removed by hand | The notice says the history was changed |
| A line of the waiting file is not as it was written | Not taken in. The file is kept as `waiting.unreadable-<time>.jsonl` and the notice says so |
| Written by a newer harNES | Left alone. New quests wait |
| Another harNES has it | One harNES uses the database at a time (`questdb/owner.db` holds the lock, and is always empty). The other one's quests wait until the first has quit. They are then added after the first one's, so a quest both saw can show an extra change |
| Locked, full disk, read-only folder | Tried again, up to once a minute. New quests wait |
| The native module will not load | harNES runs without it. New quests wait |

The party rail says so whenever quests are not being saved. `questdb/reserve` is a megabyte kept free so that the waiting file still fits when the disk is full.

**What is checked, and when.**

- That the file is the one that was opened: before every write.
- Its structure: at every start, and once a day while harNES runs.
- The checksums of events, attempts and the text in use: once a run and again each day, up to 250 events in each second with nothing to write. SQLite's own check does not notice a changed byte inside a value; these do.

The rows of `meta` have no checksum, and nor does the search index.

To put a backup in place, quit harNES first.

## After a crash

A quest that finished in the second before harNES crashed can be left open here. A minute after the next start, once the readers have had their say, each one nobody reports is checked against the process on its record. Once closed off, it is off the board too:

| Its process | It becomes |
|---|---|
| Gone | `outcome-unknown`, with the process as evidence and no end time |
| Still running | Left at work, looked at again each minute |
| None on record | `lost-contact` |

If a reader finds the real end later, that is saved over it.

It is dated by the last look that found it alive. Those looks are no events; they are saved in `meta` every 30 seconds and at quit. So after a crash, with nothing left to report the quest, that date can be up to 30 seconds early.

## Copying it

Use `backup()`, or `VACUUM INTO`. Recent quests are in the `-wal` file, so copying `quests.db` alone can lose them.

## Checking it

`src/main/questDb/drift.ts` holds the rules for comparing it with the two files, the date each end goes by included. When it has agreed on real boards for a while, the board can be brought back from here instead.

## The engine

better-sqlite3, pinned at 12.11.1. Version 13 needs a newer Node-API, and crashed Electron 33.2.1 when it was tried in December 2026. No test in this repository repeats that, so try it again before moving to 13.

`npm run rebuild` prepares node-pty, then runs `scripts/native-sqlite.mjs`, which fetches the project's published builds: one for Electron and one for the Node that runs the tests. On an Apple silicon Mac with this Electron and Node 22, each must match the sum pinned in the script, or it is refused. For any other Node, Electron or Mac there is no pinned sum: the build is used as downloaded, and the script says so.
