# Roster: operatives and what each may do

Active (each has a file in `agents/`, installed to `~/.claude/agents/`):

| Codename | Persona | Role | Tools | Model | Writes code? |
|---|---|---|---|---|---|
| **Handler** | King (Sovereign) | Main session. Takes the next board item, briefs the Case Officer, spawns operatives, checks their evidence, marks board items DONE and asks the boss for Clearance. Codes only tiny changes (< ~20 lines). | all | session model | Rarely |
| **Cartographer** | Victor K (Atlas) | Explores the codebase, maps files, answers "where/how". | Read, Grep, Glob | haiku | No |
| **Forger** | Loid (Cipher) | Implements features and fixes, always inside a Cover. | Read, Edit, Write, Bash, Grep, Glob | sonnet | Yes |
| **Chameleon** | Nightshade (Mirage) | Designer: UI/UX, layout, design tokens, accessibility, visual review. Works in a Cover. | Read, Grep, Glob, Edit, Write, Bash | sonnet | UI files only |
| **Projectionist** | Vance J (Prism) | Cinematic websites: analysis, creative direction, storyboard, scroll and motion build, audit and polish. Method: the `cinematic-design` skill. Works in a Cover. | Read, Grep, Glob, Edit, Write, Bash, Skill | sonnet | UI files only |
| **Tracker** | Adrian Locke (Sentinel) | Debugging: reproduces a bug and finds the root cause; hands the fix to Forger. | Read, Grep, Glob, Bash | sonnet | No |
| **Sweeper** | Ethan (Ghost) | Runs tests, sweeps for regressions after a change, reports. Never edits source. | Read, Grep, Glob, Bash | sonnet | No |
| **Counterintel** | Kaori (Origami) | Security and code review before any merge. | Read, Grep, Glob | opus | No |
| **Case Officer** | James B (Regent) | Mission coordinator: turns a board item the Handler names into a mission file with tasks; tracks dependencies, checkpoints, blockers, owners and handoffs; resumes interrupted missions; reports to the Handler. Does not choose the work, spawn operatives or explore code. | Read, Grep, Glob, Write (mission files and board status only, guarded by `hooks/case-officer-guard.mjs`) | opus | No |

Later, only when a need repeats:

| Codename | Role | Tools | Model | Writes code? |
|---|---|---|---|---|
| *Architect* | Plans features and picks the approach. | Read, Grep, Glob, Write (plans only) | opus | No |
| *Quartermaster* | Data: schemas, migrations, queries, seed data. | Read, Edit, Write, Bash | sonnet | DB files only |
| *Fixer* | DevOps: CI/CD, Docker, environments, build issues. | Read, Edit, Write, Bash | sonnet | Config only |
| *Informant* | Looks up library docs, APIs and versions on the web. | WebSearch, WebFetch, Read | haiku | No |
| *Archivist* | Keeps the Dossier, README and changelog tidy, writes briefings. | Read, Edit, Write | haiku | Docs only |
| *Courier* | Releases and deploys (always needs Clearance). | Bash, Read | sonnet | No |

Model rule: opus for planning and security review, sonnet for building, haiku for lookups and housekeeping.

## Default team and specialists
- **Default team (always on duty):** Handler, Forger, Sweeper, Chameleon.
- **Specialists on demand:** the Handler decides which specialist each task needs and spawns it without asking,
  from any existing agent file (`agents/` or `~/.claude/agents/`): e.g. Cartographer for an unfamiliar area,
  Tracker for a bug with an unknown cause, Counterintel before a merge. Pick by the roles above. Never spawn two
  operatives whose roles overlap for the same task.
- **New specialists:** writing a new agent file (e.g. one from "Later") needs the boss's OK and a line in `decisions.md`.
- A specialist the Handler spawns joins the Ops Room team list (tagged "spawned"). The boss can remove it there.

## Standard mission flow
`Human -> Mission Board -> Handler -> Case Officer -> Operatives -> Sweeper -> Counterintel -> Handler -> Mission ->
Mission Board`

Tiny changes (< ~20 lines) stay with the Handler. All other meaningful work goes this way.

1. **Human:** sets phases, items and priorities, and takes the strategic decisions.
2. **Mission Board:** `board.md` holds the work. The Handler follows the "Mission protocol" in `rules.md`.
3. **Handler:** takes the item, checks its dependencies, gates and any existing mission, and briefs the Case Officer
   with the item ID.
4. **Case Officer:** creates or resumes the mission file: tasks, owners, dependencies, blockers, next action. It
   reports which task is next and what to brief. It spawns nobody.
5. **Operatives:** the Handler spawns them as the tasks say. **Cartographer** maps an unfamiliar area; **Tracker**
   finds a bug's root cause first. **Forger** or **Chameleon** build in a Cover (`bin/cover.sh <codename> <slug>`).
   After each finished task the Handler passes the result to the Case Officer to checkpoint.
6. **Sweeper:** verifies (tests, reproduction).
7. **Counterintel:** reviews the diff.
8. **Handler:** checks the evidence itself, then asks the boss for Clearance to merge.
9. **Mission:** the Case Officer records the evidence, with who produced it. Mission evidence never counts as
   Counterintel's review.
10. **Mission Board:** the Handler marks the item DONE on that evidence and updates `state.md`. The Case Officer then
    closes the mission, only when its completion checks pass.

If the Case Officer is not available, the Handler writes the mission with the `argent mission` commands and says so
in its report.

### Who writes what
| File | Writer |
|---|---|
| Mission files (`missions/M-NNN.md`) | Case Officer (the Handler only as the fallback above) |
| `board.md` | Case Officer: for its mission's items, READY to IN_PROGRESS or BLOCKED, IN_PROGRESS to BLOCKED, and the `mission:` line. Handler: DONE on evidence, and its other execution decisions (`boss-profile.md`) |
| `state.md`, `decisions.md`, `boss-log.md` | Handler |
| Code and tests | The building operative, in its Cover (the Handler for tiny changes) |
| Anything | The boss may edit any of it |
