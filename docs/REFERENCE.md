# Argent Safehouse: Technical reference

The pitch and quick start are in the [README](../README.md). This is the full reference: Wire endpoints, the Ops Room
and Tactical room, the boss inbox, settings and agent skills. Paths below are relative to the repo root.

A lightweight, local-first headquarters for a team of Claude Code agents, shown as a 2D spy office.
You are the **Handler's boss**. The main session is the **Handler**, subagents are **Operatives**, and the office is the **Ops Room**.

Full design: [.plans/Blueprint-plan.md](.plans/Blueprint-plan.md). Decisions: [dossier/decisions.md](dossier/decisions.md).

## Quick start

```bash
npm test                 # the whole suite: redaction, clearance, map, state machine, installer, UI logic
npm start                # The Wire on http://127.0.0.1:7717 (serves the Ops Room)
npm run replay           # in a second terminal: replay the demo dead drop through the Wire
```

Or open `http://127.0.0.1:7717/?demo` (or press **▶ Demo**) to play the demo in that tab only.

To connect real Claude Code sessions:

```bash
node bin/install.mjs --dry-run   # see what would change
npm run install-hooks            # do it (backs up ~/.claude/settings.json and CLAUDE.md first)
```

It is idempotent and merges with what you have. `npm run uninstall-hooks` removes the hooks, env and Standing Orders block.
Restart running Claude Code sessions after installing.

## What's here

| Path | What it is |
|---|---|
| `wire/server.mjs` | **The Wire**: zero-dependency event hub. Redacts, writes dead drops (`logs/`), streams SSE, serves the Ops Room, `GET /roster` |
| `wire/redact.mjs` | All hook-payload parsing in one place. No file contents, prompts or full commands leave it |
| `wire/replay.mjs` | Replays a dead drop (`.jsonl`) into a running Wire |
| `hooks/relay.mjs` / `relay.sh` | Forwards each hook event to the Wire. Registered `async`, never blocks or fails the agent |
| `hooks/work.mjs` | Work Registry hook: briefing, branch-change note, auto checkpoints. Fail-soft, never blocks (see "Work Registry hooks") |
| `hooks/clearance.mjs` | Blocking PreToolUse guard for Bash/PowerShell (`rm -rf`, force push, `curl \| sh`, `reset --hard`…) |
| `ops-room/` | The office: `map.json` (floor plan), `world.js` (grid + BFS), `state.js` (events → characters), `render.js` (2D pixel art), `render3d.js` (optional 3D view), `main.js` |
| `dossier/` | Shared markdown memory: rules, roster, append-only decisions, per-project `state.md`, the Handler-only boss log (`boss-log.md` cases, `boss-profile.md` learned patterns), and the mistakes log (`mistakes-log.md` incidents, `lessons.md` rules every agent reads) |
| `agents/` | The eight operatives (nine with the Handler, King (Sovereign), the main session): Victor K (Atlas), Cartographer; Loid (Cipher), Forger; Nightshade (Mirage), Chameleon; Vance J (Prism), Projectionist; Adrian Locke (Sentinel), Tracker; Ethan (Ghost), Sweeper; Kaori (Origami), Counterintel; James B (Regent), Case Officer. The persona names are display text only: role IDs (`forger`, `case-officer`, ...) stay the names in code, files, subagent types and branches |
| `bin/todo.mjs` / `handler-todo.json` | The Handler's to-do list: `@handler` messages in the Ops Room chat land in the Kanban New Missions column; add or finish items from the shell with `npm run todo -- add "text"`. See `docs/handler-todo.md` |
| `standing-orders.md` | The block the installer puts in `~/.claude/CLAUDE.md` |
| `bin/` | `cover.sh` / `burn.sh` (worktrees), `briefing.sh` (Morning Briefing), `sync-agents.sh` (Codex `AGENTS.md`), `install.mjs` |

## The Ops Room

The floor plan follows the reference office render:

| Room | Zone | Who goes there |
|---|---|---|
| Glass conference room | **Tactical Operations Room** (zone id `briefing`) | Handler when delegating (`Task`/`Agent`); new operatives spawn here |
| Glass meeting room | **Lab** | Anyone running tests or lint |
| Desk pods (3 × 8 seats) | **Ops Floor** | Each session's Handler gets a pod; its operatives sit beside it |
| Wall cabinets | **Vault** | Any tool touching `dossier/` |
| Reception, next to the elevators | **Clearance Desk** | `Notification` (needs your input or permission); beacon pulses, header badge lights up |
| Low cabinet + shredder, lower right | **Shredder** | `PreCompact` |
| Four horizontal lanes beside the Shredder | **Range** | Idle Handlers throw shuriken and kunai (`ops-room/range.js`) |
| Separate walled room, lower middle (doors: lobby, and two on the Ops Floor side) | **Pickleball** | Busy office: two Handlers on a break, idle for the Range threshold, play 1v1 for 60 to 120 s, then the court rests 30 s (`ops-room/court.js`); a new event takes the player off the court, an idle office ends the match; the gear checkbox **Training Range and pickleball** switches the 1v1 games (and the Range) off. Idle office: the seven residents play 2v2 (`ops-room/life.js`, under **Office life**). One ball, charcoal net with a gold band |
| Lounge / Canteen | Break | `Stop` (mission complete) |
| Elevators | **Entrance** | Arrivals and departures |

**Tactical Operations Room.** The old Briefing Room is now the Tactical Operations Room (zone id `briefing`). It also has its own 3D scene: the Handler and the session's live operatives sit around a table and talk to a holographic AI orb (glowing cyan wireframe sphere, rings, speech waveform, particles; all procedural). Each operative has a senior title (Forger = Sr. Programmer, Counterintel = Sr. Security Officer, Cartographer = Sr. Recon Analyst, Sweeper = QA Lead, Chameleon = Sr. Designer, Tracker = Sr. Debugger, others "Sr. <Codename>"). The agent with the latest event speaks: its speech bubble shows and the orb pulses; otherwise the orb hums. `prefers-reduced-motion` keeps the scene still (brightness only).

