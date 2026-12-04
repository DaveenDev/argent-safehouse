import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  ReportDirector, lineMs, toLines, splitSentences, summarizeReport, idleText, pendingSentences, explainSentences, pendingIssues, idleReports, ownerCard,
  setSpeak, BUBBLE_LINES, LINE_MS_MIN, LINE_MS_MAX, HOLD_MS, OUT_MS, IDLE_START_MS, IDLE_GAP_MS, IDLE_ROUND_PAUSE_MS, PENDING_GAP_MS,
  QUIET_AFTER_BOSS_MS, MAX_EXPLAIN_CHARS, IDLE_ALPHA, FADE_MS,
} from '../ops-room/tactical-reports.js';
import { IssueBook } from '../ops-room/issues-state.js';
import { ChatLog, MAX_MESSAGE_CHARS, MAX_REPORT_CHARS } from '../ops-room/tactical-chat.js';

const H = { id: 'h', key: 'handler', name: 'Handler', title: 'proj', kind: 'handler' };
const F = { id: 'f', key: 'forger', name: 'Forger', title: 'Sr. Programmer', kind: 'op' };
const S = { id: 's', key: 'sweeper', name: 'Sweeper', title: 'Sr. QA', kind: 'op' };
const iss = (n, from, ownerId, title = `Problem ${n}`, sev = '') => ({ key: `k${n}`, n, title, from, sev, ownerId });

/** Director with a table; `now` starts at 0. Quiet by default: idle starts IDLE_START_MS after the first sync. */
function room(data = {}, opts = {}) {
  const d = new ReportDirector({ cols: 30, idleReports: true, ...opts });   // the idle machinery is tested with it on; the default is off (see the last test)
  const base = { session: 's1', members: [H, F, S], pending: [], idle: [], ...data };
  d.sync(base, 0);
  return { d, data: base, sync: (patch, now) => d.sync({ ...base, ...patch }, now) };
}
const idle = [{ id: 'f', text: 'Done: fixed the token bug.' }, { id: 's', text: 'Done: all tests pass.' }];

// ───────────── text ─────────────

test('lineMs: a line takes 0.9 to 1.4 s, a longer one a little longer', () => {
  assert.equal(lineMs(''), 900);
  assert.equal(lineMs('hi'), LINE_MS_MIN);
  assert.equal(lineMs('x'.repeat(25)), 900);
  assert.equal(lineMs('x'.repeat(50)), 1200);
  assert.ok(lineMs('x'.repeat(40)) > lineMs('x'.repeat(20)));
  assert.equal(lineMs('x'.repeat(400)), 1400);
  assert.equal(lineMs('x'.repeat(200)), LINE_MS_MAX);
  assert.ok(LINE_MS_MIN === 900 && LINE_MS_MAX === 1400);
});

test('splitSentences splits on sentence ends and newlines; summarizeReport takes the first real sentence without markdown', () => {
  assert.deepEqual(splitSentences('Found a bug. It is bad! Fix it\nNow please.'), ['Found a bug.', 'It is bad!', 'Fix it', 'Now please.']);
  assert.equal(summarizeReport('## Summary\n\n- **Fixed** the `token` expiry. Added tests.\n\nIssues:\n- one'), 'Fixed the token expiry.');
  assert.equal(summarizeReport(''), '');
  assert.equal(idleText({ report: 'All green. Nothing else.' }), 'Done: All green.');
  assert.equal(idleText({ desc: 'Fix token expiry' }), 'Finished: Fix token expiry.');
  assert.equal(idleText({}), '');
});

test('pendingSentences: the owner reports for itself, the Handler speaks for an absent owner', () => {
  const own = pendingSentences(iss(3, 'Forger', 'f', 'Token never expires', 'High'), false);
  assert.ok(own[0].startsWith('Boss'));
  assert.ok(own.join(' ').includes('#3 (High): Token never expires.'));
  const via = pendingSentences(iss(3, 'Forger', null), true);
  assert.ok(via[0].includes('Forger'));
});

