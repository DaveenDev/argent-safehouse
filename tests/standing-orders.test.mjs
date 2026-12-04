// The Standing Orders are the block the installer puts in ~/.claude/CLAUDE.md. These tests keep the mission
// protocol there board-first (Reformation Phase 4): read order, item selection, after-work steps and Clearance.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const orders = readFileSync(new URL('../standing-orders.md', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const protocol = orders.slice(orders.indexOf('## Mission protocol'));
const part = (from, to) => protocol.slice(protocol.indexOf(from), to ? protocol.indexOf(to) : undefined);
const inOrder = (text, words) => {
  let at = -1;
  for (const w of words) {
    const next = text.indexOf(w, at + 1);
    assert.ok(next > at, `"${w}" is missing or out of order`);
    at = next;
  }
};

test('before work: project.md, board.md, state.md, in that order', () => {
  inOrder(part('Before any mission', 'Main session'), ['project.md', 'board.md', 'state.md']);
});

test('before work: finds the current phase and item, then continues or creates a mission', () => {
  inOrder(part('Before any mission', 'Main session'),
    ['current phase', 'IN_PROGRESS', 'BLOCKED', 'READY', 'depends_on', 'existing mission', 'continue', 'create']);
});

test('the Case Officer splits the item and writes the mission file, not the Handler', () => {
  assert.match(protocol, /continue it, or have the\s+Case Officer create one/);
  assert.match(protocol, /brief the Case Officer \(it splits the item into mission tasks and writes the mission\s+file\)/);
  assert.doesNotMatch(protocol, /split work into missions/);
});

test('rules.md: the CLI fallback is limited and never gets around a denied Case Officer write', () => {
  const rules = readFileSync(new URL('../dossier/rules.md', import.meta.url), 'utf8').replace(/\s+/g, ' ');
  assert.match(rules, /\*\*No Case Officer available\*\* means its agent file is not installed or spawning it fails\./);
  assert.match(rules, /say in your report that you used this fallback and why/);
  assert.match(rules, /A denied Case Officer write is not "unavailable": never make that write for it with the CLI\./);
  assert.match(rules, /only within your execution decisions \(`boss-profile\.md`\) and step 5 above/);
});

test('after work: verify, mission, board, evidence, decision, state', () => {
  inOrder(part('After every mission', 'Execution vs strategic'),['verify', 'mission', 'board.md', 'evidence', 'decisions.md', 'state.md']);
});

test('the board grants no Clearance, and strategic decisions stay with the boss', () => {
  assert.match(protocol, /board[^.]*never grants Clearance/i);
  assert.match(protocol, /Execution vs strategic/);
  assert.match(protocol, /Never merge, push, publish, spend money or delete data without Clearance/);
});

test('no command line runs a bare bash (L-03: on this PATH it is WSL\'s bash)', () => {
  // a bare call is a line, or a code span, that starts with "bash " (the full-path form starts with a quote)
  assert.doesNotMatch(orders, /(^|`)\s*bash\s/m);
});
