import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from '../ops-room/vendor/three.module.min.js';
import { World } from '../ops-room/world.js';
import { Ops } from '../ops-room/state.js';
import { REVIEWS, GOT_IT, SYNC } from '../ops-room/work-chat.js';
import { FigureKit } from '../ops-room/figure3d.js';
import { poseOf, applyPose, POSES, PERIOD_MS, TALK_MS } from '../ops-room/pose.js';
import { needsFrame, onScreen } from '../ops-room/demand.js';

test('the shared POSES table is frozen all the way down: no figure can change a pose in place', () => {
  assert.ok(Object.isFrozen(POSES));
  for (const [kind, bySeat] of Object.entries(POSES)) {
    assert.ok(Object.isFrozen(bySeat), `${kind} seated list`);
    for (const byMotion of bySeat) { assert.ok(Object.isFrozen(byMotion), `${kind} motion list`); for (const p of byMotion) assert.ok(Object.isFrozen(p), `${kind} pose`); }
  }
  assert.throws(() => { 'use strict'; POSES.idle[0][0].animated = true; }, TypeError);
  assert.throws(() => { 'use strict'; POSES.idle[0] = []; }, TypeError);
  assert.throws(() => { 'use strict'; POSES.extra = []; }, TypeError);
});

const map = JSON.parse(readFileSync(new URL('../ops-room/map.json', import.meta.url), 'utf8'));
const NOW = 1_000_000;
const stand = { sitting: () => false, now: NOW };
const sit = { sitting: () => true, now: NOW };
const ent = (o = {}) => ({ id: 'e1', kind: 'op', state: 'idle', walking: false, away: false, chatter: null, bubble: null, ...o });

test('state maps to a pose from existing fields only', () => {
  assert.equal(poseOf(ent({ state: 'working' }), sit).kind, 'type');
  assert.equal(poseOf(ent({ state: 'typing' }), sit).kind, 'type');
  assert.equal(poseOf(ent({ state: 'terminal' }), sit).kind, 'type');
  assert.equal(poseOf(ent({ state: 'working' }), sit).seated, true);
  assert.equal(poseOf(ent({ state: 'reading' }), sit).kind, 'read');
  assert.equal(poseOf(ent({ state: 'briefed' }), stand).kind, 'think');
  assert.equal(poseOf(ent({ state: 'briefing' }), stand).kind, 'think');
  assert.equal(poseOf(ent({ state: 'idle' }), stand).kind, 'idle');
  assert.equal(poseOf(ent({ state: 'play' }), stand).kind, 'play');
  assert.equal(poseOf(ent({ walking: true, state: 'typing' }), stand).kind, 'walk');
  assert.equal(poseOf(ent({ away: true, state: 'working' }), sit).kind, 'rest');
  assert.equal(poseOf(ent({ state: 'something-new' }), stand).kind, 'idle', 'unknown states never invent activity');
  assert.equal(poseOf(ent({ state: 'clearance' }), stand).kind, 'idle');
  assert.equal(poseOf(null, stand).kind, 'idle');
});

test('typing needs a seat: a standing agent in a typing state does not type', () => {
  assert.equal(poseOf(ent({ state: 'typing' }), stand).kind, 'idle');
  assert.equal(poseOf(ent({ state: 'idle' }), sit).seated, true);
  assert.equal(poseOf(ent({ state: 'idle' }), stand).seated, false);
  assert.equal(poseOf(ent({ walking: true }), sit).seated, false, 'a walking agent is never seated');
});

