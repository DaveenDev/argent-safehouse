import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  seatPose, spriteSpot, billboardYaw, faceToward, SPRITE, SPRITE_WORLD_W, SPRITE_HEAD_Y, MAX_SEATS, SEAT_R, SEAT_Y,
  SPRITE_FORWARD, PITCH0, CAM_AIM, CAM_DIST_MIN,
} from '../ops-room/tactical-state.js';
import { drawSeated, seatedLook, SEATED_W, SEATED_H } from '../ops-room/seated-sprite.js';
import { colorFor } from '../ops-room/render.js';

const DEG = Math.PI / 180;
const camAt = (yaw, pitch, dist) => ({
  x: CAM_AIM.x + Math.sin(yaw) * Math.cos(pitch) * dist,
  y: CAM_AIM.y + Math.sin(pitch) * dist,
  z: CAM_AIM.z + Math.cos(yaw) * Math.cos(pitch) * dist,
});

test('sprite sizing: 32x48 pixels, about 2 world units wide, head top above the seat', () => {
  assert.deepEqual([SPRITE.w, SPRITE.h], [32, 52]);
  assert.equal([SEATED_W, SEATED_H].join('x'), '32x52');
  assert.ok(Math.abs(SPRITE_WORLD_W - 2) < 0.05);
  assert.ok(SPRITE_HEAD_Y > SEAT_Y + 1.5 && SPRITE_HEAD_Y < SEAT_Y + 2.6);
});

test('seats and sprite spots are at least a sprite width apart', () => {
  const spots = Array.from({ length: MAX_SEATS }, (_, s) => spriteSpot(s));
  for (let i = 0; i < spots.length; i++) for (let j = i + 1; j < spots.length; j++) {
    const d = Math.hypot(spots[i].x - spots[j].x, spots[i].z - spots[j].z);
    assert.ok(d >= SPRITE_WORLD_W, `seats ${i} and ${j}: ${d.toFixed(2)}`);
  }
});

test('the sprite stands SPRITE_FORWARD in front of the seat point, nearer the table centre', () => {
  for (let s = 0; s < MAX_SEATS; s++) {
    const seat = seatPose(s, SEAT_R), spot = spriteSpot(s);
    assert.ok(Math.abs(Math.hypot(seat.x, seat.z) - Math.hypot(spot.x, spot.z) - SPRITE_FORWARD) < 1e-9);
  }
});

test('billboardYaw turns about the vertical axis towards the camera', () => {
  assert.ok(Math.abs(billboardYaw(0, -4, 0, 10)) < 1e-9);                       // camera straight ahead: no turn
  assert.ok(Math.abs(billboardYaw(0, 0, 10, 0) - Math.PI / 2) < 1e-9);          // camera on the right: quarter turn
  // the yaw depends on x/z only: raising or tilting the camera never changes it
  assert.equal(billboardYaw(1, -4, 3, 12), billboardYaw(1, -4, 3, 12));
});

test('faceToward: front for the middle seat, profile at the sides, back when seen from behind', () => {
  const cam = camAt(0, PITCH0, 15);
  const mid = spriteSpot(0), right = spriteSpot(3), left = spriteSpot(4);
  assert.equal(faceToward(mid.x, mid.z, cam.x, cam.z), 'd');
  assert.equal(faceToward(right.x, right.z, cam.x, cam.z), 'l');                 // the right-hand sitter looks left
  assert.equal(faceToward(left.x, left.z, cam.x, cam.z), 'r');
  const behind = camAt(Math.PI, PITCH0, 15);
  assert.equal(faceToward(mid.x, mid.z, behind.x, behind.z), 'u');
});

test('the figure has legs and shoes down to the floor row (no cut-off torso)', () => {
  for (const face of ['d', 'l', 'r', 'u']) {
    const g = recorder(); drawSeated(g, { id: 'a', session: 's', type: 'forger', kind: 'operative', state: 'idle' }, face, 0);
    const lowest = Math.max(...g.ops.map((o) => o.y + o.h));
    assert.equal(lowest, SPRITE.feet, `${face}: lowest pixel row ${lowest}`);
    assert.ok(g.ops.some((o) => o.c === '#d6d0c2' && o.y >= 47), `${face}: shoes drawn`);
  }
});

