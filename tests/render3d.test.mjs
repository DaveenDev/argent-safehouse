// HD-2D integration without a GPU: the real Renderer3D runs on a stand-in WebGLRenderer that counts renders and draw calls.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Fakes the renderer needs, installed BEFORE the modules load (motion.js caches the media query on first use).
const mq = { matches: true };                       // start in reduced motion: figures are static, so "quiet" can be measured
globalThis.matchMedia = () => mq;
globalThis.window = { devicePixelRatio: 1 };
const noop2d = new Proxy({}, { get: (_, k) => (k === 'measureText' ? () => ({ width: 10 }) : () => {}), set: () => true });
const fakeCanvas = () => ({ width: 0, height: 0, getContext: () => noop2d, getBoundingClientRect: () => ({ width: 800, height: 600 }), addEventListener() {}, removeEventListener() {} });
globalThis.document = { createElement: fakeCanvas, hidden: false };
globalThis.localStorage = { getItem: () => null, setItem() {} };

const THREE = await import('../ops-room/vendor/three.module.min.js');
const { Renderer3D, loadFigureModules } = await import('../ops-room/render3d.js');
const MODS = await loadFigureModules();
const { World } = await import('../ops-room/world.js');
const { Ops } = await import('../ops-room/state.js');
const { Life } = await import('../ops-room/life.js');
const { FIGURE_SCALE, VIEW_LIMITS, FOCUS, COL: HD_COL } = await import('../ops-room/scene-style.js');
const { STD_COL } = await import('../ops-room/render3d.js');

const map = JSON.parse(readFileSync(new URL('../ops-room/map.json', import.meta.url), 'utf8'));
const NOW = 5_000_000;

/** A stand-in for WebGLRenderer: counts renders and estimates draw calls (visible meshes, no frustum culling). */
class FakeGL {
  constructor() { this.info = { render: { calls: 0, triangles: 0 }, memory: { geometries: 0, textures: 0 } }; this.shadowMap = {}; this.rendered = 0; this.disposed = 0; this.lost = 0; }
  setPixelRatio() {} setSize() {} setClearColor() {}
  dispose() { this.disposed++; }
  forceContextLoss() { this.lost++; }
  render(scene) {
    this.rendered++;
    let calls = 0, tris = 0;
    const geos = new Set(), texs = new Set();
    scene.traverseVisible((o) => {
      if (!(o.isMesh || o.isInstancedMesh || o.isSprite) || !o.material || !o.geometry) return;
      calls++;
      const g = o.geometry;
      geos.add(g); if (o.material.map) texs.add(o.material.map);
      tris += ((g.index ? g.index.count : g.attributes.position.count) / 3) * (o.isInstancedMesh ? o.count : 1);
    });
    this.info.render.calls = calls; this.info.render.triangles = tris;
    this.info.memory.geometries = geos.size; this.info.memory.textures = texs.size;
  }
}
const T = { ...THREE, WebGLRenderer: FakeGL };

const TYPES = ['cartographer', 'forger', 'chameleon', 'tracker', 'sweeper', 'counterintel', 'general-purpose'];
/** Handler + 7 operatives (8 agents) at their desks, plus 7 ambient residents. */
function office({ residents = true } = {}) {
  const ops = new Ops(new World(map));
  ops.apply({ at: NOW, event: 'SessionStart', session: 's', project: 'p' }, { instant: true });
  for (const subagent of TYPES) ops.apply({ at: NOW, event: 'PreToolUse', session: 's', tool: 'Task', subagent }, { instant: true });
  const life = new Life(ops.world, ops, { seed: 3, storage: null, force: true, calm: () => true, appearAfterMs: 0, enabled: residents });
  if (residents) for (let i = 0; i < 5 && life.list.length < 7; i++) life.update(0.1, NOW + i * 100);
  return { ops, life };
}
/** detail 'hd' (HD-3D, figures; the default of most tests here) or 'standard' (the plain 3D view, sprite agents). */
function renderer(o, { merge = true, detail = 'hd' } = {}) {
  const r = new Renderer3D(T, o.ops.world, fakeCanvas(), fakeCanvas(), detail === 'hd' ? MODS : null, { detail });
  r.life = o.life;
  r.mergeFigures = merge;
  return r;
}
let tick = 0;
const step = (r, o, ms = 34) => { tick += ms; return r.frame(o.ops, NOW + 120_000 + tick, 100 + tick / 1000); };
const settle = (r, o) => { for (let i = 0; i < 6; i++) step(r, o); };