const issue = (over = {}) => ({
  key: 'k', n: 7, title: 'Token never expires', from: 'Forger', sev: 'High', project: 'demo', status: 'open', session: 's1',
  description: 'Found: The token never expires. It lives in auth.js.\n\nReported: Forger, project demo, 14:05.\n\nFull report: Done. I changed three files. Tests pass. Also check the cache. Fifth sentence.',
  ...over,
});

test('explainSentences is built from the issue text, concerns and reporter only, split into sentences', () => {
  const s = explainSentences(issue(), { concerns: ['Rollout may break old sessions'] });
  assert.equal(s[0], 'Forger reported issue #7, rated High.');
  assert.ok(s.includes('The token never expires.') && s.includes('It lives in auth.js.'));
  assert.ok(s.some((x) => x.startsWith('Reported by Forger, project demo')));
  assert.ok(s.includes('Concern: Rollout may break old sessions.'));
  assert.ok(!s.includes('Fifth sentence.'));                       // only the start of the full report
  assert.ok(s.at(-1).includes('fix, skip or defer'));
  assert.ok(s.every((x) => /[.!?…:]$/.test(x)));
});

test('an explanation is not truncated at MAX_MESSAGE_CHARS, but has its own cap', () => {
  const long = Array.from({ length: 40 }, (_, i) => `Sentence number ${i} says something quite long about the issue.`).join(' ');
  const s = explainSentences(issue({ description: `Found: ${long}` }));
  const chars = s.join(' ').length;
  assert.ok(chars > MAX_MESSAGE_CHARS && chars <= MAX_EXPLAIN_CHARS + 80, String(chars));
  assert.ok(toLines(s, 30).every((l) => l.length <= 30));
  assert.ok(toLines(s, 30).length > BUBBLE_LINES);
});

test('ChatLog.addReport keeps a spoken report complete (own cap), while a wire line stays at 140', () => {
  const chat = new ChatLog();
  const text = 'word '.repeat(100).trim();                       // 499 chars
  chat.addReport('s1', { id: 'f', name: 'Forger', title: 'Sr. Programmer', kind: 'explain', text, at: 5 });
  assert.equal(chat.forSession('s1')[0].text, text);
  assert.equal(chat.forSession('s1')[0].kind, 'explain');
  chat.addReport('s1', { id: 'f', name: 'Forger', text: 'x'.repeat(5000), at: 6 });
  assert.equal(chat.forSession('s1')[1].text.length, MAX_REPORT_CHARS);
  assert.equal(chat.recent('s1', 'f', 3, 6).length, 2);           // addReport never becomes a bubble by itself: the director decides that
});

// ───────────── from the issue book to owners ─────────────

const card = (over = {}) => ({ id: 'e1', n: 1, session: 's1', name: 'Forger', status: 'reported', reportedAt: 10, issues: ['[High] Token never expires', 'Cache is stale'], concerns: ['Check rollout'], report: 'Fixed it.', ...over });

test('pendingIssues keeps open issues of the session and finds the owner through the IssueBook key', () => {
  const book = new IssueBook();
  const cards = [card(), card({ id: 'e2', n: 2, name: 'Sweeper', issues: ['Flaky test'] }), card({ id: 'e3', n: 3, session: 's2', issues: ['Other session'] })];
  book.sync(cards);
  const items = book.list();
  const p = pendingIssues(items, cards, 's1');
  assert.deepEqual(p.map((x) => [x.n, x.ownerId, x.from]), [[1, 'e1', 'Forger'], [2, 'e1', 'Forger'], [3, 'e2', 'Sweeper']]);
  assert.equal(ownerCard(items[0], cards).id, 'e1');
  book.afterSend([{ n: 2, verb: 'defer' }]);
  assert.deepEqual(pendingIssues(book.list(), cards, 's1').map((x) => x.n), [1, 3]);       // deferred is not pending
  assert.deepEqual(pendingIssues(items, [], 's1').map((x) => x.ownerId), [null, null]);   // no card (issue #2 is deferred, so two are open): nobody known, the Handler speaks
});

