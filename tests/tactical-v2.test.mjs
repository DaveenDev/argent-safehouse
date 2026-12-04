import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { World } from '../ops-room/world.js';
import { Ops } from '../ops-room/state.js';
import { Kanban, applySnapshot, COLUMNS, normalizeReport, extractSections, describeCard, formatElapsed } from '../ops-room/tactical-kanban.js';
import { inboxRequest, sendOutcome, toastFor, InboxTracker, tickFor } from '../ops-room/tactical-inbox.js';
import { ChatLog } from '../ops-room/tactical-chat.js';
import { buildPrompt, agentsFrom } from '../ops-room/tactical-compose.js';
import { seniorTitle, pickSession, resolveFocus, seatPose, MAX_SEATS, SEAT_R, SEAT_Y, ORB_Y, ORB_FOOT, PITCH0, CAM_AIM, CAM_DIST_MIN } from '../ops-room/tactical-state.js';

const map = JSON.parse(readFileSync(new URL('../ops-room/map.json', import.meta.url), 'utf8'));

function rig() {
  const ops = new Ops(new World(map));
  const kb = new Kanban();
  const r = {
    ops, kb, now: 1000,
    ev(e) { r.now += 100; const ev = { at: r.now, session: 's', project: 'api', ...e }; ops.apply(ev); kb.observe(ops, r.now); kb.onEvent(ev); },
    tick(ms) { const end = r.now + ms; while (r.now < end) { r.now += 100; ops.tick(0.1, r.now); kb.observe(ops, r.now); } },
  };
  return r;
}
const status = (r, name) => r.kb.forSession('s').find((c) => c.name === name)?.status;

test('columns are the five the board shows, in order', () => {
  assert.deepEqual(COLUMNS.map((c) => c.id), ['briefed', 'progress', 'clearance', 'reported', 'deployed']);
});

test('a mission card moves on hook events: briefed, in progress, needs Clearance, reported back', () => {
  const r = rig();
  r.ev({ event: 'SessionStart' });
  r.ev({ event: 'PreToolUse', tool: 'Task', subagent: 'forger', desc: 'Fix the bug' });
  assert.equal(status(r, 'Forger'), 'briefed');
  assert.equal(r.kb.forSession('s')[0].desc, 'Fix the bug');
  assert.equal(r.kb.forSession('s')[0].title, 'Sr. Programmer');
  r.ev({ event: 'SubagentStart', agent: 'a1', agentType: 'forger' });
  r.tick(2500);                                                         // leaves the briefing spot for its desk
  r.ev({ event: 'PreToolUse', tool: 'Edit', target: 'a.js', agent: 'a1', agentType: 'forger' });
  assert.equal(status(r, 'Forger'), 'progress');
  r.ev({ event: 'Notification', agent: 'a1', agentType: 'forger', note: 'needs ok' });
  assert.equal(status(r, 'Forger'), 'clearance');
  r.ev({ event: 'PostToolUse', tool: 'Edit', agent: 'a1', agentType: 'forger' });
  assert.equal(status(r, 'Forger'), 'progress');
  r.ev({ event: 'SubagentStop', agent: 'a1', agentType: 'forger' });
  assert.equal(status(r, 'Forger'), 'reported');
  r.tick(30_000);                                                       // the entity walks out and is removed
  assert.equal(status(r, 'Forger'), 'reported');                        // sticky
});

test('deploy is a view flag: the card moves to Deployed and real agent state is untouched', () => {
  const r = rig();
  r.ev({ event: 'SessionStart' });
  r.ev({ event: 'PreToolUse', tool: 'Task', subagent: 'sweeper' });
  const c = r.kb.forSession('s')[0];
  const ent = r.ops.ents.get(c.id);
  assert.ok(r.kb.deploy(c.id));
  assert.equal(c.status, 'deployed');
  assert.equal(r.ops.ents.get(c.id), ent);
  assert.equal(ent.leaving, false);
  r.ev({ event: 'SubagentStop', agentType: 'sweeper' });
  assert.equal(c.status, 'deployed');                                   // reporting back does not undo it
  assert.equal(r.kb.deploy(c.id), false);
});