test('three modes in one class: the plain 3D view is exactly the old scene (same draws, triangles, geometries, textures as main), HD-3D adds detail within budget', () => {
  const stat = (detail, { residents = true, agents = true } = {}) => {
    const o = office({ residents }); if (!agents) o.ops.ents.clear();
    const r = renderer(o, { detail }); settle(r, o);
    const s = r.stats(); r.dispose(); return s;
  };
  // numbers measured on main (9cbef2b, before HD-3D): empty office 20 draws / 24796 triangles; 8 agents + 7 residents 37 / 24866 / 6 geometries / 21 textures.
  // The office-layout change (pickleball court room, one desk pod fewer, Range moved) made the scene 1 floor mesh bigger and 942 triangles smaller:
  // empty 21 / 23854 (+1 draw for the court-room floor), 8 agents + 7 residents 38 / 24272 / 6 geometries / 22 textures (+1 floor texture).
  const e = stat('standard', { residents: false, agents: false }), s = stat('standard');
  assert.deepEqual([e.calls, e.triangles], [21, 24202], 'plain 3D, empty office, main plus the office-layout change');
  assert.deepEqual([s.calls, s.triangles, s.geometries, s.textures], [38, 24272, 6, 22], 'plain 3D with 8 agents + 7 residents, main plus the office-layout change');
  const he = stat('hd', { residents: false, agents: false }), h = stat('hd');
  console.log(`stats(), 8 agents + 7 residents: 3D ${s.calls} draws / ${s.triangles} tris / ${s.geometries} geometries / ${s.textures} textures; HD-3D ${h.calls} draws / ${h.triangles} tris / ${h.geometries} geometries / ${h.textures} textures (empty: 3D ${e.calls} / ${e.triangles}, HD-3D ${he.calls} / ${he.triangles})`);
  assert.ok(h.calls <= 600 && h.triangles <= 400_000, `HD-3D within budget: ${h.calls} draws, ${h.triangles} triangles`);
  assert.ok(he.triangles > e.triangles * 1.5, 'the HD-3D office is richer than the plain one');
});

test('plain 3D: sprite agents, no figures, a draw every tick, the original palette, light rig and camera limits', () => {
  mq.matches = true;
  const o = office(), r = renderer(o, { detail: 'standard' });
  for (let i = 0; i < 6; i++) assert.equal(step(r, o), true, 'draws every tick, like the 2D view');
  assert.equal(r.agents.size, 15);
  let sprites = 0, figures = 0, glow = 0, ao = 0;
  r.scene.traverse((x) => {
    if (x.isSprite) sprites++;
    if (x.name?.startsWith('operative:')) figures++;
    if (x.isInstancedMesh && x !== r.screens && x.material.isMeshBasicMaterial) { if (x.material.map) ao++; else glow++; }
  });
  assert.equal(sprites, 15); assert.equal(figures, 0); assert.equal(glow + ao, 0, 'no HD-3D trim, shadows or light pools');
  assert.equal(r.kit, null); assert.equal(r.rim, undefined); assert.equal(r.fill, undefined);
  assert.equal(r.col, STD_COL);
  assert.equal(r.seatH, 0.42);
  assert.deepEqual([r.lim.zoomMin, r.lim.zoomMax, r.lim.pitchMin, r.lim.near, r.lim.far], [1, 2.5, 0.5, 0.1, 400]);
  assert.equal(r.camera.near, 0.1);
  r.zoomAt(100); assert.equal(r.goal.zoom, 2.5, 'plain 3D never zooms past 2.5x');
  assert.equal(r.focusOn([...r.agents.keys()][0]), false, 'no close-up in plain 3D');
  const a = [...r.agents.values()].find((x) => x.sitting);
  assert.equal(a.seatY, 0.42 - 0.12); assert.equal(a.top, 1.25);
  const light = []; r.scene.traverse((x) => x.isLight && light.push(x));
  assert.equal(light.length, 2, 'hemisphere light and sun only');
  r.dispose();
});