test('idleReports: only DONE missions with something to say, in card order', () => {
  const r = idleReports([card({ n: 2, id: 'b', report: 'Second.' }), card({ n: 1, id: 'a', report: 'First.' }), card({ id: 'c', n: 3, status: 'progress' }), card({ id: 'd', n: 4, report: '', desc: '' })]);
  assert.deepEqual(r, [{ id: 'a', text: 'Done: First.' }, { id: 'b', text: 'Done: Second.' }]);
});

// ───────────── the director: priority, one speaker, round-robin ─────────────

test('nothing is said before the idle start delay, then the idle round begins with one speaker', () => {
  const { d } = room({ idle });
  assert.equal(d.tick(IDLE_START_MS - 1).done, true);
  const v = d.tick(IDLE_START_MS);
  assert.equal(v.done, false);
  assert.equal(v.kind, 'idle');
  assert.equal(v.speakerId, 'f');
  assert.equal(v.alpha, IDLE_ALPHA);                                // idle is the quietest
  assert.deepEqual(v.lines.map((l) => l.text), ['Done: fixed the token bug.']);
});

test('idle reports go one by one, round-robin, with a calm pause, then the round rests', () => {
  const { d } = room({ idle });
  const t0 = IDLE_START_MS;
  assert.equal(d.tick(t0).speakerId, 'f');
  const endF = d.cur.doneAt;
  assert.equal(d.tick(endF - 1).speakerId, 'f');                    // nobody else speaks at the same time
  assert.equal(d.tick(endF).done, true);                            // pause
  assert.equal(d.tick(endF + IDLE_GAP_MS - 1).done, true);
  assert.equal(d.tick(endF + IDLE_GAP_MS).speakerId, 's');
  const endS = d.cur.doneAt;
  assert.equal(d.tick(endS + IDLE_GAP_MS).done, true);              // round complete: a long rest, not the next gap
  assert.equal(d.tick(endS + IDLE_ROUND_PAUSE_MS - 1).done, true);
  assert.equal(d.tick(endS + IDLE_ROUND_PAUSE_MS).speakerId, 'f');  // next round starts with the first again
});

test('a pending report beats idle at once, is spoken by its owner, and idle waits behind it', () => {
  const { d, sync } = room({ idle });
  assert.equal(d.tick(IDLE_START_MS).kind, 'idle');
  sync({ idle, pending: [iss(1, 'Sweeper', 's', 'Flaky test', 'Med')] }, IDLE_START_MS + 500);
  const v = d.tick(IDLE_START_MS + 500);
  assert.equal(v.kind, 'pending');
  assert.equal(v.speakerId, 's');
  assert.ok(v.lines[0].text.length > 0);
  const end = d.cur.doneAt;
  sync({ idle, pending: [] }, end);                                 // it was told: no longer pending
  assert.equal(d.tick(end).done, true);
  assert.equal(d.tick(end + IDLE_GAP_MS).kind, 'idle');
});

test('pending reports are told once each, one at a time, in order, with a pause', () => {
  const { d } = room({ pending: [iss(2, 'Sweeper', 's'), iss(1, 'Forger', 'f')] });
  const a = d.tick(0);
  assert.equal(a.kind, 'pending');
  assert.equal(a.speakerId, 's');                                   // list order is the caller's (pendingIssues sorts by number)
  const end = d.cur.doneAt;
  assert.equal(d.tick(end + PENDING_GAP_MS - 1).done, true);
  assert.equal(d.tick(end + PENDING_GAP_MS).speakerId, 'f');
  const end2 = d.cur.doneAt;
  assert.equal(d.tick(end2 + PENDING_GAP_MS).done, true);           // both told: not repeated
});

test('an issue with no known owner, or an owner who is not at the table, is spoken by the Handler', () => {
  const { d } = room({ pending: [iss(1, 'Ghost', null), iss(2, 'Gone', 'zzz')] });
  const v = d.tick(0);
  assert.equal(v.speakerId, 'h');
  assert.ok(v.lines.map((l) => l.text).join(' ').includes('speaking for') || v.lines[0].text.length > 0);
  const lines = d.cur.lines.join(' ');
  assert.ok(lines.includes('Ghost'));
});