test('meeting rules: an agent that joined stays seated after reporting back until deployed', () => {
  const r = rig();
  r.ev({ event: 'SessionStart' });
  r.ev({ event: 'PreToolUse', tool: 'Task', subagent: 'forger' });
  r.ev({ event: 'PreToolUse', tool: 'Task', subagent: 'tracker' });
  assert.equal(r.kb.seated('s').length, 2);                             // both live: they join
  r.ev({ event: 'SubagentStop', agentType: 'forger' });
  r.tick(30_000);                                                       // the Forger walked out of the office
  assert.deepEqual(r.kb.seated('s').map((e) => e.name).sort(), ['Forger', 'Tracker']);
  assert.equal(r.kb.reportedCount('s'), 1);
  assert.equal(r.kb.deployReported('s'), 1);
  assert.deepEqual(r.kb.seated('s').map((e) => e.name), ['Tracker']);
  assert.equal(r.kb.deployReported('s'), 0);
});

test('everyone with a non-deployed card is seated, even if the room was never open while they worked', () => {
  const r = rig();
  r.ev({ event: 'SessionStart' });
  r.ev({ event: 'PreToolUse', tool: 'Task', subagent: 'forger' });
  r.ev({ event: 'SubagentStop', agentType: 'forger' });
  r.tick(30_000);                                                       // the Forger reported back and left the office
  r.ev({ event: 'PreToolUse', tool: 'Task', subagent: 'tracker' });
  assert.deepEqual(r.kb.seated('s').map((e) => e.name), ['Tracker', 'Forger']);   // live first, then reported
  assert.equal(r.kb.byColumn().reported.length, 1);                     // and the board agrees
  r.kb.deployReported('s');
  assert.deepEqual(r.kb.seated('s').map((e) => e.name), ['Tracker']);
  assert.deepEqual(r.kb.seated('other'), []);
});

test('reported agents are seated most recent first', () => {
  const r = rig();
  r.ev({ event: 'SessionStart' });
  r.ev({ event: 'PreToolUse', tool: 'Task', subagent: 'forger' });
  r.ev({ event: 'PreToolUse', tool: 'Task', subagent: 'sweeper' });
  r.ev({ event: 'SubagentStop', agentType: 'forger' });
  r.tick(1000);
  r.ev({ event: 'SubagentStop', agentType: 'sweeper' });
  assert.deepEqual(r.kb.seated('s').map((e) => e.name), ['Sweeper', 'Forger']);
});

test('focus: the most recently active session with a Handler is picked automatically', () => {
  const list = [{ id: 'a', lastAt: 5, hasHandler: true }, { id: 'b', lastAt: 9, hasHandler: false }, { id: 'c', lastAt: 7, hasHandler: true }];
  assert.equal(pickSession(list), 'c');
  assert.equal(pickSession(list, 'b'), 'c');                           // a delegating session without a Handler is skipped
  assert.equal(pickSession([{ id: 'x', lastAt: 1, hasHandler: false }]), null);
  assert.equal(pickSession([{ id: 'x', lastAt: 1 }]), 'x');            // unknown handler status counts as present
  assert.equal(resolveFocus(null, list), 'c');                         // nothing focused (?view=tactical, no delegation yet)
  assert.equal(resolveFocus('a', list), 'a');                          // a live focus is kept
  assert.equal(resolveFocus('gone', list), 'c');                       // the focused session ended
  assert.equal(resolveFocus('b', list), 'c');                          // or lost its Handler
  assert.equal(resolveFocus('a', []), null);
});