test('plain 3D and HD-3D share one layout: the same agents stand on the same tiles, the same map and grid', () => {
  const o = office(), a = renderer(o, { detail: 'standard' }), b = renderer(o, { detail: 'hd' });
  settle(a, o); settle(b, o);
  assert.equal(a.world, b.world);
  assert.deepEqual([...a.agents].map(([id, x]) => [id, x.x, x.z, x.sitting]), [...b.agents].map(([id, x]) => [id, x.x, x.z, x.sitting]));
  assert.deepEqual(Object.keys(STD_COL).sort(), Object.keys(HD_COL).sort(), 'both modes colour the same roles');
  a.dispose(); b.dispose();
});

test('HD-3D: zoom reaches a face close-up; double-click focus moves the camera to face level; Home restores; reduced motion jumps', () => {
  mq.matches = true;
  const o = office({ residents: false }), r = renderer(o);
  settle(r, o);
  assert.deepEqual([r.lim.zoomMax, r.lim.pitchMin, r.camera.near], [VIEW_LIMITS.hd.zoomMax, VIEW_LIMITS.hd.pitchMin, VIEW_LIMITS.hd.near]);
  assert.ok(r.lim.zoomMax >= 30, 'zoom limit allows a head to fill a quarter of the viewport');
  const id = [...r.agents.keys()][0], a = r.agents.get(id);
  assert.equal(r.focusOn('nobody'), false);
  assert.equal(r.focusOn(id), true);
  assert.ok(Math.abs(r.goal.pitch - FOCUS.pitch) < 1e-9);
  assert.equal(r.focused, id);
  step(r, o);   // reduced motion: the camera jumps to its goal
  assert.equal(r.view.zoom, r.goal.zoom); assert.ok(Math.abs(r.view.pitch - r.goal.pitch) < 1e-9);
  assert.ok(r.goal.zoom > 20 && r.goal.zoom <= r.lim.zoomMax, `close-up zoom ${r.goal.zoom.toFixed(1)}`);
  // the face is at the middle of the screen, and a head fills about a quarter to a third of the viewport height
  a.figure.root.updateMatrixWorld(true);
  const face = new THREE.Vector3(a.x, (a.sitting ? a.seatY : 0) + a.faceY, a.z).project(r.camera);
  assert.ok(Math.abs(face.x) < 0.05 && Math.abs(face.y) < 0.05, `face at the centre of the view (${face.x.toFixed(2)}, ${face.y.toFixed(2)})`);
  const headPx = r.ppu * 0.38 * Math.cos(r.view.pitch), frac = headPx / r.css.h;
  assert.ok(frac >= 0.2 && frac <= 0.4, `head fills ${(frac * 100).toFixed(0)}% of the viewport height`);
  // a pan or zoom ends the close-up; Home restores the default view
  r.zoomAt(0.9); assert.equal(r.focused, null);
  r.focusOn(id); r.resetView(); step(r, o);
  assert.equal(r.focused, null); assert.equal(r.view.zoom, 1); assert.ok(Math.abs(r.view.pitch - 0.84) < 1e-9);
  // with motion the move is eased, not a jump
  mq.matches = false;
  r.focusOn(id); step(r, o);
  assert.ok(r.view.zoom < r.goal.zoom, 'eased, not a jump');
  mq.matches = true;
  r.dispose();
});

