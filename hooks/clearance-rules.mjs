// Clearance rules, shared by hooks/clearance.mjs and the tests.
import { realpathSync, lstatSync, readlinkSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';

export const RULES = [
  [/\brm\s+(-[a-z]*(rf|fr)[a-z]*|-[a-z]*r[a-z]*\s+-[a-z]*f|-[a-z]*f[a-z]*\s+-[a-z]*r|--recursive\s+--force|--force\s+--recursive)\b/i,
    'Recursive force delete needs Clearance from the Handler\'s boss.'],
  [/\bRemove-Item\b(?=.*-Recurse)(?=.*-Force)/i, 'Recursive force delete needs Clearance from the Handler\'s boss.'],
  [/\b(rd|rmdir)\s+\/s\b/i, 'Recursive delete needs Clearance from the Handler\'s boss.'],
  [/\bgit\s+push\b.*\s(--force(-with-lease)?|-f)\b/, 'Force push is never cleared.'],
  [/\bgit\s+push\b.*\s\+\S+/, 'Force push is never cleared.'],
  [/\b(curl|wget|iwr|Invoke-WebRequest|irm|Invoke-RestMethod)\b[^|]*\|\s*(?:(?:sudo|env|command|busybox|exec|nohup)\s+(?:-[ugUh]\s+\S+\s+|-\S+\s+|\w+=\S*\s+)*)*(?:\S*[\\/])?((ba|z|da|k|c|tc|a)?sh|iex|Invoke-Expression)\b/i,
    'Piping a download into a shell is not cleared.', true],   // true: judged with quoted pipes of inert commands hidden (see hideQuotedPipes)
  [/\bgit\s+(reset\s+--hard|clean\s+-[a-z]*f)/, 'Destructive git cleanup needs Clearance.'],
  // Lesson L-01 (dossier/lessons.md): a backtick or $( ) span naming the installer runs it, even inside quotes or
  // a quoted heredoc, because the Bash tool re-expands the command. A plain `node bin/install.mjs` stays allowed.
  [/`[^`]*\binstall\.mjs\b[^`]*`|\$\([^)]*\binstall\.mjs\b[^)]*\)/,
    'This command would run bin/install.mjs from inside text (lesson L-01). Write text with the Write or Edit tools; run the installer only as its own command, with Clearance.'],
  // The Handler's to-do list (handler-todo.json, bin/todo.mjs): what is in it is sent to the Handler as a task note, so an agent
  // that writes it would be steering the Handler. WRITING the file needs Clearance, whoever asks; reading it never does.
  // Best effort only (a shell has a thousand ways to write a file): the real defence is the provenance check in wire/todo.mjs.
  // 1) the CLI's writing subcommands (list is fine)
  [/(?:\bbin[\\/]todo\.mjs|\bnode\s+(?:\.[\\/])?todo\.mjs|\bnpm\s+(?:run\s+)?todo)\b[^|;&\n]*?\s(?:add|done|rm|remove)\b/i,
    'Changing the Handler\'s to-do list (bin/todo.mjs add, done, rm) needs Clearance from the Handler\'s boss.'],
  // 2) redirecting into the file, or a write/move/delete command aimed at it
  [/>>?\s*["']?[^\s|;&"']*handler-todo\.json|(?:^|[;&|]\s*)(?:sudo\s+)?(?:tee|rm|del|erase|mv|move|cp|copy|sed\s+-i|Set-Content|Add-Content|Out-File|Remove-Item|Move-Item|Copy-Item|Clear-Content)\b[^|;&\n]*handler-todo\.json/i,
    'Writing the Handler\'s to-do list (handler-todo.json) needs Clearance from the Handler\'s boss.'],
  // 3) node -e that loads the store module and calls a writing function
  [/\bnode\b[^\n]*\s(?:-e|--eval|-p)\b(?=[\s\S]*todo\.mjs)(?=[\s\S]*\b(?:add|setStatus|remove|atomicWrite)\b)/i,
    'Changing the Handler\'s to-do list through wire/todo.mjs needs Clearance from the Handler\'s boss.'],
];

