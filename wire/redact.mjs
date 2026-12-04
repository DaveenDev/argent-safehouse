// Redaction for The Wire. All payload parsing lives here: if Claude Code changes
// hook field names, this is the one place to fix.
// Rule: keep only what the Ops Room needs. Never file contents, prompts or full commands.
// Exception: an operative's final report (SubagentStop, Agent/Task PostToolUse), secret-masked and capped.

const str = (v, n) => (typeof v === 'string' && v.length ? v.slice(0, n) : undefined);

/** Last two path segments, e.g. "C:\\x\\src\\app.ts" -> "src/app.ts". */
export function shortPath(p) {
  if (typeof p !== 'string' || !p) return undefined;
  const parts = p.split(/[\\/]+/).filter(Boolean);
  return parts.slice(-2).join('/').slice(0, 80);
}

/**
 * Mask anything that looks like a secret. Line-safe: keeps newlines, so it works on multi-line text.
 * keep(word) may spare a long word from the last, generic rule only (the other rules still apply).
 */
export function maskSecrets(text, { keep } = {}) {
  return String(text)
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, '***PRIVATE KEY***')
    .replace(/\b([a-z][\w+.-]*:\/\/[^\s:\/@]*:)[^\s@]+@/gi, '$1***@')            // empty user and "/" in passwords too
    .replace(/\b((?:bearer|basic)[ \t]+)\S+/gi, '$1***')
    .replace(/((?:token|key|secret|passw(?:or)?d|pwd|auth)[\w-]*\\?["']?[ \t]*[=:][ \t]*)(?!(?:bearer|basic)\s)(\\"(?:(?!\\")[^\n])*\\"|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|[^\s"'\\]\S*)/gi, '$1***')   // also escaped JSON and \" inside values
    .replace(/(--?(?:token|key|secret|password|auth)[\w-]*[ =])(\S+)/gi, '$1***')
    .replace(/\b(?:sk|pk|rk|ghp|gho|ghs|ghu|github_pat|glpat|xox[abpr]|AKIA|ASIA|AIza)[-_A-Za-z0-9]{12,}/g, '***')
    .replace(/\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{4,}/g, '***')
    .replace(/\b(?=[A-Za-z_\-]*\d)[A-Za-z0-9_\-]{32,}={0,2}/g, (word) => (keep?.(word) ? word : '***'));
}

/** Truncate a shell command and mask anything that looks like a secret. */
export function scrubCommand(cmd) {
  if (typeof cmd !== 'string') return undefined;
  return maskSecrets(cmd.replace(/\s+/g, ' ')).trim().slice(0, 80);
}

/** Masked, capped multi-line text (operative reports). */
export function maskText(text, max = 4000) {
  if (typeof text !== 'string' || !text.trim()) return undefined;
  const clean = text.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
  const out = maskSecrets(clean).trim();
  return out ? out.slice(0, max) : undefined;
}

export const REPLY_SUMMARY_MAX = 240;   // the Handler's reply in the Transcript: a short summary, never the full text

/**
 * A Handler reply reduced to a short summary. Mask FIRST (on the whole text, so a secret the cut would split is already gone),
 * then: drop code fences and their contents, markdown noise (heading/quote/bullet marks, emphasis, backticks, link syntax),
 * collapse whitespace, keep the first two sentences (or the first line when it has none), cut at REPLY_SUMMARY_MAX with an ellipsis.
 */
export function summarizeReply(text) {
  const masked = maskText(text, 20000);
  if (!masked) return undefined;
  const plain = masked
    .replace(/```[\s\S]*?(```|$)/g, ' ')
    .split('\n')
    .map((l) => l.replace(/^\s*(?:#{1,6}\s+|>\s*|[-*•]\s+|\d+[.)]\s+)/, '').replace(/^[\s|:-]+$/, ''))
    .filter((l) => l.trim());
  if (!plain.length) return undefined;
  const flat = (s) => s.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/`+/g, '').replace(/(\*\*|__)(?!\*)([^*_]+?)\1/g, '$2').replace(/\s+/g, ' ').trim();   // pairs only: the mask's "***" stays
  const first = flat(plain[0]);
  const sentences = first.match(/.*?[.!?](?=\s|$)/g);
  let out = sentences ? sentences.slice(0, 2).map((s) => s.trim()).join(' ') : first;
  if (!out) return undefined;
  return out.length > REPLY_SUMMARY_MAX ? out.slice(0, REPLY_SUMMARY_MAX - 1).trimEnd() + '…' : out;
}

const ISSUE_WORDS = 'not verified|unverified|risks?|blocked|issues?|bugs?|failing|todo';
const CONCERN_WORDS = 'concerns?|caveats?|warnings?|notes?|open questions?|uncertain';
const HEAD = new RegExp(String.raw`^\s*(?:[-*\u2022]\s+)?(#{1,6}\s+)?\**\s*(${ISSUE_WORDS}|${CONCERN_WORDS})(?![A-Za-z])\s*\**\s*(:)?\s*\**\s*(.*)$`, 'i');
const isIssueWord = (w) => new RegExp(`^(?:${ISSUE_WORDS})$`, 'i').test(w);

/** Pull issues and concerns out of a (masked) report. Each: up to 10 strings, up to 200 chars. */
export function extractNotes(report) {
  const issues = [], concerns = [];
  if (typeof report !== 'string') return { issues, concerns };
  let section = null;
  const add = (list, t) => {
    const v = t.replace(/^\s*[-*\u2022]\s+/, '').replace(/\*\*([^*]+)\*\*/g, '$1').trim().slice(0, 200);
    if (v && list.length < 10) list.push(v);
  };
  for (const line of report.split('\n')) {
    if (!line.trim()) { section = null; continue; }
    const m = HEAD.exec(line);
    if (m && (m[1] || m[3])) {
      const list = isIssueWord(m[2]) ? issues : concerns;
      if (m[4].trim()) { add(list, m[4]); section = null; } else section = list;
      continue;
    }
    if (/^\s*#{1,6}\s/.test(line)) { section = null; continue; }
    if (section) add(section, line);
  }
  return { issues, concerns };
}

/** The operative's final message, wherever this payload keeps it. */
export function reportText(e) {
  // A subagent reporting through SubagentHandback (Claude Code 2.1.271+): the real report is the call's message.
  if (e.tool_name === 'SubagentHandback' && typeof e.tool_input?.message === 'string') return e.tool_input.message;
  if (typeof e.last_assistant_message === 'string') return e.last_assistant_message;
  const r = e.tool_response;
  if (typeof r === 'string') return r;
  if (r && typeof r === 'object') {
    const parts = Array.isArray(r) ? r : Array.isArray(r.content) ? r.content : null;
    if (parts) return parts.map((p) => (typeof p === 'string' ? p : typeof p?.text === 'string' ? p.text : '')).filter(Boolean).join('\n');
    for (const k of ['result', 'text', 'output', 'content']) if (typeof r[k] === 'string') return r[k];
  }
  return undefined;
}

const wantsReport = (event, tool) =>
  event === 'SubagentStop'
  || (event === 'PostToolUse' && (tool === 'Agent' || tool === 'Task'))
  || ((event === 'PostToolUse' || event === 'PreToolUse') && tool === 'SubagentHandback');

const maskList = (v) => Array.isArray(v)
  ? v.filter((x) => typeof x === 'string').slice(0, 10).map((x) => maskText(x, 200)).filter(Boolean)
  : [];

function hostOf(url) {
  try { const u = new URL(url); return (u.hostname + u.pathname).slice(0, 80); } catch { return undefined; }
}

const hasDossier = (s) => typeof s === 'string' && /(^|[\\/\s])dossier([\\/]|$)/i.test(s);

/** Raw Claude Code hook payload -> small Wire event. */
function fromHook(e, now) {
  const t = e.tool_input && typeof e.tool_input === 'object' ? e.tool_input : {};
  const path = t.file_path ?? t.notebook_path ?? t.path;
  const command = typeof t.command === 'string' ? t.command : undefined;
  const cwd = typeof e.cwd === 'string' ? e.cwd : '';
  const ev = {
    at: now,
    event: str(e.hook_event_name, 40),
    session: str(e.session_id, 80),
    project: cwd ? str(cwd.split(/[\\/]+/).filter(Boolean).pop(), 60) : undefined,
    tool: str(e.tool_name, 60),
    target:
      shortPath(path) ??
      str(t.pattern, 80) ??
      (t.url ? hostOf(t.url) : undefined) ??
      str(t.query, 80) ??
      (command ? scrubCommand(command) : undefined) ??
      str(t.description, 60),
    subagent: str(t.subagent_type, 60),
    desc: t.subagent_type ? str(t.description, 60) : undefined,
    bg: t.run_in_background ? true : undefined,
    agent: str(e.agent_id, 80),
    agentType: str(e.agent_type, 60),
    dossier: hasDossier(path) || hasDossier(command) || hasDossier(t.pattern) ? true : undefined,
    cover: /[\\/]\.covers[\\/]/.test(cwd) ? str(cwd.split(/[\\/]+/).filter(Boolean).pop(), 80) : undefined,
    note: e.hook_event_name === 'Notification' ? str(String(e.message ?? ''), 120) : undefined,
    perm: e.hook_event_name === 'Notification' && e.notification_type === 'permission_prompt' ? true : undefined,
  };
  if (wantsReport(ev.event, ev.tool)) {
    const report = maskText(reportText(e));
    if (report) {
      ev.report = report;
      const { issues, concerns } = extractNotes(report);
      if (issues.length) ev.issues = issues;
      if (concerns.length) ev.concerns = concerns;
    }
  } else if (ev.event === 'Stop' && !ev.agent && typeof e.last_assistant_message === 'string') {
    // The Handler's own end of turn: only a masked SHORT SUMMARY rides along (the full text never enters the Wire), so the Ops
    // Room can note a reply to the boss. Only the room's reply gate uses it; no issues are read from it; the dead drop never gets it.
    const report = summarizeReply(e.last_assistant_message);
    if (report) ev.report = report;
  }
  if (ev.event === 'Stop' && e.stop_hook_active === true) ev.hookActive = true;   // the Stop after a Stop-block: the Handler's answer to it
  return clean(ev);
}

const FIELDS = {
  event: 40, session: 80, project: 60, tool: 60, target: 80, subagent: 60, desc: 60,
  agent: 80, agentType: 60, cover: 80, note: 120,
};

/** An already-redacted event (e.g. from replay.mjs). Re-sanitise: known fields only. */
function fromReplay(e, now) {
  const ev = { at: now };
  for (const [k, n] of Object.entries(FIELDS)) ev[k] = str(e[k], n);
  if (e.bg === true) ev.bg = true;
  if (e.dossier === true) ev.dossier = true;
  if (e.perm === true) ev.perm = true;
  if (wantsReport(ev.event, ev.tool)) {
    ev.report = maskText(e.report);
    const issues = maskList(e.issues), concerns = maskList(e.concerns);
    if (issues.length) ev.issues = issues;
    if (concerns.length) ev.concerns = concerns;
  }
  return clean(ev);
}

function clean(ev) {
  for (const k of Object.keys(ev)) if (ev[k] === undefined) delete ev[k];
  return ev.event && ev.session ? ev : null;
}

export function redact(e, now = Date.now()) {
  if (!e || typeof e !== 'object' || Array.isArray(e)) return null;
  if (typeof e.hook_event_name === 'string') return fromHook(e, now);
  if (typeof e.event === 'string' && typeof e.session === 'string') return fromReplay(e, now);
  return null;
}
