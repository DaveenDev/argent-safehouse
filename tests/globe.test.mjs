import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pingLatLon, pingPosition, spherePoint, graticule, landPoints, radarData, rgbOf, pingLook } from '../ops-room/globe.js';
import { ORB_FOOT } from '../ops-room/tactical-state.js';

const IDS = ['forger', 'sweeper', 'chameleon', 'counterintel', 'tracker', 'archivist', 'courier', 'agent-a1', 'agent-a2'];
const len = (p) => Math.hypot(p.x, p.y, p.z);

test('ping position is deterministic: the same id always lands on the same spot', () => {
  for (const id of IDS) assert.deepEqual(pingPosition(id, 0.8), pingPosition(id, 0.8));
  assert.deepEqual(pingLatLon('forger'), pingLatLon('forger'));
});

test('ping position is on the sphere surface, inside the lat/lon ranges, at any radius', () => {
  for (const r of [1, 0.8, 2.5]) for (const id of IDS) {
    const p = pingPosition(id, r);
    assert.ok(Math.abs(len(p) - r) < 1e-9, `${id} at r=${r}: ${len(p)}`);
    assert.ok(p.lat >= -90 && p.lat <= 90 && p.lon >= -180 && p.lon <= 180);
  }
  const eq = spherePoint(0, 0, 1);
  assert.deepEqual([eq.x, eq.y, Math.abs(eq.z)], [1, 0, 0]);
  assert.ok(Math.abs(spherePoint(90, 0, 2).y - 2) < 1e-12);
});

test('distinct ids give distinct spots (no two of the nine seats overlap)', () => {
  const ps = IDS.map((id) => pingPosition(id, 1));
  for (let i = 0; i < ps.length; i++) for (let j = i + 1; j < ps.length; j++) {
    const d = Math.hypot(ps[i].x - ps[j].x, ps[i].y - ps[j].y, ps[i].z - ps[j].z);
    assert.ok(d > 0.12, `${IDS[i]} and ${IDS[j]} are ${d.toFixed(3)} apart`);
  }
  assert.notDeepEqual(pingLatLon('a'), pingLatLon('b'));
});

test('graticule: line segments on the sphere, every 30 degrees, equator included', () => {
  const g = graticule(0.8, 30, 72);
  assert.equal(g.positions.length % 6, 0);                       // pairs of vertices
  assert.equal(g.weights.length * 3, g.positions.length);
  for (let i = 0; i < g.positions.length; i += 3) {
    assert.ok(Math.abs(Math.hypot(g.positions[i], g.positions[i + 1], g.positions[i + 2]) - 0.8) < 1e-5);
  }
  // 5 parallels (-60..60) of 72 segments + 12 half-meridians of 36 segments
  assert.equal(g.positions.length / 6, 5 * 72 + 12 * 36);
  assert.ok(g.weights.includes(1) && Math.min(...g.weights) > 0.5 && Math.min(...g.weights) < 1);
});

test('land dots: seeded and repeatable, on the surface, covering some but not most of the world', () => {
  const a = landPoints(1, 1500), b = landPoints(1, 1500);
  assert.deepEqual(a, b);
  const n = a.length / 3;
  assert.ok(n > 1500 * 0.15 && n < 1500 * 0.45, `${n} land dots of 1500`);
  for (let i = 0; i < a.length; i += 3) assert.ok(Math.abs(Math.hypot(a[i], a[i + 1], a[i + 2]) - 1) < 1e-5);
});

test('radar: flat in the XZ plane, inside the table display footprint, brightness 0..1 with a bright leading edge', () => {
  const r = radarData(1.15);
  assert.equal(r.positions.length, r.shade.length * 3);
  let max = 0;
  for (let i = 0; i < r.positions.length; i += 3) {
    assert.equal(r.positions[i + 1], 0);
    max = Math.max(max, Math.hypot(r.positions[i], r.positions[i + 2]));
  }
  assert.ok(max <= 1.15 + 1e-6 && 1.15 * 1.12 < ORB_FOOT, `radar reach ${max}, at the speaking pulse ${(max * 1.12).toFixed(2)} vs foot ${ORB_FOOT}`);
  assert.ok(r.shade.every((v) => v >= 0 && v <= 1) && Math.max(...r.shade) === 1);
});

test('ping look: working pulses, reported is steady and smaller, the speaker is brightest; reduced motion never pulses', () => {
  const at = (s, t, still = false) => pingLook(s, t, 0.5, still);
  assert.notEqual(at('working', 0).halo, at('working', 1.3).halo);
  assert.deepEqual(at('reported', 0), at('reported', 1.3));
  assert.deepEqual(at('working', 0, true), at('working', 1.3, true));
  assert.deepEqual(at('speaking', 0, true), at('speaking', 1.3, true));
  assert.ok(at('speaking', 0, true).halo >= at('working', 0, true).halo && at('speaking', 0, true).haloSize > at('working', 0, true).haloSize);
  assert.ok(at('reported', 0).haloSize < at('working', 0, true).haloSize);
});

test('rgbOf reads hex colours', () => {
  assert.deepEqual(rgbOf('#ffc857').map((v) => Math.round(v * 255)), [255, 200, 87]);
});
