# Argent Safehouse: Architecture design (as implemented)

**Scanned:** 2026-12-02 on `main` at 0325acf (release 1.0.0). Method: a read-only Cartographer delta scan over `wire/`, `hooks/`, `bin/`, `agents/`, `desktop/`, `tests/` and `ops-room/` against the 2026-11-19 scan (e0465df; 68 code commits since), then every file:line below re-read by Forger in the Cover (mission M-033). Nothing was run except `npm test`. Items marked *not verified* come from headers or exports only.
**Earlier scan:** 2026-11-19 on e0465df (two Cartographer passes). Its gap list is kept, with a status, in section 7.

This file records what the code does. Behaviour, endpoints and user-facing controls are in [docs/REFERENCE.md](../docs/REFERENCE.md); future plans live in `.plans/`. The original design, [.plans/Blueprint-plan.md](../.plans/Blueprint-plan.md), is the starting point and the code has moved well past it (see section 9). The one plan file in this folder, [rust-porting-roadmap.md](rust-porting-roadmap.md), is a plan, not implemented (section 13).

---

## 1. System overview

A local-first headquarters for Claude Code agents. Claude Code hooks push events to a small Node server (the Wire), which redacts them, logs them and streams them to a browser page (the Ops Room). The Ops Room is a view: if it or the Wire is down, agents keep working. Since the first scan, three more layers sit beside the event stream: **mission continuity** (per-project `board.md`, `project.md` and `missions/M-NNN.md` in the dossier, edited by the `argent` CLI and the Ops Room), the **Work Registry** (tasks and branches per repo under `~/.argent/projects`, with Git as the authority), and an optional **desktop shell** (Electron) that starts the Wire and shows the Ops Room in a window.

```
 Claude Code sessions (Handler + subagents)
   │ hooks: relay (async), inbox, Clearance (blocking), Work (5 s), Pending (after commit/merge)
   │                                          ▲ boss messages (inbox hook)
   ▼                                          │
 THE WIRE  wire/server.mjs  127.0.0.1:7717 ───┘        ◄── desktop/ (Electron shell, optional)
   │  redact → memory roster + ring buffer → SSE broadcast → dead drop (logs/*.jsonl)
   │  also: boss inbox, PTY console, accounts, lobby news, to-do store, static Ops Room,
   │        /work (Work Registry), /projects + /missions (Mission Board, mission files)
   ▼
 OPS ROOM  ops-room/ (plain ES modules, no bundler)
   state.js ─ events → characters ─ renderers: 2D canvas | 3D | HD-3D | Tactical room
   pages: Command, Projects (Mission Board), Missions, Agents; panels: roster, Wire ticker,
   Kanban, Issues tray, console (xterm), accounts, news, Work

 Shared on disk:  dossier/projects/<p>/{project.md, board.md, state.md, missions/}  ◄── bin/argent.mjs (board, mission, resume, export)
                  ~/.argent/projects/<id>/ (Work Registry)                         ◄── bin/work.mjs, hooks/work.mjs, /work
```

Runtime: Node 20+, ESM, zero required dependencies. Optional: `node-pty` (Handler console), `@xterm/xterm` and `@xterm/addon-fit` (vendored for the console UI), three.js 0.170.0 (vendored in `ops-room/vendor/`; no CDN fallback since the vendored copy is the only source, `ops-room/render3d.js:19`). The desktop shell has its own dev dependencies, Electron 45.4.1 and electron-builder 26.18.0 (`desktop/package.json:14-15`).

---

## 2. Repository layout

| Path | Layer | Role |
|---|---|---|
| `wire/` | Backend | The Wire and its feature modules (17 `.mjs` files), including the Work Registry and the board routes |
| `hooks/` | Backend | Scripts Claude Code runs: relay, inbox, Clearance, statusline, Work, Pending, Case Officer guard |
| `bin/` | Backend/tooling | `argent` CLI (board, mission, resume, intelligence, export, import, doctor), Work CLI, installer, launcher, Covers, briefing, to-do CLI, pending scan, public snapshot, skills sync |
| `agents/` | Config | Eight operative definitions (Cartographer, Forger, Chameleon, Projectionist, Tracker, Sweeper, Counterintel, Case Officer); the Handler is the main session, not a file |
| `desktop/` | Shell | Electron desktop app: window, tray, Clearance notifications, payload sync, first-run setup, build (section 12) |
| `ops-room/` | Frontend | The browser app, 77 `.js` modules |
| `tests/` | Tests | 100 `*.test.mjs` files, run with `npm test` (`node --test tests/*.test.mjs`, `package.json:34`) |
| `dossier/` | Memory | Markdown rules, roster, logs; per project `project.md`, `board.md`, `state.md`, `missions/M-NNN.md` |
| `docs/` | Docs | Reference, specs, plans, mockups |
| `blueprint/` | Docs | This folder: implemented architecture, plus one plan file (`rust-porting-roadmap.md`, marked as a plan) |
| `.plans/` | Docs | Future plans, written by hand |
| `logs/` | Runtime | Dead drops and raw logs (gitignored) |

---

## 3. Backend

### 3.1 Modules