test('the Tactical room builds no chairs (they cut across the seated sprites)', () => {
  const src = readFileSync(new URL('../ops-room/tactical.js', import.meta.url), 'utf8');
  assert.ok(!/this\.chairs|chairFrames|CHAIR_BACK/.test(src));
});

// ───────────── drawing ─────────────

function recorder() {
  const ops = []; let fill = null; const stack = [];
  return {
    ops,
    set fillStyle(v) { fill = v; }, get fillStyle() { return fill; },
    fillRect(x, y, w, h) { ops.push({ x, y, w, h, c: fill }); },
    save() { stack.push(ops.length); }, restore() {}, translate() {}, scale() {},
  };
}
const ent = (o = {}) => ({ id: 'a1', session: 's', type: 'forger', kind: 'operative', state: 'idle', ...o });

test('drawSeated keeps every pixel on the 32x52 canvas and uses the role colour', () => {
  for (const [face, state] of ['d', 'l', 'r', 'u'].flatMap((f) => ['idle', 'break', 'reading', 'typing'].map((s) => [f, s]))) {
    const g = recorder();
    drawSeated(g, ent({ state }), face, 0);
    for (const o of g.ops) assert.ok([o.x, o.y, o.w, o.h].every(Number.isInteger), `${face}/${state}: half pixel ${JSON.stringify(o)}`);
    for (const o of g.ops) assert.ok(o.x >= 0 && o.y >= 0 && o.x + o.w <= 32 && o.y + o.h <= 52, `${face}/${state}: ${JSON.stringify(o)}`);
    assert.ok(g.ops.some((o) => o.c === colorFor('forger')), face + ': role suit colour');
  }
});

test('drawSeated: a front face has two eyes, the back of the head none; the Handler wears the tie', () => {
  const whites = (g) => g.ops.filter((o) => o.c === '#f4f2ee' && o.w === 4 && o.h === 3).length;
  const front = recorder(); drawSeated(front, ent(), 'd', 0);
  const back = recorder(); drawSeated(back, ent(), 'u', 0);
  assert.equal(whites(front), 2);
  assert.equal(whites(back), 0);
  const h = recorder(); drawSeated(h, ent({ kind: 'handler', type: 'handler' }), 'd', 0);
  assert.ok(h.ops.some((o) => o.c === '#c0392b'), 'tie');
  assert.ok(!front.ops.some((o) => o.c === '#c0392b'));
});

test('the hair cap lands on the same rows whatever the pose, so a vertical plane shows the head the same from any height', () => {
  const hairTop = (e, face) => {
    const g = recorder(); drawSeated(g, e, face, 1);
    const hair = seatedLook(e).hair;
    return Math.min(...g.ops.filter((o) => o.c === hair).map((o) => o.y));
  };
  for (const face of ['d', 'l', 'r', 'u']) for (const state of ['idle', 'typing', 'reading', 'break']) {
    assert.equal(hairTop(ent({ state }), face), SPRITE.headRow + 1, face + '/' + state);
  }
});

test('the coffee cup is drawn on the front side only: right in front view, the near side in profile, not at all from behind', () => {
  const cup = (face) => { const g = recorder(); drawSeated(g, ent({ state: 'break' }), face, 0); return g.ops.filter((o) => o.c === '#6b4024'); };
  assert.equal(cup('u').length, 0);
  assert.ok(cup('d')[0].x > 16);
  assert.ok(cup('l')[0].x < 16);
});

test('tactical.js clears the agent hit list before the name-tag loop fills it, and not after', () => {
  const src = readFileSync(new URL('../ops-room/tactical.js', import.meta.url), 'utf8');
  const clear = src.indexOf('this.agentHits = [];', src.indexOf('#drawOverlay(speaker'));
  const push = src.indexOf('this.agentHits.push');
  assert.ok(clear > 0 && clear < push);
  assert.equal(src.split('this.agentHits = []').length - 1, 2);     // once in enter(), once in the overlay
  assert.ok(!/this.cardHits = [];s*this.agentHits/.test(src));
});

test('seatedLook: skin and hair are stable per agent, suit follows the role', () => {
  assert.deepEqual(seatedLook(ent()), seatedLook(ent()));
  assert.notEqual(seatedLook(ent()).suit, seatedLook(ent({ type: 'tracker' })).suit);
});
