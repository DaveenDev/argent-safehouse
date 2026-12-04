<p align="center"><img src="resource-images/argent-safehouse-logo.png" alt="Argent Safehouse" width="640"></p>

# Argent Safehouse

### A Master Handler for Claude Code that learns how *you* decide, and a lightweight spy-office HQ for the team it runs.

<!-- SCREENSHOT PLACEHOLDER: add a screenshot of the Ops Room (Command page: office map + Comms Hub) here, e.g.
     ![The Ops Room](docs/screenshot-ops-room.png). No screenshot has been taken for the README yet. -->
> **[Screenshot placeholder: the Ops Room, Command page, with the office map and the Comms Hub.]**

## What it is, and who it is for

Argent Safehouse turns Claude Code into a small, disciplined software team that you run like a spy agency. Your main
Claude Code session becomes the **Handler**. It takes work from a **Mission Board**, splits it into **missions**,
hands each task to a specialist **operative** working in its own git worktree (a **Cover**), has the result tested
and reviewed, and comes to you only for the calls that are really yours. A browser view, the **Ops Room**, shows the
whole team at work.

It is for developers who already use Claude Code on real projects and want it to keep working the way they work:
across sessions, across days, and across more than one project at a time.

**The problem it solves.** Out of the box, an agent session forgets you when it ends. It does not know what you
decided last week, which mistakes it already made, which branch holds half-finished work, or what to do next after
a crash or a context limit. You end up repeating yourself and re-checking everything. Argent keeps all of that in
plain Markdown files on your machine (the **Dossier**), gives every agent the same rules, and turns the repeat
questions into patterns the Handler can act on, always telling you and always with an undo.

**Free and local.** Node 20+ and Claude Code are all you need. No cloud, no account, no database, nothing to host.
Built and tested on Windows 10 (macOS and Linux paths exist but have had less testing).

## Contents

