import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pulse, flicker, reducedMotion } from '../ops-room/motion.js';
import { loadRangeSettings } from '../ops-room/range-settings.js';

const src = (f) => readFileSync(new URL(`../ops-room/${f}`, import.meta.url), 'utf8');

test('pulse and flicker hold still under reduced motion and move otherwise', () => {
  assert.equal(pulse(1.3, 6, true), 1);
  assert.equal(pulse(1.3, 6, true, 0), 0);
  assert.notEqual(pulse(0.1, 6, false), pulse(0.4, 6, false));
  assert.equal(flicker(5, 20, 0, true), true);
  assert.equal(flicker(0.05, 20, 0, false), Math.sin(0.05 * 20) > 0);
  assert.equal(reducedMotion(), false);   // no matchMedia in Node
});

test('Range training is off by default under reduced motion; storage is absent in Node so defaults apply', () => {
  assert.equal(loadRangeSettings(true).enabled, false);
  assert.equal(loadRangeSettings(false).enabled, true);
});

test('the canvas code asks reducedMotion() before easing or flickering', () => {
  assert.match(src('render3d.js'), /reducedMotion\(\) \? 1 : 1 - Math\.exp/);
  assert.match(src('render3d.js'), /pulseOf\(t, 6, reducedMotion\(\)\)/);
  assert.match(src('render.js'), /flicker\(t, 20, hash\(e\.id\), reducedMotion\(\)\)/);
  assert.match(src('render.js'), /typeHands = typing && !reducedMotion\(\)/);
  assert.match(src('seated-sprite.js'), /typing && !reducedMotion\(\)/);
  assert.match(src('tactical.js'), /dt == null \|\| reducedMotion\(\)/);
});