test('HD-3D close-up: nothing of the scene falls outside the near and far planes at any tilt, turn or pan', () => {
  const o = office({ residents: false }), r = renderer(o);
  settle(r, o);
  const W = r.world.w, H = r.world.h, cam = r.camera, v = new THREE.Vector3();
  let lo = Infinity, hi = -Infinity;
  for (const pitch of [0.2, 0.84, 1.3]) for (const yaw of [0, 1.6, 3.1, -1.6]) for (const [tx, tz] of [[0, 0], [W, H], [W / 2, H / 2], [W, 0], [0, H]]) {
    Object.assign(r.view, { yaw, pitch, tx, tz, zoom: 40 }); Object.assign(r.goal, r.view);
    r.resize();
    cam.updateMatrixWorld();
    for (const x of [-12, W + 14]) for (const y of [-0.7, 14]) for (const z of [-25, H + 14]) {
      v.set(x, y, z).applyMatrix4(cam.matrixWorldInverse);
      lo = Math.min(lo, -v.z); hi = Math.max(hi, -v.z);   // distance in front of the camera
    }
  }
  assert.ok(lo > r.camera.near + 1, `nearest scene point ${lo.toFixed(1)} is beyond the near plane ${r.camera.near}`);
  assert.ok(hi < r.camera.far - 1, `farthest scene point ${hi.toFixed(1)} is inside the far plane ${r.camera.far}`);
  r.dispose();
});

test('the office has 8 agents and 7 residents, all drawn as figures (no sprites)', () => {
  const o = office(), r = renderer(o);
  assert.equal(o.ops.ents.size, 8);
  assert.equal(o.life.list.length, 7);
  settle(r, o);
  assert.equal(r.agents.size, 15);
  let sprites = 0, figures = 0;
  r.scene.traverse((x) => { if (x.isSprite) sprites++; if (x.name?.startsWith('operative:')) figures++; });
  assert.equal(sprites, 0);
  assert.equal(figures, 15);
  r.dispose();
});

test('draw calls and triangles with 8 operatives and 7 residents: sprites vs separate parts vs merged joints', () => {
  const rows = {};
  for (const [label, merge] of [['parts', false], ['merged', true]]) {
    const o = office(), r = renderer(o, { merge });
    settle(r, o);
    rows[label] = r.stats();
    r.dispose();
  }
  const none = office({ residents: false });
  none.ops.ents.clear();
  const r0 = renderer(none); settle(r0, none);
  const base = r0.stats().calls;
  r0.dispose();
  const o = office(), r = renderer(o); settle(r, o);
  let standing = 0;
  for (const a of r.agents.values()) if (!a.sitting) standing++;
  r.dispose();
  const sprites = base + 15 + standing;   // the old path: one sprite per agent plus a blob shadow disc for each standing one
  console.log(`draw calls (8 agents + 7 residents): empty office ${base} | old sprites ${sprites} | figures as separate parts ${rows.parts.calls} | figures merged per joint ${rows.merged.calls}; triangles merged ${rows.merged.triangles} (parts ${rows.parts.triangles}); geometries merged ${rows.merged.geometries} parts ${rows.parts.geometries}; textures ${rows.merged.textures} (sprites used 15 canvas textures, redrawn every frame)`);
  const perFigure = (rows.merged.calls - base - standing) / 15;
  assert.equal(perFigure, 16, 'each merged figure costs 16 draw calls');
  assert.ok(rows.parts.calls > rows.merged.calls * 2, 'merging more than halves the draw calls');
  assert.ok(rows.merged.triangles > rows.parts.triangles - 1, 'same triangles, fewer draws');
  // budget: the restyled scene (trim, contact shadows, bevels) is batched, so it adds only a few draws. Before the restyle the
  // same office (8 agents + 7 residents) cost 262 draws, 109448 triangles and 245 geometries on this harness.
  assert.ok(rows.merged.calls <= Math.ceil(262 * 1.3), `draws ${rows.merged.calls} within +30% of 262`);
  // +5: the night skyline (own tinted batches and one lit-window batch per skyline side, HD-3D day-to-night)
  assert.ok(base <= 20 * 1.5 + 5, `the empty scene costs ${base} draws`);
});