- **Pages:** the primary navigation (Command, Projects, Missions, Agents, Inbox, gear = Settings) keeps the page in the URL hash (`ops-room/nav-state.js`, `nav-ui.js`). Command is the default: the Office panel (2D / 3D / HD-3D on the right of its head), the report panel under it (counts, Action required, Blockers, Important activity, and the closed **Technical activity** list that holds the Wire ticker) and the **Briefing** tab. The briefing is built by the pure `ops-room/report-state.js` from the Dossier read routes (polled by `dossier-feed.js`) and the live Wire; what it cannot read it calls unknown. Projects lists the projects, each with its Mission Board, and has **Branches and handoffs** (Work Registry). **Missions** groups every project's mission files: Active (ACTIVE, VERIFYING), Waiting (PLANNED, INTERRUPTED), Blocked (BLOCKED), Completed (COMPLETED, ABANDONED); a mission opens at `#missions/<project>/<M-NNN>` with the Mission Board's mission detail and checkpoint form, and **Live board** (`#missions/live`) holds the Kanban. **Agents** has a card per agent (status, the open missions and tasks whose files name it, its live sessions, latest report, closed technical activity; a live session is never matched to a mission) above the Roster and team control. Owners count only when the written owner is the agent's name; task owners come from at most 12 open mission files, read while Agents is shown. **Inbox** has Action required (Clearance waiting, open operative issues), Decision (recorded blockers, of any project, whose text names the boss) and Information (operative reports, completed missions, other blockers); Action required plus Decision is the number on the nav tab and under Command. Settings has General, Agents, Appearance, Notifications (the one sound is for Clearance), Integrations / Accounts, Wire, and Developer (Demo, News).
- **Enter / leave:** click the conference table, or press **T** on Command; the door button or **Esc** leaves. Works from 2D and 3D. `?view=tactical` opens it directly. If WebGL or three.js is unavailable you get the usual notice and stay in the office.
- **Auto-enter:** when a Handler delegates (`Task`/`Agent`) the page switches to the room, focused on that Handler. It brings Command forward first. Turn it off in Settings (**Auto-enter Tactical Ops when a Handler delegates**, remembered per browser, default on). If you leave by hand, the rest of that delegation does not pull you back; a new one may. With several sessions, a switcher in the room's top-left picks which Handler to watch (picking one stops it following delegations).
- **See it:** press **▶ Demo** (the demo delegates about 5 s in) or open `?demo`. The office stops rendering while you are in the room.
- **Group chat:** every seated agent shows its last 3 messages as translucent holo-glass cards above its head (newest at the bottom, older ones fade, long text wrapped and cut at about 140 characters, neighbours staggered so they do not overlap). The latest speaker's card glows. An operative that reports back stays seated until you deploy it (see below).
- **Transcript:** a collapsible panel on the **left** (open on wide stages, collapsed under about 1000px, a bottom sheet on narrow screens; the **Transcript** button in the room's top-left) lists the session's messages in time order with codename and title. When it is open beside the table, the 3D view shifts right so it does not cover the seats.
- **Composer and Send:** the box at the bottom takes `@mentions`. Typing `@` opens a suggestion list (the Handler is always there, plus the operatives at the table, each with its senior title); it filters as you type (`@for` finds forger), works with arrow keys, Enter/Tab, click and Esc, and is a labelled ARIA combobox. Several mentions are allowed. **Send** posts the message to the Wire inbox (`POST /inbox` with the boss token the Wire puts in the page's `argent-boss` meta tag): one mentioned operative gets the plain text, anything else goes to the Handler as `Ask the forger and sweeper operatives to: ...`. It is delivered to the session on its next turn; your bubble shows `…` while sending, `✓` once the Wire queued it and `✓✓` once delivered. If the inbox is offline (404, 401, network, no token) the same prompt is copied to the clipboard instead (toast "Inbox offline, copied instead"; a small box appears if the clipboard is blocked). Your message always shows from a "YOU" marker at the table edge. Message text is always inserted as text, never as HTML.
- **Table and camera:** a solid round wooden conference table on a pedestal, with a thin cyan strip along its edge, a small projector puck in the middle (the orb floats above it on a light cone) and a chair at every seat, facing the table. **Hold the right mouse button and drag** to orbit (limited pitch and yaw, eased); left-click selects. **0** or **Home**, or the **Reset view** button, brings the camera back. The context menu is off on the stage.
- **Stay until dismissed:** while the room is open an agent that joined never leaves on its own, not even after it reports back (it stays seated, marked "reported back"). Click an agent for a small menu (**Details**, **Dismiss**), or use **Dismiss all reported** in the room's top bar. Dismiss is a view-layer flag (stored as `deployed` in `localStorage` `argent.deployed`, a name kept from before the rename): it does not change real agent state, and the office view behaves as before.
- **Chat bubble details:** click a chat card to open the detail card (holo-glass): the agent's full report text, **Issues** and **Concerns**, its timeline, **Dismiss** and **Close**. The Wire may send `report`, `issues` and `concerns` on `SubagentStop` (or `PostToolUse` of `Agent`/`Task`); with none, the card says "No report text on the Wire". If only a report arrives, lists headed `Issues:` / `Concerns:` in it are shown as the two sections.
- **Kanban:** the **Missions** page shows the live board: New Missions, Deployed, Needs Clearance, Reported back, Completed. One card per operative mission (codename, senior title, mission text, project, elapsed time, status chip). Cards move on their own from hook events; Dismissed is set by your Dismiss (it means "I have seen this report", nothing is shipped or sent). Every card is a button (Tab, Enter) that opens the same detail card; on narrow screens the columns scroll sideways inside the board. Esc closes the detail card; on Command it then leaves the room.
- **Code:** `ops-room/tactical.js` (scene), `tactical-ui.js` / `tactical-detail.js` / `kanban-ui.js` (DOM) and the pure, tested modules `tactical-state.js`, `tactical-chat.js`, `tactical-compose.js`, `tactical-kanban.js` (board, deploy and meeting rules, report parsing) and `tactical-inbox.js` (send decision, delivery ticks); tests in `tests/tactical*.test.mjs`. `ops-room/demo.jsonl` carries sample reports, issues and concerns.

**2D, 3D or HD-3D.** The Ops Room opens in HD-3D the first time (a stored **2D** or **3D** choice, or `?view=`, still wins). The header switch has three views of the same floor plan: **2D** (the flat pixel map), **3D** (the diorama: a low-poly office, the same pixel agents as sprites, lighting by time of day, exactly as before) and **HD-3D** (a detailed spy-toned office with low-poly figures for the Handler, the operatives and the residents; it draws only when something changes). The Tactical Operations Room follows the view: in HD-3D the seated Handler and operatives are the same low-poly figures, in a spy-palette room (charcoal, navy, slate, silver, a little gold; the globe stays amber); in 2D and 3D they stay pixel sprites in the cyan control room. In HD-3D the zoom goes far enough to see a face; **double-click an agent** (or select one and press `F`) to fly to a face-level close-up, and **Home** (`0`) returns to the default view. `?view=2d`, `?view=3d` or `?view=hd3d` pick the view; the choice is remembered. If WebGL or a module cannot load, either 3D view falls back to 2D with a notice.

| 3D camera | Mouse | Touch | Keys / buttons |
|---|---|---|---|
| Pan | Left-drag (a little at 1×, more when zoomed) | Two-finger drag | |
| Rotate and tilt | Right-drag or Shift+left-drag | One-finger drag | `Q` / `E` turn 90° (⟲ ⟳) |
| Zoom (3D: 1×–2.5×, never very close; HD-3D: up to a face close-up) | Wheel, toward the pointer | Pinch | `+` / `−` |
| Face close-up (HD-3D) | Double-click an agent or its name | | `F` for the selected agent |
| Reset | | | `0` (⌂) |

Tilt is limited so you can't look from below the floor or straight down, and panning stops at the office walls. Outer walls facing the camera are cut low, so you can always see in. The camera angle is remembered per browser. The flat 2D map is lighter for weak machines and is also used automatically if 3D can't load. 3D loads three.js on demand from a pinned CDN build; for fully offline use, put `three.module.min.js` (three@0.170.0) in `ops-room/vendor/`. Add `?stats` to see fps, memory, draw calls and triangles; the budget is in the blueprint (5.8b).

Hover a character for its state, target, mission timer and Cover branch. Click a roster row to highlight it.
Silence for 30 minutes dims the desk (💤). Sessions silent for 6 hours drop off.

## Wire: reports and the boss inbox

**Final reports.** For `SubagentStop` and for `PostToolUse` of the `Agent`/`Task` tool, the Wire keeps the operative's final message as `report` (from `last_assistant_message`; for `Agent`/`Task` the `tool_response.content[]` text; a subagent's `SubagentHandback` call, `tool_input.message`, wins over its closing text), plus `issues` and `concerns` pulled out of it (lines under headings or prefixes such as *Not verified / Risk / Blocked / TODO* and *Concern / Caveat / Note / Open question*). Everything is secret-masked (tokens, keys, `password=`, bearer, long random strings, private key blocks), the report is capped at 4000 chars, the lists at 10 items of 200 chars. Reports live **in memory only**: they are stripped from the dead drop (they are written to disk only if `ARGENT_RAW=1` is already on).

**Boss inbox.** The Ops Room's Send can deliver a message to a session:

- The Wire serves `index.html` with `<meta name="argent-boss" content="...">` injected at serve time (`Cache-Control: no-store`; the file on disk is untouched). The token is random per Wire start, or `ARGENT_BOSS_TOKEN`. It is not the hook token.
- `POST /inbox` `{session, to, text}` needs the `X-Argent-Boss` header and an `Origin` of the Wire itself (`http://localhost:<port>` or `http://127.0.0.1:<port>`), `Content-Type: application/json`, a body of at most 4 KB, `text` 1-2000 chars, `to` matching `^[\w-]{1,40}$`, a live session, and at most about 10 requests a minute. It answers `{id}` and broadcasts `{event:'inbox_queued', session, id, to}` (never the text). Queue: memory only, 20 per session, oldest dropped.
- `GET /inbox/next?session=...` (hook token) pops a session's pending messages; `POST /inbox/delivered` (hook token) makes the Wire broadcast `{event:'inbox_delivered', session, id}`.
- `hooks/inbox.mjs` is the only way a message reaches a session. It runs on `UserPromptSubmit` and `Stop` only, and ignores hooks fired by operatives (payloads with `agent_id`/`agent_type`), so the queue belongs to the Handler. On `UserPromptSubmit` it returns `additionalContext`; on `Stop` it returns `{decision:'block', reason}` (never when `stop_hook_active` is true). The text is framed as a message from the boss, tells the Handler to relay it if it is addressed to an operative, and is stripped of control characters and capped. It fails silent if the Wire is down (about 300 ms timeout). `node bin/install.mjs` registers it (blocking, `timeout: 2`) next to the relay; re-running is idempotent (it also removes the older `PostToolUse` registration and only ever removes its own hook entries).

**Accepted residual risks.** Any local process can read the boss token from `GET /` and so post to the inbox. `/inbox/next` removes messages before the hook acks, so a message is lost if the hook dies between the two. `/events` now refuses everything while no hook token is configured.

## Work Registry: Wire routes and audit

Tasks, branches and checkpoints live in `~/.argent/projects/<project>/` (`ARGENT_WORK_HOME` moves it), not in a Claude account. `bin/work.mjs` and the Wire read the same code (`wire/work-registry.mjs`, `wire/git-facts.mjs`, `wire/work-audit.mjs`); the routes are in `wire/work-routes.mjs`, hooked into `server.mjs` by one line. Git is the authority: branch tips, merge state and dirty files are read live, never trusted from a file.

**Guards (every route).** Host check, `X-Argent-Boss` token, and a same-origin proof: `Origin` of the Wire on POST, `Origin` or `Sec-Fetch-Site: same-origin` on GET. POST also needs `Content-Type: application/json`, a JSON object body (send `{}` when there is nothing to say) of at most 16 KB, and is limited to 60 a minute (`ARGENT_WORK_RATE`). Answers carry `Cache-Control: no-store`. A project id is lowercase letters, digits and dashes; a task id looks like `ARG-001`; anything else is 400. Error bodies are `{error, message?}`; paths of the store are never in them.

| Route | What it does |
|---|---|
| `GET /work/projects` | `{projects:[{id, name, prefix, repoPath, defaultBranch, lastActivity}]}`. A corrupt project is left out |
| `GET /work/<project>` | `{project, tasks[], problems[], branches[], unregistered[], audit, gitError?}`. `branches` are the registered links plus live facts: `exists`, `tip`, `verdict` (`merged`, `merged-rebased`, `merged-squash-probable`, `unmerged`, `unknown`), and `checkedOut {folder, dirty, ahead, behind}` when a worktree has it. Cached 3 s; any POST clears the cache |
| `GET /work/<project>/audit` | the audit alone: `{findings:[{id, rule, severity, taskId?, branch?, message, suggest}], summary:{error, warn, info, total}, gitError?}` |
| `GET /work/<project>/tasks/<id>` | `{task, branches[], latestHandoff, handoffs[]}` (the 10 newest handoffs, summary only) |
| `POST /work/projects` | `{name, repoPath, id?, prefix?, defaultBranch?}`. `repoPath` must be absolute, an existing folder with `.git`. 409 if the id or prefix is taken |
| `POST /work/<project>/tasks/<id>` | update `title, objective, description, kind, priority, nextAction` and add to `acceptance, completed, remaining, blockers`. Status is not an update field |
| `POST /work/<project>/tasks/<id>/status` | `{status, reason?, supersededBy?, reopen?}`. Same transition rules as the CLI; `MERGED` is refused (409): only verify sets it |
| `POST /work/<project>/tasks/<id>/verify` | asks Git. `{outcome, changed, task, branches[]}`; may move a task to MERGED (certain) or REVIEW_READY (probable squash) |
| `POST /work/<project>/checkpoint` | `{taskId?, branch?, sessionId?, accountHint?, objective?, completed?, incomplete?, blockers?, decisions?, tests?, nextAction?, source?}`. Never takes a folder: Git facts come from the registered repo |
| `POST /work/<project>/adopt` | `{branch, taskId?, title?, target?, reason?}`: links an existing Git branch to a task, or creates one |

**wc bridge (hook token).** Three routes for the work-continuity plugin (`wc`), in `wire/work-bridge.mjs`. They use the hook token (header `x-argent-token`, constant-time compare), not the boss token, and need no Origin (wc is not a browser). The hook token opens nothing else under `/work`, and the boss token does not open these. Same 16 KB body cap and 60 per minute rate as the other POSTs, in a separate window. Every write goes through the registry core (`newTask`, `linkBranch`, `setStatus`, `checkpoint`); the bridge never registers a project, never takes a folder, and never sets MERGED, ABANDONED or SUPERSEDED. An unauthenticated call is 401 before anything is read.

| Route | What it does |
|---|---|
| `GET /work/capabilities` | `{workRegistry:true, registry:true, bridge:"wc", version:1, routes[], limits:{bodyBytes, perMinute}, checkpointSource}`. wc's probe: without it wc reports "Argent Work Registry unavailable" |
| `POST /work/tasks` | wc fields `{project, title, branch?, objective?, id?, status?}`. `project` is an Argent project id, or `<id>-<8 hex>` (wc's key); an unregistered project is 404. `status`: planned, active, paused, blocked, review-ready (default active; merged, abandoned, superseded are 400). Answers `{id, projectId, title, status, existed}`; `id` is the Argent id (ARG-001) and wc keeps it. wc's own `id` is stored as the task's `external`, so a retry (wc reconcile), or a branch that already has a task, returns the same task with `existed:true` |
| `POST /work/tasks/<id>/checkpoint` | `<id>` is an Argent id or the wc id. Body is wc's checkpoint record: `projectKey` (or `project`), `kind` (`auto` default, or `manual`), `session`, `git.branch` (else the task's linked branch), `completed`, `remaining` (stored as `incomplete`), `blockers`, `decisions` (strings), `tests {executed, passed, failed}` (stored as command/result), `nextAction`. Other fields (`summary`, `files`, `context`, `git` facts, diff) are ignored: Git facts come from the registered repo. `kind` `auto` stores Git facts only and never touches the task; only `manual` writes the narrative, and `manual` is **off by default**: set `ARGENT_WC_MANUAL=1` on the Wire to allow it. Without it a manual request is refused with 403 `manual off` and nothing is stored (wc keeps it local and flags it). `GET /work/capabilities` shows the state as `checkpointSource.manual`. The caller's `session` is always stored as `wc-<session>` (letters, digits, dot, dash, underscore, max 60), so it cannot pose as `wire`, `cli` or `verify` in the `by` fields. Answers `{ok, taskId, projectId, source, handoff:{at, branch, sessionId}}` |

Bridge checks: types, lengths (title 200, text 2000, 50 list items of 500), branch name by `validBranch`, ids and project keys must match `[A-Za-z0-9][\w.-]{0,63}` with no backslash, drive letter or UNC prefix. Project ids `capabilities` and `tasks` are reserved, like `projects`, in the Wire route and in the registry itself (CLI too). Branch duplicates use the registry's own case rule (Feat/x equals feat/x on Windows). If linking the branch fails, the new task is closed (ABANDONED, reason "wc bridge: could not link the branch") and a retry starts clean; a task found without its branch is linked on retry. Creates run synchronously, so concurrent calls to one Wire never interleave. The bridge only touches tasks it created: a create is matched by the task's `external` equal to the wc `id` sent (a live task beats an abandoned one), and an `id` in Argent form that names any other task is 404 with no repair and no link; a checkpoint may name the wc id or the Argent id, but only for a task that has an `external`, so a boss- or CLI-created task answers 404. wc sends no repo path, so the project is matched by key only. Unexpected errors are logged with `ARGENT_DEBUG`; registered repo folders are replaced by `<repo>` in error text. A wc checkpoint larger than 16 KB (a very dirty tree) is 413: wc keeps it locally and flags it for reconcile.

Status codes: 400 invalid input, 401 boss token (hook token on the bridge), 403 origin, 404 unknown project/task/branch, 409 refused by a rule or a corrupt file (`error: "corrupt"`; writes are refused until `node bin/work.mjs recover` restores the `.bak`), 413 body over 16 KB, 415 not JSON, 429 slow down, 502 Git failed. A corrupt or unreadable store never stops the Wire.

**Audit rules** (`node bin/work.mjs audit`, never changes anything; each finding carries a suggested command for a person to run): A1 branch without a task (warn), A2 open task whose branch is gone (warn), A3 branch merged but task not MERGED (warn; info when the branch was never seen with work of its own), A4 REVIEW_READY with an unmerged branch (warn) or a closed task whose branch still exists unmerged (info), A5 task MERGED but Git says unmerged (error), A6 ACTIVE with no activity for `staleDays` (warn), A7 several branches on a task without a reason (warn), A8 branch not named `<kind>/<task-id>-slug` (info), A9 ACTIVE task with uncommitted files and a handoff older than HEAD (warn), A10 branch history rewritten since the last checkpoint (warn), A0 an unreadable task file (error). Git trouble skips the Git rules and sets `gitError`.

**Known limits.** Git runs synchronously inside the Wire process (5 s per call, cached 3 s), so a slow or huge repo can stall the Wire for the length of a view. `GET /work/<project>` and `/audit` share a 3 s cache (any POST clears it) and probe at most 40 branches. A drawer must not poll faster than every 10 s. Branch names that are not plain (shell metacharacters) are never put into a suggested command: the finding says to rename the branch and carries `unsafeName: true`. Registration refuses network paths (UNC, `\\?\`) and stores the resolved real path. Text fields in answers have the store path replaced by `<work store>`. The boss page has no route to create a task (use the CLI or adopt a branch); only the wc bridge can, with the hook token. The relay hook does not call these routes: hooks use the store directly (Phase 2).

## Accounts: login inside the Ops Room

The Accounts panel shows the Claude Code and Codex login state (from each CLI's own status command; credential files are never read). **Log in / Log out** open a tab in the Ops Room's own terminal panel instead of an external window, so you can paste the OAuth code or API key there. The Wire runs only fixed commands from a frozen table (`wire/accounts.mjs`), starts the resolved CLI directly (no PowerShell policy in the way, real exit codes), and refreshes the card by itself when the tab's process exits. The terminal always comes first: an external window opens only when the Wire has no console at all; if the terminal cannot start the command, the card shows the command to copy. The status refreshes automatically: every 10 s while the panel is open (paused when the page is hidden, and again on focus), and quickly (1 to 10 s steps) after a login or logout until the card shows the expected state, with "Checking…" meanwhile. Refresh always forces a fresh read.

When a card is not connected it offers a choice: **Use my subscription** (`claude auth login --claudeai`, `codex login`) or **Use API credits** (`claude auth login --console`, `codex login --with-api-key`; paste the key in the terminal). Keystrokes are relayed to the pty and never logged; a finished login tab drops its scrollback. Four terminal tabs is the limit: a finished login tab is replaced automatically when a new tab is needed.

## The `argent` command

`argent` (or `argent here`, or `argent <path>`; `--no-open` skips the browser, `--help` prints usage) is `bin/argent.mjs`, installed on PATH by `npm link` (the installer runs it; `--no-link` skips it; fallback `node bin/argent.mjs`). It:

1. checks the folder (an existing local directory, `normalizeFolder`);
2. probes the Wire (`GET /news` on `ARGENT_PORT`, default 7717) and starts it hidden only if it is down (the same code as `bin/launch.mjs`);
3. reads the hook token (`ARGENT_TOKEN`, else `.argent-token` in the app folder) and calls `POST /projects/connect {path}`;
4. opens `http://127.0.0.1:<port>/?project=<tab id>`; the page selects that project and drops the parameter.

Exit code 0 is ok; 1 is a bad folder, no token, a Wire that will not start or is unreachable, or a refusal.

**`POST /projects/connect`** takes the hook token only (not the boss token), `Content-Type: application/json`, a body of at most 4 KB with a string `path`, no `Origin` header (a browser is refused), and at most 10 calls a minute (counted after the token check). The Wire re-validates the folder, adds it (the same folder in another case is the same tab), and starts its Handler unless it already runs. It answers `{ok, tab:{id}, started}` or an error (`not a directory`, `max handlers`, `claude not found`, 503 when the console is off). Because it can start a process, the hook token is the gate: treat `.argent-token` like a password.

**New session pop-up.** Chat tab, **+ Add**, **New session** opens a dialog (`ops-room/new-session.js`): up to 12 recent folders (one click adds the folder and starts its Handler), the `argent` command with a Copy button, the not-installed fallback `node "<app>\bin\argent.mjs"`, a short note on why the page cannot open Windows folders itself, and a typed-path field. There is no native folder dialog any more (the old `pick_folder` action answers `unknown action`). The folders come from `GET /console/recent-folders` (boss token, same-origin like `/console/recents`): one entry per folder, `{folder, lastActive}` only (no session id, no prompt text), read from the same narrow `~/.claude/projects` scan as Resume, plus the app folder for the fallback command.

## Mission Board

Each project's work list is `dossier/projects/<project>/board.md` (format: "board.md: the Mission Board" in `dossier/rules.md`). `argent board <verb>` (`bin/board.mjs`, or `node bin/board.mjs <verb>`) edits it through `bin/board-lib.mjs`, so it only rewrites the lines it changes. The board is picked by `--file <path>`, else `--project <name>` (any case), else the project whose folder name matches the current folder (`ARGENT SAFEHOUSE` finds `argent-safehouse`).

| Verb | Example |
|---|---|
| `show [--phase N] [--status S]` | `argent board show --status READY` |
| `add-phase <name>` | `argent board add-phase Upkeep` |
| `add <phase> <title> [--priority P] [--depends ID,ID] [--parent ID] [--status S] [--note TEXT]` | `argent board add 2 Fix the login banner --priority high` |
| `edit <id> <title>` | `argent board edit ARG-014 Fix stale test counts` |
| `move <id> [--phase N] [--index I]` (I counts from 1) | `argent board move ARG-015 --phase 1 --index 1` |
| `status <id> <STATUS>` | `argent board status ARG-004 IN_PROGRESS` |
| `done <id> [--evidence TEXT]` | `argent board done ARG-004 --evidence "npm test green, merged abc123"` |
| `reopen <id> [--reason TEXT]` | `argent board reopen ARG-004 --reason "regressed"` (new work is usually a follow-up) |
| `priority <id> <P>` | `argent board priority ARG-013 low` |
| `note <id> <text>` | `argent board note ARG-013 seven since Projectionist` |
| `follow-up <id> <title> [--priority P]` | `argent board follow-up ARG-003 Board CLI in the Ops Room` |

After a change it prints one line (with the new ID for `add` and `follow-up`); warnings go to stderr. Exit code 0 is ok, 1 a usage or board error (unknown ID, bad status), 2 no board found. A change holds a lock file (`.board.md.lock`, next to the board) from reading to writing, so the CLI and the Ops Room cannot overwrite each other; the CLI waits up to 5 s, and names a leftover lock (delete it once no other session is writing). It refuses to write if `board.md` changed while it was editing (run it again), and writes through a temp file and a rename; a read-only or locked board is reported as `board.md is read-only or in use`. The lock and safe write are in `bin/file-lock.mjs` (shared with `argent mission` and the Wire), the verbs in `bin/board-verbs.mjs`.

`-h` and `--help` mean help only before the verb; after it, `-h` is plain text and `--help` is an unknown option. Text that starts with `--` goes after a `--` separator, with any flags before the `--`: `argent board note ARG-001 -- --force was used`. Because `argent board` is this command, a folder named `board` opens with `argent ./board`.

**Editing the board by hand.** It is plain Markdown; edit it in any editor. Keep each item as `- [ ] ID — title` (`[x]` when done) and its metadata as `key: value` lines indented by two spaces. Never delete finished or cancelled items; new work after a done item is a new item with `parent:`. A new ID is one past the highest on the board. `argent board show` lists anything it could not read as warnings.

## Missions

A mission is the work on one or more board items, kept in one file: `dossier/projects/<project>/missions/M-NNN.md`. It outlives the session that started it: a context limit, a closed window or another account loses nothing that is written there. **The file alone must be enough to carry on**, so checkpoint after each finished step, not only at the end. A session can stop without warning.

`argent mission <verb>` (`bin/mission.mjs`, or `node bin/mission.mjs <verb>`) writes it through `bin/mission-lib.mjs`. The project is picked by `--dir <project folder>`, else `--project <name>` (any case), else the project whose folder name matches the current folder.

| Verb | Example |
|---|---|
| `new <title> [flags]` | `argent mission new Mission persistence --items ARG-007 --task "Write tests" --task "Write library" --next "Write the tests" --owner "forger, session A"` |
| `checkpoint <id> [flags]` | `argent mission checkpoint M-001 --task T-1=DONE --task T-2=IN_PROGRESS --current T-2 --done "Tests written" --dnr "Do not rewrite the tests" --next "Finish checkpoint()"` |
| `status [<id>]` | `argent mission status` (all missions) or `argent mission status M-001` |
| `resume <id> [--owner T]` | `argent mission resume M-001 --owner "forger, session B"` |
| `handoff <id>` | `argent mission handoff M-001` (see "Handing a mission" below) |
| `argent resume` | no ID: prints the resume brief of the one ACTIVE, INTERRUPTED or VERIFYING mission (see below) |

Flags marked + may be repeated. In PowerShell and Bash alike, put a value with spaces in double quotes.

- **`new`:** `--items ID,ID`, `--objective`, `--scope`+, `--constraint`+, `--accept`+, `--depends`+, `--agent`+, `--task`+, `--clearance`+, `--phase`, `--owner`, `--next`, `--provider`, `--environment`. It takes the next free number (mission files and the board's `mission:` lines are checked), never overwrites a file, warns about an item that is not on the board and prints the `mission:` line to add under the board item. It does not write `board.md`.
- **`checkpoint`:** `--status`, `--task T-n=STATE`+, `--add-task`+, `--current T-n|none`, `--phase`, `--owner`, `--provider`, `--environment`, `--done`+, `--remaining`+ (replaces the list), `--clear-remaining` (empties it once nothing is left; any `--remaining` in the same call is then the list), `--file-touched`+, `--evidence`+, `--dnr`+ (do not repeat), `--blocker`+, `--clear-blockers` (removes them; any `--blocker` in the same call is then added), `--next` (replaces it), `--note`. Each call also rewrites **Last checkpoint** (time, owner, note, or the state changes when there is no note) and **Updated**. One bad value and nothing is written.
- **`status`:** with no ID, one line per mission; with an ID, owner, current task, task states, blockers, next action, last checkpoint and warnings.
- **`resume`:** prints the whole record, **Next action**, **Do not repeat** and **Blockers** first, then the tasks (with the finished ones named as not to be redone), then the rest, hand-written sections, header lines and warnings included, and the **Checkpoint log** last. Without `--owner` it changes nothing. With `--owner` it also takes the mission over: the owner is recorded in **Owner history**, and PLANNED or INTERRUPTED become ACTIVE (BLOCKED and VERIFYING stay). It warns when the mission was ACTIVE under another owner: a session that stopped without warning looks the same as one still running, so check.

- **Execution fields (`--provider`, `--environment`):** optional, for where a mission runs. `--provider` is a lowercase slug (letters, digits, dash, at most 32 characters, for example `claude`, `codex`, `other`); `--environment` is one of `local`, `cloud`, `other`; anything else is refused with an error and nothing is written. `none` (as in `--current none`) removes a set field on `checkpoint`. Example: `--provider claude --environment local`. They are stored as header lines `**Provider:**` and `**Environment:**` beside the owner, set on `new` or changed by `checkpoint` (a change is named in the checkpoint note), and shown by `status <id>`, `resume` and `handoff`. A mission file without them (every older one) still loads, shows, resumes and hands off; `resume` and `handoff` print them as `(none)`, and `status <id>` leaves them out. They record where the work runs; they grant nothing and change no rule.
- **Slug (readable name beside the ID):** every mission has a slug made from its title, for example `exec-fields-resume` from "Exec fields + resume". `new` writes it as the header line `**Slug:**` after **Updated** and prints it: `created M-016 (exec-fields-resume)`. `status`, `resume` and `handoff` show it beside the ID (`M-016 (exec-fields-resume)`, and a `Slug:` line in the brief), and every verb that takes an `<id>` takes the slug instead: `argent mission status exec-fields-resume`. Rules: lowercase letters, digits and single dashes, at most 40 characters (cut at a whole word); a title with no letters or digits gives `mission`; a slug never looks like an ID (`m-016` becomes `mission-m-016`), so an ID and a slug can never be confused. It is unique in the project: a title whose slug is taken gets `-2`, `-3` and so on. It never changes: no verb rewrites it, and there is no rename. M-NNN stays the file name and the key; nothing that uses an ID changes. A mission file without a **Slug** line (every older one) gets its slug derived from its title each time it is read, with `-2`, `-3` when two titles collide (lower numbers keep the plain slug); the file is not changed. Only a written slug is stable: a derived one can change if the title is hand-edited or an older file becomes unreadable, so use the M-NNN ID in anything that must last. A hand-written **Slug** line equal to an earlier mission's slug is ignored for the later one, which gets a suffixed slug instead. Two `new` calls at the same moment with the same title could pick the same slug (a known limit). An unknown slug is "not found", exit 2, like an unknown ID.
- **`argent resume` (no ID):** looks at the project's missions (same `--project` / `--dir` rules) and, when exactly one is ACTIVE, INTERRUPTED or VERIFYING (work in flight), prints the same brief as `argent mission resume M-NNN` without `--owner`. It never writes: the owner, **Updated** and the logs stay as they are, so take the mission over afterwards with `argent mission resume M-NNN --owner "<agent, session>"`. Several candidates: it lists them on stderr and exits 1. None: it says so and exits 2, naming any BLOCKED mission. PLANNED, BLOCKED, COMPLETED and ABANDONED missions are not candidates (name them by ID); an unreadable file is skipped. A folder named `resume` opens with `argent ./resume`.

A value that starts with `--` is written as `--flag=value` (`--dnr="--force push"`). Because `argent mission` is this command, a folder named `mission` opens with `argent ./mission`. Exit code 0 is ok, 1 a usage or mission error, 2 project or mission not found.

**Mission states:** `PLANNED`, `ACTIVE`, `INTERRUPTED`, `BLOCKED`, `VERIFYING`, `COMPLETED`, `ABANDONED`.

**Project intelligence.** `argent intelligence [--project <name>] [--json]` (`bin/intelligence.mjs`, library `bin/intelligence-lib.mjs`) prints numbers computed on each run from `board.md` and `missions/M-NNN.md`: progress per phase and overall, blocked work, overdue work (open items whose missions show no activity for 14 days; the board has no due date), abandoned missions, recurring blockers, active agents (owners of ACTIVE missions), mission history and items done per week (last 4 weeks). Items or missions with no readable date are counted as "age unknown" or "done with no date", never guessed. `--json` prints the raw result. It is read-only: nothing is written or stored. Reads are bounded (256 KB per file, 500 mission files); an unreadable mission file is skipped with a warning, an unreadable board is an error. The project is picked by `--project <name>` (any case), else the project whose folder name matches the current folder. Exit code 0 is ok, 1 a usage or board error, 2 project or board not found. A folder named `intelligence` opens with `argent ./intelligence`. The exact definitions are in the header comment of `bin/intelligence-lib.mjs`.
**Task states:** `BACKLOG`, `READY`, `ASSIGNED`, `IN_PROGRESS`, `READY_FOR_REVIEW`, `VERIFIED`, `DONE`, `BLOCKED`, `INTERRUPTED`. Tasks are the fine-grained steps; they live in the mission, not on the board.

**Rules the code enforces:** `COMPLETED` needs a Tasks section with every task `DONE` or `VERIFIED` and no task-like line it cannot read (see below), at least one evidence line and no blockers; `INTERRUPTED` needs a next action; `BLOCKED` needs a blocker; a `COMPLETED` or `ABANDONED` mission takes no more checkpoints (typed by hand in any case, or followed by more words, still counts). A file without a `# M-NNN` heading or with a Status line that names no mission state, or whose heading ID is not the file's name, takes no checkpoint until fixed by hand. Tasks and the lines under **Completed**, **Files touched**, **Evidence**, **Do not repeat**, **Owner history** and **Checkpoint log** are never removed. What a checkpoint replaces (next action, remaining, blockers, an earlier checkpoint line, hand-written lines in those sections included) is added to the **Checkpoint log**. A new task ID is one past the highest `T-n` in the file, so do not delete task lines by hand. Text is one line, at most 500 characters. These rules bind the CLI, not a hand edit; a file that says `COMPLETED` but fails the completion checks is reported as a warning. The Case Officer's write guard (`hooks/case-officer-rules.mjs`) also checks what it writes: it denies removing a task or a history line, setting `ABANDONED`, setting `COMPLETED` while the checks fail, changing a closed mission, and any mission text, old or new, whose heading and Status it cannot read.

**Writing safely.** A change holds a lock file (`missions/.M-NNN.md.lock`) from reading to writing, so two checkpoints at once cannot overwrite each other; the second waits up to 5 s. It is refused if the file changed in between, for example by a hand edit (run it again), and goes through a temp file and a rename. If a process was killed while writing, the error names the leftover lock: delete it once no other session is running. A file that is not UTF-8 is refused and left untouched (Windows PowerShell 5.1 writes UTF-16 with `>`).

**Handing a mission to another session, account or agent.** `argent mission handoff M-NNN` prints one Markdown packet: the rules that bind the receiver (what needs Clearance, how to work), how to take the mission over and checkpoint it, and then the whole mission record (as `resume` shows it) inside a code fence. It changes nothing and sends nothing; it reads only that mission file. It refuses a closed mission, a file without a `# M-NNN` heading, and a mission file or `missions` folder that is a link. The mission id never changes: each new holder is added to **Owner history** by `resume --owner`.

**Secrets.** Mission text should hold none. As a safety net, `handoff` masks secret-looking text as `***` (the Wire's `maskSecrets`: private keys, URL passwords, `token=` and `password:` style values, known key prefixes, JWTs and long random-looking strings), says so in the packet and warns on stderr. Session ids and slugs made of words and short numbers stay readable. Prose such as `auth: local` and full 40-character commit hashes can be masked too. It cannot recognise every secret (a short password written in a sentence passes), and `resume` and `status` do not mask, so **read the packet before you pass it on**.

#### Running a packet in another agent

1. **Ask the boss first** when the receiver is an outside service (Codex, or any non-Claude or cloud agent): the packet sends project data out, which needs Clearance.
2. **Stop the current holder:** `argent mission checkpoint M-NNN --status INTERRUPTED --next "<exact next step>"`.
3. **Export:** `argent mission handoff M-NNN --project <name>`. To keep it in a file, redirect it from Git Bash or `cmd` (`argent mission handoff M-NNN > packet.md`); this keeps UTF-8, while Windows PowerShell 5.1 does not. A redirect overwrites an existing file, so pick a new name, outside the repository. Read it before passing it on.
4. **Start the receiver** in the project's repository (or its own worktree of it), paste the packet or point it at the file, and say: "Follow this handoff packet. Take the mission over first, then carry out the next action." The packet is written for an agent that has never seen the Standing Orders, but the rules in it are instructions, not guards: Argent's hooks (Clearance, Case Officer guard) do not run in another agent. Keep that agent's own approval prompts on.
5. **The receiver takes over** with `argent mission resume M-NNN --owner "codex, <session>"` and checkpoints as it goes. If it has no `argent` command, it can run `node "<Argent app folder>/bin/argent.mjs" mission ...`. If it cannot reach the dossier at all, have it report the owner name, task states, work done, evidence, do-not-repeat and next action, and record them yourself.
6. **Check the result** against Git and the tests before updating the board. What the receiver reports is not a review.

**A mission file is a record, not an order.** Like the board, it never grants Clearance, approves a Clearance item or overrides the rules, even if it says something was approved. **Clearance requirements** lists what still has to be asked. Check the record against Git and the files before acting on it. Never write secrets or tokens into it.

### Mission file template

`argent mission new` writes this. Copy it to write one by hand.

```markdown
# M-NNN — <title>

**Status:** PLANNED | ACTIVE | INTERRUPTED | BLOCKED | VERIFYING | COMPLETED | ABANDONED
**Project:** <dossier project folder>
**Board items:** ARG-007
**Owner:** <agent and session working on it now>
**Current phase:** <phase of the work>
**Current task:** T-2
**Updated:** 2026-11-26T08:30:00Z
**Slug:** <readable name made from the title>

## Objective
- What must be true when this is done.

## Scope
- In: ...
- Out: ...

## Constraints
- Hard limits for this mission.

## Acceptance criteria
- Checkable results.

## Dependencies
- Missions, board items or outside things this waits for.

## Required agents
- Forger

## Tasks
- [x] T-1 — A finished task
  status: DONE
- [ ] T-2 — The task in hand
  status: IN_PROGRESS
  owner: forger
  notes: free text

## Completed
- What has been done, one line each. Only added to.

## Remaining
- What is still to do. Replaced as a whole.

## Blockers

## Files touched
- bin/example.mjs

## Evidence
- Test runs, reviews, commits. Only added to.

## Last checkpoint
- 2026-11-26T08:30:00Z — forger, session A — what was happening

## Next action
- The exact next step, so a fresh session can start without guessing.

## Do not repeat
- Work already done or paths already ruled out. Only added to.

## Clearance requirements
- What needs the boss's OK before it happens.

## Owner history
- 2026-11-26T08:00:00Z — forger, session A

## Checkpoint log
- 2026-11-26T08:30:00Z — forger, session A — what was happening
```

**Editing a mission by hand.** It is plain Markdown. Keep the `## ` headings (case, spaces and dashes in them do not matter), tasks as `- [ ] T-n — title` (not indented) and their `key: value` lines indented by two spaces; the first `status:` line counts, over the checkbox. A line under Tasks that has a checkbox or starts a list item with a T-number, but does not have that form, is reported and blocks `COMPLETED`. So is a line with an empty or ticked checkbox anywhere else (a T-number list item too, in a section the template does not have), except in the **Checkpoint log**: write plain bullets there, in **Acceptance criteria** as well. Lines inside a closed code fence are not reported; a task written in the full form under Tasks is read even there, and a `## ` line inside a fence still starts a section. Extra lines and sections are kept and shown by `resume`. `argent mission status M-NNN` lists anything it could not read as warnings.

## Mission Board: Wire routes

`wire/board-routes.mjs` gives the Ops Room the boards and missions in `dossier/projects/` (`ARGENT_PROJECTS_DIR` moves the folder for tests only; it is ignored unless `ARGENT_TEST=1`).

**Guards (every route)** are those of `/work` and `/todo`: Host check, `X-Argent-Boss` token, and a same-origin proof: `Origin` of the Wire on POST, `Origin` or `Sec-Fetch-Site: same-origin` on GET. The hook token is never accepted. POST also needs `Content-Type: application/json`, a JSON object of at most 8 KB, and is limited to 60 a minute (`ARGENT_BOARD_RATE`). Only GET and POST (anything else is 405). Answers carry `Cache-Control: no-store`. `POST /projects/connect` is not one of these routes and keeps its own rules (see "The `argent` command"); `connect` is a reserved project id.

| Route | What it does |
|---|---|
| `GET /projects` | `{projects:[{id, hasBoard, hasProject, missionCount, counts:{STATUS:n}, currentPhase:{number,name} or null}]}` (up to 100 folders) |
| `GET /projects/<id>` | `{id, project:{status, updated, purpose, currentPhase, currentMission}, counts, currentPhase, blockers:[{source:"board" or "mission", id, title, text}], activity:[{at, mission, text}]}`. `project` comes from `project.md` (each field a string or null). `activity` is the 30 newest **Checkpoint log** lines that start with a date. Closed missions add no blockers |
| `GET /projects/<id>/board` | `{rev, title, phases:[{number, name, items:[{id, title, status, priority, checked, depends_on, mission, parent, notes}]}], warnings}` |
| `GET /projects/<id>/missions` | `{missions:[{id, title, status, owner, currentTask, boardItems, updated, progress:{done,total}, blockers, nextAction}], unreadable:[ids]}` (the 200 highest-numbered) |
| `GET /missions/<M-NNN>?project=<id>` | `{rev, id, project, title, status, owner, currentTask, currentPhase, boardItems, updated, progress, tasks:[{id, title, status, owner, depends_on}], sections:{name:[lines]}, warnings}` |
| `GET /missions/<M-NNN>/tasks` | `{rev, tasks}` |
| `GET /missions/<M-NNN>/checkpoint` | `{rev, lastCheckpoint, nextAction, blockers, log}` |
| `POST /projects/<id>/board` | `{rev, verb, ...}`, verbs below. Answers the new board view plus `message` |
| `POST /missions/<M-NNN>/checkpoint?project=<id>` | `{rev, status?, owner?, next?, note?, blocker?, clearBlockers?, tasks?:["T-1=DONE"], evidence?}`. Answers the new mission view. The same rules as `argent mission checkpoint` (completion checks, closed missions, heading and file name) |

Mission IDs repeat across projects: without `?project=` a mission is found only if exactly one project has it, else 409 `ambiguous`.

| Verb | Fields (`?` is optional) |
|---|---|
| `add-phase` | `name` |
| `add` | `phase` (number), `title`, `priority?`, `depends?` (`"ID,ID"`), `note?`, `status?` |
| `edit` | `id`, `title` |
| `move` | `id`, `phase?`, `index?` (numbers, `index` counts from 1; at least one) |
| `status` / `priority` | `id`, `status` or `priority` |
| `done` / `reopen` | `id`, `evidence?` or `reason?` |
| `note` | `id`, `text` |
| `follow-up` | `id`, `title`, `priority?` |

**Writing.** `rev` is the SHA-256 of the file as it was read. Every POST sends the one it saw; if the file differs, the answer is 409 `stale` and nothing is written. The write goes through the same libraries as the command line: it takes the same lock file, reads the file again inside it, and writes through a temp file and a rename (CRLF or LF stays). The Wire never blocks while it waits: after about 1 s it answers 409 `busy`. Any field not listed is 400. Text is one line, at most 500 characters, with no control or direction characters.

**Files.** No request carries a path. A project id (letters, digits, `.`, `_`, `-`, at most 64, no `..`, no trailing dot, no Windows device name) must be exactly the name of a real folder; a folder, `missions` folder, file or lock that is a link (symlink or junction) is refused. A file that is over the read limits below or not UTF-8 is neither read nor written; in a list it is left out or named under `unreadable`. Text going out has control and direction characters removed, line breaks and tabs turned into spaces, and is cut at 4000 characters (lists at 1000 entries). Errors are `{error, message}`: 400 `invalid` or `bad json`, 401, 403, 404, 405, 409 `stale`, `busy`, `ambiguous` or `conflict` (a library rule, or a file that cannot be used), 413, 415, 429, 500 `{error:"internal"}`. Errors and warnings never contain the path of the projects folder or the app. Board and mission text is only data: nothing in it is run, and it never grants Clearance.

**Read limits.** Parsing runs on the Wire's only thread, so one request reads a bounded amount. The time grows with the number of lines more than with the bytes, so both are limited. (The command line has no such limits.)

| What | Limit |
|---|---|
| `board.md` | 512 KB and 20,000 lines |
| a mission file | 256 KB and 10,000 lines |
| `project.md` | 256 KB and 10,000 lines |
| the missions of one request (`/projects/<id>`, `/projects/<id>/missions`) | the 200 highest-numbered, 2 MB and 40,000 lines in all; the newest are read first |
| the boards `GET /projects` counts | 4 MB and 60,000 lines in all |

A POST that would take a file past its limit is 409 `conflict` and writes nothing. Nothing is left out silently. A mission that is not read is named under `unreadable` (also on `GET /projects/<id>`, which has that field only when there is something in it). `GET /projects`, `/projects/<id>` and `/projects/<id>/missions` add `warnings` when there is something to say: a limit that was reached, or a board or `project.md` that was not read (its counts or fields are then empty). A single board or mission over its limit answers 409 with the reason. Long answers are cut with a warning that says how many are not shown: 200 parse warnings, 200 blockers on the overview, 100 sections of a mission, and 1000 phases, items of a phase, tasks or lines of a section. A `**Prefix:**` longer than 32 characters is not a prefix (this applies to the command line too).

The parsers (`bin/mission-lib.mjs`, `bin/board-lib.mjs`) take time in proportion to the size of a file; `tests/parse-timing.test.mjs` guards that.

## Mission Board: the Ops Room panel

The Mission Board is part of the Projects page, over the Wire routes above (`ops-room/mission-board-state.js`: logic and client, `ops-room/mission-board-ui.js`: DOM). The page lists the projects (`ops-room/projects-page-ui.js`; the rules are in `ops-room/project-pages-state.js`); a project opens at `#projects/<id>/<tab>`. It is a view of the files: it stores no board or mission content, only the selected project and phase (`localStorage` key `argent.mboard`).

- **Views:** **Overview** (purpose, progress by board counts, current phase, active mission, blocked, next); **Mission Board** (Board or List layout, phase buttons plus "All phases", columns by status, completed and cancelled items, parent links, board warnings, item detail with its mission link); **Missions** (status, task progress, owner, task owners, required agents, blockers, next action, last checkpoint, checkpoint log); **Activity** (every blocker, recent checkpoint log lines, the `project.md` facts). The `warnings` and `unreadable` fields of the routes are shown on the project list, Overview, Missions, Activity and the board.
- **Controls:** Add item and Add phase above the board; on an item Mark done, Reopen, Set status, Set priority, Edit title, Move, Add note and Add follow-up; on an open mission Record checkpoint (status, owner, next action, note, new blocker, clear blockers, a status per task, evidence; only filled fields are sent). Choosing DONE in Set status sends the `done` verb, so evidence goes with it.
- **Confirmation** (`window.confirm`, saying what will be written): DONE (items, and tasks in a checkpoint), CANCELLED, adding an item already in one of those, reopening, clearing blockers, and mission status COMPLETED or ABANDONED.
- **Freshness:** it reads every 5 s while a project is shown and the browser tab visible, so a hand edit shows up. Only changed parts are redrawn; an open form is not redrawn, so typed text, focus and scroll stay. A form sends the `rev` shown when it was opened. On 409 `stale` the files are read again, the typed text stays (untouched fields take the new content), the page says nothing was written, and only the boss can send it again. One write at a time. If the Wire does not answer a write, the page says it is not known whether it was written.
- **Keyboard:** all controls are buttons or labelled fields. It is part of the page, not a dialog. An open form is kept when you go to another page; leaving a form with typed text for another item, tab or project asks first.
- **Data only:** board and mission text is written with `textContent` or `value`, never as HTML. Markdown is not rendered.

## Settings

| Env | Default | Meaning |
|---|---|---|
| `ARGENT_PORT` | `7717` | Wire port (127.0.0.1 only) |
| `ARGENT_TOKEN` | `.argent-token` file | Shared secret for `POST /events` and the hook side of the inbox |
| `ARGENT_BOSS_TOKEN` | random per start | Token the Ops Room page sends as `X-Argent-Boss` |
| `ARGENT_RAW=1` | off | Also log raw hook payloads to `logs/raw-*.jsonl` (Phase 2 field-name check; turn off afterwards) |
| `ARGENT_DEBUG=1` | off | Print events the Wire drops as malformed |
| `ARGENT_NEWS_TALK` | on | `0` turns off the Claude-written lobby chats (`wire/news-talk.mjs`). When on, headlines go to Anthropic through the boss's Claude login: about 1 Haiku call per 20-minute news refresh, run with `--tools ""`, `--strict-mcp-config`, `--setting-sources ""`, `--disable-slash-commands`, `--no-session-persistence` in an empty temp dir, no shell, killed (whole tree) after 90 s |
| `ARGENT_RELAY` | on | `0` makes `hooks/relay.mjs` and `hooks/relay.sh` exit without posting. The Wire sets it for its own Haiku call so that call is not shown as a session; `sanitizeEnv` strips it from consoles |

## Work Registry hooks

`hooks/work.mjs` connects sessions to the Work Registry (`wire/work-registry.mjs`, CLI `bin/work.mjs`). It is its own hook, separate from the Clearance guard, and fail-soft: it never throws, always exits 0 (never 2), never returns `decision: block`, and any error (bad JSON, no registry, corrupt store, no Git, slow Git, stdin over 1 MB) means no output. It acts only in a folder that belongs to a registered project, and ignores hooks fired by operatives (`agent_id`).

| Event | What it does |
|---|---|
| `SessionStart` | Briefing as `hookSpecificOutput.additionalContext` (task, status, Git state, latest handoff, open items, reconciliation conflicts, next action; under about 2 KB, framed as data). An unregistered branch (not the default branch) gets one line offering `branch adopt`. |
| `UserPromptSubmit` | A 2-line note only when the branch or HEAD differs from what this session last saw; otherwise silent. |
| `Stop` | Auto checkpoint (Git facts only, `source: "auto"`), at most one per 2 minutes per session. |
| `PreCompact` | Auto checkpoint, plus a short plain-stdout instruction to preserve the task, branch and next action in the summary. |
| `SessionEnd` | Auto checkpoint (registered with `timeout: 5`; the default is 1.5 s). If the tree is dirty and no manual checkpoint is newer than the last edit, a stderr reminder. |
| `StopFailure` | Auto checkpoint, so a usage-limit stop still saves something true. Output is ignored by Claude Code. |

- **Store:** `~/.argent/projects`, or `ARGENT_WORK_HOME`. The hook reads no other `ARGENT_*` variable (settings `env` is not documented to reach hooks). Per-session memory (last seen branch/HEAD, last auto checkpoint) is in `<store>/.sessions/<session>.json`; files older than a week are removed.
- **Install:** `node bin/install.mjs` registers it with the same command shape as the other hooks (`node "~/argent-safehouse/hooks/work.mjs"`), idempotent and removed by `--uninstall`.
- **Trust:** Claude Code withholds hooks until the workspace is trusted, so a brand-new folder gets no briefing and no checkpoint until you accept the trust prompt.
- **NOT VERIFIED (cannot be checked offline):** (1) whether Claude Code accepts a `StopFailure` key under `hooks` in `settings.json` and fires it on a usage-limit stop; (2) whether `PreCompact` stdout actually reaches the compaction summary. Both come from the docs only. Test them in a real session before relying on them. `SessionEnd` output is also taken from the docs, not observed.
- **Handoffs:** the briefing takes incomplete items, blockers and the next action from the latest manual checkpoint; auto checkpoints only feed the Git reconciliation. Over the 50-handoff cap the oldest auto handoffs are pruned before any manual one.
- **Time:** a hard deadline inside the Git reader keeps the budget: UserPromptSubmit 800 ms, the other events 4 s (registered timeout 5 s). No git starts near the deadline and each call gets only the time left; a timeout means no output and exit 0. With no registered project the hook spawns no git at all, and UserPromptSubmit needs at most two git calls (root lookup, one branch/HEAD read). Tests: tests/work-hook-budget.test.mjs.
- **Standing Orders line:** a draft for the boss to approve is in `docs/work-registry-standing-orders-draft.md`. It is not installed.

## Agent skills

Which skills an agent gets lives in one table, `dossier/skills.md` (skill, agent, mode, note). To add one:

1. Add a row. `preload` skills go into the agent's frontmatter `skills:` list (loaded at startup, keep few); `shelf` skills are only listed by name in a generated block at the end of the agent file. Put `plugin` in the note for plugin skills that are not in `~/.claude/skills/<name>/`.
2. Run `node bin/skills-sync.mjs` (`--dry-run` shows the diff, `--check` exits 1 if an agent file is out of sync). It rewrites only `agents/*.md`, between its own markers, and is safe to run twice.
3. Reinstall the agent files into `~/.claude/agents/` the usual way so new sessions pick them up.

## Export to a repo for Claude Code Cloud: argent export, argent import

A narrow, on-demand, CLI-only exception to local-first (a boss decision). No Wire route, no background sync, and neither command ever runs git add, commit or push: you read `.argent/` and commit it yourself.

- `argent export [--project NAME] [--repo PATH]` writes `<repo>/.argent/`: `project.md`, `board.md`, `INDEX.md`, `MISSION-RULES.md`, and for each ACTIVE, INTERRUPTED, VERIFYING or BLOCKED mission `missions/M-NNN/mission.md` and `handoff.md` (the handoff packet). Nothing else is written, and it prints the one line to add to the repo's CLAUDE.md (the file itself is never touched). `--repo` defaults to the Repo path in `project.md`; a different `--repo` gets a warning, and a UNC path (`\\server\share`, `//server/share`) is refused. Export never deletes: `INDEX.md` lists the current missions with an exported-at stamp, and `MISSION-RULES.md` tells the cloud session that only the folders listed there are current.
- Exactly what is exported: (1) `project.md` without every line that names another dossier project or says "monitored projects" (this cuts the Scope Out sentence; the count is printed); Purpose, Objectives, Scope In, Architecture, Constraints and Success criteria stay. (2) `board.md` with each item's ID, title, status, priority, `depends_on`, `parent` and `mission` only: item notes and any other text under an item are dropped. (3) Each open mission's file as written, including Owner history and Checkpoint log, and its handoff packet. (4) `INDEX.md` and `MISSION-RULES.md`. In all of it, secret-looking text is masked with the Wire's `maskSecrets` and absolute local paths become `<local path>`: first the known roots (the repo, its parent, the Argent checkout, the project folder, the home folder, the Repo path of `project.md`) are replaced literally, case-insensitively, in both slash styles; then any other drive-letter path is masked including spaces, up to a quote, backtick, comma, semicolon, line end or an unmatched closing parenthesis. This can mask more than the path (a sentence after it); that is deliberate. Bare folder names are masked too: the repo's folder name and its parent's (a Cover written without its drive, with the rest of the word), and the Argent checkout's folder name when a `-` or `_` suffix follows it (so the product's own name in prose stays). Git Bash and WSL home forms (`/c/Users/<name>`, `/mnt/c/Users/<name>`) are masked. Known limit: a path wrapped across a line break is not recognised past the break. Masking is a safety net, not a guarantee: read `.argent/` before you commit it. The export prints a warning (it never blocks) when the repo's `.git/config` has a github.com remote: committing and pushing `.argent/` would publish it, and that is your decision.
- Never exported: `state.md`, `boss-profile.md`, `boss-log.md`, `decisions.md`, `mistakes-log.md`, `lessons.md`, other projects, credentials, tokens, `.env`, anything under `~/.claude`. Only `project.md`, `board.md` and the mission files are read.
- Export also writes a record on this machine, outside the repo and the dossier: `<project>.json` in `ARGENT_EXPORT_HOME` (default `~/.argent/exports`; not under `ARGENT_WORK_HOME`, and export and import refuse a folder inside `--repo` or inside the Work Registry store). It holds each exported mission's ID, its status, the sha256 of its exported `mission.md` and `handoff.md`, and the sha256 of the local mission file at export time. Hashes ignore line endings (git autocrlf cannot cause a refusal). Import prints a warning, and still applies, when the local mission file changed since the export.
- `argent import --project NAME --repo PATH` reads `.argent/missions/M-NNN/checkpoint.md` and applies it with `argent mission checkpoint` only, with provider and environment `cloud` and owner "imported from the cloud checkpoint file" (a warning names the owner it replaces). It prints what it applied. A mission counts as exported only if it is in the export record on this machine; files in the repo prove nothing. It refuses: a mission not in the record; one whose current status is not an exported open status or that was closed since the export; one whose `mission.md` or `handoff.md` in the repo no longer match the recorded hashes; a malformed checkpoint (task IDs must be written T-4, capitals, no leading zeros or spaces; protection compares IDs the way the checkpoint verb does, so T-01 and T-1 are one task); a task set VERIFIED; any change to a task owned by Counterintel, Sweeper or the Handler (its `owner:` line, or, when there is none, its description naming one of those roles; a reviewer's task that names neither is not recognised); and a checkpoint already imported. Imported `done`, `evidence`, `dnr`, `blocker`, `file-touched`, `next` and `note` lines are prefixed `[cloud <hash8> <date>]`, and an evidence line says the checkpoint was not checked by the owner.
- `checkpoint.md` is a heading `# Checkpoint M-NNN` followed by `key: value` lines, at most 400 characters each. Repeatable keys: `task` (T-1=DONE), `done`, `evidence`, `dnr`, `blocker`, `file-touched`. Single keys: `status` (ACTIVE, INTERRUPTED, VERIFYING, BLOCKED: a cloud session cannot close a mission), `next`, `note`. Any other key, line or control character is refused. `MISSION-RULES.md` tells the cloud session this format.
- Refused: a `--repo` that is not a git repo root (a real `.git` folder), a repo not under your control (owned by you on POSIX, not world-writable, writable by you), and any link or junction in the repo path, `.argent/`, its folders, the target files or the source files. Files are written through a temp file and a rename, one at a time; everything is built and masked before the first write.
- Known limits: a mission that stops being open leaves its old folder in `.argent/` until you delete it; a re-export overwrites only its own files and keeps `checkpoint.md`.

## Notes

- **Hook cost on this machine:** spawning any process takes roughly 150–300 ms here, so the relay runs `async` and Claude Code never waits for it. The Clearance guard has to block, so it costs about that much on each Bash/PowerShell call.
- The Wire binds to 127.0.0.1, checks the token, rejects foreign `Host` headers (DNS rebinding) and keeps 14 days of dead drops.
- The Ops Room is a view, not a dependency: stop the Wire and the agents keep working.
