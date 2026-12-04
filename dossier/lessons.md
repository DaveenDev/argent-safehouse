# Lessons: mistakes not to repeat

**Every Argent reads this.** Each line is a rule learned from a real mistake or a known trap in this setup. Details
and history: [mistakes-log.md](mistakes-log.md). Keep it short: one line per lesson, merge duplicates, and keep the
whole file under about 30 lines.

## How it is kept
- New mistake: the Handler adds or updates a lesson here and logs the entry in `mistakes-log.md`.
- Repeated mistake (a lesson's Times reaches 2): the Handler proposes a hard guard to the boss (a rule in
  `hooks/clearance-rules.mjs`, a test, or a check in a script). A written rule that failed twice needs a guard.
- A lesson that a guard now enforces stays here, marked "guarded", so agents know why the guard exists.
- A lesson that no longer applies (the tool or setup changed) moves to the "Retired" list with the date.

## Active
| ID | Lesson | From | Times | Guard |
|---|---|---|---|---|
| L-01 | Never send text with backticks through Bash (`node -e` strings, heredocs, echo): the tool re-expands them even inside quotes. Write file content with the Write or Edit tools; use Bash only for commands. | shipped trap | 0 | guarded: `hooks/clearance-rules.mjs` blocks any backtick or heredoc in a Bash command (PowerShell exempt) |
| L-02 | On Windows a bare `bash` can be WSL's System32 bash. Hooks and scripts there use Node (`hooks/relay.mjs`), not `bash`. | shipped trap | 0 | none |

## Retired
(none yet)