test('the scene is restyled: glowing trim and contact shadows are each one batched draw, the walls are slabs with a lighter cap', () => {
  const o = office(), r = renderer(o);
  settle(r, o);
  const glow = [], ao = [], pool = [];
  r.scene.traverse((x) => {
    if (!x.isInstancedMesh || x === r.screens) return;
    if (x.material.isMeshBasicMaterial && !x.material.map) glow.push(x);
    if (x.material.isMeshBasicMaterial && x.material.map && x.material.blending === THREE.AdditiveBlending) pool.push(x);
    if (x.material.isMeshBasicMaterial && x.material.map && x.material.blending !== THREE.AdditiveBlending) ao.push(x);
  });
  assert.ok(glow.length >= 1 && glow.length <= 9, `glow batches: ${glow.length} (one per cut wall side at most, plus the two night-window batches)`);
  assert.ok(glow.reduce((n, g) => n + g.count, 0) > 100, 'trim along the walls, strips on the desks, glass and tables');
  assert.equal(ao.length, 1, 'all contact shadows are one draw');
  assert.equal(pool.length, 1, 'all light pools are one additive draw');
  assert.ok(ao[0].count > 50 && ao[0].material.transparent && ao[0].material.depthWrite === false);
  assert.ok(glow.every((g) => !g.castShadow && !g.receiveShadow));
  // lights: the sun is the only shadow caster; the rim and fill are shadowless and the shadow map settings are unchanged
  const lights = []; r.scene.traverse((x) => x.isLight && lights.push(x));
  assert.equal(lights.filter((l) => l.castShadow).length, 1);
  assert.ok(r.rim && r.fill && !r.rim.castShadow && !r.fill.castShadow);
  assert.equal(r.sun.shadow.mapSize.x, 2048);
  assert.equal(r.sun.shadow.bias, -0.0004);
  r.dispose();
});

test('the rim and fill lights follow the camera: the rim stays behind the figures as the office is turned', () => {
  const o = office(), r = renderer(o);
  settle(r, o);
  for (const yaw of [0, 1.5, 3, -2]) {
    r.goal.yaw = yaw; r.view.yaw = yaw; r.camDirty = true;
    step(r, o);
    const toCam = r.camera.position.clone().sub(r.center).setY(0).normalize();
    const toRim = r.rim.position.clone().sub(r.center).setY(0).normalize(), toFill = r.fill.position.clone().sub(r.center).setY(0).normalize();
    assert.ok(toRim.dot(toCam) < -0.4, `rim behind at yaw ${yaw}`);
    assert.ok(toFill.dot(toCam) > 0.4, `fill on the camera side at yaw ${yaw}`);
  }
  r.dispose();
});

test('figures are drawn FIGURE_SCALE larger; labels, shadow, ring and hit box follow; seated feet still reach the floor and the pelvis sits on the chair', () => {
  const o = office(), r = renderer(o);
  settle(r, o);
  const upright = [...r.agents.values()].find((a) => !a.sitting), seated = [...r.agents.values()].filter((a) => a.sitting);
  assert.ok(upright && seated.length >= 6);
  for (const a of r.agents.values()) {
    assert.ok(Math.abs(a.figure.root.scale.x - FIGURE_SCALE) < 1e-9 && Math.abs(a.figure.root.scale.y - FIGURE_SCALE) < 1e-9, 'root scale');
    assert.ok(Math.abs(a.shadow.scale.x - 0.62 * FIGURE_SCALE) < 1e-9);
    assert.ok(Math.abs(a.ring.scale.x - FIGURE_SCALE) < 1e-9);
    a.figure.root.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(a.figure.root);
    assert.ok(box.max.y <= (a.sitting ? a.seatY : 0) + a.top, 'the label sits above the real head top');
    assert.ok(Math.abs(a.top - a.figure.height * FIGURE_SCALE - 0.08) < 1e-9, 'label height = scaled figure height + pad');
    if (a.sitting) {
      assert.ok(box.min.y > -0.06 && box.min.y < 0.1, `seated feet at ${box.min.y.toFixed(3)} (floor 0)`);
      const hips = new THREE.Vector3(); a.figure.joints.hips.getWorldPosition(hips);
      assert.ok(Math.abs(hips.y - (0.53 + 0.07 + 0.03)) < 0.01, `pelvis ${hips.y.toFixed(3)} rests on the seat top`);
    } else {
      assert.ok(Math.abs(box.min.y) < 0.05 * FIGURE_SCALE, `standing feet at ${box.min.y.toFixed(3)}`);
    }
  }
  assert.ok(upright.top > 2.2, `a standing head top is ${upright.top.toFixed(2)} above the floor, bigger than the nominal 1.6 + pad`);
  assert.ok(seated.every((a) => a.seatY + a.top < upright.top), 'seated heads are lower than a standing one');
  r.dispose();
});

