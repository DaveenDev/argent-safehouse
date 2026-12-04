import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clampText, wrapLines, layoutStacks, ChatLog, ReplyGate, REPLY_TTL_MS, Linger } from '../ops-room/tactical-chat.js';
import { agentsFrom, activeMention, filterSuggestions, applySuggestion, parseMentions, buildPrompt } from '../ops-room/tactical-compose.js';
import { seniorTitle } from '../ops-room/tactical-state.js';

// ───────────── chat ─────────────

test('clampText collapses whitespace and cuts at 140 with an ellipsis', () => {
  assert.equal(clampText('  a \n b  '), 'a b');
  const long = clampText('x'.repeat(300));
  assert.equal(long.length, 140);
  assert.ok(long.endsWith('…'));
  assert.equal(clampText('x'.repeat(140)).length, 140);
  assert.equal(clampText(null), '');
});

test('wrapLines wraps on words, breaks long words and ellipsizes past maxLines', () => {
  assert.deepEqual(wrapLines('aa bb cc dd', 5, 5), ['aa bb', 'cc dd']);
  assert.deepEqual(wrapLines('abcdefghij', 4, 5), ['abcd', 'efgh', 'ij']);
  const cut = wrapLines('one two three four five six', 8, 2);
  assert.equal(cut.length, 2);
  assert.ok(cut[1].endsWith('…'));
  assert.ok(cut.every((l) => l.length <= 8));
  assert.deepEqual(wrapLines('', 10, 3), []);
});

test('layoutStacks lifts a stack that would overlap its neighbour, leaves distant ones alone', () => {
  const dy = layoutStacks([
    { id: 'a', x: 100, y: 200, w: 120, h: 50 },
    { id: 'b', x: 150, y: 200, w: 120, h: 40 },     // overlaps a
    { id: 'c', x: 600, y: 200, w: 120, h: 40 },     // far away
  ]);
  assert.equal(dy.get('a'), 0);
  assert.equal(dy.get('b'), -(50 + 4));
  assert.equal(dy.get('c'), 0);
  const three = layoutStacks([
    { id: 'a', x: 0, y: 100, w: 50, h: 30 }, { id: 'b', x: 10, y: 100, w: 50, h: 30 }, { id: 'c', x: 20, y: 100, w: 50, h: 30 },
  ]);
  assert.equal(three.get('c'), -2 * 34);
});

test('ChatLog keeps spoken reports and the boss lines only: recent() returns the last 3, oldest first', () => {
  const chat = new ChatLog();
  for (let i = 1; i <= 4; i++) chat.addReport('s', { id: 'h', name: 'Handler', title: 'Handler', kind: 'report', text: `issue ${i}`, at: 1000 + i * 1000 });
  const r = chat.recent('s', 'h', 3, 6000);
  assert.deepEqual(r.map((m) => m.text), ['issue 2', 'issue 3', 'issue 4']);        // oldest first, newest last
  assert.equal(chat.recent('s', 'h', 3, 6000 + 60_000).length, 0);                  // too old to show
  assert.equal(chat.latestAuthor('s').id, 'h');
  chat.addYou('s', 'hello', 9000);
  assert.deepEqual(chat.latestAuthor('s'), { id: 'you', at: 9000 });
  assert.equal(chat.forSession('other').length, 0);
});

test('ReplyGate: armed Stop is spent once; unarmed Stop and a repeated at add nothing', () => {
  const g = new ReplyGate();
  assert.equal(g.take('s', 100), false);                 // no arm: Handler text never appears unprompted
  g.arm('s', 100);
  assert.equal(g.take('other', 150), false);             // another session's Stop does not spend it
  assert.equal(g.take('s', 200), true);
  assert.equal(g.take('s', 300), false);                 // consumed once
  g.arm('s', 250);
  assert.equal(g.take('s', 200), false);                 // the same session+at replayed: ignored
  assert.equal(g.take('s', 400), true);
});