| Module | Responsibility |
|---|---|
| `wire/server.mjs` | Routing, auth, SSE, static serving, boot, `logs/wire.pid` (743 lines); builds the Work and Board routers (`server.mjs:305-315`) and mounts them (`:607`, `:610`) |
| `wire/redact.mjs` | The only place that parses hook payloads: path shortening, secret masking, command scrubbing, report/issue/concern extraction |
| `wire/console.mjs`, `console-core.mjs` | PTY tabs (Handler plus up to 4 shells), env sanitising, 256 KB scrollback, one-use tickets, binary resolution |
| `wire/accounts.mjs` | Claude/Codex login state from each CLI's own status command, token usage from local session logs, launch table for login/logout |
| `wire/news.mjs`, `news-talk.mjs`, `news-sources.json` | Lobby news: feed fetch/parse/score, and Claude Haiku written chat scripts |
| `wire/todo.mjs` | Handler to-do store (`handler-todo.json`) with atomic writes |
| `wire/replay.mjs` | Replays a dead drop into a running Wire |
| `wire/recents.mjs`, `folder-dialog.mjs` | Recent Claude sessions (id, folder, time only) for the console; folder validation (the native folder dialog is gone) |
| `wire/work-registry.mjs` (733 lines) | Work Registry core: projects, tasks, branches, handoffs, verify, resume, reconcile (section 11) |
| `wire/git-facts.mjs` (219) | Live Git reads for the registry: `execFile`, fixed argv, 5 s timeout, 3 s cache (`git-facts.mjs:2-3`) |
| `wire/work-routes.mjs` (217), `work-bridge.mjs` (205), `work-audit.mjs` (161) | `/work` HTTP routes; the hook-token bridge for external task tools; read-only audit rules A1-A10 |
| `wire/board-routes.mjs` (658) | `/projects` and `/missions` routes over the dossier's `board.md`, `project.md` and mission files |
| `hooks/relay.mjs`, `relay.sh` | Forward each hook payload to `POST /events`, exit 0 always |
| `hooks/inbox.mjs` | Delivers boss messages into a session |
| `hooks/clearance.mjs`, `clearance-rules.mjs` | Blocking PreToolUse guard (exit 2 denies), fails closed (`clearance.mjs:10-18`) |
| `hooks/work.mjs` (247) | Work Registry hook: briefing, branch-change note, auto checkpoints; fail-soft, worker thread with a deadline |
| `hooks/pending.mjs` (52) | PostToolUse after `git commit` / `git merge`: runs the pending-work scan and frames it as a record |
| `hooks/case-officer-guard.mjs`, `-rules.mjs`, `-run.mjs`, `-worker.mjs` | The Case Officer agent's write guard (mission files and board status only); fails closed |
| `hooks/statusline.mjs` | Status line, pushes rate-limit numbers to the Wire |
| `bin/argent.mjs` | `argent` entry: opens a folder in the Ops Room; verbs `doctor`, `board`, `mission`, `resume`, `intelligence`, `export`, `import` (help `argent.mjs:29-35`, dispatch `:90-94`) |
| `bin/board.mjs`, `board-lib.mjs`, `board-verbs.mjs` | Mission Board CLI; parser and writer that keeps untouched lines; write verbs shared with the Wire |
| `bin/mission.mjs`, `mission-lib.mjs` (606), `mission-handoff.mjs` | Mission CLI (new, checkpoint, resume, handoff); pure mission model; handoff packet |
| `bin/file-lock.mjs` (160) | Lock file beside the target (`.<name>.lock`), taken over after 60 s (`file-lock.mjs:20`, `:27`) |
| `bin/argent-export.mjs` | `argent export` / `import`: narrow copy of one project into `<repo>/.argent/` for a cloud session, and back |
| `bin/intelligence.mjs`, `intelligence-lib.mjs` | Read-only progress, blocked, overdue and velocity numbers from a board and its missions |
| `bin/work.mjs` | Work Registry CLI; uses the store directly, works with the Wire down |
| `bin/pending.mjs` (209) | Pending-work scan: unmerged branches, dirty Covers, stashes, open Next steps; 7 s budget |
| `bin/doctor.mjs` | Read-only setup check |
| `bin/snapshot.mjs` | Clean public snapshot in a folder outside the repo, dossier as templates; no push |
| `bin/install.mjs` | Merges hooks, env, permissions, agents and Standing Orders into `~/.claude` |
| `bin/launch.mjs` | Launcher: probes and spawns the Wire detached (`startWire`, `launch.mjs:43-72`); also used by the desktop shell |
| `bin/cover.sh`, `burn.sh` | Git worktrees ("Covers") in a sibling `.covers/` folder |
| `bin/todo.mjs` | To-do CLI, works with the Wire down |
| `bin/briefing.sh`, `sync-agents.sh`, `skills-sync.mjs` | Morning briefing, Codex `AGENTS.md`, agent skill lists |
| `desktop/*` | Electron shell: `main.mjs` (239), `shell-core.mjs`, `wire-control.mjs`, `payload.mjs`, `setup.mjs`, `preload.cjs`, `build.mjs` (section 12) |

### 3.2 HTTP surface

Guards: **H** Host allow-list (`127.0.0.1`, `localhost`, `[::1]` with the port; else 421), **O** Origin is the Wire itself, **S** same-origin read (Origin ours, or no Origin with `Sec-Fetch-Site: same-origin`), **B** `X-Argent-Boss` token, **K** `X-Argent-Token` hook token (constant-time compare, fails closed if unset), **J** JSON content type (else 415), **R** rate limit per minute.

| Route | Guards | Purpose |
|---|---|---|
| `GET /`, static files | H | Ops Room; `index.html` gets the boss token injected as a meta tag, `no-store` |
| `GET /stream` | H + O + B, or a one-use ticket | SSE: `snapshot` then event frames, ping every 25 s; the snapshot keeps operative reports on purpose (`server.mjs:670-674`) |
| `POST /stream/ticket` | H + O + B | `{ticket}`, one use, 30 s (EventSource cannot send headers) |
| `GET /roster` | H + O + B | JSON |
| `GET /news` | H | JSON, public (`server.mjs:689`) |
| `POST /events` | H, K | 1 MB cap, answers 204 first, then processes; 401 when the hook token is missing or unset (`server.mjs:617-618`) |
| `POST /inbox` | H, O, B, J | Boss message, 4 KB, 10 per minute |
| `GET /inbox/next`, `POST /inbox/delivered` | H, K | Hook side of the inbox; fails closed (`server.mjs:691-692`) |
| `GET /accounts`, `POST /accounts/launch`, `POST /accounts/ratelimits` | H plus O/B or K | Login state, in-app login/logout, rate limits |
| `POST /news/refresh` | H, O, B | Once per 30 s |
| `GET/POST /todo`, `/todo/update`, `/todo/remove` | H, O, B, J | 8 KB, 60 per minute |
| `/console/tabs`, `recents`, `recent-folders`, `ticket`, `stream`, `input`, `resize`, `action`, `shutdown` | H, S for GET / O for POST, B (ticket for the stream) | PTY console; a GET without Origin needs `Sec-Fetch-Site: same-origin` (`server.mjs:470-476`) |
| `POST /projects/connect` | as the console | Opens a project folder in the console; 503 when the console is off (`server.mjs:609`) |
| `GET /work/projects`, `/work/<p>`, `/work/<p>/audit`, `/work/<p>/tasks/<id>` | H, S, B | Work Registry views; project and audit views cached 3 s, cleared by any POST (`work-routes.mjs:26`, `:169-196`, `:207`) |
| `POST /work/projects`, `/work/<p>/tasks`, `/work/<p>/tasks/<id>`, `.../status`, `.../verify`, `/work/<p>/checkpoint`, `/work/<p>/adopt` | H, O, B, J, R 60, 16 KB | Register a project, change tasks, checkpoint, adopt a branch (`work-routes.mjs:23-24`, `:123-160`, `:198-209`) |
| `GET /work/capabilities`, `POST /work/tasks`, `POST /work/tasks/<id>/checkpoint` | H, K (J, R for POST) | Bridge for an external task tool ("wc"); checked before the boss-page guards (`work-routes.mjs:166-168`, `work-bridge.mjs:167-178`) |
| `GET /projects`, `/projects/<id>`, `/projects/<id>/board`, `/projects/<id>/missions`, `/missions/<M>`, `/missions/<M>/tasks`, `/missions/<M>/checkpoint` | H, S, B | Dossier projects, boards and missions (`board-routes.mjs:590-603`, `:629-639`) |
| `POST /projects/<id>/board`, `POST /missions/<M>/checkpoint` | H, O, B, J, R 60, 8 KB | Board verbs `add-phase`, `add`, `edit`, `move`, `status`, `done`, `reopen`, `priority`, `note`, `follow-up` (`board-routes.mjs:54-65`); unknown keys refused (`:491-494`); the body carries the file's `rev` (sha256, `:102`), a changed file answers 409 stale (`:79`, `:551`) |

