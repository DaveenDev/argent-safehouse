import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { shortCommand, targetSummary, toolLine, agentCounts, stageSummary, newLogEntries, nextFocusIndex, planTicker, LiveGate, rosterPlan } from '../ops-room/a11y.js';
import { pickTrap } from '../ops-room/dialog.js';
import { cardText, Kanban } from '../ops-room/tactical-kanban.js';
import { World } from '../ops-room/world.js';
import { Ops } from '../ops-room/state.js';

const map = JSON.parse(readFileSync(new URL('../ops-room/map.json', import.meta.url), 'utf8'));
const html = readFileSync(new URL('../ops-room/index.html', import.meta.url), 'utf8');

// ───────────── shortCommand / targetSummary ─────────────

test('shortCommand drops a leading cd chain and long paths', () => {
  assert.equal(shortCommand('cd "/home/alice/project" && sed -n 1,40p ops-room/main.js'), 'sed -n 1,40p ops-room/main.js');
  assert.equal(shortCommand('cd /a/b && cd c; git status'), 'git status');
  assert.equal(shortCommand('node "/home/alice/project/bin/cover.sh" chameleon x'), 'node cover.sh chameleon x');
  assert.equal(shortCommand('bash ~/argent-safehouse/bin/cover.sh chameleon ui'), 'bash cover.sh chameleon ui');
  assert.equal(shortCommand('cat /usr/lib/x/y.txt'), 'cat y.txt');
});

test('shortCommand keeps URLs and relative paths, takes the first useful line, caps the length', () => {
  assert.equal(shortCommand('curl https://example.com/a/b'), 'curl https://example.com/a/b');
  assert.equal(shortCommand('npm test\nnpm run build'), 'npm test');
  assert.equal(shortCommand('cd /x\n\ngit log --oneline'), 'git log --oneline');
  const long = shortCommand(`echo ${'word '.repeat(40)}`, 60);
  assert.ok(long.length <= 60 && long.endsWith('…'), long);
  assert.equal(shortCommand('git   status\t-s'), 'git status -s');
});

test('shortCommand: a cd cut off by the Wire length limit, or nothing at all, gives an empty string', () => {
  assert.equal(shortCommand('cd "/home/alice/project-chameleon-ui-p1-fixes/ops-'), '');
  assert.equal(shortCommand('cd /tmp'), '');
  assert.equal(shortCommand(''), '');
  assert.equal(shortCommand(null), '');
});

test('targetSummary: shell commands are shortened, file tools show the file name, the rest is clipped', () => {
  assert.equal(targetSummary({ tool: 'Bash', target: 'cd "E:/x y/z" && npm test' }), 'npm test');
  assert.equal(targetSummary({ tool: 'Bash', target: 'cd "E:/x y/z/ops-ro' }), 'shell command');
  assert.equal(targetSummary({ state: 'testing', target: 'cd /a && node --test' }), 'node --test');
  assert.equal(targetSummary({ tool: 'Read', target: '/home/alice/project/ops-room/main.js' }), 'main.js');
  assert.equal(targetSummary({ tool: 'Edit', target: 'ops-room/style.css' }), 'style.css');
  assert.equal(targetSummary({ tool: 'Grep', target: 'foo.*bar' }), 'foo.*bar');
  assert.equal(targetSummary({ tool: 'Glob', target: 'ops-room/**/*.js' }), 'ops-room/**/*.js');
  assert.equal(targetSummary({ tool: 'Bash', target: '' }), '');
  assert.equal(targetSummary({}), '');
  assert.ok(targetSummary({ tool: 'WebFetch', target: 'x'.repeat(200) }, 60).length <= 60);
});

test('toolLine: tool name plus a short target; mcp tool names are tidied', () => {
  assert.equal(toolLine({ tool: 'Edit', target: 'ops-room/main.js' }), 'Edit main.js');
  assert.equal(toolLine({ tool: 'Bash', target: 'cd /a && git status' }), 'Bash: git status');
  assert.equal(toolLine({ tool: 'mcp__ruflo__memory_store' }), 'ruflo › memory_store');
  assert.equal(toolLine({ tool: 'TodoWrite' }), 'TodoWrite');
  assert.equal(toolLine(null), '');
});

test('the Ops state remembers the last tool an agent used', () => {
  const ops = new Ops(new World(map));
  ops.apply({ at: 1, session: 's', project: 'p', event: 'PreToolUse', tool: 'Bash', target: 'cd "E:/a b" && npm test' });
  const h = ops.ents.get(ops.sessions.get('s').handler);
  assert.equal(h.tool, 'Bash');
  assert.equal(targetSummary(h), 'npm test');
});

// ───────────── Kanban card text ─────────────

