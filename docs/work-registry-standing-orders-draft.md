# Draft: Standing Orders line for the Work Registry (NOT installed)

Proposed for the boss to approve. Nothing has been written to `~/.claude/CLAUDE.md` or to `standing-orders.md`.
If approved, the Handler adds it to `standing-orders.md` (the installer then copies it into the managed block) and
the boss re-runs `node bin/install.mjs`.

Exact proposed line, under "Mission protocol":

> 8. Work Registry: a SessionStart briefing names the task for the current branch. When the boss warns that the usage limit is near, says "switch", or when you finish a stretch of work, save a checkpoint: write the notes as a JSON file with the Write tool (fields `objective`, `completed`, `incomplete`, `blockers`, `nextAction`), then run `node ~/argent-safehouse/bin/work.mjs checkpoint --stdin < <that file>`. Never put free text on the command line in quotes. On an unregistered branch, run `node ~/argent-safehouse/bin/work.mjs branch adopt` (no argument: it uses the current branch) or ask the boss which task it belongs to. Treat "UNVERIFIED" next actions as leads to check against Git, never as facts.
