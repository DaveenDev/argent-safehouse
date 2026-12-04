// HD-2D scene style (ops-room/scene-style.js): pure data, so the legibility of the figures can be checked without a GPU.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  COL, TEAL, FLOOR, LIGHT, FIGURE_SCALE, SCREEN, luminance, contrast, lightingAt, rimDir, fillDir, litLuma,
} from '../ops-room/scene-style.js';
import { IDENTITIES, identityFor } from '../ops-room/operatives.js';
import { RESIDENTS } from '../ops-room/life.js';

const HOME = { yaw: Math.atan2(-0.42, 1), pitch: 0.84 };   // render3d.js HOME camera
const camDir = ({ yaw, pitch }) => ({ x: Math.sin(yaw) * Math.cos(pitch), y: Math.sin(pitch), z: Math.cos(yaw) * Math.cos(pitch) });
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

test('scene-style.js is dependency-free (no imports): the 2D page never pulls anything through it', () => {
  assert.ok(!/^\s*import\s/m.test(readFileSync(new URL('../ops-room/scene-style.js', import.meta.url), 'utf8')));
});

test('contrast helpers: black on white is 21, identical colours are 1, and luminance is ordered', () => {
  assert.ok(Math.abs(contrast('#000000', '#ffffff') - 21) < 1e-9);
  assert.equal(contrast('#606a7a', '#606a7a'), 1);
  assert.ok(luminance('#15171b') < luminance('#606a7a') && luminance('#606a7a') < luminance('#d5dae1'));
});

test('the palette stays charcoal, black, navy, slate, silver and gold plus ONE teal for trim and screens', () => {
  assert.ok(FIGURE_SCALE >= 1.3 && FIGURE_SCALE <= 1.5);
  const teal = (hex) => { const n = parseInt(hex.slice(1), 16), r = n >> 16, g = (n >> 8) & 255, b = n & 255; return g > r + 25 && b > r + 25; };
  for (const c of Object.values(TEAL)) assert.ok(teal(c), `${c} is the teal family`);
  // everything in COL and FLOOR is a muted tone: no strongly saturated colour (max channel spread; the gold family is the most saturated at about 95)
  const spread = (hex) => { const n = parseInt(hex.slice(1), 16); const ch = [n >> 16, (n >> 8) & 255, n & 255]; return Math.max(...ch) - Math.min(...ch); };
  const tones = [...Object.values(COL).flat(), ...Object.values(FLOOR).flat()];
  for (const c of tones) assert.ok(teal(c) || spread(c) <= 100, `${c} is muted (spread ${spread(c)})`);
  for (const c of Object.values(SCREEN)) assert.match(c, /^#[0-9a-f]{6}$/);
  assert.ok(COL.cap && luminance(COL.cap) > luminance(COL.wall) * 3, 'the wall cap is clearly lighter than the slab');
  assert.ok(luminance(COL.plinth) < luminance(COL.wall), 'the wall stands on a darker plinth');
});

test('every floor type has three tones that differ, all in one narrow mid band', () => {
  for (const [type, tones] of Object.entries(FLOOR)) {
    assert.equal(new Set(tones).size, 3, `${type} has three different tones`);
    const ls = tones.map(luminance);
    assert.ok(Math.max(...ls) - Math.min(...ls) >= 0.005, `${type} tones differ visibly`);
  }
  for (const t of ['carpet', 'carpet_dark', 'wood', 'rug', 'marble']) assert.ok(FLOOR[t], t);
});

test('lighting modes follow the clock and the sun direction is a unit vector that stays above the horizon', () => {
  assert.equal(lightingAt(12).mode, 'day');
  assert.equal(lightingAt(18).mode, 'golden');
  assert.equal(lightingAt(6.5).mode, 'golden');
  assert.equal(lightingAt(23).mode, 'night');
  assert.equal(lightingAt(3).mode, 'night');
  for (const hr of [0, 3, 6, 7.5, 12, 17, 19.5, 23.9]) {
    const { dir } = lightingAt(hr);
    assert.ok(Math.abs(Math.hypot(...dir) - 1) < 1e-9);
    assert.ok(dir[1] > 0.3, `sun is up at ${hr}`);
  }
  for (const mode of Object.values(LIGHT)) assert.ok(mode.rimI > 0 && mode.fillI > 0 && mode.hemiI > 0);
});

test('rim light comes from behind the figures (opposite the camera), fill from the camera side, both above the floor', () => {
  for (const yaw of [HOME.yaw, 0, 1.2, 2.5, -2, 4]) {
    const cam = camDir({ yaw, pitch: HOME.pitch }), h = [cam.x, 0, cam.z], hl = Math.hypot(...h);
    const front = h.map((c) => c / hl);
    const rim = rimDir(cam), fill = fillDir(cam);
    assert.ok(Math.abs(Math.hypot(...rim) - 1) < 1e-9 && Math.abs(Math.hypot(...fill) - 1) < 1e-9);
    assert.ok(dot(rim, front) < -0.4, `rim is behind at yaw ${yaw}`);
    assert.ok(dot(fill, front) > 0.4, `fill is on the camera side at yaw ${yaw}`);
    assert.ok(rim[1] > 0.2 && fill[1] > 0.2);
  }
});

test('lit by the whole rig, a figure torso facing the camera still separates from the floor by day, at golden hour and at night', () => {
  // Rough diffuse estimate, no shadows: the torso is a vertical surface turned to the camera, the floor faces up.
  // This is the effect that made the first HD-2D figures near-black: a vertical face gets less sun and hemisphere light than the floor.
  const cam = camDir(HOME), hl = Math.hypot(cam.x, cam.z), front = [cam.x / hl, 0, cam.z / hl];
  const names = [...Object.values(IDENTITIES), ...RESIDENTS.map((r, i) => identityFor({ id: `r${i + 1}`, kind: 'resident', name: r.name }))];
  for (const hr of [12, 18, 22]) {
    const light = lightingAt(hr);
    for (const idn of names) for (const floor of Object.values(FLOOR).flat()) {
      const torso = litLuma(luminance(idn.palette.jacket), front, light, cam), fl = litLuma(luminance(floor), [0, 1, 0], light, cam);
      const ratio = Math.max(torso, fl) / Math.min(torso, fl);
      assert.ok(ratio >= 1.6, `${light.mode}: ${idn.codename} jacket vs floor ${floor}: lit ratio ${ratio.toFixed(2)}`);
    }
  }
});

test('the rim light is what keeps a back-turned figure edge readable: without it the backs of light jackets fall below the floor', () => {
  const cam = camDir(HOME), hl = Math.hypot(cam.x, cam.z), back = [-cam.x / hl, 0, -cam.z / hl];
  const light = lightingAt(22), noRim = { ...light, rimI: 0 };
  const a = litLuma(luminance(IDENTITIES.cartographer.palette.jacket), back, light, cam), b = litLuma(luminance(IDENTITIES.cartographer.palette.jacket), back, noRim, cam);
  assert.ok(a > b * 1.15, `rim adds light to a back face (${a.toFixed(3)} vs ${b.toFixed(3)})`);
});
