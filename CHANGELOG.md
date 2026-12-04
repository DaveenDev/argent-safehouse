# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project aims to follow
[Semantic Versioning](https://semver.org/).

## [1.0.0] - 2026-12-02

First public version.

### Added
- **Handler and operatives.** A Standing Orders block turns your main Claude Code session into the Handler, with a
  small team of specialist operatives (mapping, building, UI, debugging, testing, security review) and a shared,
  plain-markdown Dossier of rules, lessons, decisions and project state.
- **A Handler that learns your decisions.** An append-only case log and a pattern profile (Seen, Leaning, Standing)
  let the Handler recommend, and later make, the repeat choices you have settled, always saying so and offering an
  undo. Anything that needs Clearance is never auto-decided.
- **Mistake log and lessons.** Agents report their mistakes, the Handler records them, and one-line lessons are
  loaded by every agent.
- **Covers.** Code-changing operatives work in their own git worktree and branch, so changes stay small and
  reviewable.
- **Clearance hook.** A blocking hook for the riskiest commands (recursive delete, force push, piping a download into
  a shell, hard reset).
- **Wire and Ops Room.** A local Node server and a browser view of the team as a spy office in 2D, 3D and HD-3D, with
  a Tactical Operations Room, a Kanban board, a boss inbox, a chat panel and an optional terminal (node-pty).
- **Mission Board and missions.** Per-project boards, mission files with checkpoints and resume, a work registry and
  a progress report, driven from the `argent` command.
- **`argent` command.** Starts the Wire if needed, adds the current folder as a project, starts its Handler and opens
  the Ops Room; `argent doctor` checks your setup, and an export and import pair moves a project between machines.
- **Installer.** Adds hooks, operatives and Standing Orders to your Claude Code setup with a dry run, backups, and a
  clean uninstall.
- **Agent skills table.** One table decides which skills each operative preloads or finds on a shelf, with a sync
  command and a drift check.
- **Lobby news.** Optional headlines chat in the Ops Room lounge (can be turned off).
- **Desktop app.** An optional Electron shell with a tray icon and notifications.
- **Tests.** A suite run with `npm test`, covering redaction, the Clearance rules, the Wire routes, the installer and
  the Ops Room logic.

### Security
- The Wire binds to `127.0.0.1`, checks Host and Origin, uses separate hook and boss tokens, and masks secrets in
  events before they are stored. See [SECURITY.md](SECURITY.md).

### Known limits
- Built and tested mainly on Windows 10. macOS and Linux have had less testing.