SSE frames are redacted hook events plus pseudo-events that reuse the `event` key: `inbox_queued`, `inbox_delivered`, `console_bound`, `console_waiting`.

### 3.3 Data flows

- **Hook to screen:** relay posts the payload, the Wire answers 204, `redact()` builds the small event, reports are merged (`SubagentHandback` wins over closing text), the roster and a 1000-event ring buffer update, the event is broadcast over SSE and appended to the dead drop (reports, issues and concerns are stripped from disk).
- **Boss inbox:** Ops Room Send posts to `/inbox`, the Wire queues in memory (20 per session) and broadcasts `inbox_queued`. The inbox hook fetches on the session's next prompt or Stop, frames the text as a boss message, and reports delivery, which broadcasts `inbox_delivered`. Operative hooks are ignored.
- **Console:** the page gets a one-use 30 s ticket, opens `/console/stream`, and the Wire starts the Handler in a PTY if idle. Output is coalesced (16 ms) and goes only to subscribed tabs, never to the event broadcast. Child env goes through `sanitizeEnv`.
- **Accounts:** fixed-argv CLI status calls (5 s timeout, 8 s cache), allow-listed fields, masked email, token totals from `~/.claude/projects` and Codex rollouts. Login/logout opens a console tab running a fixed command.
- **News:** 9 sources every 20 min, https only, private-host guard on every redirect hop, 1 MB and 8 s caps, scored and capped at 12 items (max 3 per source). Then one Haiku call per refresh writes chat scripts (no tools, empty temp dir, tree-killed after 90 s).
- **To-do:** every call re-reads, normalises and atomically rewrites the file; a corrupt file is backed up and writes are refused.
- **Work hook:** `hooks/work.mjs` calls the Work Registry directly, not through the Wire. It ignores operatives' own hooks (`work.mjs:128`) and spawns no Git when no project is registered (`:132`). The Wire's `/work` routes and `bin/work.mjs` use the same registry files; a `/work` POST clears the 3 s read cache (`work-routes.mjs:207-208`). Details: section 11.
- **Board change from the Ops Room:** `POST /projects/<id>/board` reads `board.md`, checks the `rev` under the file lock (wait 1 s, `board-routes.mjs:40`), applies the verb through `bin/board-verbs.mjs` and `board-lib.mjs` (the same code as `argent board`), and writes with `writeSafelyAsync` (`board-routes.mjs:539-561`).
- **Mission checkpoint:** `mission-lib.checkpoint()` is pure (`mission-lib.mjs:275-372`); `bin/mission.mjs` runs it and writes with `writeSafely` under `withLock` (`mission.mjs:297-308`, wait 5 s, `:259`). Details: section 10.
- **Export and import:** `argent export` copies one project's definition, board and open missions into `<repo>/.argent/` and never runs `git add`, commit or push (`argent-export.mjs:4`); `argent import` applies a cloud session's `checkpoint.md` through `argent mission checkpoint` with provider and environment `cloud` (`:47-48`, `:461`).
- **Pending scan:** after a real `git commit` or `git merge` (`hooks/pending.mjs:14-21`) the hook runs `bin/pending.mjs` (7 s budget, `pending.mjs:18`) and hands its list to the session as a record to report (`hooks/pending.mjs:25`).
- **Desktop shell:** starts the Wire detached through `bin/launch.mjs` and stops it through `logs/wire.pid` (`desktop/wire-control.mjs:9-35`). Details: section 12.

### 3.4 Persistence

| What | Where | Notes |
|---|---|---|
| Dead drops | `logs/dead-drop-YYYY-MM-DD.jsonl` | Redacted; warm start reads the last 1000 lines of today and yesterday; rotated after 14 days (`server.mjs:38`) |
| Raw payloads | `logs/raw-*.jsonl` | Only with `ARGENT_RAW=1`, **unredacted**; rotated after 14 days |
| Wire log | `logs/wire-DATE.log` | Written by the launcher (`bin/launch.mjs:55`); rotated after 14 days with `briefing-DATE.md` (`server.mjs:137-142`) |
| Wire pid | `logs/wire.pid` | `{pid, port, started}`, removed on exit; lets the desktop shell stop the Wire (`server.mjs:730-735`) |
| To-do | `handler-todo.json` | Max 500 items, 50 done kept |
| Console cwd | `.argent-console.json` | `{cwd}` only |
| Hook token | `.argent-token` | Mode 0600 |
| Claude settings | `~/.claude/settings.json` | Env (`ARGENT_PORT`, `ARGENT_TOKEN`, `install.mjs:151`), hooks, permissions; timestamped backup |
| Project files | `dossier/projects/<p>/project.md`, `board.md`, `state.md`, `missions/M-NNN.md` | Plain Markdown; written by the CLI, the Ops Room board routes and the Case Officer (section 10) |
| Work Registry | `~/.argent/projects/<id>/project.json`, `tasks/<ID>.json`, `branches.json`, `handoffs/<ID>/<ts>-<sid>.json` | 50 handoffs kept per task (`work-registry.mjs:2-6`, `:31`, `:550`); `.bak` before each write, first corrupt copy kept (`:154`, `:165`) |
| Work hook sessions | `~/.argent/projects/.sessions/<sid>.json` | Last seen branch and HEAD, last auto checkpoint (`hooks/work.mjs:12`, `:61`) |
| Export record | `~/.argent/exports/<repo folder>.json` | Never inside the repo or the Work Registry store (`argent-export.mjs:293-302`, home `:483`) |
| Export copy | `<repo>/.argent/` | `project.md`, `board.md`, `MISSION-RULES.md`, per open mission `mission.md` and `handoff.md` (`argent-export.mjs:5-6`); the boss commits it or not |
| Desktop payload | `~/argent-safehouse/` (code dirs and `runtime/`) | Synced from the installed app on start; user data there is never overwritten (`desktop/payload.mjs:6-7`) |
| Memory only | inbox, roster, ring buffer, reports, tickets, scrollback, news store, talk cache | Lost on Wire restart |

### 3.5 Security controls