test('a boss action clears the idle report at once and keeps the room quiet for 20 s, then idle resumes', () => {
  const { d } = room({ idle });
  assert.equal(d.tick(IDLE_START_MS).kind, 'idle');
  const t = IDLE_START_MS + 1000;
  assert.equal(d.interrupt('composer', t), true);
  assert.equal(d.tick(t).done, true);                               // cleared immediately
  assert.equal(d.tick(t + QUIET_AFTER_BOSS_MS - 1).done, true);
  const v = d.tick(t + QUIET_AFTER_BOSS_MS);
  assert.equal(v.kind, 'idle');
  assert.equal(v.speakerId, 'f');                                   // the interrupted turn is not lost
});

test('a boss action while a pending report plays does not cut it, and pending still takes the stage during the quiet time', () => {
  const { d, sync } = room({ pending: [iss(1, 'Forger', 'f')], idle });
  assert.equal(d.tick(0).kind, 'pending');
  assert.equal(d.interrupt('bar', 500), false);
  assert.equal(d.tick(501).kind, 'pending');
  const end = d.cur.doneAt;
  sync({ pending: [iss(2, 'Sweeper', 's')], idle }, end + 10);
  assert.equal(d.tick(end + PENDING_GAP_MS + 10).speakerId, 's');   // quiet applies to idle only
});

test('explain replaces whatever is on stage immediately and is spoken by the owner (or the Handler)', () => {
  const { d } = room({ idle });
  assert.equal(d.tick(IDLE_START_MS).kind, 'idle');
  const sentences = ['First sentence here.', 'Second one follows.'];
  d.explain({ key: 'x', n: 1, ownerId: 's', sentences }, IDLE_START_MS + 100);
  const v = d.tick(IDLE_START_MS + 100);
  assert.equal(v.kind, 'explain');
  assert.equal(v.speakerId, 's');
  d.explain({ key: 'y', n: 2, ownerId: 'nobody', sentences }, IDLE_START_MS + 200);
  assert.equal(d.tick(IDLE_START_MS + 200).speakerId, 'h');
  assert.equal(d.tick(IDLE_START_MS + 5000).kind, 'explain');   // idle does not interrupt it
});

test('explain waits for the table when the room has just opened, and follows a session change', () => {
  const d = new ReportDirector();
  d.explain({ key: 'x', n: 1, session: 's1', ownerId: 'f', sentences: ['Hello there.'] }, 0);
  assert.equal(d.tick(0).done, true);                               // nobody known yet
  d.sync({ session: 's1', members: [H, F], pending: [], idle: [] }, 10);
  assert.equal(d.tick(10).speakerId, 'f');
  const d2 = new ReportDirector();
  d2.sync({ session: 'old', members: [H], pending: [], idle: [] }, 0);
  d2.explain({ key: 'x', n: 1, session: 'new', ownerId: 'f', sentences: ['Hello there.'] }, 5);
  d2.sync({ session: 'new', members: [H, F], pending: [], idle: [] }, 6);     // the room switched to the issue's session
  assert.equal(d2.tick(6).speakerId, 'f');
});

test('an explained issue is not told again as pending', () => {
  const { d, sync } = room({});
  d.explain({ key: 'k1', n: 1, ownerId: 'f', sentences: ['Short one.'] }, 0);
  d.tick(0);
  const end = d.cur.doneAt;
  sync({ pending: [iss(1, 'Forger', 'f')] }, end);
  assert.equal(d.tick(end + PENDING_GAP_MS).done, true);
});

test('a speaker who leaves the table is cleared; a new session starts from a clean stage', () => {
  const { d, sync } = room({ pending: [iss(1, 'Forger', 'f')] });
  assert.equal(d.tick(0).speakerId, 'f');
  sync({ members: [H, S], pending: [] }, 100);
  assert.equal(d.tick(100).done, true);
  const r = room({ pending: [iss(1, 'Forger', 'f')] });
  r.d.tick(0);
  r.sync({ session: 's2', pending: [] }, 50);
  assert.equal(r.d.tick(50).done, true);
});

// ───────────── the bubble: line by line, a fading scroll ─────────────

const twelve = Array.from({ length: 12 }, (_, i) => `Line number ${i + 1} of the talk.`);   // each fits one line at 30 columns