- [Why it is powerful](#why-it-is-powerful)
- [A day with Argent](#a-day-with-argent)
- [Quick start](#quick-start)
- [Desktop app (optional)](#desktop-app-optional)
- [Troubleshooting](#troubleshooting)
- [The Dossier (the shared memory)](#the-dossier-the-shared-memory)
- [Lobby news](#lobby-news)
- [Honest limits](#honest-limits)
- [Learn more](#learn-more)
- [License](#license)

---

## Why it is powerful

Each point below is a mechanism in this repo, not a promise. File names say where to look.

### 1. A Handler that learns the human
The Handler keeps two files about **you** that no operative can read or write:

- **[`boss-log.md`](dossier/boss-log.md)** is an append-only case file. Each time the Handler brings you a question or
  you correct it, it logs the issue, the options, your decision, *your* reason (or "not stated", never an invented one)
  and the facts the choice depended on.
- **[`boss-profile.md`](dossier/boss-profile.md)** distils those cases into patterns that grow in trust:

| Level | Evidence | What the Handler does |
|---|---|---|
| **Seen** | 1 case | Still asks, and reminds you what you chose last time |
| **Leaning** | 2+ cases, all the same way | Still asks, with your usual choice as the recommended first option |
| **Standing** | 3+ the same way, none against | Decides, tells you, and says how to undo it: `Auto-decided per P-07 … say "undo P-07"` |

One decision against a pattern drops it a level. You can `pin` a pattern (decide now) or mark it `no` (always ask).

**Guardrails you can rely on.** Anything that needs **Clearance** is never auto-decided, whatever the pattern says:
merge, push, publish, spending money, deleting data, changes to `~/.claude`, new dependencies, security trade-offs,
anything irreversible. Strategic calls (scope, architecture, new phases, cancelling work) are never auto-decided
either. For those the pattern only sharpens the *recommendation*.

It is not fine-tuning and not a black box. It is markdown you can read, edit, diff and take with you.

### 2. A Mission Board, missions and a Case Officer: work that survives a crash
The project's files are the source of truth, not the conversation. Each project has a folder in
`dossier/projects/<project>/` with three files:

- **`project.md`**: what the project is (purpose, scope, architecture, constraints, success criteria).
- **`board.md`**, the **Mission Board**: phases of work items (`ARG-001`, `ARG-002` ...) with a status (BACKLOG,
  READY, IN_PROGRESS, BLOCKED, DONE, CANCELLED), priority and `depends_on`. Plain Markdown you can edit by hand, or
  with `argent board` (`show`, `add`, `status`, `done --evidence ...`, `follow-up` and more). An item is marked DONE
  only with evidence. Finished items are never deleted.
- **`state.md`**: where the sessions are right now.

Before any work, the Handler reads those three files and picks the next item by a fixed rule (resume IN_PROGRESS,
check BLOCKED, then the highest-priority READY item whose dependencies are done). It does not guess from memory.

The work on an item is a **mission**, one file per mission in `missions/M-NNN.md`: objective, tasks, owners,
evidence, a **Next action** and a **Do not repeat** list. The **Case Officer** (James B, codename Regent) writes and
checkpoints these files after every finished task. Its writes go through a guard (`hooks/case-officer-guard.mjs`)
that refuses to drop a task or a history line, or to close a mission whose checks fail. When a session dies, hits a
context limit or runs on another account, `argent resume` prints the brief of the mission in flight, and
`argent mission handoff M-NNN` prints a packet another agent can pick up. Nothing is lost that was written down.

`argent intelligence` reads the board and the missions and prints progress per phase, blocked and overdue work,
recurring blockers and velocity. It is read-only.

### 3. Agents that remember their mistakes
- **[`mistakes-log.md`](dossier/mistakes-log.md)**: every incident, with impact, root cause, who caught it and the cleanup.
  Operatives own up on a `Mistake:` line in their report; the Handler logs it.
- **[`lessons.md`](dossier/lessons.md)**: one-line rules, loaded by **every** agent through the Standing Orders.
- **Repeat offenders get a hard guard.** If a lesson is broken twice, the Handler proposes a hook rule or a test.
  The first one is already in: a Clearance-hook rule that blocks the installer when it is hidden inside text.

A written rule that failed twice becomes code. That is how the setup gets stricter where it actually slipped, and
not everywhere at once.

### 4. A small team with clear lanes
Eight operatives (nine counting the Handler, King (Sovereign), your main session), no overlap, each on the cheapest model
that does the job. Each has a persona name and codename, and a drawn portrait in the Ops Room; the role names stay
the IDs in code, files, subagent types and branches. Lanes do not overlap: Tracker finds a bug's cause, Forger fixes
it; Sweeper tests but never edits source; Counterintel reviews but never writes.

| Operative | Persona | Job | Writes code? | Model |
|---|---|---|---|---|
| **Handler** (main session) | King (Sovereign) | Takes the next board item, briefs the Case Officer, spawns operatives, checks evidence, asks you for Clearance | Rarely (tiny changes) | your session's model |
| **Cartographer** | Victor K (Atlas) | Maps the codebase, answers "where / how" | No | haiku |
| **Forger** | Loid (Cipher) | Builds features and fixes, always in its own Cover | Yes | sonnet |
| **Chameleon** | Nightshade (Mirage) | UI/UX, design tokens, accessibility | UI files | sonnet |
| **Projectionist** | Vance J (Prism) | Cinematic websites: creative direction, scroll and motion build, polish | UI files | sonnet |
| **Tracker** | Adrian Locke (Sentinel) | Reproduces bugs, finds the root cause | No | sonnet |
| **Sweeper** | Ethan (Ghost) | Runs tests, hunts regressions, never edits source | No | sonnet |
| **Counterintel** | Kaori (Origami) | Security and code review before any merge | No | opus |
| **Case Officer** | James B (Regent) | Turns a board item into a mission file with tasks, checkpoints and handoffs | No (mission files only) | opus |

The Handler picks and spawns the right specialist per task. Rules keep it lean: max 5 operatives in parallel, one
heavy command (full tests, build) at a time, and small tasks (under ~20 lines) the Handler just does itself.

### 5. Agents loaded with skills, from one table
[`dossier/skills.md`](dossier/skills.md) is the single source of truth for what each agent knows. Mark a skill
**preload** (injected at startup, keep it short) or **shelf** (listed by name, called when needed), run
`node bin/skills-sync.mjs`, done. Today: design and accessibility for Chameleon, state/networking and React for
Forger, security and a11y review for Counterintel. `--check` fails CI if an agent file drifts from the table.

### 6. Covers and Clearance: nothing lands without you
Every code-changing operative works in its own **Cover**, a git worktree on its own branch
(`mission/<codename>/<slug>`), made by `bin/cover.sh <codename> <slug>`. You get small reviewable branches, parallel
work without collisions (up to 5 operatives at once, two writers never share files), and your main checkout stays
clean.

One standing rule binds every agent: **no merge, push, publish, spend or delete without your Clearance.** Two layers
back it:

- **A blocking hook**, `hooks/clearance.mjs` (rules in `hooks/clearance-rules.mjs`), checks every Bash and PowerShell
  command before it runs and hard-stops recursive force deletes (`rm -rf`, `Remove-Item -Recurse -Force`, `rd /s`),
  force pushes, a download piped into a shell (`curl | sh`), `git reset --hard` and `git clean -f`, the installer
  run from inside text, and writes to the Handler's to-do list.
- **Permission rules** the installer adds to `~/.claude/settings.json`: Claude Code always asks before `git push`,
  `git merge` and `npm publish`, never allows a force push, and never reads `.env` or `secrets/`.

### 7. Merge authority: a test gate and a security review
Out of the box, every merge waits for you. Once the flow has earned your trust, you can write a **merge authority**
into your `dossier/rules.md`: a standing Clearance that lets the Handler merge a finished branch into `main`
**locally** on its own. The merge authority Argent itself is built under uses these gates, a good starting point:

- **Goal met:** the mission is finished and the board shows no open work for the branch.
- **Test gate:** the *merged* tree passes `npm test`. A mission file saying "tests passed" does not count.
- **Staleness check:** the Handler compares what the branch does with what `main` did to the same feature since
  the branch was cut. If `main` has moved on, it does not merge: it tells you what would be lost and waits.
- **Security review:** a branch that touches tokens, auth, the Clearance hook or other access controls needs a
  review from **Counterintel** (Kaori, codename Origami) with no open High or Medium finding.

Every auto-merge is announced in the same message (`Merged under merge authority: <branch> -> <sha>`) and logged, and
"undo" reverts it. A push always needs your Clearance, every time. After a commit or merge, a hook
(`hooks/pending.mjs`) runs a pending-work scan (`bin/pending.mjs`): unmerged branches, Covers with uncommitted edits,
stashes and open next steps, so nothing is left behind quietly.

### 8. The Ops Room: watch and steer your team
A browser view of your team, served by the local **Wire**. Its pages (the page sits in the URL hash):

- **Command:** the office map, a pixel-art spy office in 2D, a 3D diorama or HD-3D with low-poly figures. Agents walk
  to the **Lab** to run tests, the **Vault** when they touch the Dossier, and the **Clearance Desk** when they need
  you. Beside it, the **Comms Hub**: your Handler's live terminal, with a message box to give it orders. Each running
  project's Handler gets a **stacked session tab** (a slim vertical spine; up to 4 Handlers run at once). Closing a
  tab only hides it, it never stops the Handler; **+ Add** starts a new session, resumes an old one or reopens a
  closed tab.
- **Briefing:** a pop-up that opens once when the page loads, and again from the header's **Briefing** button. It
  sums up action required, blockers and important activity from the Dossier and the live Wire. What it cannot read,
  it calls unknown rather than guessing.
- **Tactical Operations Room:** when the Handler delegates, the view moves to a conference room where the operatives
  sit around a holographic orb and their reports, issues and concerns appear as chat cards. You can `@mention` an
  operative from there.
- **Projects:** every project with its Mission Board, plus branches and handoffs.
- **Missions:** every project's mission files grouped as Active, Waiting, Blocked and Completed; each opens a detail
  view with a checkpoint form. **Live board** holds a Kanban of operative missions, from *New Missions* to *Completed*.
- **Agents:** a card per agent with its persona and portrait, status, the open missions and tasks that name it,
  its live sessions and its latest report.
- **Inbox:** Action required (Clearance waiting, open issues), Decisions waiting on you, and Information.
- **Settings > Accounts:** the Claude Code and Codex login state, with log in and log out inside the Ops Room's own
  terminal (credential files are never read).

It is a *view*, not a dependency. Stop it and your agents carry on.

### 9. Lightweight, local-first and private
- **No runtime dependencies** for the core: a Node standard-library server, plain-file memory, plain-JS front end.
  (Terminal tabs use an optional `node-pty`; 3D loads three.js on demand and falls back to 2D.)
- Hooks run **async**, so Claude Code never waits for the Ops Room; if the Wire is down, nothing breaks.
- Binds to `127.0.0.1` only, token-checked, rejects foreign hosts, keeps 14 days of logs.
- Reports are secret-masked, capped, and held **in memory only**; the Wire writes only slim event lines to its local logs. File contents and prompts are never sent to the Wire.
- A large test suite (over 1,500 tests as of 2026-11-30; run `npm test` for the current figure) covers redaction, the Clearance rules, the state machine, the installer and the UI logic.
- Everything the agents learn lives in plain files in `dossier/`, on your disk. You can read, edit, diff and back up
  every one of them.

---

## A day with Argent

A short walk through one request, end to end. The names are the default team; the commands are real.

1. **You ask.** In the Comms Hub (or your terminal) you tell the Handler: "the login banner flickers on refresh, fix
   it". Meaningful work with no board item gets one: `argent board add 2 Fix the login banner flicker --priority high`.
2. **The board.** The Handler reads `project.md`, `board.md` and `state.md`, sees the new item is READY with no open
   dependencies, and takes it. Before asking you anything it checks `boss-profile.md`: if you have settled this kind
   of question before, it already knows your answer.
3. **The mission.** The Handler briefs the **Case Officer**, which writes `missions/M-014.md` (the number is just an
   example): objective, tasks (find the cause, fix it, test it), owners and the next action. The board item turns
   IN_PROGRESS with a `mission: M-014` line.
4. **Covers.** **Tracker** (Adrian Locke) reproduces the flicker and finds the root cause, without editing code.
   The Handler opens a Cover for **Forger** (Loid): `bash bin/cover.sh forger banner-flicker`, a worktree on branch
   `mission/forger/banner-flicker`. Forger writes the fix and a test there and commits. After each finished task the
   Case Officer checkpoints the mission, so a crash here loses nothing.
5. **The sweep.** **Sweeper** (Ethan) runs the tests and looks for regressions. It reports what it ran and what passed.
6. **The review.** Because the fix touches the login flow, **Counterintel** (Kaori) reviews the diff for security
   and code issues. A Medium finding goes back to Forger; the branch waits until it is fixed.
7. **The merge.** With your merge authority in `rules.md`, the Handler merges locally once `npm test` passes on the
   merged tree and the staleness check says *fresh*, and tells you in the same message. Without it, it asks you.
8. **The record.** The Handler marks the item DONE with its evidence (`argent board done ARG-0NN --evidence "..."`),
   updates `state.md`, logs any decision or mistake, and runs the pending-work scan. Your push still waits for you.

All along, the Ops Room shows it: Tracker walking to the Lab, a Cover branch in the tooltip, the mission moving on
the Missions page, the Clearance Desk lighting up when the Handler needs you.

## Quick start

You need **Node 20+** and **Claude Code** (installed and signed in). Then:

```bash
git clone https://github.com/DaveenDev/argent-safehouse.git
cd argent-safehouse
npm install                       # optional, see below
node bin/argent.mjs               # first run: checks your setup and offers to run the installer
```

**Do you need `npm install`?** No, not to run Argent. The Wire has no runtime dependencies and the terminal UI
(xterm) is already vendored in `ops-room/vendor/`, so a plain clone runs without it. `npm install` is only for the
optional terminal tabs (it builds the native `node-pty`; if that fails, everything else still works), and it also
fetches the dev copies of xterm used to refresh the vendored files. The tests need no install either.

**What `argent` does.** It is the first-run flow, not a harmless command. With no arguments it uses the current
folder and: starts the Wire if it is down, adds the folder as a project, starts a Handler there (a `claude` child
process, which uses your Claude Code login), and opens a browser window on the Ops Room. The Wire also makes
Haiku calls through your Claude login for the lobby news chats (turn that off with `ARGENT_NEWS_TALK=0`, or the
news itself with `ARGENT_NEWS=0`). If you only want to look, use `npm start` (just the Wire, no Handler, no
browser), `argent --no-open` (everything except the browser) or `argent doctor` (a read-only setup check).

The first run lists what is ready and what is missing, then asks before it changes anything. Say yes and the
installer adds the hooks, the operatives and a short **Standing Orders** block in `~/.claude/CLAUDE.md` (this is what
turns your main session into the Handler). It backs up `~/.claude/settings.json` and `CLAUDE.md` first, merges with
what you already have, and is safe to run again. To see exactly what it would change, without changing anything:
`node bin/install.mjs --dry-run`. Restart any Claude Code session that was already running.

The installer also makes a link (`~/argent-safehouse`, a junction on Windows) so the memory files get a space-free
path, and runs `npm link`, which puts the **`argent`** command on your PATH (skip it with `--no-link`; without it, run
`node bin/argent.mjs`). From then on, run `argent` in any project folder: it starts the Wire if it is down, adds the
folder as a project, starts its Handler and opens the Ops Room with that project selected.

`npm run uninstall-hooks` (`node bin/install.mjs --uninstall`) is a partial undo. It removes the hooks, the status
line, the `ARGENT_PORT` and `ARGENT_TOKEN` env entries in `~/.claude/settings.json`, and the Standing Orders block in
`~/.claude/CLAUDE.md`. It **keeps**: the 8 operative files in `~/.claude/agents/`, the permission rules it added to
`settings.json`, the `.argent-token` file in the Argent folder, the `~/argent-safehouse` link and the global `argent`
command (the `npm link`). To remove those by hand: delete the agent files it installed from `~/.claude/agents/`
(`cartographer.md`, `case-officer.md`, `chameleon.md`, `counterintel.md`, `forger.md`, `projectionist.md`,
`sweeper.md`, `tracker.md`; the installer skips a file that already exists, so before deleting one, check it is the
one the installer wrote and not your own agent of the same name: compare it with the copy in the Argent `agents/`
folder), delete the permission entries you do not want from `permissions` in `~/.claude/settings.json` (it added
these 7: deny `Read(./.env)`, `Read(./.env.*)`, `Read(./secrets/**)`, `Bash(git push --force:*)`; ask
`Bash(git push:*)`, `Bash(npm publish:*)`, `Bash(git merge:*)`; some may have been there before), delete
`.argent-token`, remove the `~/argent-safehouse` link (on Windows `cmd /c rmdir %USERPROFILE%\argent-safehouse`,
which removes only the junction; on macOS/Linux `rm ~/argent-safehouse`, which removes only the symlink), and run
`npm unlink -g argent-safehouse` for the command.

**Windows only:** `npm run shortcut` (runs `bin/shortcut.ps1` through PowerShell) puts an "Argent Safehouse"
shortcut on your desktop, which runs `bin/launch.vbs` to start the Wire and open the Ops Room without a console
window. On macOS and Linux use `argent` or `npm start`.

**Just want to look first?** Nothing above is needed for the demo:

```bash
npm test                          # the test suite, no setup
npm start                         # the Wire + Ops Room on http://127.0.0.1:7717
npm run replay                    # second terminal: replay a demo, or open http://127.0.0.1:7717/?demo
```

**Everyday commands** (all listed by `argent --help`; without the global command, use `node bin/argent.mjs ...`):

| Command | What it does |
|---|---|
| `argent` / `argent <path>` | Start the Wire if needed, add the folder as a project, start its Handler, open the Ops Room |
| `argent doctor` | Read-only setup check, with a fix for every problem |
| `argent board show` | The project's Mission Board (`argent board help` for every verb) |
| `argent mission status` | One line per mission (`argent mission help` for `new`, `checkpoint`, `resume`, `handoff`) |
| `argent resume` | The brief of the one mission in flight, after a crash or a context limit |
| `argent intelligence` | Progress, blocked and overdue work, velocity (read-only) |
| `node bin/pending.mjs` | Pending-work scan: unmerged branches, dirty Covers, stashes, open next steps |
| `bash bin/cover.sh <codename> <slug>` | Open a Cover (worktree and branch) for an operative |

## Desktop app (optional)

An Electron window around the Ops Room, with a tray icon and a desktop notification when a session needs Clearance.
It is a thin shell: each time you open it, it restarts the Wire (starts it if it is down; this closes any Handler
terminals open in the Ops Room, while your agents keep working) and shows the room. The Wire stays its own process, so
closing the app (or quitting it from the tray) never stops your agents, and the Wire keeps running until the next
time you open the app. From a checkout it still needs Node 20+, like the rest of Argent (the installable app below does not).

```bash
npm run desktop:install           # once: downloads Electron into desktop/ (it is not a dependency of the main app)
npm run desktop                   # opens the window
```

Closing the window hides it to the tray; use the tray menu to quit. The window can only show the Wire's own room.
Links to other sites open in your browser (https only). The tray menu can also stop or restart the Wire, and when the Wire is offline the Ops Room header shows a
"Restart the Wire" button (desktop app only; in a browser, start it again with `argent`). The button starts a Wire that
is down and reloads the room; it never stops a running one (the tray item does that). If the app cannot stop a Wire it
did not start, or could not start it again (no Node), it keeps using that one.

Logging in and out (the Accounts panel) works better in the app: if the Ops Room terminal is off (no `node-pty`) or
full, the login or logout opens in a terminal window of your own instead of asking you to copy the command; the card
updates by itself when it is done; you get a desktop notification when it finishes while you are elsewhere; and if
Claude Code gets logged out behind your back (an expired login, a logout in another terminal), the app tells you,
because new agent sessions cannot start until you log in again. The tray menu has an Accounts item.

### The installable app (no Node needed)

`npm run desktop:dist` builds an installer for the OS you run it on (an NSIS `.exe` on Windows, a `.dmg` on macOS, an
AppImage on Linux) into `desktop/dist/`. `npm run desktop:pack` builds just the unpacked app folder, which is faster.
The installed app is self-contained:

- It keeps its code in a real folder, `~/argent-safehouse`, which is where Claude Code's hooks and the agents already
  look. Updating the app updates that folder. Your dossier, token, logs and todo list live in the same folder and are
  never touched by an update; missing dossier files are added from clean templates and never overwrite yours.
- It ships its own Node. The Wire and the Claude Code hooks run on it, so the computer needs no Node.js.
- On first run it asks before touching `~/.claude`, and can show what it would change first (the installer backs up
  `settings.json` and `CLAUDE.md`).
- It refuses to run over a git checkout or a link at `~/argent-safehouse` (a development install): your files are left alone.

Build notes: run the build on the OS you are building for (the runtime and `node-pty` are native). The runtime is the Node
that runs the build. The installer is unsigned, so Windows SmartScreen will warn on first run ("More info" → "Run anyway");
code signing needs a certificate. On Windows, if electron-builder fails extracting `winCodeSign`, turn on Developer Mode
(or run the build once from an elevated terminal). The tray icon and installer icon are placeholders (`desktop/icon.png`,
`desktop/build/icon.png`).

## Troubleshooting

Start with **`argent doctor`** (or `npm run doctor` in the Argent folder). It checks Node (20+), Claude Code, git,
on macOS and Linux also bash and curl (on Windows the hooks run through Node, so they are not checked), the hook
token, the hooks, the `~/argent-safehouse` link and the terminal tabs, and notes whether the Wire is running. Each
check is marked ✓ or ✗ (or a warning for the optional terminal tabs), with the fix for every ✗. It changes nothing.

- **Terminal tabs are off.** They need `node-pty`, an optional native module. The Ops Room and the Wire both show the
  reason and the command to run: `npm install node-pty` if it is missing, `npm rebuild node-pty` after you upgrade
  Node. If npm cannot build it on your machine, everything except the terminal tabs still works.
- **My sessions do not show up.** Restart the session after installing. Claude Code only runs hooks in a folder you
  have trusted, so answer its trust prompt.
- **Port 7717 is busy.** Another Wire is probably running already. To use another port, set `ARGENT_PORT` (for example `ARGENT_PORT=8123 npm start`; PowerShell: `$env:ARGENT_PORT=8123; npm start`, Windows only). `argent` uses the same variable. The installer writes the port into `~/.claude/settings.json` (`env.ARGENT_PORT`) for the hooks: an existing value there wins, then the `ARGENT_PORT` of the shell you run it in, then 7717 (a value that is not an integer from 1 to 65535 is ignored with a note). Its closing message prints the port it wrote and, for any port but 7717, the `ARGENT_PORT=<port> npm start` command: the Wire reads the port from the shell that starts it, not from `settings.json`. To change it later, edit that entry.

## The Dossier (the shared memory)

The installer adds a short **Standing Orders** block to `~/.claude/CLAUDE.md` that imports `rules.md`, `roster.md`,
`boss-profile.md` and `lessons.md`. That is how every session and every operative reads
the same rules. The steps the Handler follows (the "Mission protocol" and "Standard mission flow") are written there,
in plain words you can change.

| File | Holds | Who writes |
|---|---|---|
| `rules.md` | How we work: coding, Clearance, reporting, the Mission protocol | You / Handler |
| `lessons.md` | Rules learned from mistakes, read by every agent | Handler |
| `roster.md` | Operatives, their personas, lanes and tools; the standard mission flow | You / Handler |
| `skills.md` | Which skill goes to which agent | You |
| `design.md` | The Ops Room design system | You / Chameleon |
| `decisions.md` | Lasting project choices, append-only | Handler |
| `boss-log.md`, `boss-profile.md` | How you decide (**Handler only**) | Handler |
| `mistakes-log.md` | What went wrong and why | Handler |
| `projects/<name>/project.md` | What the project is | You (the Handler drafts it) |
| `projects/<name>/board.md` | The Mission Board | You / Handler / Case Officer (status only) |
| `projects/<name>/state.md` | Where the sessions are now | Handler |
| `projects/<name>/missions/M-NNN.md` | One file per mission | Case Officer |

## Lobby news

The Wire fetches headlines on a schedule and the agents on a break in the Lounge chat about them (three speech bubbles, written by Haiku through your own Claude login, or from templates when `ARGENT_NEWS_TALK=0`; the full lines go to the Wire ticker and the Tactical chat). A **News** button in the header opens the top stories (title, source, category and mood chip, age, link in a new tab); **Settings > Lobby news** (or the toggle inside the panel) turns the chat and the panel off, remembered in `localStorage` `argent.news`.

- **Sources** live in `wire/news-sources.json` (`name`, `category` world/tech/business/science/local, `type` rss/atom/hn, `url`, optional `weight`): BBC World, Guardian World, NPR, Ars Technica, The Verge, TechCrunch, Hacker News (official Firebase API, top 15), Philippine Inquirer and Philstar. Edit the file to change them. Feed URLs come only from this file, never from a request or from feed content.
- **Privacy: the Wire now makes outbound requests** to those publishers (https only, 8 s timeout, 1 MB cap, 3 redirects at most, no cookies, User-Agent `argent-safehouse-news`, nothing about you or your sessions). Stories are kept in memory only. Set `ARGENT_NEWS=0` and it makes none.
- **Privacy: Resume reads Claude's local session files.** To offer Resume, the Wire reads the folder, last-activity time and session id (never any prompt text) from the session files Claude keeps under `~/.claude/projects`; nothing leaves your machine.
- `GET /news` returns `{enabled, updatedAt, items[]}` (top 12, with a heuristic `score` and `mood`: positive, tech, business, serious, general; stories with tragedy words are `serious` and get a sober chat). It is public (Host guard only, no token; `/stream` and `/roster` need same-origin plus the boss token, and `/stream` also accepts a one-use, 30 s ticket from `POST /stream/ticket`) and sends no CORS headers. `POST /news/refresh` needs the boss token and the Wire's own Origin, one per 30 s.
- Demo and replay sessions use a few canned stories and the Ops Room asks the network for nothing.

| Env | Default | Meaning |
|---|---|---|
| `ARGENT_NEWS` | on | `0` turns lobby news off: no fetching, `/news` answers `{enabled:false,items:[]}` |
| `ARGENT_NEWS_INTERVAL_MIN` | `20` | Minutes between polls (minimum 5) |
| `ARGENT_NEWS_TALK` | on | `0` stops the Claude-written chats (the Lounge then uses templates only) |
| `ARGENT_RELAY` | on | `0` in a process's environment makes `hooks/relay.mjs` and `hooks/relay.sh` forward nothing; the Wire sets it for its own Haiku call |

**Claude-written chats.** After each refresh the Wire makes one batched call to your own Claude CLI (Haiku, your Claude login, about one call per 20-minute refresh) to write the Lounge chats. **The headlines and short summaries (up to 200 characters each) of the top stories are sent to Anthropic** that way. The call runs locked down: no tools, no MCP, no settings, plugins or hooks, no session file, in an empty temp folder. Turn it off with `ARGENT_NEWS_TALK=0` (or `ARGENT_NEWS=0`).

## Honest limits

- **Learning is file-based.** The Handler is Claude Code following the Standing Orders. It learns by reading and
  writing the Dossier, so it is only as good as the cases recorded. The public release ships the Dossier as clean
  templates (the boss log, boss profile patterns, mistakes log, lessons and decisions hold no entries), so the
  Handler learns from *your* decisions only. It marks any reason it had to guess as its own reading.
- **Rules are instructions, guards are code.** Most of the flow (lanes, the Mission protocol, merge authority) is
  written rules the agents follow. Only the Clearance hook, the Case Officer's write guard, the permission rules and
  the tests enforce anything. That is why a rule broken twice gets a guard.
- **Patterns are slow on purpose.** The Handler needs three matching cases, none against, and the pattern's Auto set to
  `yes` before it decides anything alone (or you pin the pattern yourself), and it never does so for Clearance or strategic calls.
- **Merge authority is opt-in.** The shipped `rules.md` has no standing merge Clearance: every merge asks you until
  you add one.
- Subagents are expected to load the Dossier through the Standing Orders; confirm this on your Claude Code version.
- Built around Claude Code's hooks and subagents. Other tools are not supported beyond an optional `AGENTS.md` export
  and mission handoff packets (`argent mission handoff`), which carry the rules as text but not the hooks.
- The Comms Hub runs up to 4 Handlers at once, and the terminal tabs need the optional `node-pty`.

## Learn more

- [Technical reference](docs/REFERENCE.md): Wire endpoints, the Ops Room, the boss inbox, the Mission Board and
  mission CLIs, settings and agent skills
- [Publishing checklist](docs/PUBLISHING.md): how a clean public snapshot is made (`npm run snapshot`) and what it
  leaves out, so private Dossier files never reach a remote
- [Security policy](SECURITY.md) and [Contributing](CONTRIBUTING.md)
- [Changelog](CHANGELOG.md)
- Tests: `npm test` (the script globs `tests/*.test.mjs`)

## License

MIT. Free to use, change and share. See [LICENSE](LICENSE).
