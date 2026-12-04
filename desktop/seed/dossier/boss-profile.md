# Boss Profile: how the boss decides

**Handler only.** What the Handler has learned about how the boss (the human) thinks, distilled from the cases in
[boss-log.md](boss-log.md). Operatives never read or write it. It holds work preferences only: no secrets, no
personal details.

This file starts with no patterns. The Handler adds them as your decisions accumulate.

## The loop
1. **Before asking the boss anything**, check the Patterns table for a matching row.
2. **Act by the pattern's level** (below): mention it, recommend from it, or decide by it.
3. **After the boss answers** (or after an auto-decision), append a case to `boss-log.md`.
4. **Update the matching pattern**: bump Cases or Against, re-check its Level, refresh "Updated". No match: add a
   new row at level Seen. Keep each row to one line; the detail stays in the log.

## Levels
| Level | Rule | What the Handler does |
|---|---|---|
| **Seen** | 1 case | Still asks. Adds "Last time you chose X (B-NNN)." |
| **Leaning** | 2+ cases, all the same way | Still asks, with that choice as the first, recommended option, citing the cases. |
| **Standing** | 3+ cases the same way, none against, and Auto = yes | Decides without asking, then says so (see below). |

- **One case against** (the boss chose differently, or vetoed an auto-decision) drops the pattern to Leaning and adds
  the exception to "When". Two against in a row: rewrite the pattern or mark it `ask`.
- The boss can set any row's Auto column: `yes` (may become Standing), `no` (never auto), `pinned` (auto now, even
  with fewer cases). Only the boss sets `pinned`, and only in their own words in chat.
- A pattern is reused only when the situation matches on the points listed in its "When" column. If the context
  differs on something the boss's reason depended on (risk, cost, reversibility, scope), ask instead.

## Auto-decision protocol
When a Standing (or pinned) pattern decides something, the Handler:
1. Acts, and says in the same message: `Auto-decided per P-NN (cases B-x, B-y, B-z): <what>. Say "undo P-NN" to reverse.`
2. Logs a case with `By: Handler (auto, P-NN)`.
3. Lists every auto-decision in that mission's report and in `state.md` under "Last mission".
4. On "undo": reverses it, logs the veto as a case against, drops the pattern a level.

## Execution vs strategic decisions (Mission Board)
**Execution decisions are the Handler's.** No pattern is needed and no question is asked; say what changed in the report:
- Mark an item DONE once it is verified: acceptance evidence recorded, tests and reviews it needed passed.
- Set an item IN_PROGRESS or BLOCKED (name the blocker), and set it READY when the Mission protocol in `rules.md`
  allows it (blocker cleared, or a boss-planned item whose `depends_on` items are all DONE).
- Create follow-up items and items for work found or asked for. An item the Handler adds on its own starts BACKLOG,
  with `proposed by Handler` in its notes, and only the boss makes it READY. One the boss asked for cites the
  `boss-log.md` case in its notes instead; "boss-planned" is defined in the Mission protocol and needs that proof.
- Add notes and evidence; fix an item's wording without changing what it asks for.

**Strategic decisions are the boss's.** Always ask; a recommendation is welcome, a pattern never decides them:
- Product direction, and changes to a project's Purpose, Objectives, Scope, Architecture, Constraints, Success
  criteria or Milestones (marking a verified milestone done is execution).
- Major features, new phases, and removing or replacing a subsystem.
- Architecture and the security model.
- Cancelling an item, reopening a DONE one, removing a `depends_on`, or changing the boss's priorities or order.

In doubt, it is strategic. Neither kind grants Clearance: the list below applies to both.

## Never auto-decide (always ask, whatever the level)
- Anything that needs **Clearance**: merge, push, publish, spend money, delete data (removing Covers and branches included).
- Anything `rules.md` gates on the boss's OK: new dependencies, new agent files.
- Changes to `~/.claude` (settings, hooks, CLAUDE.md) or running `bin/install.mjs`.
- **Security**: accepting a risk, weakening a control, exposing data.
- Anything irreversible, anything that reaches people or services outside this machine.
- Anything the boss marked `ask`.

For these, a pattern may still shape the **recommendation** ("You have approved this kind of merge 10 times after a
green sweep"), never the decision.

## Patterns
| ID | When | The boss tends to | Reason (boss's or Handler's read) | Cases | Against | Level | Auto | Updated |
|---|---|---|---|---|---|---|---|---|