test('quiet office: no draw until something changes; each real change draws once', () => {
  const o = office(), r = renderer(o);
  assert.equal(step(r, o), true, 'the first frame draws');
  settle(r, o);
  const gl = r.renderer, base = gl.rendered;
  for (let i = 0; i < 30; i++) step(r, o);                      // one second of ticks with nothing happening (reduced motion: static figures)
  assert.equal(gl.rendered, base, 'a quiet static office draws nothing');
  const h = [...o.ops.ents.values()].find((e) => e.kind === 'handler');
  h.x += 1;                                                    // an agent moved
  assert.equal(step(r, o), true);
  assert.equal(step(r, o), false);
  r.hover = h.id;                                              // hover draws once, and again only when it changes
  assert.equal(step(r, o), true); assert.equal(step(r, o), false);
  r.hover = h.id; assert.equal(step(r, o), false, 'the same hover again is not a change');
  r.selected = h.id; assert.equal(step(r, o), true); assert.equal(step(r, o), false);
  h.state = 'reading'; assert.equal(step(r, o), true, 'a state/pose change draws'); assert.equal(step(r, o), false);
  h.bubble = { icon: 'x', text: 'hello', at: NOW + 120_000 + tick }; assert.equal(step(r, o), true, 'a new bubble draws');
  r.zoomAt(1.4); assert.equal(step(r, o), true, 'the camera starts moving'); for (let i = 0; i < 80; i++) step(r, o);
  const settled = gl.rendered; for (let i = 0; i < 10; i++) step(r, o);
  assert.equal(gl.rendered, settled, 'quiet again once the camera has settled');
  r.resize(); assert.equal(step(r, o), true, 'a resize draws');
  r.invalidate(); assert.equal(step(r, o), true, 'invalidate draws');
  r.dispose();
});

test('animated figures draw at their own rate; reduced motion stops it; a hidden tab never draws', () => {
  mq.matches = false;
  const o = office({ residents: false }), r = renderer(o);
  settle(r, o);
  const gl = r.renderer;
  assert.ok(Number.isFinite(r.animPeriod) && r.animPeriod >= 66, `seated typing animates at ${r.animPeriod} ms, not every tick`);
  const base = gl.rendered;
  for (let i = 0; i < 30; i++) step(r, o);                      // about one second
  const drawn = gl.rendered - base;
  assert.ok(drawn >= 8 && drawn <= 16, `~66 ms cadence: ${drawn} draws in a second`);
  document.hidden = true;
  const hid = gl.rendered;
  for (let i = 0; i < 30; i++) step(r, o);
  assert.equal(gl.rendered, hid, 'a hidden tab does not draw');
  document.hidden = false;
  mq.matches = true;
  assert.equal(step(r, o), true, 'switching reduced motion on redraws the static pose');
  const calm = gl.rendered;
  for (let i = 0; i < 30; i++) step(r, o);
  assert.equal(gl.rendered, calm, 'reduced motion: static again');
  r.dispose();
});