function speech(opts = {}) {
  const r = room({}, opts);
  r.d.explain({ key: 'x', n: 1, ownerId: 'f', sentences: twelve }, 0); r.d.tick(0);
  return r;
}

test('lines are revealed one at a time, at the pace of lineMs', () => {
  const { d } = speech();
  assert.equal(d.tick(0).lines.length, 1);
  const at = [0];
  for (let i = 1; i < 12; i++) at.push(at[i - 1] + lineMs(twelve[i - 1]));
  assert.equal(d.tick(at[1] - 1).lines.length, 1);
  assert.equal(d.tick(at[1]).lines.length, 2);
  assert.equal(d.tick(at[2]).lines.length, 3);
  assert.ok(at[1] >= 900 && at[1] <= 1400);
});

test('the bubble is 7 rows high; older lines dim toward the top, the newest sits at the bottom once it scrolls', () => {
  const { d } = speech();
  assert.equal(d.tick(0).rows, BUBBLE_LINES);
  const at = [0];
  for (let i = 1; i < 12; i++) at.push(at[i - 1] + lineMs(twelve[i - 1]));
  const v = d.tick(at[9] + FADE_MS);                                // 10 revealed: scrolled by 3
  assert.equal(v.lines.length, BUBBLE_LINES);
  assert.deepEqual(v.lines.map((l) => l.slot), [0, 1, 2, 3, 4, 5, 6]);
  assert.equal(v.lines.at(-1).text, twelve[9]);
  assert.equal(v.lines[0].text, twelve[3]);
  const a = v.lines.map((l) => l.alpha);
  for (let i = 1; i < a.length; i++) assert.ok(a[i] > a[i - 1], `alpha rises toward the newest: ${a}`);
  assert.equal(a.at(-1), 1);
  assert.ok(a[0] < 0.35);
});

test('a new line fades in smoothly (not instantly) and older lines dim as it arrives', () => {
  const { d } = speech();
  const t1 = lineMs(twelve[0]);
  const mid = d.tick(t1 + FADE_MS / 2).lines;
  assert.ok(mid[1].alpha > 0 && mid[1].alpha < 1);
  assert.ok(mid[0].alpha < 1 && mid[0].alpha > 0.82);
  const done = d.tick(t1 + FADE_MS).lines;
  assert.equal(done[1].alpha, 1);
  assert.ok(Math.abs(done[0].alpha - 0.82) < 1e-9);
});

test('the whole bubble holds after the last line, then fades out and is gone', () => {
  const { d } = speech();
  const c = d.cur, last = c.appearAt.at(-1);
  assert.equal(d.tick(last + HOLD_MS - 1).alpha, 1);
  const half = d.tick(last + HOLD_MS + OUT_MS / 2);
  assert.ok(Math.abs(half.alpha - 0.5) < 1e-9);
  assert.equal(d.tick(last + HOLD_MS + OUT_MS).done, true);
});

test('reduced motion: no fade animation, lines dim in steps and the bubble steps out', () => {
  const { d } = speech({ reduced: true });
  const t1 = lineMs(twelve[0]);
  const v = d.tick(t1 + 10).lines;                                  // right after the second line: already at its final step
  assert.equal(v[1].alpha, 1);
  assert.equal(v[0].alpha, 0.82);
  const last = d.cur.appearAt.at(-1);
  const steps = new Set();
  for (let t = last + HOLD_MS; t < last + HOLD_MS + OUT_MS; t += 100) steps.add(d.tick(t).alpha);
  assert.deepEqual([...steps].sort(), ['0.3', '0.6', '1'].map(Number).sort());
  assert.equal(d.tick(last + HOLD_MS + OUT_MS).done, true);
});

test('long lines are wrapped by the director at its columns; the width of the bubble is stable', () => {
  const d = new ReportDirector({ cols: 12 });
  d.sync({ session: 's', members: [H, F], pending: [], idle: [] }, 0);
  d.explain({ key: 'x', n: 1, ownerId: 'f', sentences: ['This sentence is much longer than twelve columns.'] }, 0);
  const v = d.tick(0);
  assert.ok(d.cur.lines.length > 3 && d.cur.lines.every((l) => l.length <= 12));
  assert.equal(v.chars, Math.max(...d.cur.lines.map((l) => l.length)));
  assert.equal(d.tick(5_000).chars, v.chars);
});

