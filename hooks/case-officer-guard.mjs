#!/usr/bin/env node
// PreToolUse guard for the Case Officer's file writes (registered in agents/case-officer.md frontmatter).
// The rules are in case-officer-rules.mjs. This file always runs the check: there is no "am I the main module" test
// that could skip it and exit 0. Exit 0 only on an allowed write; exit 2 = blocked, including on any error (the
// frontmatter command turns a crash or a missing file into exit 2 as well).
// A deadline covers the whole run (reading stdin and the check, which runs in a worker: case-officer-run.mjs). When it
// runs out the answer is a denial, so a stuck guard never leaves the decision to the hook timeout of Claude Code.
import { guardedCheck, GUARD_TIMEOUT_MS } from './case-officer-run.mjs';

setTimeout(() => {
  console.error('CASE OFFICER DENIED: the guard ran out of time, so the write is denied.');
  process.exit(2);
}, GUARD_TIMEOUT_MS + 500);

let why;
try {
  let raw = '';
  for await (const chunk of process.stdin) raw += chunk;
  why = await guardedCheck(raw);
} catch (e) {
  why = `the write could not be checked (${e.message}).`;
}
if (why === null) process.exit(0);
console.error(`CASE OFFICER DENIED: ${why}`);
process.exit(2);