test('a ping-pong ball under reduced motion requests no redraws; with motion it keeps the clock running', () => {
  const ball = { list: [], byId: new Map(), ball: () => ({ x: 20, y: 12, h: 0.2 }) };   // a play scene: life.js reports a ball in flight
  mq.matches = true;
  const o = office({ residents: false }), r = renderer(o);
  r.life = ball;
  settle(r, o);
  assert.equal(r.ballOn, true);
  assert.equal(r.animPeriod, Infinity, 'reduced motion: the ball asks for no frame cadence');
  const gl = r.renderer, base = gl.rendered;
  for (let i = 0; i < 30; i++) step(r, o);
  assert.equal(gl.rendered, base, 'no redraws while the ball sits in a reduced-motion office');
  mq.matches = false;
  assert.equal(step(r, o), true, 'switching motion on redraws');
  step(r, o);
  assert.ok(r.animPeriod <= 33, 'with motion the ball animates at 33 ms');
  const moving = gl.rendered;
  for (let i = 0; i < 30; i++) step(r, o);
  assert.ok(gl.rendered - moving >= 8, 'and it draws about every frame');
  mq.matches = true;
  r.dispose();
});

test('a restored WebGL context redraws the picture and the shadow map (autoUpdate is off)', () => {
  const o = office({ residents: false }), r = renderer(o);
  settle(r, o);
  r.renderer.shadowMap.needsUpdate = false;
  r.dirty = false;
  r.onRestore();
  assert.equal(r.dirty, true);
  assert.equal(r.renderer.shadowMap.needsUpdate, true, 'the shadow map is drawn again');
  r.dispose();
});

test('off-screen figures do not animate: zoomed far in, only the visible ones keep the clock running', () => {
  mq.matches = false;
  const o = office({ residents: false }), r = renderer(o);
  settle(r, o);
  assert.ok([...r.agents.values()].some((a) => a.live), 'figures on screen animate');
  r.goal.zoom = 2.5; r.goal.tx = 0; r.goal.tz = 0;             // look at a far corner: the desks are out of view
  for (let i = 0; i < 80; i++) step(r, o);
  const live = [...r.agents.values()].filter((a) => a.live).length;
  assert.ok(live < r.agents.size, `${live} of ${r.agents.size} figures still animate`);
  r.dispose();
  mq.matches = true;
});

test('selection and hover never change a figure material', () => {
  const o = office({ residents: false }), r = renderer(o);
  settle(r, o);
  const before = new Map([...r.kit.mats].map(([k, m]) => [k, JSON.stringify(m.toJSON())]));
  const h = [...o.ops.ents.values()][0];
  r.hover = h.id; step(r, o); r.selected = h.id; step(r, o); r.hover = null; r.selected = null; step(r, o);
  for (const [k, m] of r.kit.mats) assert.equal(JSON.stringify(m.toJSON()), before.get(k), `kit material ${k} untouched`);
  const a = r.agents.get(h.id);
  assert.equal(a.ring.visible, false);
  r.selected = h.id; step(r, o);
  assert.equal(a.ring.visible, true);
  assert.equal(a.ring.material, r.ringMat.selected);
  r.dispose();
});

test('removing an agent detaches its figure and frees nothing shared; dispose frees each shared resource exactly once', () => {
  const o = office(), r = renderer(o);
  settle(r, o);
  const counts = new Map();
  const watch = (x) => x.addEventListener('dispose', () => counts.set(x, (counts.get(x) ?? 0) + 1));
  const shared = [...r.kit.geos.values(), ...r.kit.baked.values(), ...r.kit.mats.values()];
  shared.forEach(watch);
  [r.shadowMat, r.ringMat.selected, r.ringMat.hover].forEach(watch);
  const gone = [...o.ops.ents.values()].find((e) => e.kind === 'op');
  const fig = r.agents.get(gone.id).figure.root;
  o.ops.ents.delete(gone.id);
  step(r, o);
  assert.equal(r.agents.has(gone.id), false);
  assert.equal(fig.parent, null, 'the figure left the scene');
  assert.equal(counts.size, 0, 'removing one agent disposed no shared geometry or material');
  const kitDispose = r.kit.dispose.bind(r.kit);
  let kitCalls = 0; r.kit.dispose = () => { kitCalls++; kitDispose(); };
  r.dispose();
  assert.equal(kitCalls, 1, 'kit.dispose() exactly once');
  for (const x of shared) assert.equal(counts.get(x), 1, 'every shared figure resource disposed exactly once');
  for (const x of [r.shadowMat, r.ringMat.selected, r.ringMat.hover]) assert.equal(counts.get(x), 1);
  assert.equal(r.renderer.disposed, 1);
  assert.equal(r.renderer.lost, 1);
  assert.throws(() => r.kit.create({ id: 'x', kind: 'op', type: 'forger' }), /after dispose/);
});

