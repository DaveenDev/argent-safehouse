// Layout polish: 3D labels keep clear of figures, bubbles stay inside the stage.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { drawBubble, placeClear } from '../ops-room/render.js';

const ctx = () => new Proxy({}, { get: (t, k) => (k === 'measureText' ? (s) => ({ width: s.length * 6 }) : k in t ? t[k] : () => {}), set: (t, k, v) => { t[k] = v; return true; } });
const overlap = (a, b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

test('a bubble near an edge or the top is kept inside the stage', () => {
  const bounds = { w: 300, h: 200 };
  for (const [px, hy] of [[2, 100], [298, 100], [150, 4], [150, -50]]) {
    const r = drawBubble(ctx(), px, hy, 'Claude is waiting for you', 12, true, 0, bounds);
    assert.ok(r.x >= 0 && r.x + r.w <= bounds.w, `x inside for ${px}`);
    assert.ok(r.y >= 0, `y inside for ${hy}`);
  }
});

test('a dry bubble measures without drawing, and matches the real one', () => {
  const calls = [];
  const c = new Proxy({}, { get: (t, k) => (k === 'measureText' ? (s) => ({ width: s.length * 6 }) : () => calls.push(String(k))) });
  const bounds = { w: 300, h: 200 };
  const dry = drawBubble(c, 40, 80, 'hello', 12, false, 0, { ...bounds, dry: true });
  assert.equal(calls.filter((k) => k !== 'measureText').length, 0);
  assert.deepEqual(dry, drawBubble(ctx(), 40, 80, 'hello', 12, false, 0, bounds));
});

test('placeClear moves a plate off a figure and stays in bounds', () => {
  const bounds = { w: 400, h: 300 };
  const figure = { x: 180, y: 100, w: 40, h: 80 };
  const plate = { x: 150, y: 120, w: 100, h: 18 };
  const r = placeClear(plate, [figure], bounds);
  assert.ok(!overlap(r, figure));
  assert.ok(r.x >= 0 && r.y >= 0 && r.x + r.w <= bounds.w && r.y + r.h <= bounds.h);
  assert.deepEqual(placeClear({ x: 10, y: 10, w: 20, h: 10 }, [figure], bounds), { x: 10, y: 10, w: 20, h: 10 }, 'a clear plate stays put');
});