test('cardText falls back: brief, report line, last tool, "No brief yet"', () => {
  assert.deepEqual(cardText({ desc: '  Fix the  header ' }), { text: 'Fix the header', kind: 'brief' });
  assert.deepEqual(cardText({ desc: '', report: '\n## Summary\n- done it all' }), { text: 'Summary', kind: 'report' });
  const lastTool = cardText({ desc: '', report: '', last: { tool: 'Edit', target: 'ops-room/main.js' } });
  assert.deepEqual(lastTool, { text: 'Last: Edit main.js', kind: 'tool' });
  assert.deepEqual(cardText({ desc: '', report: '' }), { text: 'No brief yet', kind: 'none' });
  assert.deepEqual(cardText(null), { text: 'No brief yet', kind: 'none' });
  assert.ok(cardText({ report: 'r'.repeat(300) }, 90).text.length <= 90);
});

test('a live card without a Task description shows its last tool', () => {
  const ops = new Ops(new World(map));
  const kb = new Kanban({ get: () => null, set() {} });
  const ev = (e) => { const x = { at: 1000, session: 's', project: 'api', ...e }; ops.apply(x); kb.observe(ops, x.at); };
  ev({ event: 'SubagentStart', agent: 'a1', agentType: 'forger' });
  assert.equal(cardText(kb.forSession('s')[0]).kind, 'none');
  ev({ event: 'PreToolUse', agent: 'a1', agentType: 'forger', tool: 'Edit', target: 'ops-room/style.css' });
  assert.deepEqual(cardText(kb.forSession('s')[0]), { text: 'Last: Edit style.css', kind: 'tool' });
});

// ───────────── canvas summary ─────────────

test('stageSummary counts working, Clearance and idle agents in plain words', () => {
  const ents = [
    { state: 'typing' }, { state: 'testing' }, { state: 'clearance' }, { state: 'break' }, { state: 'idle', away: true },
    { state: 'working', leaving: true },
  ];
  assert.deepEqual(agentCounts(ents), { total: 5, working: 2, clearance: 1, idle: 2 });
  assert.equal(stageSummary(ents, '3d'), 'Ops Room floor, 3D view. 5 agents: 2 working, 1 needs Clearance, 2 idle.');
  assert.equal(stageSummary([{ state: 'clearance' }, { state: 'clearance' }], '2d'), 'Ops Room floor, 2D view. 2 agents: 2 need Clearance.');
  assert.equal(stageSummary([{ state: 'reading' }], 'tactical'), 'Tactical Operations Room. 1 agent: 1 working.');
  assert.equal(stageSummary([], '2d'), 'Ops Room floor, 2D view. No agents on duty.');
  assert.equal(stageSummary(null, 'nope'), 'Ops Room floor, 2D view. No agents on duty.');
});

// ───────────── ticker diff, Tab wrap ─────────────

test('newLogEntries returns only the lines above the last one rendered; null asks for a quiet rebuild', () => {
  const a = { n: 1 }, b = { n: 2 }, c = { n: 3 };
  assert.deepEqual(newLogEntries([c, b, a], b), [c]);
  assert.deepEqual(newLogEntries([c, b, a], c), []);
  assert.equal(newLogEntries([c, b, a], { n: 9 }), null);     // replayed or reset
  assert.equal(newLogEntries([c, b, a], undefined), null);    // first fill
  assert.deepEqual(newLogEntries([], undefined), []);
});

test('nextFocusIndex wraps Tab at both ends and pulls outside focus in', () => {
  assert.equal(nextFocusIndex(3, 2, false), 0);
  assert.equal(nextFocusIndex(3, 0, true), 2);
  assert.equal(nextFocusIndex(3, 1, false), null);
  assert.equal(nextFocusIndex(3, 1, true), null);
  assert.equal(nextFocusIndex(3, -1, false), 0);
  assert.equal(nextFocusIndex(3, -1, true), 2);
  assert.equal(nextFocusIndex(0, -1, false), null);
});

// ───────────── markup ─────────────

test('index.html: live regions, canvas labels and dialog semantics are in place', () => {
  assert.match(html, /<span id="clearance-live"[^>]*role="status"/);
  assert.match(html, /<span id="conn"[^>]*role="status"[^>]*aria-live="polite"/);
  assert.match(html, /<ol id="ticker"[^>]*aria-live="off"[^>]*aria-relevant="additions"/);
  assert.match(html, /<canvas id="room" role="img" aria-label="[^"]+"/);
  assert.match(html, /<canvas id="room3d" role="img" aria-label="[^"]+"/);
  assert.match(html, /<canvas id="overlay3d" aria-hidden="true"/);
  assert.match(html, /id="detail"[^>]*role="dialog"[^>]*aria-modal="true"/);
  assert.match(html, /id="tac-copy"[^>]*role="dialog"[^>]*aria-modal="true"/);
});

