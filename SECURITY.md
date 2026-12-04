# Security Policy

## The security model

Argent Safehouse is local-first. There is no cloud service, no account and no hosted component: everything runs on
your own machine.

- **Loopback only.** The Wire (the local server behind the Ops Room) binds to `127.0.0.1` and nothing else.
- **Host and Origin checks.** The Wire rejects requests with a foreign `Host` header, and state-changing routes also
  require the Wire's own `Origin`, which blocks DNS rebinding and cross-site requests from a web page.
- **Hook token.** Claude Code hooks send events with a secret token (`x-argent-token`). The token is stored in a
  local file that is not part of the repository, and compared in constant time.
- **Boss token.** The Ops Room page gets a separate, random-per-start token that its own actions must present. It is
  never shared with the hooks.
- **Redaction.** The hooks send each event payload to the local Wire; the Wire drops file contents and prompt text,
  masks secrets and caps sizes before anything is stored or streamed, and reports are held in memory only. The one
  exception is the debug setting `ARGENT_RAW=1`, which writes the raw, unredacted payloads to `logs/raw-*.jsonl`.
  Leave it off unless you are debugging, and never share those files.
- **Clearance hook.** A blocking hook denies the riskiest commands (for example `rm -rf`, force push, `curl | sh`,
  `git reset --hard`). Force push is never cleared; if you really intend one of the others, run it yourself.

Two features reach outside your machine, and both can be turned off: the optional lobby news (the Wire fetches
public headlines over https; set `ARGENT_NEWS=0`) and the Claude-written lobby chats (headlines are sent to your own
Claude CLI; set `ARGENT_NEWS_TALK=0`). See the README for details.

## What is in scope

Please report anything that breaks the model above, for example:

- reaching the Wire from another machine or from a web page (binding, Host or Origin bypass, DNS rebinding, CSRF);
- reading or guessing the hook token or the boss token, or using a route without the token it should need;
- secrets or prompt or file content getting past redaction into logs, the stream or the page;
- bypassing the Clearance hook;
- path traversal or arbitrary file read or write through the Wire, the installer or the CLI;
- the installer changing files outside what it documents.

Out of scope: attacks that already need code running as your user on your machine, social engineering, and
vulnerabilities in Claude Code, Node.js or other third-party software (report those upstream).

## Reporting a vulnerability

Please report privately and do not open a public issue.

Use GitHub private vulnerability reporting: open the **Security** tab of this repository and choose **Report a
vulnerability**. Include the version or commit, your operating system and Node version, the steps to reproduce, and
what an attacker could do.

You can expect an acknowledgement within a few days. This is a small project, so fixes are made on a best-effort
basis; we will keep you informed and credit you in the changelog if you wish.

## Supported versions

Only the latest release (and the current main branch) receives security fixes.