test('reports attach by agent id, then by type; PostToolUse Agent/Task also works; text is clamped', () => {
  const r = rig();
  r.ev({ event: 'SessionStart' });
  r.ev({ event: 'PreToolUse', tool: 'Task', subagent: 'forger' });
  r.ev({ event: 'SubagentStart', agent: 'a1', agentType: 'forger' });
  r.ev({ event: 'PreToolUse', tool: 'Task', subagent: 'sweeper' });
  r.ev({ event: 'SubagentStop', agent: 'a1', agentType: 'forger', report: 'x'.repeat(9000), issues: ['one', 'two', 3, ' '], concerns: Array(20).fill('c'.repeat(300)) });
  const f = r.kb.forSession('s').find((c) => c.name === 'Forger');
  assert.equal(f.report.length, 4000);
  assert.deepEqual(f.issues, ['one', 'two']);
  assert.equal(f.concerns.length, 10);
  assert.equal(f.concerns[0].length, 200);
  r.ev({ event: 'PostToolUse', tool: 'Agent', subagent: 'sweeper', report: 'All green.' });
  assert.equal(r.kb.forSession('s').find((c) => c.name === 'Sweeper').report, 'All green.');
  assert.equal(f.report.length, 4000);                                  // the other card was not touched
  assert.equal(r.kb.onEvent({ event: 'SubagentStop', session: 's', agentType: 'forger' }), null);   // no report fields: nothing to attach
});

test('normalizeReport and extractSections', () => {
  assert.equal(normalizeReport({}), null);
  assert.deepEqual(normalizeReport({ report: ' hi ' }), { report: 'hi', issues: [], concerns: [] });
  const ex = extractSections('Done.\nIssues:\n- flaky test\n- slow build\n## Concerns\n* token handling\nOther\n- not a concern');
  assert.deepEqual(ex.issues, ['flaky test', 'slow build']);
  assert.deepEqual(ex.concerns, ['token handling']);
});

test('describeCard: no report shows the fallback line plus the timeline; arrays beat extraction', () => {
  const r = rig();
  r.ev({ event: 'SessionStart' });
  r.ev({ event: 'PreToolUse', tool: 'Task', subagent: 'forger', desc: 'Fix it' });
  r.ev({ event: 'SubagentStart', agent: 'a1', agentType: 'forger' });
  r.ev({ event: 'PreToolUse', tool: 'Edit', target: 'a.js', agent: 'a1', agentType: 'forger' });
  const c = r.kb.forSession('s')[0];
  const d = describeCard(c, r.ops.log, r.now);
  assert.equal(d.report, 'No report text on the Wire');
  assert.equal(d.hasReport, false);
  assert.ok(d.timeline.length >= 1);
  assert.deepEqual(d.meta, ['api', 'Fix it']);
  c.report = 'Issues:\n- from text'; c.issues = ['from array'];
  assert.deepEqual(describeCard(c, [], r.now).issues, ['from array']);
  c.issues = [];
  assert.deepEqual(describeCard(c, [], r.now).issues, ['from text']);
  assert.equal(formatElapsed(3_725_000), '1:02:05');
  assert.equal(formatElapsed(65_000), '1:05');
});

// ───────────── inbox ─────────────

const agents = agentsFrom([{ id: 'f', kind: 'op', name: 'Forger', type: 'forger' }, { id: 's', kind: 'op', name: 'Sweeper', type: 'sweeper' }], seniorTitle);

test('inboxRequest: one operative gets the plain text; the Handler or several get the full prompt via the Handler', () => {
  assert.deepEqual(inboxRequest('s1', buildPrompt('@forger check the tests', agents)), { session: 's1', to: 'forger', text: 'check the tests' });
  assert.deepEqual(inboxRequest('s1', buildPrompt('@handler what is left?', agents)), { session: 's1', to: 'handler', text: 'what is left?' });
  assert.deepEqual(inboxRequest('s1', buildPrompt('@forger @sweeper go', agents)), { session: 's1', to: 'handler', text: 'Ask the forger and sweeper operatives to: go' });
  assert.equal(inboxRequest('s1', buildPrompt('x'.repeat(5000), agents)).text.length, 2000);
});