test('ReplyGate: a Stop-block delivery is answered by the hookActive Stop, in either order of delivered and the blocked Stop', () => {
  const a = new ReplyGate();                             // delivered lands BEFORE the blocked Stop
  a.arm('s', 100, 'block');
  assert.equal(a.take('s', 110, false), false);          // the blocked Stop: the old turn's text
  assert.equal(a.take('s', 200, true), true);            // the Stop after the block: the reply
  const b = new ReplyGate();                             // delivered lands AFTER the blocked Stop
  assert.equal(b.take('s', 110, false), false);
  b.arm('s', 120, 'block');
  assert.equal(b.take('s', 200, true), true);
});

test('ReplyGate: a busy Handler is answered from its next prompt, not by the turn already running', () => {
  const g = new ReplyGate();
  g.arm('s', 100, 'prompt');
  assert.equal(g.take('s', 150), false);                 // the running turn's Stop, written before the message
  g.prompt('s');
  assert.equal(g.take('s', 200), true);
  g.prompt('s');                                         // a prompt with nothing armed does nothing
  assert.equal(g.take('s', 300), false);
});

test('ReplyGate: an arm expires after the TTL', () => {
  const g = new ReplyGate();
  g.arm('s', 0);
  assert.equal(g.take('s', REPLY_TTL_MS + 1), false);
  assert.equal(g.take('s', REPLY_TTL_MS + 2), false);    // and is gone, not just skipped once
});

