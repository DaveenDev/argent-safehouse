# Mistakes Log (append-only)

Every mistake an Argent made (Handler or operative), what it cost, why it happened, and the lesson it left. The short
rules distilled from it live in [lessons.md](lessons.md), which every agent reads.

Never edit or delete a past entry. Add a later note under it if the cleanup changes.

This file starts empty. The Handler fills it as mistakes happen.

## What counts as a mistake
- An action that broke a rule (ran something gated without Clearance, worked outside a Cover, read `.env`).
- An action that did something other than intended (wrong file, wrong branch, a command that ran more than asked).
- A claim that turned out false ("tests pass", "done", "not affected") or a step skipped without saying so.
- Wasted work the boss had to correct or redo, when an agent's choice caused it.

**Not a mistake:** a bug that Sweeper or Counterintel catches in review. That is the review working, and it goes in
`state.md`. Log it here only if the same kind of slip keeps reaching review.

## Who writes
- The **Handler** writes every entry, right after the mistake is found and the boss is told.
- **Operatives** report their own mistakes in their final report, on a `Mistake:` line (what, impact, cause). The
  Handler logs it. Owning a mistake is never held against the agent; hiding one is.

## Entry format
```
### M-NNN · YYYY-MM-DD · <agent> · <short title>
- What happened: the action and what it did, plainly.
- Impact: what changed or broke, and what did not. Was Clearance or a rule bypassed?
- Root cause: why, in one or two lines (not "carelessness": the mechanism).
- Caught by: who noticed, and how.
- Cleanup: what was done to undo or contain it, and what the boss decided.
- Lesson: L-NN (new or existing) · Guard proposed: <hook or test>, or "none"
```

## Entries

(none yet)
