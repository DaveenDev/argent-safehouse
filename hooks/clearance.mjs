#!/usr/bin/env node
// PreToolUse guard for Bash, PowerShell, Write, Edit and MultiEdit. Exit 2 = blocked (reason goes to the agent via stderr).
// A backstop behind `permissions`, not a sandbox.
// Fails closed: Claude Code blocks only on exit 2 (exit 1 lets the tool run), so every error path here exits 2.
const deny = (msg) => { try { console.error(`CLEARANCE DENIED: ${msg}`); } catch { /* stderr gone */ } process.exit(2); };

let check, checkPath, raw = '', cmd = '', file = '', tool = 'Bash';
try {
  ({ check, checkPath } = await import('./clearance-rules.mjs'));   // dynamic: a missing or broken rules file is caught here, not an unhandled exit 1
} catch { deny('the Clearance rules could not be loaded (fail closed).'); }
try { for await (const chunk of process.stdin) raw += chunk; } catch { deny('the tool call could not be read (fail closed).'); }
try {
  const j = JSON.parse(raw);
  if (!j || typeof j !== 'object' || Array.isArray(j)) throw new Error('not an object');
  const t = j.tool_input ?? {}; cmd = String(t.command ?? ''); file = String(t.file_path ?? ''); tool = String(j.tool_name ?? 'Bash');
} catch { deny('the tool call was empty or not valid JSON (fail closed).'); }
let why;
try { why = check(cmd, tool) ?? checkPath(file); } catch { deny('the Clearance check failed (fail closed).'); }   // file_path: seen when the guard is registered for Write / Edit / MultiEdit (bin/install.mjs)
if (why) deny(why);
process.exit(0);