test('sendOutcome: sent on 2xx with an id; clipboard fallback on 404, 401, network error or no token', () => {
  assert.deepEqual(sendOutcome('tok', { ok: true, status: 200, id: 'abc' }), { mode: 'sent', id: 'abc' });
  for (const res of [{ ok: false, status: 404 }, { ok: false, status: 401 }, null, { ok: true, status: 200 }]) assert.equal(sendOutcome('tok', res).mode, 'copy');
  assert.equal(sendOutcome('', { ok: true, status: 200, id: '1' }).mode, 'copy');
  assert.equal(toastFor({ mode: 'sent' }, 'api'), 'Sent to api, delivered on its next turn');
  assert.equal(toastFor({ mode: 'copy' }, 'api'), 'Inbox offline, copied instead');
});

test('InboxTracker: pending, queued, delivered; unknown ids and other events are ignored', () => {
  const t = new InboxTracker();
  t.track('m1', 7);
  assert.equal(t.onEvent({ event: 'inbox_queued', id: 'zzz' }), null);
  assert.equal(t.onEvent({ event: 'Stop', id: 'm1' }), null);
  assert.deepEqual(t.onEvent({ event: 'inbox_queued', session: 's', id: 'm1', to: 'forger' }), { ref: 7, state: 'queued' });
  assert.equal(t.onEvent({ event: 'inbox_queued', id: 'm1' }), null);
  assert.deepEqual(t.onEvent({ event: 'inbox_delivered', session: 's', id: 'm1' }), { ref: 7, state: 'delivered' });
  assert.equal(t.onEvent({ event: 'inbox_delivered', id: 'm1' }), null);
  t.track('m2', 8);
  assert.deepEqual(t.onEvent({ event: 'inbox_delivered', id: 'm2' }), { ref: 8, state: 'delivered' });   // delivered without a queued echo
  assert.deepEqual([tickFor('pending'), tickFor('queued'), tickFor('delivered')], ['…', '✓', '✓✓']);
});

test('ChatLog.addYou returns the message number and setStatus records delivery', () => {
  const chat = new ChatLog();
  const n = chat.addYou('s', 'hi', 1);
  chat.setStatus(n, 'delivered');
  assert.equal(chat.forSession('s')[0].delivery, 'delivered');
});

test('snapshot replay: an operative that started and stopped before the page opened still gets a card, a report and a seat', () => {
  const ops = new Ops(new World(map));
  const kb = new Kanban(new Map());
  const events = [
    { at: 1000, session: 's', project: 'api', event: 'SessionStart' },
    { at: 1100, session: 's', project: 'api', event: 'PreToolUse', tool: 'Task', subagent: 'forger', desc: 'Fix it' },
    { at: 1200, session: 's', project: 'api', event: 'SubagentStart', agent: 'a1', agentType: 'forger' },
    { at: 5000, session: 's', project: 'api', event: 'SubagentStop', agent: 'a1', agentType: 'forger', report: 'All done' },
  ];
  applySnapshot(ops, kb, events, 100000);
  const cards = kb.forSession('s');
  assert.equal(cards.length, 1);
  assert.equal(cards[0].status, 'reported');
  assert.equal(cards[0].report, 'All done');
  assert.equal(cards[0].reportedAt, 105000);
  assert.equal(kb.seated('s').length, 1);
});