test('Tactical composer: two fixed rows, everything above it clears --tac-bar; a team chip x asks before it removes', () => {
  const css = readFileSync(new URL('../ops-room/style.css', import.meta.url), 'utf8');
  assert.match(css, /\.stage\.tactical \{ --tac-bar: \d+px; \}/);
  assert.match(css, /\.stage\.tactical \.stage-toggles \{ bottom: calc\(var\(--tac-bar\)/);
  assert.match(css, /\.tac-composer \.team-ctl \{ flex: 1 1 100%;/);
  const ui = readFileSync(new URL('../ops-room/team-ui.js', import.meta.url), 'utf8');
  assert.match(ui, /confirm\([^)]*\)\) team\.remove\(k\)/);
  assert.match(ui, /'Remove ' \+ k \+ ' from the team'/);   // the accessible name of the x is unchanged
});

test('style.css: a coarse-pointer block sets 44px targets and leaves the base sizes alone', () => {
  const css = readFileSync(new URL('../ops-room/style.css', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const block = /@media \(pointer: coarse\) \{([\s\S]*?)\n\}/.exec(css)?.[1] ?? '';
  assert.match(block, /\.camera button \{[^}]*44px/);
  assert.match(block, /\.team-x \{[^}]*44px/);
  assert.match(block, /button:not\(\.team-x\)[^{]*\{[^}]*min-height: 44px/);
  assert.match(css, /\.camera button \{ min-width: 30px; height: 30px;/);   // the desktop look is unchanged
});

// ───────────── trap stack, ticker live state, roster plan (the pure parts; the DOM wiring needs a browser) ─────────────

const dlg = (name, open, inside) => ({ name, isOpen: () => open.v, contains: (n) => inside.has(n) });

test('pickTrap: only the newest open dialog that holds the focus traps Tab', () => {
  const a = { v: true }, b = { v: true };
  const list = [dlg('accounts', a, new Set(['a1', 'a2'])), dlg('copy', b, new Set(['b1']))];
  assert.equal(pickTrap(list, 'a1').name, 'accounts');     // focus in the older dialog: the newer one leaves it alone
  assert.equal(pickTrap(list, 'b1').name, 'copy');
  assert.equal(pickTrap(list, 'composer'), null);          // focus outside every dialog: no trap
  assert.equal(pickTrap(list, null), null);
  b.v = false;
  assert.equal(pickTrap(list, 'b1'), null);                // closed dialogs never trap
  const nested = [dlg('outer', { v: true }, new Set(['x'])), dlg('inner', { v: true }, new Set(['x']))];
  assert.equal(pickTrap(nested, 'x').name, 'inner');       // both hold the focus: the newest wins
});

test('planTicker: add lines, do nothing, or rebuild when the log was reset or replayed', () => {
  const a = { n: 1 }, b = { n: 2 }, c = { n: 3 };
  assert.deepEqual(planTicker([], undefined), { mode: 'none', added: [] });
  assert.equal(planTicker([a], undefined).mode, 'rebuild');            // first fill
  assert.deepEqual(planTicker([b, a], a), { mode: 'add', added: [b] });
  assert.equal(planTicker([b, a], b).mode, 'none');
  assert.equal(planTicker([c], a).mode, 'rebuild');                    // reset, or more lines than the log holds arrived at once
  assert.equal(planTicker([], a).mode, 'rebuild');
});

test('LiveGate: quiet until the refill has been rendered and the timer fires; any mute switches it off again', () => {
  const g = new LiveGate();
  assert.equal(g.live, false);
  assert.equal(g.rendered(), true);                  // first render: the caller starts the timer
  assert.equal(g.rendered(), false);                 // later renders do not restart it
  assert.equal(g.arm(), true);                       // timer fired: announcements on
  g.mute();                                          // rebuild, snapshot or reset
  assert.equal(g.live, false);
  assert.equal(g.rendered(), true);
  g.mute();                                          // muted again before the timer fired
  assert.equal(g.arm(), false);                      // a late timer must not switch it on
  assert.equal(g.rendered(), true);
  assert.equal(g.arm(), true);
});

test('rosterPlan: rebuild only when the markup changed, otherwise only the clocks move', () => {
  assert.equal(rosterPlan('<div>a</div>', null), 'rebuild');
  assert.equal(rosterPlan('<div>a</div>', '<div>a</div>'), 'clocks');
  assert.equal(rosterPlan('<div>b</div>', '<div>a</div>'), 'rebuild');
});

test('style.css: the Clearance live region has a real box (not display: contents)', () => {
  const css = readFileSync(new URL('../ops-room/style.css', import.meta.url), 'utf8');
  assert.match(css, /\.live-slot \{ display: inline-flex;/);
  assert.doesNotMatch(css, /\.live-slot \{ display: contents/);
});