test('Tactical.onHandlerStop writes one masked reply to the Transcript only when armed, and no ticker or bubble shows it', async () => {
  const { Tactical } = await import('../ops-room/tactical.js');
  const t = Object.create(Tactical.prototype);
  t.chat = new ChatLog(); t.replies = new ReplyGate();
  t.ops = { sessions: new Map([['s', { handler: 'h1', project: 'api' }]]), ents: new Map([['h1', { id: 'h1' }]]) };
  const ev = { event: 'Stop', session: 's', at: 500, report: 'All done.' };
  assert.equal(t.onHandlerStop(ev), false);
  assert.equal(t.chat.forSession('s').length, 0);
  t.armReply('s', undefined, 400);                                       // console route, Handler idle
  assert.equal(t.onHandlerStop({ ...ev, agent: 'a1' }), false);          // an operative's Stop is not the Handler's reply
  assert.equal(t.onHandlerStop(ev), true);
  assert.equal(t.onHandlerStop({ ...ev, at: 600 }), false);
  const [m] = t.chat.forSession('s');
  assert.deepEqual([m.id, m.who, m.title, m.kind, m.text], ['h1', 'Handler', 'api', 'reply', 'All done.']);
  const src = (await import('node:fs')).readFileSync(new URL('../ops-room/tactical.js', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /ops\.log[^;\n]*addReport|addReport[^;\n]*ops\.log/);
});

test('Tactical arming: inbox_delivered via UserPromptSubmit is live, via Stop waits for hookActive, console send while busy waits for a prompt', async () => {
  const { Tactical } = await import('../ops-room/tactical.js');
  const mk = (state) => {
    const t = Object.create(Tactical.prototype);
    t.chat = new ChatLog(); t.replies = new ReplyGate();
    t.ops = { sessions: new Map([['s', { handler: 'h1', project: 'api' }]]), ents: new Map([['h1', { id: 'h1', state }]]) };
    return t;
  };
  const stop = (at, extra) => ({ event: 'Stop', session: 's', at, report: `text ${at}`, ...extra });
  const prompt = (at) => ({ event: 'UserPromptSubmit', session: 's', at });
  const a = mk('idle'); a.armReply('s', 'UserPromptSubmit', 100);
  assert.equal(a.onHandlerStop(stop(200)), true);
  const b = mk('idle'); b.armReply('s', 'Stop', 100);
  assert.equal(b.onHandlerStop(stop(150)), false);                       // the blocked Stop
  assert.equal(b.onHandlerStop(stop(200, { hookActive: true })), true);
  assert.deepEqual(b.chat.forSession('s').map((m) => m.text), ['text 200']);
  const c = mk('working'); c.armReply('s', undefined, 100);               // typed into the terminal mid-turn
  assert.equal(c.onHandlerStop(stop(150)), false);                       // the turn already running
  c.onHandlerPrompt({ ...prompt(160), agent: 'a1' });                    // an operative's prompt does not count
  assert.equal(c.onHandlerStop(stop(170)), false);
  c.onHandlerPrompt(prompt(180));
  assert.equal(c.onHandlerStop(stop(200)), true);
  const d = mk('idle'); d.armReply('s', undefined, 100);
  assert.equal(d.onHandlerStop({ event: 'Stop', session: 's', at: 150 }), false);   // a text-less Stop spends the arm without a line
  assert.equal(d.onHandlerStop(stop(200)), false);
  assert.equal(d.chat.forSession('s').length, 0);
});

test('the Transcript never records Wire log lines: ChatLog has no observe/seed, and tactical.js does not feed it from ops.log', async () => {
  const chat = new ChatLog();
  assert.equal(typeof chat.observe, 'undefined');
  assert.equal(typeof chat.seed, 'undefined');
  const src = (await import('node:fs')).readFileSync(new URL('../ops-room/tactical.js', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /chat\.(seed|observe)\(/);
});

test('Linger keeps a retired operative for ~6 s, then lets it go; handlers do not linger', () => {
  const lg = new Linger(6000);
  const h = { id: 'h', kind: 'handler', bubble: { at: 1 } };
  const f = { id: 'f', kind: 'op', bubble: { at: 1000, text: 'reported back' } };
  assert.equal(lg.update([h, f], 1000).length, 2);
  assert.deepEqual(lg.update([h], 1500).map((e) => e.id), ['h', 'f']);          // f left: still shown
  assert.deepEqual(lg.update([h], 7000).map((e) => e.id), ['h', 'f']);
  assert.deepEqual(lg.update([h], 7600).map((e) => e.id), ['h']);               // 6 s later: gone
  const lg2 = new Linger(6000);
  lg2.update([h], 0); assert.deepEqual(lg2.update([], 10).map((e) => e.id), []);
  const stale = { id: 's', kind: 'op', bubble: { at: 1 } };
  lg2.update([stale], 100_000); assert.deepEqual(lg2.update([], 100_100).length, 0);   // had not spoken lately
});

// ───────────── composer ─────────────

const members = [
  { id: 'h', kind: 'handler', name: 'Handler', type: 'handler' },
  { id: 'f', kind: 'op', name: 'Forger', type: 'forger' },
  { id: 'f2', kind: 'op', name: 'Forger', type: 'forger' },
  { id: 's', kind: 'op', name: 'Sweeper', type: 'sweeper' },
  { id: 'c', kind: 'op', name: 'Counterintel', type: 'counterintel' },
];
const agents = agentsFrom(members, seniorTitle);

test('agentsFrom: the Handler first and always, one entry per operative type', () => {
  assert.deepEqual(agents.map((a) => a.key), ['handler', 'forger', 'sweeper', 'counterintel']);
  assert.equal(agents[1].title, 'Sr. Programmer');
  assert.deepEqual(agentsFrom([], seniorTitle).map((a) => a.key), ['handler']);
});

test('activeMention finds the @query under the caret', () => {
  assert.deepEqual(activeMention('hi @fo', 6), { start: 3, query: 'fo' });
  assert.deepEqual(activeMention('@', 1), { start: 0, query: '' });
  assert.equal(activeMention('mail a@b', 8), null);                  // not a mention: no space before @
  assert.equal(activeMention('@fo bar', 7), null);                   // caret is past the token
  assert.deepEqual(activeMention('@fo bar', 3), { start: 0, query: 'fo' });
});

test('filterSuggestions: prefix first, then title words, then substrings; empty query lists everyone', () => {
  assert.equal(filterSuggestions(agents, '').length, 4);
  assert.deepEqual(filterSuggestions(agents, 'for').map((a) => a.key), ['forger']);
  assert.deepEqual(filterSuggestions(agents, 'prog').map((a) => a.key), ['forger']);          // title word
  assert.deepEqual(filterSuggestions(agents, 'sec').map((a) => a.key), ['counterintel']);     // Sr. Security Officer
  assert.deepEqual(filterSuggestions(agents, 'er').map((a) => a.key), ['handler', 'forger', 'sweeper', 'counterintel']);
  assert.deepEqual(filterSuggestions(agents, 'FOR').map((a) => a.key), ['forger']);
  assert.deepEqual(filterSuggestions(agents, 'zzz'), []);
  assert.equal(filterSuggestions(agents, 'ha')[0].key, 'handler');
});

test('applySuggestion completes the token and moves the caret', () => {
  assert.deepEqual(applySuggestion('ask @fo', 7, agents[1]), { text: 'ask @forger ', caret: 12 });
  assert.deepEqual(applySuggestion('@fo check', 3, agents[1]), { text: '@forger check', caret: 8 });
  assert.deepEqual(applySuggestion('plain', 5, agents[1]), { text: 'plain', caret: 5 });
});

test('parseMentions: several mentions allowed, unknown ones are plain text', () => {
  const m = parseMentions('@forger and @sweeper, see @nobody and a@b', agents);
  assert.deepEqual(m.map((x) => x.key), ['forger', 'sweeper']);
  assert.equal('@forger and @sweeper, see @nobody and a@b'.slice(m[1].start, m[1].end), '@sweeper');
});

test('buildPrompt: operatives become "Ask the ... to:", the Handler gets plain text', () => {
  assert.equal(buildPrompt('@forger check the tests', agents).prompt, 'Ask the forger operative to: check the tests');
  assert.equal(buildPrompt('check the tests @forger', agents).prompt, 'Ask the forger operative to: check the tests');
  assert.equal(buildPrompt('@forger @sweeper check the tests', agents).prompt, 'Ask the forger and sweeper operatives to: check the tests');
  assert.equal(buildPrompt('@forger @sweeper @counterintel go', agents).prompt, 'Ask the forger, sweeper and counterintel operatives to: go');
  assert.equal(buildPrompt('@handler what is left?', agents).prompt, 'what is left?');
  assert.equal(buildPrompt('just a note', agents).prompt, 'just a note');
  assert.equal(buildPrompt('@handler @forger fix it', agents).prompt, 'Ask the forger operative to: fix it');
  assert.equal(buildPrompt('@forger', agents), null);
  assert.equal(buildPrompt('   ', agents), null);
  assert.equal(buildPrompt('@ghost do it', agents).prompt, '@ghost do it');      // unknown mention stays in the text
});

test('mention keys are sanitised so every suggested agent can be parsed back', () => {
  const odd = [{ id: 'x', kind: 'op', name: 'Odd', type: 'my agent!v2' }, { id: 'y', kind: 'op', name: 'Plug', type: 'plugin:Code Reviewer' }];
  const ags = agentsFrom(odd, seniorTitle);
  assert.deepEqual(ags.map((a) => a.key), ['handler', 'my-agent-v2', 'code-reviewer']);
  for (const a of ags) assert.deepEqual(parseMentions(`@${a.key} go`, ags).map((m) => m.key), [a.key]);
  assert.equal(buildPrompt('@code-reviewer look', ags).prompt, 'Ask the code-reviewer operative to: look');
});

test('possessives and trailing punctuation after a mention are not left in the prompt', () => {
  assert.equal(buildPrompt("@forger's tests need a look", agents).prompt, 'Ask the forger operative to: tests need a look');
  assert.equal(buildPrompt('@forger, check the tests', agents).prompt, 'Ask the forger operative to: check the tests');
  assert.equal(buildPrompt('ping @sweeper: now', agents).prompt, 'Ask the sweeper operative to: ping now');
  assert.equal(buildPrompt('what now @handler?', agents).prompt, 'what now');
});

test('the Transcript holds spoken reports and the boss lines, complete (no Wire lines); bubbles come from the ReportDirector', () => {
  const chat = new ChatLog();
  chat.addReport('s', { id: 'f', name: 'Forger', title: 'Sr. Programmer', kind: 'explain', text: 'y'.repeat(500), at: 400 });
  chat.addYou('s', 'why?', 500);
  const all = chat.forSession('s');
  assert.deepEqual(all.map((m) => m.kind), ['explain', 'you']);
  assert.equal(all[0].text.length, 500);                      // an explanation is not cut at 140 characters
});