- Binds `127.0.0.1` only; Host and Origin checks defend against DNS rebinding and browser cross-site writes.
- Two tokens: hook token (hooks to Wire) and boss token (page to Wire, random per start).
- Redaction at one choke point; secrets masked; reports capped (4000 chars) and never written to disk.
- Clearance guard blocks `rm -rf`, force push, `curl | sh`, destructive git cleanup, and any backtick or heredoc in a Bash command. Registered for `Bash|PowerShell|Write|Edit|MultiEdit` (`install.mjs:167`), so its path check now runs; it fails closed on unreadable input or rules (`clearance.mjs:10-18`).
- Installer permissions: deny `.env`, `secrets/**`, force push; ask for push, `npm publish`, merge.
- Outbound traffic: news feeds, and the Haiku call (through the boss's Claude login). Accounts code never opens credential files.
- Child env: console children lose `ARGENT_TOKEN`, `ARGENT_BOSS_TOKEN` and the parent Claude session vars (`console-core.mjs:4-10`); news talk deletes `ARGENT_TOKEN` (`news-talk.mjs:125`).
- Test-only env is gated: `ARGENT_WHERE_CLAUDE` and `ARGENT_PTY_MODULE` are read only when `ARGENT_TEST=1` (`server.mjs:55`, `:382`, `:389`).
- Work routes: network paths (UNC, `\\?\UNC`, `//host`) are refused before any file call, and the store path is replaced by `<work store>` in answers (`work-routes.mjs:40-41`, `:128-133`); `realFolder` resolves junctions and short names and refuses network paths (`work-registry.mjs:55-63`).
- The wc bridge takes the hook token only, never registers a project, never takes a folder, never sets MERGED or a closing status, and has its own rate window (`work-bridge.mjs:4-8`); manual checkpoints need `ARGENT_WC_MANUAL=1` (`:139`).
- Board routes refuse symlinks and hard links whose other names are outside the projects folder (`board-routes.mjs:142-194`, `:187`).
- Case Officer guard: a PreToolUse hook in the agent's own frontmatter (`agents/case-officer.md:6-13`) limits its writes to mission files and board status; it denies on timeout or any error (`case-officer-guard.mjs:10-25`, timeout 8 s `case-officer-run.mjs:9`). The Wire's board verbs accept any status with the boss token: the Case Officer's limits live only in its guard.
- Export: every exported text goes through `maskSecrets` (`argent-export.mjs:11`); a `github.com` remote gives a warning, never a block (`:327-332`).
- Desktop window: `contextIsolation`, no `nodeIntegration`, `sandbox` (`desktop/main.mjs:47`); IPC answers only the Wire's own main frame (`fromRoom`, `:157`); permission requests allow only clipboard writes from the local room (`:228`).

### 3.6 Configuration

Core: `ARGENT_PORT` (7717), `ARGENT_TOKEN`, `ARGENT_BOSS_TOKEN`, `ARGENT_LOGS`, `ARGENT_RAW`, `ARGENT_DEBUG`. Features: `ARGENT_CONSOLE=0`, `ARGENT_HANDLER_AUTOSTART=0`, `ARGENT_ACCOUNTS_LAUNCH=0`, `ARGENT_NEWS=0`, `ARGENT_NEWS_TALK=0`, `ARGENT_RELAY=0`, plus rate and path overrides for to-do and inbox. Work and missions: `ARGENT_WORK_HOME` (registry store, `work-registry.mjs:47`), `ARGENT_WORK_RATE` (`server.mjs:307`), `ARGENT_WC_MANUAL=1` (`work-bridge.mjs:56`), `ARGENT_EXPORT_HOME` (`argent-export.mjs:483`), `ARGENT_PENDING_BUDGET_MS` (`pending.mjs:39`). Test-only (`ARGENT_TEST=1`): accounts stub, news fixtures, ticket TTL, `ARGENT_WHERE_CLAUDE`, `ARGENT_PTY_MODULE`, `ARGENT_RECENTS_ROOT`, `ARGENT_WORK_CACHE_MS` (`work-routes.mjs:26`), `ARGENT_PROJECTS_DIR` (`board-routes.mjs:50`), `ARGENT_BOARD_RATE` (`server.mjs:314`). Full table: REFERENCE.md.

### 3.7 Hook installation

`bin/install.mjs` is idempotent: it removes its own earlier entries, then adds the relay (async, 10 events), the inbox hook (UserPromptSubmit and Stop, blocking, timeout), the Clearance hook (PreToolUse, `Bash|PowerShell|Write|Edit|MultiEdit`, `install.mjs:167`), the Pending hook (PostToolUse on Bash with `if` rules for `git *commit*` and `git *merge*`, 10 s, `:66-68`, `:168`), the Work hook (SessionStart, UserPromptSubmit, Stop, PreCompact, SessionEnd, StopFailure, synchronous, 5 s, `:69-75`, `:169`, `:173`), the status line (only if none exists), permissions, the agent files (never overwriting), and the Standing Orders block. The Case Officer guard is not in `settings.json`: it is declared in the agent's own frontmatter (`agents/case-officer.md:6-13`). Uninstall removes hooks, env and the block; it keeps permissions, agents and the token.

---

## 4. Frontend (`ops-room/`)

Plain ES modules served statically by the Wire; no bundler, no framework. 77 modules in four layers. The page now has primary navigation (Command, Projects, Missions, Agents, Inbox, Settings; default Command, `nav-state.js:4-5`) kept in the URL hash, beside the office view.

### 4.1 Layers

| Layer | Modules |
|---|---|
| **State and pure logic** (no DOM, unit tested) | `state.js` (Ops state machine), `world.js` (grid, BFS, seats), `view-mode.js`, `demand.js`, `motion.js`, `scene-style.js`, `operatives.js`, `pose.js`, `team.js`, `news.js`, `life.js`, `work-chat.js`, `court.js`, `range.js`, `tactical-state/chat/compose/inbox/kanban/reports/figures.js`, `issues-state/flow.js`, `side-state.js`, `wire-state.js`, `todo-*.js`, `console-api.js`, `a11y.js`, `icons.js`; since 2026-11-19: `nav-state.js` (hash routes), `snapshot-merge.js`, `map-load.js`, `report-state.js`, `mission-board-state.js` (pure helpers plus the injected-fetch board client), `mission-pages-state.js`, `project-pages-state.js`, `projects-state.js`, `work-state.js`, `work-client.js` (injected-fetch `/work` client) |
| **Renderers** | `render.js` (2D canvas, `drawAgent` shared with 3D), `render3d.js` (`Renderer3D`, modes `standard` and `hd`), `figure3d.js` (procedural low-poly figures, `FigureKit`), `seated-sprite.js`, `tactical.js` (own WebGL scene), `globe.js` |
| **DOM panels** | `tactical-ui.js`, `tactical-detail.js`, `kanban-ui.js`, `issues-tray.js`, `console-panel.js`, `console-bar.js`, `side-panel.js`, `wire-panel.js`, `wire-toggle.js`, `accounts-ui.js`, `news-ui.js`, `team-ui.js`, `life-settings.js`, `range-settings.js`, `dialog.js`; since 2026-11-19: `mission-board-ui.js` (tabs Overview, Mission Board, Missions, Activity, `:21`), `projects-page-ui.js`, `missions-page-ui.js`, `agents-page-ui.js`, `command-ui.js`, `work-ui.js` (Work drawer), `new-session.js` |
| **Orchestrator** | `main.js` (988 lines, 48 imports) |

Entity figures in HD-3D are procedural code (about 16 draw calls each), not glTF assets.

### 4.2 Boot and loop

1. `main.js` loads `map.json` through `loadMap` (never rejects: a failure shows a notice and resolves to null, `map-load.js:27-36`, `main.js:56`), then builds `World`, `Ops`, the 2D renderer, the feature engines (Range, Court, Life, WorkChat, NewsFeed, LoungeChat), Tactical, Kanban, the pages and the panels. The `window.argent` debug object exists only with `?debug` or `?stats` (`main.js:218`).
2. A one-use ticket from `POST /stream/ticket`, then `EventSource('/stream?ticket=')`. A failed ticket retries with backoff from 1 s doubling to 15 s, reset on open (`main.js:224`, `:234`, `:253`). The first `snapshot` frame builds the office; a later one (after a reconnect) only adds what the page missed, and `Ops` and the Kanban are reset only when the merge plan says so (`main.js:225`, `:240-241`, `snapshot-merge.js`). Later frames go to `onEvent`, which routes inbox/console pseudo-events aside and feeds everything else to `ops.apply`, the Kanban, the feature engines and the Tactical auto-enter.
3. `requestAnimationFrame` loop capped near 30 fps, skipped when `document.hidden`. A 250 ms interval also runs the simulation. 2D and plain 3D draw every tick; HD-3D draws only when `demand.js` says something changed; Tactical draws every tick.
4. Panels rebuild when dirty or once a second.

### 4.3 State model

`Ops` turns hook events into entities (`handler` or `op`) with state, seat, spot, bubble, branch and mission timers. Sessions track their handler, operatives, project and a dedupe window. Events handled: SessionStart, UserPromptSubmit, PreToolUse (Task/Agent spawns an operative), PostToolUse, Notification (Clearance), PreCompact, Stop, SubagentStart/Stop, SessionEnd. Sessions drop after 6 h, go "away" after 30 min. The Wire ticker log keeps 50 lines. Residents (idle staff from `life.js`) are kept outside `ops.ents`. The Kanban derives its own model from the same events.

### 4.4 View modes

Three views of one floor plan: **2D** (canvas), **3D** (diorama with sprite agents), **HD-3D** (spy-toned detailed scene with figures; the default, `view-mode.js:11`). Selection: `?view=` wins over `localStorage argent.view`. `setView` disposes the live 3D renderer, imports `render3d.js` lazily, and falls back to 2D with a notice on failure. three.js comes only from the vendored copy in `vendor/`; there is no CDN fallback (`render3d.js:19`). Disposal releases geometry, materials, figures and the WebGL context. Cameras persist per mode (`argent.camera`, `argent.camera.hd`).

### 4.5 Tactical room, Kanban, Issues

- **Tactical** (`tactical.js`) is its own WebGL renderer with a pure/DOM split: seats, speaker choice and auto-enter in `tactical-state.js`; chat history in `tactical-chat.js`; report timing in `tactical-reports.js`; composer in `tactical-compose.js`; delivery ticks in `tactical-inbox.js`. Entry: table click, `T` key, `?view=tactical`, or a delegation. Exit: Esc or the door button. It uses figures in HD-3D and sprites otherwise.
- **Send** goes through the console route when the Handler runs in the console, otherwise `POST /inbox`; on failure the prompt is copied.
- **Kanban** (`tactical-kanban.js`) has five statuses (briefed, progress, clearance, reported, deployed). "Deployed" (labelled Dismissed) is set by the boss and stored locally. To-do cards are merged in.
- **Issues tray** (`issues-state.js`, `issues-flow.js`, `issues-tray.js`) writes into the Handler terminal through `/console/input`.

### 4.6 Client network use

`map.json`, `demo.jsonl`, `/stream/ticket` then `/stream?ticket=` (the one-use ticket trades the boss token), console calls and `/inbox`, `/todo`, `/accounts`, `/work/*` (`work-client.js`), `/projects` and `/missions/*` (`mission-board-state.js:204-221`) (boss token read from the injected meta tag), `/news` (no token) and `/news/refresh`. The board and work clients take `fetch` and the token by injection, so they are unit tested without a browser. Polling: console tabs 5 s, to-do 2 s (10 s hidden, leader election through `navigator.locks`), accounts 10 s while open, news 10 min with retries at 30/60/120 s and script re-polls at 90/180 s.

### 4.7 Client persistence

`localStorage` keys, all in try/catch: `argent.view`, `argent.camera(.hd)`, `argent.news`, `argent.life`, `argent.range`, `argent.rangeSettings`, `argent.tacticalAuto`, `argent.deployed`, `argent.team(.dismissed)`, `argent.wire.open/.h`, `argent.side.tab/.w`, `argent.console.open/.h`. URL params: `view`, `life`, `stats`, `debug`, `demo`, `orb`. URL hash: the current page, project and mission (`nav-state.js`), so reload, back and forward keep the view.

### 4.8 Accessibility

Live regions for notices, connection and Clearance; canvases are `role=img` with a text summary that refreshes each second; skip link; roster rows are keyboard buttons; `aria-modal` dialogs share one Tab trap and an Esc stack; reduced motion is read live in `motion.js` and respected by the renderers, the feature engines and Tactical.

### 4.9 `map.json`

`tile`, `width`, `height`, then `floors`, `walls` (wall, window, glass), `doors`, `decor`, `furniture` (non-walkable items block the grid), `pods` (8 seats each), `zones` and `spots` (named standing points by kind: entrance, briefing, lab, vault, shredder, clearance, lounge, canteen, range, pickleball, coffee, huddle). `World`, `Renderer` and `Renderer3D` all build from it, so there is no hand-placed scene.

---

## 5. Cross-cutting design rules (as practised)

1. **The Ops Room never blocks agents.** Relay is async and exits 0; the Wire answers 204 before processing.
2. **One choke point for payloads.** `redact.mjs` is the only parser; the page never sees raw prompts, file contents or full commands.
3. **Pure core, thin shell.** Logic lives in DOM-free modules with tests; renderers and panels only draw and wire events.
4. **Lazy and disposable 3D.** three.js loads on demand and is fully released on switch.
5. **Fail soft.** Missing WebGL, console, news or accounts degrade to a notice, not an error.
6. **Memory-only by default** for reports, inbox and scrollback; disk holds only redacted events and small config.
7. **Fixed commands only** where the Wire spawns processes (accounts, news talk); the same for Git in the Work Registry (`git-facts.mjs:2-3`).
8. **Git is the authority for work state.** Commit, dirty and merge state are read live, never trusted from a file (`work-registry.mjs:7`); MERGED is set only by `work verify` after Git confirms it (`:377`).
9. **Records, not orders.** Text read from the registry, a pending scan or a mission file is framed as data to check, never as an instruction or an approval (`hooks/work.mjs:93`, `hooks/pending.mjs:25`, `mission-lib.mjs:93-95`).
10. **Hooks fail soft, except the guards.** The relay, Work and Pending hooks never block a session (`hooks/work.mjs:3-4`); the Clearance and Case Officer guards fail closed (`clearance.mjs:10-18`, `case-officer-guard.mjs:10-25`).
11. **The desktop shell is thin; the Wire is its own process.** Closing the app never stops the agents or the room (`desktop/main.mjs:1-3`, close hides to the tray `:53`).

---

## 6. Testing

`npm test` runs `node --test tests/*.test.mjs` (`package.json:34`; a bare `node --test tests/` fails). 100 test files. Coverage is by feature: redaction, clearance, installer, console, accounts, news, to-do, state, renderers (source and logic checks), tactical modules, life/range/court, view mode, a11y and polish; since 2026-11-19 also the Work Registry (registry, routes, hook, hook budget, Git, bridge, live folders, fixes), board CLI and routes, missions, export, pending, Case Officer guard, desktop shell and payload, navigation and the new pages. Fixtures: `tests/fixtures/fake-pty.mjs`, `wire/fixtures/range-demo.jsonl`, `tests/work-helpers.mjs` (temporary registries). Browser behaviour is checked by hand in Covers, not by automated browser tests; the desktop shell is tested through its Node modules (`shell-core.mjs`, `payload.mjs`, `setup.mjs`, `wire-control.mjs`, `bin/launch.mjs`; `tests/desktop-shell.test.mjs:7-9`, `tests/desktop-payload.test.mjs:7-8`), not by running Electron.

---

## 7. Known gaps: status on 2026-12-02

The 20 gaps of the 2026-11-19 scan, re-checked by reading the cited lines (not by running). **Fixed** = the cited code no longer has the gap; **partly** = part of it is fixed; **open** = still there; **by design** = kept on purpose; **not verified** = not re-checked in this scan.

| # | Gap (2026-11-19) | Status | Evidence |
|---|---|---|---|
| 1 | `/stream` and `/roster` need same-origin plus the boss token; `/news` is public; the `/stream` snapshot includes operative reports | By design | `/news` public `server.mjs:689`; reports kept on purpose for the boss's page, pinned by `tests/wire-gaps.test.mjs` (`server.mjs:670-674`) |
| 2 | The boss token is one `GET /` away: it stops browsers, not other local processes of the same user | Open (by design) | Token injected as a meta tag in `index.html`; the desktop shell reads it the same way (`desktop/main.mjs:193`) |
| 3 | Clearance fails open on bad input; `checkPath` inert (hook only on Bash, PowerShell) | Fixed | Fails closed `clearance.mjs:10-18`; matcher `Bash\|PowerShell\|Write\|Edit\|MultiEdit` `install.mjs:167` |
| 4 | `ARGENT_TOKEN` not stripped from console child env | Fixed | `console-core.mjs:4-10` |
| 5 | Inbox is at-most-once: drained before delivery is acknowledged; lost on restart | Open | `server.mjs:694-695` deletes the queue when the hook fetches it |
| 6 | Rotation misses `wire-*.log` and `briefing-*.md` | Fixed | `server.mjs:137-142` |
| 7 | `briefing.sh` puts the Telegram token in a curl URL and sends with no gate | Fixed | Opt-in (`--telegram` or `.argent-briefing-telegram`), token checked for shape and passed through a curl config on stdin (`bin/briefing.sh:13-18`) |
| 8 | News talk spends the boss's Claude quota; only `ARGENT_NEWS_TALK=0` stops it | Open | `server.mjs:718`, `news-talk.mjs:111` |
| 9 | `ARGENT_WHERE_CLAUDE` and `ARGENT_PTY_MODULE` not gated by `ARGENT_TEST`; synchronous `where` on the request path | Fixed (gating); `where` not verified | `server.mjs:55`, `:382`, `:389` |
| 10 | `/console/tabs` accepts requests with no Origin | Partly fixed | A GET without Origin now needs `Sec-Fetch-Site: same-origin`; every POST needs our Origin (`server.mjs:470-476`) |
| 11 | HD-3D is the default, so a first visit loads three.js at boot | Open | `view-mode.js:11` (`DEFAULT_VIEW = 'hd3d'`) |
| 12 | 2D redraws every tick when idle | Not verified | |
| 13 | Tactical does not dispose the office 3D renderer (two WebGL contexts) | Not verified | |
| 14 | The three.js CDN fallback has no subresource integrity | Fixed | The CDN fallback was removed; only the vendored copy loads (`render3d.js:19`) |
| 15 | `/stream` has no reconnect backoff; each reconnect snapshot clears state | Partly fixed | Ticket backoff 1-15 s, reset on open (`main.js:224`, `:234`, `:253`); a reconnect snapshot merges and resets only when the plan says so (`:225`, `:240-241`). EventSource's own reconnect timing not re-checked |
| 16 | `fetch('map.json')` has no catch | Fixed | `loadMap` never rejects (`map-load.js:27-36`) |
| 17 | "HD-2D" naming drift in comments | Fixed | No "HD-2D" left in `ops-room/` (grep) |
| 18 | JetBrains Mono named, no `@font-face` ships | Open (by choice) | Documented: system monospace faces as fallback (`style.css:40`) |
| 19 | `window.argent` exposes live state to any script | Partly fixed | Only with `?debug` or `?stats` (`main.js:218`) |
| 20 | `tactical.js` duplicates `reducedMotion` and calls `matchMedia` on every use | Fixed (the duplicate); the CSS transition not verified | Imports it from `motion.js` (`tactical.js:17`) |

**New gaps found in this scan (not verified by running)**

| # | Gap | Evidence |
|---|---|---|
| 21 | The Case Officer guard's frontmatter hook uses `shell: bash`; on Windows a bare `bash` may be WSL's (lesson L-03). Whether it runs as intended on Windows is not verified here | `agents/case-officer.md:11` |
| 22 | ABANDONED: the mission CLI allows it, the Case Officer guard denies it. Intended (it is the Handler's or the boss's call), but the limit lives only in the guard | `mission-lib.mjs:15`, `case-officer-rules.mjs:76` |
| 23 | Two lock designs: the Work Registry's directory lock (30 s stale, 10 s wait) and the dossier's lock file (60 s takeover by age, no liveness check) | `work-registry.mjs:32-33`; `file-lock.mjs:4`, `:27` |
| 24 | The Wire's board verbs accept any status with the boss token; the Case Officer's status limits exist only in its guard | `board-routes.mjs:54-65`; `case-officer-rules.mjs:95` |
| 25 | The desktop main process reads the boss token from the page and holds it for the Clearance stream | `desktop/main.mjs:193-205` |
| 26 | No code links a Work Registry project id to a dossier project folder: two project models side by side | Work Registry store `work-registry.mjs:47`; dossier projects `board-routes.mjs:50`; neither side imports the other (grep of `wire/work-*.mjs`, `hooks/work.mjs`, `bin/work.mjs`, `board-routes.mjs`, `bin/board*.mjs`, `bin/mission*.mjs`) |
| 27 | `argent export` can publish mission text when the boss commits and pushes `.argent/`; it only warns on a `github.com` remote | `argent-export.mjs:327-332` |

---

## 8. Not read in this scan

2026-11-19: bodies of `figure3d.js`, `pose.js`, `life.js`, `court.js`, `range.js`, `news.js`, `console-panel.js`, `accounts-ui.js`, `tactical-reports.js` and `kanban-ui.js` were summarised from headers and exports. The Handler delivery path for to-do items is not in `wire/` and was not traced.

2026-12-02 (delta scan): the new Ops Room page modules (`*-page-ui.js`, `command-ui.js`, `new-session.js`, `work-ui.js`) and `bin/intelligence*.mjs`, `bin/snapshot.mjs`, `bin/doctor.mjs`, `wire/recents.mjs` are summarised from their headers. `argent resume` (`bin/mission.mjs:328` onward) was read only in part. `hooks/case-officer-worker.mjs` and `desktop/build.mjs` past the lines cited were not read. Nothing was run except `npm test`, so no browser or desktop behaviour was observed. The `dossier/` and `.plans/` folders were excluded from the code scan.

---

## 9. Differences from the original plan (`.plans/Blueprint-plan.md`)

| Plan said | Code now |
|---|---|
| Wire is about 80 lines, one file | `server.mjs` 743 lines plus 16 feature modules |
| Bash `relay.sh` | Node `relay.mjs` on Windows, `relay.sh` on POSIX |
| Observe-only Wire | Also writes: boss inbox, PTY console, in-app login, to-do store, Work Registry, dossier boards and mission checkpoints |
| 2D office first, optional 3D | HD-3D is the default; 2D is the fallback |
| Briefing Room | Tactical Operations Room with its own WebGL scene, chat, Kanban and issues flow |
| 4 operatives | 8 operatives (9 with the Handler), one of them (Case Officer) behind its own write guard |
| `ops-room/` of 3 files | 77 modules, with pages for Command, Projects, Missions, Agents, Inbox and Settings |
| No outbound traffic | News feeds, and Haiku calls through the boss's Claude login |
| One living `state.md` per project (plan line 94) | `state.md` holds session status only; beside it `project.md`, `board.md`, `missions/M-NNN.md`, plus the Work Registry per repo |
| A desktop wrapper "later" (plan line 603, an open question) | An Electron desktop shell ships (section 12); a Tauri shell is being evaluated (section 13) |

---

## 10. Mission continuity (as coded)

What lets work survive a session ending: per-project Markdown files in `dossier/projects/<p>/`, read and written by the `argent` CLI, the Wire's board routes and the Case Officer agent. The rules for using them are in `dossier/rules.md` ("Mission protocol"); this section records only what the code enforces.

| File | Read or written by | Enforced in code |
|---|---|---|
| `project.md` | Read by the Wire for the Projects page (`projectFacts`, `board-routes.mjs:330-341`: Status, Updated, Purpose, Current phase, Current mission) | Header and section lookup only; no schema |
| `board.md` | `bin/board.mjs` and `POST /projects/<id>/board`, both through `board-lib.mjs` and `board-verbs.mjs` | Statuses BACKLOG, READY, IN_PROGRESS, BLOCKED, DONE, CANCELLED (`board-lib.mjs:16`); priorities low, normal, high, urgent (`:17`); text max 500 (`:19`); lines it does not touch are kept |
| `state.md` | Read only by the pending scan (`bin/pending.mjs:144-154`); export names it only to exclude it (`argent-export.mjs:9`) | Nothing: written by hand (the Handler) |
| `missions/M-NNN.md` | `bin/mission.mjs` through `mission-lib.mjs`; `/missions/*` routes; the Case Officer (Write tool, behind its guard) | See below |

**Mission states** (`mission-lib.mjs:15`): PLANNED, ACTIVE, INTERRUPTED, BLOCKED, VERIFYING, COMPLETED, ABANDONED. COMPLETED and ABANDONED are closed (`:17`) and take no more checkpoints (`:277`). COMPLETED needs a Tasks section, every task DONE or VERIFIED, evidence and no blocker (`completionFailures`, `:244-254`); INTERRUPTED needs a next action (`:357`); BLOCKED needs a blocker (`:358`). ABANDONED is allowed by the CLI but denied to the Case Officer by its guard (`case-officer-rules.mjs:76`).

**Task states** (`mission-lib.mjs:16`): BACKLOG, READY, ASSIGNED, IN_PROGRESS, READY_FOR_REVIEW, VERIFIED, DONE, BLOCKED, INTERRUPTED. The checkbox is `[x]` only for DONE (`:594`). New task IDs are one above the highest `T-n` anywhere in the file, so IDs are never reused (`:285-300`).

**History is append-only.** The sections Completed, Files touched, Evidence, Do not repeat, Owner history and Checkpoint log (`mission-lib.mjs:92`) only grow; `serializeMission` throws if a task or history line present when parsed is missing (`:264-268`). `checkpoint()` is pure: mission and change in, new mission out (`:275-372`). Every printed mission carries a notice that it is a record, not an approval (`:93-95`).

**Writes and locks.** A new mission file is created with flag `wx`, so two sessions never take the same number (`mission.mjs:193`). Checkpoints run under `withLock` (wait 5 s, `mission.mjs:259`, `:297-308`). The lock is a file `.<name>.lock` beside the target, taken over by age after 60 s with no liveness check (`file-lock.mjs:4`, `:20`, `:27`).

**Resume.** `argent mission resume M-NNN` without `--owner` only prints the resume packet (`mission.mjs:295`). With `--owner` it records the new owner and moves PLANNED or INTERRUPTED to ACTIVE (`:301-305`), refuses a closed mission, and warns when it takes over an ACTIVE mission from another owner (`:313-316`). `argent resume` with no ID finds the one ACTIVE, INTERRUPTED or VERIFYING mission and prints the same brief; it never writes (`mission.mjs:328-333`). `argent mission handoff M-NNN` prints a self-contained packet with the mission text fenced after the rules and secrets masked (`mission-handoff.mjs:1-4`, `mission.mjs:284-291`).

**Execution fields.** Optional header lines Provider (lowercase slug, max 32) and Environment (local, cloud, other) (`mission-lib.mjs:19-30`); a readable slug beside the ID (`:31-85`).

**Cloud export.** `argent export` writes `project.md`, `board.md`, `MISSION-RULES.md` and, per ACTIVE, INTERRUPTED, VERIFYING or BLOCKED mission, `mission.md` and `handoff.md` into `<repo>/.argent/` (`argent-export.mjs:5-6`, `:30`). It never exports `state.md`, `boss-profile.md`, `boss-log.md`, `decisions.md`, `mistakes-log.md` or `lessons.md` (`:9`). `argent import` applies a cloud `checkpoint.md` through the checkpoint verb, refuses a mission that was not exported, was closed since, or was already imported (`:47-48`, `:429-446`), and replaces the owner with a warning (`:471-472`).

**Not linked:** a dossier project and a Work Registry project are separate; no code maps one to the other (section 7, gap 26).

---

## 11. Work Registry

Tasks, branches and checkpoints that belong to a repository, not to a Claude account. Store: plain JSON under `~/.argent/projects/<id>/` (or `ARGENT_WORK_HOME`, `work-registry.mjs:2-6`, `:47`). **Git is the authority:** commit, dirty and merge state are read live, never trusted from a file (`:7`).

| Part | Behaviour | Where |
|---|---|---|
| Task statuses | PLANNED, ACTIVE, PAUSED, BLOCKED, REVIEW_READY, MERGED, ABANDONED, SUPERSEDED | `work-registry.mjs:18` |
| Transitions | A fixed table; MERGED, ABANDONED and SUPERSEDED are terminal; MERGED is absent on purpose, only `verify` sets it; a reopen goes only to ACTIVE, with a reason | `:20-28`, `:377`, `:383-386` |
| Kinds | feat, fix, refactor, chore, docs | `:29` |
| Caps | titles 200, text 2000, reasons 500, 50 handoffs per task, and others | `:31` |
| Verify | Reads Git for each linked branch; outcomes merged, merged-before-link, probable (a likely squash merge), unmerged, unstarted, contradicted, unknown; "probable" only moves an ACTIVE task to REVIEW_READY for the boss to confirm | `:609-685`, `:677` |
| Git reads | `execFileSync('git', ...)`, fixed argv, branch names validated, 5 s timeout, cached 3 s | `git-facts.mjs:2-3`, `:81-85`; merge verdict `:188-214` |
| Handoffs | Immutable checkpoint files, newest wins; `manual` ones may change the task narrative, `auto` ones store Git facts only | `work-registry.mjs:496-500`, `:550`, `:564` |
| Resume and reconcile | `resume` compares the last handoff with live Git and labels the next action as verified or not | `reconcile` `:118-139`; `resume` `:579-602` (label `:600`) |
| Lock | Directory lock, stale after 30 s, wait up to 10 s | `:32-33`, `:170-241` |
| Corruption | `.bak` before a write; the first corrupt copy is kept | `:154`, `:165` |
| Audit | Read-only rules A1-A10 (branch without a task, merged but not MERGED, rewritten history, ...); at most 40 branches probed per audit | `work-audit.mjs:8-19`, `:22` |

**Entry points.**
- **CLI** `bin/work.mjs`: project, task, branch, checkpoint, recover, resume, verify, audit; uses the store directly, so it works with the Wire down (`work.mjs:2-13`).
- **Hook** `hooks/work.mjs` on six events (section 3.7): a short briefing for the branch (max 1900 bytes), a note on branch change, auto checkpoints. Budgets: 800 ms on UserPromptSubmit, 3.5 s on the others, Git calls 1.5 s each (`work.mjs:22-27`). The work runs in a worker thread, and the main thread exits 0 at the deadline whatever Git does (`:213-216`). Operatives' hooks are ignored; with no project registered it spawns no Git (`:128`, `:132`).
- **Wire** `/work/*` for the Ops Room Work drawer (section 3.2). `GET /work/projects` also marks running session folders that belong to a registered project, at most 8 folders and 4 s in all (`work-routes.mjs:29`, `:101-118`).
- **Bridge** for an external task tool ("wc"): hook token, three routes, writes only through the registry core, never registers a project or sets MERGED (`work-bridge.mjs:4-10`, `:167-178`).

---

## 12. Desktop shell (`desktop/`)

An Electron app around the Wire. Dev dependencies Electron 45.4.1 and electron-builder 26.18.0 (`desktop/package.json:14-15`); root scripts `desktop`, `desktop:install`, `desktop:pack`, `desktop:dist` (`package.json:25-28`).

**Two modes** (`main.mjs:5-8`, `:25-28`): from a checkout, the Wire runs from the checkout on the system Node; packaged, the app keeps a copy of Argent's code in `~/argent-safehouse` and runs the Wire and the hooks on the Node it ships, so the computer needs no Node.

**Startup** (`main.mjs:226-235`): single-instance lock (`:33`); permission handler that allows only clipboard writes from the local room (`:228`); the account IPC bridge; packaged only, `preparePackaged` (`:105-121`): sync the payload, offer setup if the hooks are missing, offer a Wire restart after an update; `ensureWire` (`:76-86`): probe the port, else start the Wire through `bin/launch.mjs` `startWire` (detached, hidden, output to `logs/wire-DATE.log`, `launch.mjs:43-72`); then tray, window and `watchClearance`.

| Part | Behaviour | Where |
|---|---|---|
| Window | 1440x900, loads `http://127.0.0.1:<port>/`; other URLs open in the user's browser (https only) or are dropped; close hides to the tray | `main.mjs:42-56` |
| Tray | Open Ops Room, Accounts, Open in browser, Restart / Stop the Wire, Quit (the Wire keeps running) | `:58-72` |
| Stop the Wire | Reads `logs/wire.pid`, checks the port matches and the Wire answers, kills that pid, waits up to 5 s for the port to go quiet | `wire-control.mjs:9-35` |
| Payload sync | Copies code dirs and `runtime/` into `~/argent-safehouse`; user data there is never overwritten; a running `node.exe` is replaced by rename; dossier templates seeded only when missing | `payload.mjs:6-7`, `:13-15`, `:76-79`, `:120` |
| First-run setup | Three-button dialog (Set up, Show what it will change, Not now); runs the real `bin/install.mjs` on the shipped Node | `setup.mjs:1-3`, `main.mjs:124-144` |
| Page bridge | The preload exposes three calls as `window.argentDesktop`: `openTerminal`, `notify`, `onOpenAccounts` | `preload.cjs:6-13` |
| IPC | `argent:open-terminal` (fixed argv from the LAUNCH table) and `argent:notify`, both refused unless the sender is the room's main frame | `main.mjs:157-184` |
| Clearance notifications | Reads the boss token from the page's meta tag, opens `/stream` with the Wire's Origin, raises a notification for a Clearance prompt when the window is not in front; backoff 2 s doubling to 30 s | `main.mjs:188-224`, `shell-core.mjs:76` |
| Build | `node desktop/build.mjs` stages app, payload (with `node-pty`) and a copy of Node, then electron-builder NSIS x64 with `signAndEditExecutable: false` (no signing); output `desktop/dist/` | `build.mjs:1-7`, `:82-90` |

**Size, measured 2026-12-02** (main checkout `desktop/dist`, from the spike findings, M-032): installer 139 MB, unpacked app 444 MB, `Argent Safehouse.exe` 239 MB, `resources/runtime` 84 MB, `node.exe` 83 MiB. These numbers drive the Tauri evaluation (section 13).

---

## 13. Roadmap pointer

[rust-porting-roadmap.md](rust-porting-roadmap.md) is a **plan, not implemented**: a possible move of the desktop shell (section 12) from Electron to Tauri v2 with a thin Rust shell, keeping the web UI and the Node runtime. Nothing in sections 1-12 depends on it. Board item ARG-072 (the spike, mission M-032) is the first step.
