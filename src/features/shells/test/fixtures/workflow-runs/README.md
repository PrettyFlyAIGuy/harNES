# workflow-runs

Scrubbed from a real session (2026-09-26 to 2026-10-05): the
records Claude Code writes for its Workflow tool. Kept as recorded: entry
types, timestamps, statuses, `origin`, `toolUseResult` keys. Every id is
invented, and every text, path, tool input and summary is a placeholder.

1. `wz4demo7c`: launched (lines 1-2), completed (enqueue line 3, delivery line 4).
2. `w0demo3ra`: a resumed run, launched (lines 5-6), stopped by the agent's
   TaskStop (lines 7-8, `task_type: local_workflow`).
3. `wk5demo2b`: launched (line 9); its session ended under it, and the next
   process wrote the `stopped` notice "didn't finish before the previous
   session ended" (lines 10-11).
