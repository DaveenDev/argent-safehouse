#!/usr/bin/env node
// Writes dossier/skills.md into agents/*.md.
//   preload skills -> frontmatter `skills:` (YAML list)
//   shelf skills   -> generated block at the end of the body
// Usage: node bin/skills-sync.mjs [--check] [--dry-run]
//   [--manifest FILE] [--agents DIR] [--skills-dir DIR]   (paths default to the repo / ~/.claude/skills)
// Only files under the agents dir are ever written. Node built-ins only.
import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';

const BEGIN = '<!-- skills-shelf:begin -->';
const END = '<!-- skills-shelf:end -->';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BLOCK_RE = /\r?\n<!-- skills-shelf:begin -->[\s\S]*?<!-- skills-shelf:end -->\r?\n/;

export function parseManifest(text) {
  const rows = [];
  const errors = [];
  text.split(/\r?\n/).forEach((line, i) => {
    const t = line.trim();
    if (!t.startsWith('|')) return;
    const cells = t.replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
    if (cells.every((c) => /^:?-+:?$/.test(c))) return; // separator
    if (cells[0].toLowerCase() === 'skill' && cells[1]?.toLowerCase() === 'agent') return; // header
    const [skill, agent, mode, note = ''] = cells;
    if (!skill || !agent || !/^[\w.:-]+$/.test(skill) || !/^[\w-]+$/.test(agent)) {
      errors.push(`skills.md line ${i + 1}: bad skill/agent`);
      return;
    }
    if (mode !== 'preload' && mode !== 'shelf') {
      errors.push(`skills.md line ${i + 1}: mode must be preload or shelf`);
      return;
    }
    rows.push({ skill, agent, mode, note, plugin: /\bplugin\b/i.test(note) });
  });
  return { rows, errors };
}

export function groupByAgent(rows) {
  const m = new Map();
  for (const r of rows) {
    if (!m.has(r.agent)) m.set(r.agent, { preload: [], shelf: [] });
    const g = m.get(r.agent)[r.mode];
    if (!g.some((x) => x.skill === r.skill)) g.push(r);
  }
  return m;
}

// Note shown on the shelf: everything except a bare "plugin" marker.
function shelfNote(s) {
  return s.note && s.note.toLowerCase() !== 'plugin' ? ` — ${s.note}` : '';
}

export function applyToAgent(text, { preload, shelf }) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  if (lines[0] !== '---') throw new Error('no frontmatter');
  const close = lines.indexOf('---', 1);
  if (close < 0) throw new Error('unterminated frontmatter');
  // frontmatter: drop the old skills key and its list items
  const fm = [];
  let insertAt = -1;
  for (let i = 1; i < close; i++) {
    if (/^skills\s*:/.test(lines[i])) {
      insertAt = fm.length;
      while (i + 1 < close && /^(\s+\S|\s*-)/.test(lines[i + 1])) i++;
      continue;
    }
    fm.push(lines[i]);
  }
  if (preload.length) {
    const block = ['skills:', ...preload.map((s) => `  - ${s.skill}`)];
    fm.splice(insertAt < 0 ? fm.length : insertAt, 0, ...block);
  }
  let out = ['---', ...fm, '---', ...lines.slice(close + 1)].join(eol);
  out = out.replace(BLOCK_RE, '');
  if (shelf.length) {
    if (!out.endsWith('\n')) out += eol;
    const body = [
      BEGIN,
      'Shelf (call by name when the task needs them):',
      ...shelf.map((s) => `- ${s.skill}${shelfNote(s)}`),
      END,
    ];
    out += eol + body.join(eol) + eol;
  }
  return out;
}

function lineDiff(a, b) {
  const x = a.split(/\r?\n/);
  const y = b.split(/\r?\n/);
  const L = Array.from({ length: x.length + 1 }, () => new Array(y.length + 1).fill(0));
  for (let i = x.length - 1; i >= 0; i--) {
    for (let j = y.length - 1; j >= 0; j--) {
      L[i][j] = x[i] === y[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
    }
  }
  const out = [];
  let i = 0;
  let j = 0;
  while (i < x.length && j < y.length) {
    if (x[i] === y[j]) { i++; j++; }
    else if (L[i + 1][j] >= L[i][j + 1]) out.push(`- ${x[i++]}`);
    else out.push(`+ ${y[j++]}`);
  }
  while (i < x.length) out.push(`- ${x[i++]}`);
  while (j < y.length) out.push(`+ ${y[j++]}`);
  return out.join('\n');
}

// Returns an exit code: 0 ok, 1 out of sync (--check), 2 error.
export function run({ manifest, agentsDir, skillsDir, check = false, dryRun = false, out = console.log, err = console.error }) {
  const { rows, errors } = parseManifest(readFileSync(manifest, 'utf8'));
  if (errors.length) { errors.forEach((e) => err(`error: ${e}`)); return 2; }
  const groups = groupByAgent(rows);
  const files = new Set(readdirSync(agentsDir).filter((f) => f.endsWith('.md')).map((f) => f.slice(0, -3)));
  let bad = false;
  for (const agent of groups.keys()) {
    if (!files.has(agent)) {
      err(`error: manifest lists unknown agent "${agent}" (no ${join(agentsDir, `${agent}.md`)})`);
      bad = true;
    }
  }
  if (bad) return 2;
  for (const r of rows) {
    if (!r.plugin && !existsSync(join(skillsDir, r.skill))) {
      err(`warning: skill "${r.skill}" (${r.agent}) not found in ${skillsDir} and not marked plugin`);
    }
  }
  let stale = 0;
  for (const agent of [...files].sort()) {
    const g = groups.get(agent) || { preload: [], shelf: [] };
    const file = join(agentsDir, `${agent}.md`);
    const old = readFileSync(file, 'utf8');
    let next;
    try { next = applyToAgent(old, g); } catch (e) { err(`error: ${agent}.md: ${e.message}`); return 2; }
    if (next === old) continue;
    stale++;
    if (check) { err(`out of sync: agents/${agent}.md`); continue; }
    if (dryRun) { out(`--- agents/${agent}.md\n${lineDiff(old, next)}`); continue; }
    writeFileSync(file, next);
    out(`updated agents/${agent}.md`);
  }
  if (check) return stale ? 1 : 0;
  if (!stale) out('agents already in sync');
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const a = process.argv.slice(2);
  const opt = (n, d) => { const i = a.indexOf(n); return i >= 0 ? a[i + 1] : d; };
  process.exitCode = run({
    manifest: opt('--manifest', join(ROOT, 'dossier', 'skills.md')),
    agentsDir: opt('--agents', join(ROOT, 'agents')),
    skillsDir: opt('--skills-dir', process.env.ARGENT_SKILLS_DIR || join(homedir(), '.claude', 'skills')),
    check: a.includes('--check'),
    dryRun: a.includes('--dry-run'),
  });
}