test('deployed survives a reload: stored by session and agent id, applied when the card is created, capped, tolerant of bad storage', () => {
  const store = new Map();
  const play = (kb) => {
    const ops = new Ops(new World(map));
    applySnapshot(ops, kb, [
      { at: 1000, session: 's', event: 'SessionStart' },
      { at: 1100, session: 's', event: 'PreToolUse', tool: 'Task', subagent: 'forger' },
      { at: 1200, session: 's', event: 'SubagentStart', agent: 'a1', agentType: 'forger' },
      { at: 2000, session: 's', event: 'SubagentStop', agent: 'a1', agentType: 'forger', report: 'ok' },
    ]);
    return kb.forSession('s')[0];
  };
  const kb1 = new Kanban(store);
  const c1 = play(kb1);
  assert.equal(c1.status, 'reported');
  assert.ok(kb1.deploy(c1.id, 5000));
  const kb2 = new Kanban(store);                                        // "reload"
  const c2 = play(kb2);
  assert.equal(c2.status, 'deployed');
  assert.equal(c2.deployedAt, 5000);
  assert.equal(kb2.seated('s').length, 0);
  assert.equal(play(new Kanban(new Map())).status, 'reported');         // empty storage: nothing deployed
  const bad = new Map([['argent.deployed', '{not json']]);
  assert.equal(play(new Kanban(bad)).status, 'reported');               // corrupt storage is ignored
  const broken = { get() { throw new Error('no'); }, set() { throw new Error('no'); } };
  const kb3 = new Kanban(broken);
  assert.ok(kb3.deploy(play(kb3).id));                                  // throwing storage never breaks the board
  const many = new Kanban(new Map());
  for (let i = 0; i < 600; i++) many.deployedIds.set(`s:x${i}`, i);
  many.cards.set('z', { id: 'z', session: 's', agentId: 'z', status: 'reported' });
  many.deploy('z', 9999);
  assert.equal(JSON.parse(many.store.get('argent.deployed')).length, 500);
});

// ───────────── tactical room layout: the orb never hides the Handler, and seats are spread out ─────────────

/** Perspective projection of a world point for the default camera (yaw 0): { x, y, depth } on the image plane at depth 1. */
function project(p, dist, pitch = PITCH0) {
  const cam = { x: CAM_AIM.x, y: CAM_AIM.y + Math.sin(pitch) * dist, z: CAM_AIM.z + Math.cos(pitch) * dist };
  const f = { x: 0, y: -Math.sin(pitch), z: -Math.cos(pitch) };            // forward
  const up = { x: 0, y: Math.cos(pitch), z: -Math.sin(pitch) };            // up (right is +x)
  const d = { x: p.x - cam.x, y: p.y - cam.y, z: p.z - cam.z };
  const depth = d.x * f.x + d.y * f.y + d.z * f.z;
  return { x: d.x / depth, y: (d.x * up.x + d.y * up.y + d.z * up.z) / depth, depth };
}

test('the orb (rings and glow core included) does not overlap the Handler face or chest at the default camera, near and far', () => {
  for (const dist of [CAM_DIST_MIN, 20, 30]) {
    const orb = project({ x: 0, y: ORB_Y, z: 0 }, dist);
    const orbR = ORB_FOOT / orb.depth;
    for (const [part, y] of [['face', SEAT_Y + 2.3], ['chest', SEAT_Y + 1.5]]) {
      const h = project({ x: 0, y, z: -SEAT_R }, dist);
      const clear = Math.hypot(h.x - orb.x, h.y - orb.y) - orbR - 0.35 / h.depth;   // 0.35: half the face's size
      assert.ok(clear > 0, part + ' hidden by the orb at distance ' + dist + ': ' + clear.toFixed(3));
    }
  }
});

test('seats: neighbours are at least a sprite width apart, the arc spans about 200 degrees and the front stays clear', () => {
  const pts = Array.from({ length: MAX_SEATS }, (_, s) => seatPose(s, SEAT_R));
  const gap = (i, j) => Math.hypot(pts[i].x - pts[j].x, pts[i].z - pts[j].z);
  for (let i = 0; i < pts.length; i++) for (let j = i + 1; j < pts.length; j++) assert.ok(gap(i, j) >= 2.1, 'seats ' + i + ' and ' + j + ' are too close');
  const span = (Math.max(...pts.map((p) => p.angle)) - Math.min(...pts.map((p) => p.angle))) * 180 / Math.PI;
  assert.ok(span >= 190 && span <= 230, 'span ' + span);
  for (const p of pts) assert.ok(Math.hypot(p.x, p.z - 4.15) > 3, 'a seat sits on the YOU marker');
});