// Lesson L-01, general guard (POSIX shells only): the Bash tool re-expands backticks even inside quotes or a quoted
// heredoc, so any backtick or heredoc can run something unintended. In PowerShell a backtick is the escape character,
// so these rules are skipped there.
export const TEXT_RULES = [
  [/`/, 'Backticks in a Bash command get re-expanded (lesson L-01). Write text with the Write or Edit tools; use Bash only for commands.'],
  [/<<-?\s*['"\\]?[A-Za-z_]/, 'Heredocs in a Bash command are blocked (lesson L-01). Write the file with the Write or Edit tools, or pass a message with -m or -F file.'],
];

// Quoted text is not a pipe (ARG-052): a "|" inside quotes in a read-only search or an echo must not
// trip the download-into-a-shell rule. Fail-closed on purpose: only a statement that starts with one of these inert
// commands gets its quoted pipes hidden. Any other statement (sh -c "...", eval "...", ssh h "...") keeps them, because
// a shell runs that quoted text. Anything the parser cannot be sure of leaves the command exactly as it was.
const HIDDEN_PIPE = '\u0001';
const INERT_START = /^(?:grep|egrep|fgrep|rg|echo|printf)(?=\s|$)/;
const INERT_START_PS = /^(?:grep|egrep|fgrep|rg|echo|printf|Select-String|sls|Write-Output|Write-Host)(?=\s|$)/i;

/**
 * Replace each "|" inside quotes by a placeholder, but ONLY when the whole command is one inert statement: it starts
 * with an inert command and, outside the quotes, holds none of ; & | newline < > ( ). Anything else (a second
 * statement, a redirect, a process substitution, a pipe, $'..', a non-ASCII character that PowerShell may read as a
 * quote, a quote that never closes) returns the command unchanged, so it is judged exactly as before.
 */
export function hideQuotedPipes(cmd, tool = 'Bash') {
  // A newline or CR anywhere: bash drops a backslash-newline inside double quotes, which can rebuild "$(" from "$\<LF>(".
  // An option token with a quote in it (--p''re=sh) or "re=" joins back into --pre.
  if (/\$\(|\$'|`|--pre\b|re=|--\S*['"]|[\r\n]|[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]|[^\x00-\x7f]/i.test(cmd)) return cmd;
  if (/--pre\b|re=/i.test(cmd.replace(/[\\'"]/g, ''))) return cmd;   // --pr\e, \-\-pre, -\-pre: backslashes and quotes join back into --pre
  const ps = tool === 'PowerShell';
  if (!(ps ? INERT_START_PS : INERT_START).test(cmd.replace(/^\s+/, ''))) return cmd;
  const out = cmd.split('');
  const n = cmd.length;
  const stop = /[;&|\n\r<>()]/;
  let i = 0;
  while (i < n) {
    const c = cmd[i];
    if (!ps && c === '\\') {                                 // an escaped character is never a quote (bash); PowerShell has no backslash escape
      if (i + 1 < n && stop.test(cmd[i + 1])) return cmd;
      i += 2; continue;
    }
    if (c === '\'' || c === '"') {
      let j = i + 1;
      while (j < n && cmd[j] !== c) j += (c === '"' && !ps && cmd[j] === '\\') ? 2 : 1;
      if (j >= n) return cmd;                                // never closed
      for (let k = i + 1; k < j; k++) if (cmd[k] === '|') out[k] = HIDDEN_PIPE;
      i = j + 1; continue;
    }
    if (stop.test(c) || c === '#') return cmd;                // a # outside quotes may start a comment that hides a quote
    i++;
  }
  return out.join('');
}

export function check(command, tool = 'Bash') {
  const cmd = String(command ?? '');
  const seen = hideQuotedPipes(cmd, tool);
  for (const [re, why, quoteAware] of RULES) if (re.test(quoteAware ? seen : cmd)) return why;
  if (tool !== 'PowerShell') for (const [re, why] of TEXT_RULES) if (re.test(cmd)) return why;
  return null;
}

/** The same guard for a file the Write / Edit tools would change (clearance.mjs reads tool_input.file_path): the to-do file, its .bak and temp files. */
export function checkPath(filePath) {
  const p = String(filePath ?? '');
  if (isTodoName(p.split(/[\\/]/).pop())) return TODO_DENIED;   // the plain name decides first, with no file system call: it can never hang
  if (!p || /^[\\/]{2}/.test(p)) return null;                    // a network share (\\host\share, //host): a lookup could block, so only the name counts
  // Only now touch the file system: a link (symlink, junction) or an 8.3 short name leads to another name. Any error leaves the name decision above, never less.
  // Not detectable by name: a hard link (another name for the same file), and the hashed 8.3 form (e.g. HAN123~1.JSO, used when a folder has many similar names).
  try {
    let real;
    try { real = realpathSync.native(resolve(p)); }
    catch { real = danglingTarget(resolve(p)); }
    if (real && isTodoName(basename(real))) return TODO_DENIED;
  } catch { /* nothing to resolve */ }
  return null;
}

const TODO_DENIED = 'The Handler\'s to-do list (handler-todo.json) is the boss\'s to change: writing it needs Clearance.';
const TODO_NAME = /^handler-todo\.json(\.bak|\..+\.tmp)?$/i;

/** A symlink whose target does not exist yet (realpath fails): follow it by hand, a few hops, and return the last target path (or null). */
function danglingTarget(abs) {
  let cur = abs, last = null;
  for (let i = 0; i < 8; i++) {
    try {
      if (!lstatSync(cur).isSymbolicLink()) break;
      cur = resolve(dirname(cur), readlinkSync(cur));
      last = cur;
    } catch { break; }                    // the target does not exist (the usual dangling case): its name is the answer
  }
  return last;
}

/** Judge the raw name (what main's guard did, so nothing it denied is allowed now) and the Windows-normalised name: "name::$DATA" or "name:stream" (an alternate data stream) and trailing dots or spaces name the same file. HANDLE~1.JSO is the 8.3 short name of handler-todo.json. */
function isTodoName(raw) {
  const s = String(raw);
  const name = s.replace(/:.*$/s, '').replace(/[. ]+$/, '');
  return TODO_NAME.test(s) || TODO_NAME.test(name) || /^handle~\d+(\.[a-z0-9~]{0,3})?$/i.test(name);
}