// ───────────── the voice seam and the transcript hook ─────────────

test('speak(text, agentKey) is called once per revealed line, with the speaker key; setSpeak(null) restores the no-op', () => {
  const calls = [];
  setSpeak((text, key) => calls.push([text, key]));
  try {
    const { d } = speech();
    d.tick(0); d.tick(1); d.tick(100);
    assert.deepEqual(calls, [[twelve[0], 'forger']]);
    const t1 = lineMs(twelve[0]);
    d.tick(t1); d.tick(t1 + 5);
    assert.equal(calls.length, 2);
    d.tick(12_000);                                           // a long gap reveals the rest, each line once and in order
    assert.deepEqual(calls.map((c) => c[0]), twelve);
    setSpeak(() => { throw new Error('broken voice'); });
    const r = room({ pending: [iss(1, 'Forger', 'f')] });
    assert.doesNotThrow(() => r.d.tick(0));                         // a broken voice never stops the room
  } finally { setSpeak(null); }
  const r = room({ pending: [iss(1, 'Forger', 'f')] });
  assert.doesNotThrow(() => r.d.tick(0));
});

test('onStart gets the complete text of a pending or explained report once; idle reports are not logged', () => {
  const started = [];
  const { d } = room({ idle, pending: [] });
  d.onStart = (s) => started.push(s);
  d.tick(IDLE_START_MS);                                            // idle
  assert.equal(started.length, 0);
  d.explain({ key: 'x', n: 1, ownerId: 'f', sentences: twelve }, IDLE_START_MS + 5);
  d.tick(IDLE_START_MS + 5); d.tick(IDLE_START_MS + 50_000);
  assert.equal(started.length, 1);
  assert.equal(started[0].kind, 'explain');
  assert.equal(started[0].name, 'Forger');
  assert.equal(started[0].text, twelve.join(' '));                  // complete, even though the bubble shows only 7 lines at a time
});

test('onCancel fires when a bubble is cleared before its end (a voice engine stops there)', () => {
  let n = 0;
  const { d } = room({ idle });
  d.onCancel = () => { n++; };
  d.tick(IDLE_START_MS);
  d.interrupt('bar', IDLE_START_MS + 10);
  assert.equal(n, 1);
});

// ───────────── wiring (source checks: the DOM files cannot run in node) ─────────────

const src = (f) => readFileSync(new URL(`../ops-room/${f}`, import.meta.url), 'utf8');