test('talking comes only from a fresh spoken line; collaborating only from a real handoff or review', () => {
  const said = (text, ago = 500) => ent({ state: 'working', chatter: { icon: 'x', text, at: NOW - ago } });
  assert.equal(poseOf(said('Quick sync?'), sit).kind, 'talk');
  assert.equal(poseOf(said(SYNC.status[1]), sit).kind, 'talk', 'a status sync is talk, not collaboration');
  assert.equal(poseOf(said('Brief for Forger'), sit).kind, 'collab');
  assert.equal(poseOf(said('Report is ready'), sit).kind, 'collab');
  for (const [, text] of [...REVIEWS, ...GOT_IT]) assert.equal(poseOf(said(text), sit).kind, 'collab', text);
  assert.equal(poseOf(said('Quick sync?', TALK_MS + 1), sit).kind, 'type', 'an old line no longer talks');
  assert.equal(poseOf(ent({ state: 'working', bubble: { icon: '✏️', text: 'wrote a.js', at: NOW - 100 } }), sit).kind, 'type', 'a status bubble is not speech');
  assert.equal(poseOf(ent({ state: 'working', chatter: { icon: 'x', text: 'Quick sync?', at: NOW + 60_000 } }), sit).kind, 'type', 'a line from the far future is ignored');
  assert.equal(poseOf(ent({ state: 'working', away: true, chatter: { icon: 'x', text: 'Quick sync?', at: NOW } }), sit).kind, 'rest', 'away wins');
  assert.equal(poseOf(ent({ walking: true, chatter: { icon: 'x', text: 'Quick sync?', at: NOW } }), stand).kind, 'walk', 'walking wins');
  const res = ent({ kind: 'resident', bubble: { icon: '☕', text: 'Brief for me', at: NOW - 200 } });
  assert.equal(poseOf(res, stand).kind, 'talk', 'residents talk but never collaborate');
  assert.equal(poseOf(ent({ kind: 'resident', bubble: { icon: '☕', text: 'hi', at: NOW - 60_000 } }), stand).kind, 'idle');
  assert.equal(poseOf(ent({ state: 'working', chatter: { icon: 'x', text: 'Quick sync?', at: 1 } }), { sitting: () => true }).kind, 'type', 'no clock, no talking');
});

test('reduced motion: no walking animation, every pose static, same shapes otherwise', () => {
  const walk = poseOf(ent({ walking: true }), stand, true);
  assert.equal(walk.kind, 'idle');
  assert.equal(walk.animated, false);
  for (const kind of Object.keys(PERIOD_MS)) for (const s of [0, 1]) {
    const calm = POSES[kind][s][1], live = POSES[kind][s][0];
    assert.equal(calm.animated, false, `${kind} static under reduced motion`);
    assert.equal(calm.periodMs, 0);
    assert.equal(live.animated, PERIOD_MS[kind] > 0);
  }
  assert.equal(poseOf(ent({ state: 'working' }), sit, true).kind, 'type', 'the seated typing pose is kept, just still');
  assert.equal(poseOf(ent({ state: 'reading' }), sit, true).animated, false);
});

test('poses are shared frozen objects: poseOf never allocates', () => {
  const a = poseOf(ent({ state: 'working' }), sit), b = poseOf(ent({ state: 'working' }), sit);
  assert.equal(a, b);
  assert.ok(Object.isFrozen(a));
  assert.throws(() => { 'use strict'; a.kind = 'walk'; });
  assert.equal(poseOf(ent({ walking: true }), stand), poseOf(ent({ walking: true, state: 'x' }), stand));
});

// ───────────── applyPose on plain joints and on a real figure ─────────────

function joints() {
  const j = {};
  for (const n of ['hips', 'spine', 'neck', 'head', 'shoulderL', 'shoulderR', 'elbowL', 'elbowR', 'wristL', 'wristR', 'hipL', 'hipR', 'kneeL', 'kneeR', 'ankleL', 'ankleR']) j[n] = { rotation: { x: 9, y: 9, z: 9 }, position: { y: 0 }, userData: {} };
  j.hips.userData.restY = 0.8; j.hips.position.y = 0.8;
  return j;
}
const snap = (j) => JSON.stringify(Object.values(j).map((o) => [o.rotation.x, o.rotation.y, o.rotation.z, o.position.y]));

test('walking swings legs and arms in opposition; the same pose at another time looks different', () => {
  const j = joints();
  applyPose(j, POSES.walk[0][0], 0.1, 0);
  const a = { hipL: j.hipL.rotation.x, hipR: j.hipR.rotation.x, shL: j.shoulderL.rotation.x, shR: j.shoulderR.rotation.x };
  assert.ok(Math.abs(a.hipL) > 0.05 && Math.abs(a.hipL + a.hipR) < 1e-9, 'legs swing opposite');
  assert.ok(Math.abs(a.shL + a.shR) < 1e-9 && Math.sign(a.shL) === -Math.sign(a.hipL), 'arms swing opposite to the same-side leg');
  const before = snap(j);
  applyPose(j, POSES.walk[0][0], 0.3, 0);
  assert.notEqual(snap(j), before);
});

test('reduced motion poses do not change with time', () => {
  for (const kind of Object.keys(PERIOD_MS)) for (const s of [0, 1]) {
    const j = joints(), p = POSES[kind][s][1];
    applyPose(j, p, 1.234, 0.5); const x = snap(j);
    applyPose(j, p, 77.7, 0.5);
    assert.equal(snap(j), x, `${kind}/${s}`);
  }
});

