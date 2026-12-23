# Search chats

With a Party member or terminal selected, choose **Search chats** in the Party header or press **⇧⌘F**. The original **⌘F** still filters cards. Words already typed in Party Find carry over to Chats.

Search for a phrase. Match order matters, capitalization does not, and spaces match line breaks. Switch from **This project** to **All projects** if you forgot where the exchange happened. **You** searches questions and **Agent** searches replies. Use the up and down arrows to browse, select **Copy excerpt** to copy the matching text, and press Escape to close. The preview includes the previous and following visible messages when available. Opening search never resumes a process or types in a terminal.

Search reads existing local Claude Code project logs and dated Codex session logs on demand. It creates no index or saved query log. All projects includes chats outside harNES in the same local log roots. Named Claude profiles stay separate and exclude the shared Codex root. The default scope matches the folder recorded by the agent. Codex compresses a session log to `.jsonl.zst` about a week after its last use. Those are searched like the others, on a worker thread that decodes with fzstd (`zstd.ts`, `zstdWorker.js`), because Electron's Node has no zstd. The first search opens each of them just far enough to read its folder and whether it is a conversation. Those two facts stay in memory until harNES quits, never on disk and never with any text, so later searches open only the logs they want. Local log roots are filesystem locations, not proof of the account that was logged in when a message was written.

Results follow most recently modified file, then newest message in that file. Codex keeps the date when it compresses a log. Plain logs used in the last three days are searched before the compressed ones are listed. They include closed conversations with compatible logs. The reader excludes tool output, reasoning and known injected records. It uses Codex user message events and assistant messages. Unsupported formats, missing folder metadata, partial records, removed logs and archived Codex directories can mean missing matches. Very large individual records over 2 MiB, Codex headers over 256 KiB and searches beyond 50,000 files are bounded. A compressed log that is damaged, cut short, over 4 GB decoded, or expands past 200 times its size is not searched, and the status line counts it with the other logs that couldn't be read. Codex writes no checksum, so damage that still decodes to the right length can go unnoticed. Excerpts clip long messages around the match. After a two-minute pause choose Retry if a request for older results has expired.

## Local verification

Run the following with Node 22 and the project dependencies installed.

~~~sh
npm run build
npm test -- src/features/chats
~~~
