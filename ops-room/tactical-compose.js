// Tactical Operations Room composer: @mention parsing, suggestions and the ready-to-paste prompt.
// Pure module. The Ops Room is read-only: nothing here sends anything to a session, it only builds text to copy.

import { keyOfEntity } from './team.js';
import { personaOf } from './personas.js';

/**
 * Agents at the table as [{ key, name, title, kind, standby }]: the Handler always first, one entry per key.
 * With a `team` (list of keys) every team member is listed even when it has not spawned (standby: true), after the live ones.
 * A live operative that is not on the team is still listed (real activity is never hidden). Without a team only live ones are listed.
 */
export function agentsFrom(members, titleOf, team = null) {
  const out = [{ key: 'handler', name: 'Handler', title: 'Handler', kind: 'handler', standby: false }];
  const seen = new Set(['handler']);
  for (const m of members) {
    if (m.kind === 'handler') continue;
    const key = keyOfEntity(m);   // always parseable as @key
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ key, name: m.name, title: titleOf(m.type), kind: 'op', standby: false });
  }
  for (const key of Array.isArray(team) ? team : []) {
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ key, name: key.charAt(0).toUpperCase() + key.slice(1), title: titleOf(key), kind: 'op', standby: true });
  }
  return out;
}

/** The "@query" the caret is in, or null. `start` is the index of the "@". */
export function activeMention(text, caret = text.length) {
  const m = /(?:^|\s)@([\w-]*)$/.exec(String(text).slice(0, caret));
  return m ? { start: caret - m[1].length - 1, query: m[1] } : null;
}

/** Agents matching a query: name/key/persona-name prefix first, then a title-word prefix, then any substring. */
export function filterSuggestions(agents, query = '') {
  const q = query.toLowerCase();
  if (!q) return [...agents];
  const scored = [];
  agents.forEach((a, i) => {
    const key = a.key.toLowerCase(), name = a.name.toLowerCase(), title = a.title.toLowerCase();
    const persona = personaOf(a.key)?.name.toLowerCase() ?? '';   // "@kao" finds counterintel; the mention stays @key
    let s = -1;
    if (key.startsWith(q) || name.startsWith(q) || (persona && persona.startsWith(q))) s = 0;
    else if (title.split(/[\s.]+/).some((w) => w.startsWith(q))) s = 1;
    else if (key.includes(q) || name.includes(q) || title.includes(q)) s = 2;
    if (s >= 0) scored.push({ a, s, i });
  });
  return scored.sort((x, y) => x.s - y.s || x.i - y.i).map((x) => x.a);
}

/** Replace the "@query" at the caret with "@key ". Returns { text, caret }. */
export function applySuggestion(text, caret, agent) {
  const m = activeMention(text, caret);
  if (!m) return { text, caret };
  const after = text.slice(caret);
  const ins = `@${agent.key}${/^\s/.test(after) ? '' : ' '}`;
  const next = text.slice(0, m.start) + ins + after;
  return { text: next, caret: m.start + ins.length + (/^\s/.test(after) ? 1 : 0) };
}

/** Every "@key" in the text that names an agent at the table: [{ key, start, end }] (end exclusive). */
export function parseMentions(text, agents) {
  const keys = new Set(agents.map((a) => a.key));
  const out = [];
  const re = /(^|\s)@([\w-]+)/g;
  let m;
  while ((m = re.exec(text))) {
    const key = m[2].toLowerCase();
    if (!keys.has(key)) continue;
    const start = m.index + m[1].length;
    const end = start + 1 + m[2].length;
    // also swallow a possessive and trailing punctuation: "@forger's," is just the mention
    const tail = /^(?:['’]s)?[,:;.!?]*/.exec(text.slice(end))[0];
    out.push({ key, start, end, cut: end + tail.length });
  }
  return out;
}

const list = (a) => (a.length < 2 ? a.join('') : `${a.slice(0, -1).join(', ')} and ${a.at(-1)}`);

/**
 * Turn a message into a prompt to paste into the Claude Code session.
 *   "@forger check the tests"          -> "Ask the forger operative to: check the tests"
 *   "@forger @sweeper check the tests" -> "Ask the forger and sweeper operatives to: check the tests"
 *   "@handler what is left?"           -> "what is left?"   (plain text for the Handler)
 * Returns { prompt, body, mentions: [keys], operatives: [keys], handler } or null when there is nothing to say.
 */
export function buildPrompt(text, agents) {
  const found = parseMentions(String(text ?? ''), agents);
  let body = '';
  let at = 0;
  for (const f of found) { body += String(text).slice(at, f.start); at = Math.max(at, f.cut); }
  body += String(text).slice(at);
  body = body.replace(/\s+/g, ' ').trim().replace(/^[,:;\s-]+/, '').trim();
  if (!body) return null;
  const mentions = [...new Set(found.map((f) => f.key))];
  const operatives = mentions.filter((k) => k !== 'handler');
  const prompt = operatives.length ? `Ask the ${list(operatives)} operative${operatives.length > 1 ? 's' : ''} to: ${body}` : body;
  return { prompt, body, mentions, operatives, handler: mentions.includes('handler') };
}

/** The opening of a question about one issue ("Ask" in the Issues tray): put in the composer, never sent by itself. At most 120 chars of title. */
export function aboutIssue(issue) {
  const title = String(issue?.title ?? '').replace(/\s+/g, ' ').trim();
  return `Re: issue #${issue?.n} ${title.length > 120 ? `${title.slice(0, 119)}…` : title}: `;
}