test('seated poses put the thighs forward and the shins down; standing poses do not', () => {
  const j = joints();
  applyPose(j, POSES.type[1][0], 0, 0);
  assert.ok(j.hipL.rotation.x < -1.2 && j.kneeL.rotation.x > 1.2, 'seated legs');
  assert.ok(j.elbowL.rotation.x < -1, 'forearms forward over the keyboard');
  applyPose(j, POSES.idle[0][1], 0, 0);
  assert.equal(j.hipL.rotation.x, 0); assert.equal(j.kneeL.rotation.x, 0);
  assert.equal(j.hips.position.y, 0.8, 'the hips return to their rest height');
});

test('typing taps the wrists, idle breathes, away does not move', () => {
  const j = joints();
  applyPose(j, POSES.type[1][0], 0.01, 0); const w1 = j.wristL.rotation.x;
  applyPose(j, POSES.type[1][0], 0.05, 0); assert.notEqual(j.wristL.rotation.x, w1);
  applyPose(j, POSES.idle[0][0], 0.2, 0); const s1 = j.spine.rotation.x;
  applyPose(j, POSES.idle[0][0], 1.1, 0); assert.notEqual(j.spine.rotation.x, s1);
  assert.ok(Math.abs(j.spine.rotation.x) < 0.05, 'breathing is subtle');
  applyPose(j, POSES.rest[0][0], 0.2, 0); const r1 = snap(j);
  applyPose(j, POSES.rest[0][0], 5.0, 0); assert.equal(snap(j), r1);
});

test('every pose on a real figure gives finite rotations and leaves the rest pose recoverable', () => {
  const kit = new FigureKit(THREE);
  const f = kit.create({ id: 'x', kind: 'op', type: 'forger' });
  for (const kind of Object.keys(PERIOD_MS)) for (const s of [0, 1]) for (const r of [0, 1]) for (const t of [0, 0.37, 12.5]) {
    applyPose(f.joints, POSES[kind][s][r], t, 1.1);
    for (const [name, o] of Object.entries(f.joints)) {
      if (name === 'root') continue;
      assert.ok(Number.isFinite(o.rotation.x + o.rotation.y + o.rotation.z + o.position.y), `${kind} ${name}`);
    }
  }
  applyPose(f.joints, POSES.idle[0][1], 0, 0);
  f.root.updateMatrixWorld(true);
  assert.ok(Math.abs(new THREE.Box3().setFromObject(f.root).min.y) < 0.03, 'standing again: feet at the floor');
  kit.dispose();
});

test('a pose reads a real Ops entity: seated working at the desk types, a walker walks', () => {
  const ops = new Ops(new World(map));
  ops.apply({ at: 1, event: 'SessionStart', session: 's', project: 'p' }, { instant: true });
  ops.apply({ at: 2, event: 'PreToolUse', session: 's', tool: 'Edit', target: 'a.js' }, { instant: true });
  const h = [...ops.ents.values()].find((e) => e.kind === 'handler');
  assert.ok(h && ops.sitting(h), 'the Handler sits at its desk');
  assert.equal(poseOf(h, ops).kind, 'type');
  ops.apply({ at: 3, event: 'PreToolUse', session: 's', tool: 'Bash', command: 'ls' });   // a live (not instant) move: it walks
  ops.send(h, 'lounge', 'break');
  assert.equal(h.walking, true);
  assert.equal(poseOf(h, ops).kind, 'walk');
});

// ───────────── demand-driven drawing ─────────────

test('needsFrame: draw on change, camera motion or a due animation; never when hidden or quiet', () => {
  assert.equal(needsFrame({ hidden: true, dirty: true }), false, 'hidden tab: never');
  assert.equal(needsFrame({ dirty: true }), true);
  assert.equal(needsFrame({ camMoving: true }), true);
  assert.equal(needsFrame({}), false, 'nothing changed, nothing animates');
  assert.equal(needsFrame({ animPeriodMs: Infinity, sinceLastMs: 5000 }), false);
  assert.equal(needsFrame({ animPeriodMs: 66, sinceLastMs: 10 }), false, 'an animation waits for its own period');
  assert.equal(needsFrame({ animPeriodMs: 66, sinceLastMs: 66 }), true);
  assert.equal(needsFrame({ animPeriodMs: 160, sinceLastMs: 100 }), false);
  assert.equal(needsFrame({ animPeriodMs: 33, sinceLastMs: 32 }), true, 'a 30 fps loop tick is accepted');
});

test('onScreen keeps animating figures near the canvas and stops far outside it', () => {
  assert.equal(onScreen(0, 0), true);
  assert.equal(onScreen(1.1, -1.1), true);
  assert.equal(onScreen(1.5, 0), false);
  assert.equal(onScreen(0, -2), false);
});
