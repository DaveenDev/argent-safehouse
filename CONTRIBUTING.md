# Contributing

Thanks for helping. This is a small, local-first project; please keep changes small and easy to review.

## Setup

- Node.js 20 or newer, and git.
- `npm install` (the optional `node-pty` module only powers the terminal tabs; if it cannot build, everything else
  still works).

## Run the tests

```
npm test
```

Always use `npm test`. A bare `node --test tests/` treats the folder as one file and fails. To run one file:

```
node --test tests/wire.test.mjs
```

Add or update tests for what you change, and make sure `npm test` passes before you open a pull request.

## Making a change

- One branch per change, with a clear commit message. Do not mix unrelated changes.
- Read the nearby code first and follow the existing pattern.
- No new runtime dependencies without discussing it in an issue first. The core is the Node standard library on
  purpose.
- Never commit secrets, tokens or logs.
- Security problems: do not open a public issue; follow [SECURITY.md](SECURITY.md).

## Running the Wire on a test port

The Wire listens on port 7717 by default. To run a second copy without touching a real one, set a different port and
a throwaway log folder:

```
ARGENT_PORT=7799 ARGENT_LOGS=./tmp-logs/ npm start
```

On Windows PowerShell:

```
$env:ARGENT_PORT = "7799"; $env:ARGENT_LOGS = ".\tmp-logs\"; npm start
```

Then open `http://127.0.0.1:7799`. The tests start their own Wire on a free port, so you do not need to do this to
run them.

## Windows notes

- A bare `bash` on a Windows PATH may be WSL's `bash` from System32, not Git Bash. Scripts and hooks in this project
  use Node (for example `hooks/relay.mjs`) rather than `bash` for that reason.
- Files may use CRLF line endings. Keep each file's existing line endings, and edit with a tool that preserves them.
- Be careful with symlinks and junctions inside a git worktree: remove the link itself before removing the worktree.