test('tactical.js draws the director, not the wire lines: agents get no card stacks from chat.recent', () => {
  const t = src('tactical.js');
  assert.match(t, /it\.id === 'you' \? this\.chat\.recent/);
  assert.match(t, /this\.reports\.tick\(now\)/);
  assert.match(t, /#reportCard\(/);
  assert.match(t, /fillText\(ln\.text/);
  assert.ok(!/innerHTML/.test(t));
});

test('the tray reports Ask / View / Fix / Skip / Defer / batch and typed bar messages; main.js switches to the Tactical room', () => {
  const tray = src('issues-tray.js');
  for (const type of ["type: 'verb'", "type: 'ask'", "type: 'view'", "type: 'batch'", "type: 'text'"]) assert.ok(tray.includes(type), type);
  assert.ok(tray.includes('submit(composeOne(i, verb), [{ n: i.n, verb }])'));          // Fix / Skip / Defer messages are untouched
  const main = src('main.js');
  assert.match(main, /function onIssueAction/);
  assert.match(main, /a\.type === 'ask'/);
  assert.match(main, /enterTactical\(a\.issue\.session/);
  assert.match(main, /wantedIssue/);
  assert.match(src('console-panel.js'), /onAction: onIssueAction/);
  assert.match(src('tactical-ui.js'), /tac\.bossAction\?\.\('composer'\)/);
});

// ───────────── fix round 1 ─────────────

test('an explanation is tied to its session: another project Handler never explains it, and the transcript session is the request one', () => {
  const d = new ReportDirector();
  d.sync({ session: 'a', members: [H, F], pending: [], idle: [] }, 0);
  d.explain({ key: 'x', n: 1, session: 'b', ownerId: 'f', sentences: ['Hello there.'] }, 5);
  d.sync({ session: 'a', members: [H, F], pending: [], idle: [] }, 6);       // the room never reached session b (gone or no live Handler)
  assert.equal(d.tick(6).done, true);
  d.sync({ session: 'b', members: [H, F], pending: [], idle: [] }, 7);       // a later visit to b does not resurrect it
  assert.equal(d.tick(7).done, true);
  const got = [];
  d.onStart = (s) => got.push(s);
  d.explain({ key: 'y', n: 2, session: 'b', ownerId: 'zzz', sentences: ['Hello there.'] }, 8);
  d.sync({ session: 'b', members: [H, F], pending: [], idle: [] }, 9);
  assert.equal(d.tick(9).speakerId, 'h');
  assert.deepEqual([got[0].session, got[0].n, got[0].name], ['b', 2, 'Handler']);
  const noHandler = new ReportDirector();
  noHandler.explain({ key: 'z', n: 3, session: 'b', ownerId: 'zzz', sentences: ['Hi.'] }, 0);
  noHandler.sync({ session: 'b', members: [F], pending: [], idle: [] }, 1);
  assert.equal(noHandler.tick(1).done, true);                               // nobody to speak for it: dropped
});

test('idle never stalls: a stale full round rests and restarts, and an agent that leaves mid-bubble does not block the round', () => {
  const { d, sync } = room({ idle });
  d.tick(IDLE_START_MS);                                            // f speaks
  const endF = d.cur.doneAt;
  assert.equal(d.tick(endF + IDLE_GAP_MS).speakerId, 's');
  const t = endF + IDLE_GAP_MS + 500;
  sync({ members: [H, F], idle: [idle[0]] }, t);                    // s leaves mid-bubble
  assert.equal(d.tick(t).done, true);
  assert.equal(d.tick(t + IDLE_GAP_MS).done, true);                 // f already had its turn: rest instead of a silent stall
  assert.equal(d.tick(t + IDLE_GAP_MS + IDLE_ROUND_PAUSE_MS).speakerId, 'f');
  const r = room({ idle });
  r.d.round.add('f'); r.d.round.add('s');                           // a full round left over
  assert.equal(r.d.tick(IDLE_START_MS).done, true);
  assert.equal(r.d.tick(IDLE_START_MS + IDLE_ROUND_PAUSE_MS).speakerId, 'f');
});

test('default director: no idle summaries ever (boss: bubbles only when asked), pending issues and explanations still speak', () => {
  const d = new ReportDirector({ cols: 30 });
  d.sync({ session: 's1', members: [H, F, S], pending: [], idle }, 0);
  for (const now of [IDLE_START_MS, IDLE_START_MS + 60000, IDLE_START_MS + 600000]) {
    assert.equal(d.tick(now).done, true, `idle spoke at ${now}`);
    assert.equal(d.idle.length, 0);
  }
  d.sync({ session: 's1', members: [H, F, S], pending: [iss(1, 'Forger', 'f')], idle }, 700000);
  assert.equal(d.tick(700000).kind, 'pending');
  d.explain({ key: 'kx', n: 2, session: 's1', ownerId: 'f', sentences: ['Because the token never expires.'] }, 720000);
  assert.equal(d.tick(720000).kind, 'explain');
});

test('wiring (fix round 1): the issue focus always pins, the toast comes from the director onStart, a broken room is not announced twice', () => {
  const main = src('main.js');
  assert.match(src('tor-follow.js'), /function showIssue[\s\S]*?tac\.setSession\(issue\.session\)[\s\S]*?tac\.onPin\?\.\(\);[\s\S]*?tac\.explainIssue/);
  assert.match(main, /if \(tacBroken\) return;/);
  const t = src('tactical.js');
  assert.match(t, /this\.reports\.onStart = /);
  assert.match(t, /s\.kind === 'explain'/);
  assert.equal((t.match(/is explaining it/g) ?? []).length, 1);     // one toast text, in onStart only
});
