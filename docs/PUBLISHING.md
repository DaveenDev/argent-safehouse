# Publishing checklist: first public push

Any push, remote change or publish needs the boss's Clearance, every time. This list is a checklist to prepare for
that decision. It does not authorise anything, and nothing here should be run as a push.

The local `main` carries a long private history and many dossier files (learning files, boss log, other projects'
states). Pushing it as it is would publish them. Publish a clean snapshot instead (the boss's decision: publish a fresh snapshot, never the working history).

## 1. Clean snapshot
- **Scripted (preferred):** from the repo checkout, `npm run snapshot -- <output-folder>` (or
  `node bin/snapshot.mjs <output-folder>`). The folder must be outside the repo and empty or missing. The script
  fills it from tracked files of HEAD only, overlays `desktop/seed/dossier/*` over `dossier/`, removes the paths
  listed in `EXCLUSIONS` at the top of `bin/snapshot.mjs`, runs `git init` with one neutral commit, runs the secret
  scan (tree and all commits) and the private-name scan (every folder under `dossier/projects/`, read at run time),
  and prints a report. A dossier file with no seed template, a secret, a private project name, personal data (the
  owner's names, a real user folder) or an unlisted key also count as hits; listed exceptions are in
  `bin/snapshot-allow.json`, and a listed entry that no longer matches fails the run as stale.
  The private-name list comes from `dossier/projects/` of the checkout you run in. When you run from a Cover (which
  holds only the tracked project folders), add `--projects-from <path to the main checkout's dossier/projects>`; the
  script exits 2 if that folder is missing, empty or the option has no value, so the name scan never switches off
  silently (a folder of only the exempt names, or one with no `state.md` or `project.md` inside, is refused too).
  Exit 1 means a scan hit, exit 2 a refusal.
  What the scans do not do: the personal-data scan matches only the two hard-coded owner handles and user-folder
  paths (any drive, `/Users/`, `/home/`, and a tilde followed by a user name), not a bare first name, so grep the final output for the boss's
  first name by hand. Binary files (the png and jpg images) are not text-scanned and must be looked at by eye. It never pushes and never writes to the repo. Read
  the report and the hits before anything else; sections 2 to 6 still apply to the result.
- **Manual fallback** (what the script automates):
- Build the snapshot in a new, empty folder, with its own fresh `git init`. Do not push the working repository.
- Fill it from tracked files only, never by copying the working folder: `git archive HEAD | tar -x -C <snapshot>`
  (or a named allowlist). A copied working folder brings untracked local files with it: `.argent-token`,
  `handler-todo.json`, `.argent-console.json`, `.claude/`, `.internal/`, `.omc/`, `project-board.md`,
  `manual-missions-todelete/` and `*.stackdump`. Even from `git archive`, remove these if they are tracked, and decide
  on `.plans/` on purpose (it is tracked although `.gitignore` lists it).
- The Dossier ships as **empty templates** only: `dossier/` files hold their headings and no entries.
- Leave out the private learning files (`boss-log.md`, `boss-profile.md` patterns, `mistakes-log.md`, `lessons.md`
  entries, `decisions.md` entries) and every project folder under `dossier/projects/`, so no other project's
  `project.md`, `board.md`, `state.md` or missions are in it.
- Leave out `.argent/` exports, `.covers/`, local settings, logs and `node_modules/`.
- Always leave out `graphify-out/`: the graph is built over the whole repo, dossier included, and holds private
  entries (boss-log lines among them). If a graph is wanted, rebuild it inside the clean snapshot only.

- **Self-test the snapshot:** before pushing, clone or copy the snapshot folder to a throwaway location and run
  `npm install` and `npm test` there, with `TEMP` and `TMP` set to a folder on a drive with free space (the suite
  writes many temporary folders). Two real-dossier tests read project data that the snapshot does not ship, so they
  show as skipped there: "the Argent board parses with zero warnings" (`tests/board.test.mjs`) and "A4: the real guard
  worker checks against the repo dossier" (`tests/case-officer.test.mjs`). A few other tests may also skip off Windows
  or on volumes without 8.3 short names. Everything else must pass. A failure other than those skips is a snapshot defect:
  fix it before pushing.

## 2. History check (before anything leaves the machine)
Run these in the folder that would be pushed, and read the output:
- `git log --oneline` and count the commits: `git rev-list --count HEAD`. A fresh snapshot should show only the
  commits you meant to publish.
- `git ls-tree -r --name-only HEAD` lists every file in the latest commit; count the dossier files with
  `git ls-tree -r --name-only HEAD dossier` and check each is a template.
- Check the whole history, not only the tip: `git log --all --name-only --pretty=format:` lists every path ever
  committed. A private file deleted in a later commit is still public once pushed.
- Compare with the working repository the same way, so you know what the snapshot dropped. Write down the numbers you
  see; do not reuse figures from old notes.

## 3. package.json: private flag and licence
- `package.json` has `"private": true` today. That flag only stops `npm publish`; it does not stop a git push. Do not
  change it as part of this checklist: the boss decides whether it changes and when.
- Check that `license` in `package.json` (MIT) matches the `LICENSE` file in the snapshot, and that
  `repository.url` matches the README clone URL (https://github.com/DaveenDev/argent-safehouse).

## 4. Secret scan
- Search the snapshot for tokens and keys: `git grep -nIE "(api[_-]?key|secret|token|password|BEGIN [A-Z ]*PRIVATE KEY)"`
  and `git grep -nIE "sk-[A-Za-z0-9]{20,}|ghp_[A-Za-z0-9]{20,}"`, then the same two patterns over every commit:
  `git grep -nIE "<pattern>" $(git rev-list --all)`. Read every hit: test fixtures and docs that only
  name a token are fine, real values are not.
- Check that no `.env` file, `secrets/` folder or credentials file is in `git ls-tree -r --name-only HEAD`.
- Check for absolute local paths and personal names. Bash: `git grep -nI "C:\\\\Users"`. PowerShell: `git grep -nI 'C:\\Users'`.
  Search the same way for your home folder name.
- If a secret was ever committed, treat it as leaked: rotate it. Removing it from the snapshot is not enough.

## 5. Screenshot
- Run **both** commands from the clean snapshot folder (section 1), never from your real checkout. The Wire keeps its
  logs, `handler-todo.json`, console data and `dossier/projects/` under the folder it runs from, so a Wire started
  from the real checkout can show private projects and messages even on another port.
- The folder you run from is not enough: the Wire also reads three places in your home folder, wherever it runs.
  The Work Registry (`~/.argent/projects`, which `GET /work/projects` lists with real project names and repo paths),
  recent sessions (`~/.claude/projects`) and Accounts (`~/.claude`, plus the real `claude` and `codex` commands).
  Move the first two to **empty temporary folders**. For Accounts, `ARGENT_ACCOUNTS_HOME` (an empty folder) only
  moves the token-usage scan; the status card still runs the real `claude auth status --json` and
  `codex login status` and would show your plan, login method, expiry and masked email. `ARGENT_ACCOUNTS_STUB`
  (an empty folder) swaps those commands for a stub: with no `commands.json` in it, both tools show as not installed
  and no CLI is started (`wire/accounts.mjs`, `stubRunners`). Set both.
  The variables below are the ones read in `wire/server.mjs`, `wire/accounts.mjs`, `wire/work-registry.mjs` and
  `wire/replay.mjs`. `ARGENT_RECENTS_ROOT`, `ARGENT_ACCOUNTS_HOME` and `ARGENT_ACCOUNTS_STUB` only work when `ARGENT_TEST=1` is set. That flag also turns on
  the Wire's test allowances for the news feed (plain http and local fixtures are accepted) and test-only
  overrides; it does not hide anything else, so it is fine for a screenshot but not for normal use.
- A snapshot folder has no `.argent-token`, and then the Wire refuses every event (`/events` answers 401) and the
  replay stops with "The Wire rejected the token (401)". Give both commands the same throw-away `ARGENT_TOKEN` (any
  random string, never your real token; `shot-test` below is only an example).
- Bash (macOS or Linux), from the snapshot folder. On Windows use the PowerShell form below: I did not check how
  Git Bash converts `/tmp` paths for a Windows Node process. Terminal 1:
  `d=$(mktemp -d); mkdir "$d/logs" "$d/work" "$d/recents" "$d/accounts" "$d/stub"; echo "$d"`, then
  `ARGENT_PORT=7718 ARGENT_TOKEN=shot-test ARGENT_LOGS="$d/logs" ARGENT_WORK_HOME="$d/work" ARGENT_TEST=1 ARGENT_RECENTS_ROOT="$d/recents" ARGENT_ACCOUNTS_HOME="$d/accounts" ARGENT_ACCOUNTS_STUB="$d/stub" npm start`.
  Terminal 2: `ARGENT_PORT=7718 ARGENT_TOKEN=shot-test npm run replay`.
- PowerShell, from the snapshot folder. Terminal 1: create the folders, then set the variables and start the Wire.
  `$d=Join-Path $env:TEMP ("argent-shot-"+[guid]::NewGuid()); foreach($n in 'logs','work','recents','accounts','stub'){ New-Item -ItemType Directory -Force "$d\$n" | Out-Null }`
  `$env:ARGENT_PORT='7718'; $env:ARGENT_TOKEN='shot-test'; $env:ARGENT_LOGS="$d\logs"; $env:ARGENT_WORK_HOME="$d\work"; $env:ARGENT_TEST='1'; $env:ARGENT_RECENTS_ROOT="$d\recents"; $env:ARGENT_ACCOUNTS_HOME="$d\accounts"; $env:ARGENT_ACCOUNTS_STUB="$d\stub"; npm start`.
  Terminal 2: `$env:ARGENT_PORT='7718'; $env:ARGENT_TOKEN='shot-test'; npm run replay`. Without `ARGENT_PORT`, the
  replay sends its demo events to the real Wire on 7717.
- Take the README screenshot from that Ops Room at `http://127.0.0.1:7718`, and replace the image in `docs/`. Stop
  both processes afterwards and close the terminals (the variables only live in them).
- **Before publishing any screenshot, look at it for real project names, paths, session names or account info, and
  retake it if any appear.**

## 6. Clearance
- Show the boss the history check, the secret scan and the screenshot.
- Only after the boss's explicit Clearance, add the remote and push. Until then, no push, no remote change.

## 7. Push runbook (only after Clearance)
Never push the working repository. Push only the snapshot built by `node bin/snapshot.mjs`.
1. Rebuild the snapshot from the committed `main` into a new empty folder and keep its report: file count, one commit,
   dossier files all templates, scans clean, README and `package.json` URLs match.
2. Run `npm test` in a clone of the snapshot (section 1 self-test). Look at the png and jpg files by eye (they are not
   text-scanned) and search the output by hand for the owner's first name and any private word; the scan matches only
   the two owner handles and user-folder paths.
3. The release is 1.0.0: `package.json`, `desktop/package.json` and their lock files say 1.0.0. In `CHANGELOG.md`, change
   the `[Unreleased]` heading to `[1.0.0] - <release date>` when you push.
4. From the snapshot folder, when the public repository already holds unrelated history, replace its `main` with the
   snapshot using a lease on the sha you just looked at (PowerShell, one command per line):

```powershell
git remote add origin https://github.com/DaveenDev/argent-safehouse.git
git ls-remote origin main
git push --force-with-lease=main:<sha-from-ls-remote> origin HEAD:main
```

5. After the push: turn on private vulnerability reporting in the repository settings (`SECURITY.md` relies on it),
   open the first CI run (Windows, macOS, Linux; macOS and Linux have not been run before, so a red matrix is possible),
   then tag the release: `git tag v1.0.0` and `git push origin v1.0.0`.