test('labels and bubbles sit above the figure, lower when it sits', () => {
  const o = office({ residents: false }), r = renderer(o);
  settle(r, o);
  const seated = [...r.agents.values()].find((a) => a.sitting), upright = { ...seated, sitting: false };
  assert.ok(seated, 'someone sits at a desk');
  assert.ok(r.agents.get([...r.agents.keys()][0]).top > 1.6, 'head height comes from the figure, not the old 1.2');
  const topSeated = (seated.sitting ? seated.seatY : 0) + seated.top, topStanding = upright.top;
  assert.ok(topSeated < topStanding, 'a seated head is lower than a standing one');
  r.dispose();
});

test('2D never loads the figure code: nothing main.js imports statically reaches figure3d, pose, demand, operatives or three', () => {
  const dir = new URL('../ops-room/', import.meta.url);
  const src = (f) => readFileSync(new URL(f, dir), 'utf8');
  // static imports and re-exports, single or double quotes, with or without bindings (a bare import './x.js' counts too)
  const staticImports = (f) => [...src(f).matchAll(/^(?:import|export)\s+(?:[^;]*?\bfrom\s*)?['"](\.[^'"]+)['"]/gm)].map((m) => m[1].replace(/^\.\//, ''));
  assert.deepEqual(
    [`import a from "./a.js";\nimport './b.js';\nimport { c,\n d } from './c.js';\nexport * from "./e.js";\nconst x = import('./f.js');`].flatMap((t) => [...t.matchAll(/^(?:import|export)\s+(?:[^;]*?\bfrom\s*)?['"](\.[^'"]+)['"]/gm)].map((m) => m[1])),
    ['./a.js', './b.js', './c.js', './e.js'], 'the scan sees double quotes, bare imports and re-exports, but not dynamic import()');
  const seen = new Set(), todo = ['main.js'];
  while (todo.length) { const f = todo.pop(); if (seen.has(f)) continue; seen.add(f); if (f.endsWith('.js')) for (const i of staticImports(f)) todo.push(i); }
  for (const f of ['figure3d.js', 'pose.js', 'demand.js', 'operatives.js', 'vendor/three.module.min.js']) assert.ok(!seen.has(f), `${f} is not loaded by the 2D page`);
  assert.deepEqual(staticImports('render3d.js').sort(), ['motion.js', 'render.js', 'scene-style.js'], 'render3d.js (kept for tactical.js loadThree) imports only 2D-safe modules');
  assert.deepEqual(staticImports('scene-style.js'), [], 'scene-style.js (static palette data) imports nothing');
  assert.match(src('main.js'), /await import\('\.\/render3d\.js'\)/, 'the 3D renderer itself is only imported on demand');
  assert.match(src('render3d.js'), /import\('\.\/figure3d\.js'\)/);
  assert.match(src('main.js'), /document\.fonts\?\.ready\.then\(\(\) => renderer\.invalidate\?\.\(\)\)/, 'labels redraw when the web font arrives, even in a quiet office');
  for (const f of ['pose.js', 'demand.js']) assert.ok(!/from '[^']*three/.test(src(f)), `${f} does not import three`);
  assert.ok(!/^import/m.test(src('demand.js')), 'demand.js is dependency-free');
  assert.match(src('render3d.js'), /drawAgent\(a\.ctx/, 'the plain 3D view still draws the 2D pixel agents as sprites');
  assert.match(src('render3d.js'), /hd \? loadFigureModules\(\) : null/, 'only HD-3D loads the figure modules');
  assert.match(src('render3d.js'), /reducedMotion\(\) \? 1 : 1 - Math\.exp/);
});
