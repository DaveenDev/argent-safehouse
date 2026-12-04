# Boss Log (append-only)

Every issue or concern the Handler put to the boss, and what the boss decided. **Handler only**: operatives
never read or write this file. Patterns distilled from these cases live in [boss-profile.md](boss-profile.md).

Never edit or delete a past case. If the boss changes their mind, add a new case that says which one it supersedes.

This file starts empty. The Handler fills it as you decide things.

## What counts as a case
- The boss answers a question, an options card or a Clearance request.
- The boss corrects the Handler ("no, do X instead") or rejects a proposal.
- The boss vetoes or undoes an auto-decision (log it, and count it **against** the pattern).
- The boss raises a concern of their own and says how to handle it.

Skip routine "go on" replies with no real choice in them.

## Case format
```
### B-NNN · YYYY-MM-DD · <category> · <short title>
- Issue: what came up, in one or two lines.
- Options: what was on the table (mark the Handler's recommendation with *).
- Decision: what the boss chose.
- Reason: the boss's own words if they gave one; otherwise "not stated". Never invent a reason.
  A Handler guess goes on a separate line: "Handler's read: ...".
- Context that mattered: the facts the choice depended on (risk level, reversible?, cost, scope).
- By: boss | Handler (auto, P-NN) · Pattern: P-NN (or "new")
```

Categories: `clearance`, `security-risk`, `ui-default`, `ux-behaviour`, `scope`, `team`, `process`, `tooling`.
Add a category only when none of these fit, and add it to this list.

## Cases

(none yet)
