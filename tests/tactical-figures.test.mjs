// The Tactical Operations Room in HD-3D: the pure seat/pose/yaw/height/hit math, the spy palette, the figure rendering of the real
// Tactical class on a stand-in WebGLRenderer (no GPU), and source-level guards for the seam, the disposal and the fallback.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Fakes installed BEFORE the modules load (motion.js caches the media query on first use).
const mq = { matches: false };
globalThis.matchMedia = () => mq;
globalThis.window = { devicePixelRatio: 1, addEventListener() {}, removeEventListener() {} };
const gradient = { addColorStop() {} };
const ctx2d = new Proxy({}, {
  get: (_, k) => (k === 'measureText' ? () => ({ width: 10 }) : /^create.*Gradient$/.test(k) ? () => gradient : () => {}),
  set: () => true,
});
const fakeCanvas = () => ({
  width: 0, height: 0, className: '', getContext: () => ctx2d, setAttribute() {}, remove() { this.removed = true; },
  getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }), addEventListener() {}, removeEventListener() {},
});
globalThis.document = { createElement: fakeCanvas, hidden: false };
globalThis.localStorage = { getItem: () => null, setItem() {} };

const THREE = await import('../ops-room/vendor/three.module.min.js');
const state = await import('../ops-room/tactical-state.js');
const fig = await import('../ops-room/tactical-figures.js');
const { loadFigureModules } = await import('../ops-room/render3d.js');
const { POSES, applyPose } = await import('../ops-room/pose.js');
const { FigureKit } = await import('../ops-room/figure3d.js');
const { IDENTITIES, ALLOWED_COLORS } = await import('../ops-room/operatives.js');
const { Tactical } = await import('../ops-room/tactical.js');
const { World } = await import('../ops-room/world.js');
const { Ops } = await import('../ops-room/state.js');
const { luminance } = await import('../ops-room/scene-style.js');

const { SEAT_Y, SEAT_R, MAX_SEATS, SPRITE_HIT_HALF } = state;
const src = (f) => readFileSync(new URL(`../ops-room/${f}`, import.meta.url), 'utf8');
const map = JSON.parse(readFileSync(new URL('../ops-room/map.json', import.meta.url), 'utf8'));

// ───────────────────────── pure math ─────────────────────────

test('figure seats: on the ring, at least a figure apart, every figure faces the table centre, the Handler faces the camera', () => {
  const spots = Array.from({ length: MAX_SEATS }, (_, s) => fig.figureSpot(s));
  for (let s = 0; s < MAX_SEATS; s++) assert.ok(Math.abs(Math.hypot(spots[s].x, spots[s].z) - fig.FIG_R) < 1e-9);
  for (let i = 0; i < spots.length; i++) for (let j = i + 1; j < spots.length; j++) {
    assert.ok(Math.hypot(spots[i].x - spots[j].x, spots[i].z - spots[j].z) >= 1.95, `seats ${i} and ${j} too close`);
  }
  const widest = Math.max(...Object.values(IDENTITIES).map((i) => i.silhouette.shoulder)) * fig.FIG_SCALE;
  assert.ok(widest < 1.95, `the widest shoulders (${widest}) fit between two seats`);
  assert.equal(fig.figureYaw(0), -0, 'the middle seat faces +Z, towards the camera');
  for (let s = 0; s < MAX_SEATS; s++) {
    const yaw = fig.figureYaw(s), p = spots[s];
    const toCentre = Math.hypot(-p.x, -p.z), dot = (Math.sin(yaw) * -p.x + Math.cos(yaw) * -p.z) / toCentre;
    assert.ok(dot > 0.999, `seat ${s}: the figure looks at the table centre (${dot})`);
  }
  assert.ok(fig.FIG_R < SEAT_R, 'figures sit a little nearer the table than the old sprite ring');
});

test('a seated figure of every identity has its soles on SEAT_Y and its head near the computed height (real FigureKit, sitting pose)', () => {
  const kit = new FigureKit(THREE);
  const kinds = [{ kind: 'handler' }, ...Object.keys(IDENTITIES).filter((k) => k !== 'handler').map((type) => ({ kind: 'operative', type })), { kind: 'operative', type: 'general-purpose', name: 'X' }];
  for (const e of kinds) {
    const f = kit.create({ id: `i-${e.type ?? e.kind}`, ...e });
    f.root.scale.setScalar(fig.FIG_SCALE);
    f.root.position.set(0, fig.seatedRootY(f.height), 0);
    applyPose(f.joints, POSES.idle[1][1], 0, 0);
    f.root.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(f.root);
    assert.ok(Math.abs(box.min.y - SEAT_Y) < 0.08, `${e.type ?? e.kind}: soles at ${box.min.y.toFixed(3)}, seat ${SEAT_Y}`);
    const head = fig.seatedHeadY(f.height);
    assert.ok(box.max.y >= head - 0.1 && box.max.y <= head + 0.6, `${e.type ?? e.kind}: top ${box.max.y.toFixed(2)} vs head ${head.toFixed(2)}`);
    assert.ok(head > 2.6 && head < 3.6, 'about as tall as the sprite (3.0)');
    f.dispose();
  }
  kit.dispose();
});

test('tablePose: talking at the table, else typing, reading, thinking or plain sitting; always a shared frozen seated pose', () => {
  const seat = (e, speaking, reduced) => fig.tablePose(e, speaking, reduced);
  assert.equal(seat({ state: 'idle' }, true, false), POSES.talk[1][0], 'the speaker talks, whatever it is doing');
  assert.equal(seat({ state: 'typing' }, true, false), POSES.talk[1][0]);
  assert.equal(seat({ state: 'typing' }, false, false), POSES.type[1][0]);
  assert.equal(seat({ state: 'working' }, false, false), POSES.type[1][0]);
  assert.equal(seat({ state: 'reading' }, false, false), POSES.read[1][0]);
  assert.equal(seat({ state: 'briefed' }, false, false), POSES.think[1][0]);
  assert.equal(seat({ state: 'idle' }, false, false), POSES.idle[1][0]);
  assert.equal(seat({ state: 'walking-nowhere' }, false, false), POSES.idle[1][0]);
  assert.equal(seat(null, false, false), POSES.idle[1][0]);
  assert.equal(seat({ walking: true, state: 'idle' }, false, false), POSES.idle[1][0], 'a seat holder never walks at the table');
  for (const k of ['talk', 'type', 'read', 'think', 'idle']) {
    const live = POSES[k][1][0], still = POSES[k][1][1];
    assert.ok(live.seated && Object.isFrozen(live), `${k} is a frozen seated pose`);
    assert.equal(still.animated, false, `${k} under reduced motion is static`);
  }
  assert.equal(seat({ state: 'typing' }, false, true), POSES.type[1][1]);
  assert.equal(seat({ state: 'typing' }, true, true), POSES.talk[1][1]);
});

test('agentRect and inRect: the hover/click rectangle of an agent (the same numbers the sprite code used)', () => {
  const r = state.agentRect({ x: 100, y: 50 }, { x: 100, y: 120 }, 30, 10);
  assert.deepEqual(r, { x0: 70, x1: 130, y0: 18, y1: 120 });
  assert.equal(state.inRect({ x: 100, y: 60 }, r), true);
  assert.equal(state.inRect({ x: 70, y: 18 }, r), true, 'edges count');
  assert.equal(state.inRect({ x: 69, y: 60 }, r), false);
  assert.equal(state.inRect({ x: 100, y: 121 }, r), false);
  assert.equal(state.inRect(null, r), false, 'no pointer, no hover');
  assert.equal(fig.FIG_HIT_HALF, SPRITE_HIT_HALF, 'figures and sprites are hit alike');
});

test('the HD-3D room palette: charcoal, navy, slate, silver and restrained gold; nothing bright, nothing cyan', () => {
  const hex = Object.values(fig.HD_LOOK).filter((v) => /^#[0-9a-f]{6}$/i.test(v));
  assert.ok(hex.length >= 12);
  for (const c of hex) {
    const n = parseInt(c.slice(1), 16), rgb = [n >> 16, (n >> 8) & 255, n & 255], mx = Math.max(...rgb), mn = Math.min(...rgb);
    const sat = mx ? (mx - mn) / mx : 0;
    assert.ok(luminance(c) <= 0.5, `${c} is not bright`);
    assert.ok(sat <= 0.55, `${c} is muted (saturation ${sat.toFixed(2)})`);
  }
  assert.ok(ALLOWED_COLORS.includes(fig.HD_LOOK.title) && ALLOWED_COLORS.includes(fig.HD_LOOK.titleFrame) && ALLOWED_COLORS.includes(fig.HD_LOOK.tableBody), 'title, frame and table use the operative palette');
  assert.ok(!/38e8ff|56,232,255/i.test(JSON.stringify(fig.HD_LOOK)), 'no cyan');
  const l = fig.HD_LIGHT;
  assert.ok(l.hemiI > 0 && l.fillI > 0 && l.rimI > 0);
  const d = fig.lightDirs({ x: 0, z: 10 }, { x: 0, z: -0.3 });
  for (const v of [d.fill, d.rim]) assert.ok(Math.abs(Math.hypot(...v) - 1) < 1e-9, 'unit vectors');
  assert.ok(d.fill[2] > 0, 'the fill light comes from the camera side');
  assert.ok(d.rim[2] < 0, 'the rim light comes from behind the figures');
});

// ───────────────────────── the real Tactical class on a stand-in renderer ─────────────────────────

/** A stand-in for WebGLRenderer: counts renders, draw calls and disposal (visible meshes, no frustum culling). */
class FakeGL {
  constructor() { this.info = { render: { calls: 0, triangles: 0 }, memory: { geometries: 0, textures: 0 } }; this.capabilities = { getMaxAnisotropy: () => 4 }; this.rendered = 0; this.disposed = 0; this.lost = 0; FakeGL.last = this; }
  setPixelRatio() {} setSize() {} setClearColor() {}
  dispose() { this.disposed++; }
  forceContextLoss() { this.lost++; }
  render(scene) {
    this.rendered++;
    let calls = 0, tris = 0;
    scene.traverseVisible((o) => {
      if (!(o.isMesh || o.isLine || o.isPoints || o.isSprite) || !o.material || !o.geometry) return;
      calls++;
      const g = o.geometry;
      tris += o.isMesh ? (g.index ? g.index.count : g.attributes.position.count) / 3 : 0;
    });
    this.info.render.calls = calls; this.info.render.triangles = tris;
  }
}
const T = { ...THREE, WebGLRenderer: FakeGL };

const TYPES = ['cartographer', 'forger', 'chameleon', 'tracker', 'sweeper', 'counterintel', 'general-purpose'];
const NOW = 5_000_000;
function office() {
  const ops = new Ops(new World(map));
  ops.apply({ at: NOW, event: 'SessionStart', session: 's', project: 'p' }, { instant: true });
  for (const subagent of TYPES) ops.apply({ at: NOW, event: 'PreToolUse', session: 's', tool: 'Task', subagent }, { instant: true });
  return ops;
}
function room(ops) {
  const on = {};
  const stage = { clientWidth: 800, clientHeight: 600, append() {}, classList: { add() {}, remove() {}, toggle() {} }, on,
    addEventListener(k, f) { on[k] = f; }, removeEventListener(k) { delete on[k]; }, setPointerCapture() {}, getBoundingClientRect: () => ({ left: 0, top: 0 }) };
  const select = { addEventListener() {}, removeEventListener() {}, replaceChildren() {}, value: '', hidden: true };
  const hud = { root: { hidden: true, offsetHeight: 40 }, title: { textContent: '' }, select };
  return new Tactical(ops, stage, hud);
}
let tick = 0;
const frame = (tac) => { tick += 34; tac.frame(NOW + 120_000 + tick, 100 + tick / 1000); };

test('HD-3D room: the 8 seated agents are operative figures (no sprites), lit, in seats, with a spy-palette room', async () => {
  const ops = office(), tac = room(ops);
  await tac.enter(null, { detail: 'hd', three: T });
  for (let i = 0; i < 4; i++) frame(tac);
  assert.equal(tac.hd, true);
  const figures = [], planes = [], lights = [];
  tac.scene.traverse((o) => {
    if (o.name?.startsWith('operative:')) figures.push(o);
    if (o.isMesh && o.material?.alphaTest === 0.5) planes.push(o);
    if (o.isLight) lights.push(o);
  });
  assert.equal(tac.agents.size, 8);
  assert.equal(figures.length, 8, 'one figure per seated agent');
  assert.equal(planes.length, 0, 'no sprite planes');
  assert.equal(lights.length, 3, 'hemisphere, fill and rim');
  assert.equal(tac.scene.fog.color.getHexString(), fig.HD_LOOK.deep.slice(1));
  const yaws = new Set([...tac.agents.values()].map((a) => a.figure.root.rotation.y.toFixed(3)));
  assert.ok(yaws.size >= 5, 'figures turn to face the table from their own seats');
  const handler = [...tac.agents.values()].find((a) => a.e.kind === 'handler');
  assert.equal(handler.slot, 0); assert.equal(handler.figure.root.rotation.y, -0);
  const a = [...tac.agents.values()][1];
  assert.ok(a.applied?.seated, 'every figure is in a seated pose');
  const s = tac.stats();
  console.log(`TOR HD-3D, 8 seated figures (stand-in renderer): ${s.calls} draw calls, ${s.triangles} triangles`);
  assert.ok(s.calls <= 150 && s.triangles <= 120_000, `within budget: ${s.calls} draws, ${s.triangles} triangles`);
  tac.exit();
});

test('HD-3D room: hit-testing and hover use the figure heads and feet; name tags and hit rectangles exist for every seat', async () => {
  const ops = office(), tac = room(ops);
  await tac.enter(null, { detail: 'hd', three: T });
  for (let i = 0; i < 3; i++) frame(tac);
  assert.equal(tac.agentHits.length, 8);
  for (const h of tac.agentHits) assert.ok(h.x1 > h.x0 && h.y1 > h.y0 && Number.isFinite(h.x0 + h.y0), 'a finite, non-empty rectangle');
  const picks = [];
  tac.onPick = (what) => picks.push(what);
  const target = { closest: () => null };
  for (const h of tac.agentHits) {   // a click in the middle of each agent's rectangle picks that agent
    tac.stageEl.on.click({ button: 0, target, clientX: (h.x0 + h.x1) / 2, clientY: (h.y0 + h.y1) / 2 });
  }
  assert.deepEqual(picks.slice(0, 8).map((p) => p.type), Array(8).fill('agent'));
  assert.equal(new Set(picks.map((p) => p.id)).size >= 6, true, 'different clicks pick different agents (neighbours overlap a little at the edges)');
  tac.stageEl.on.click({ button: 0, target, clientX: 2, clientY: 2 });
  assert.equal(picks.length, 8, 'a click on empty floor picks nobody');
  // hover on the Handler's rectangle: the pointer is inside, and the rectangle is where the figure is drawn
  const handler = [...tac.agents.values()].find((a) => a.e.kind === 'handler');
  const hr = tac.agentHits.find((h) => h.id === handler.e.id);
  tac.stageEl.on.pointermove({ target, clientX: (hr.x0 + hr.x1) / 2, clientY: hr.y1 - 3, pointerId: 1 });
  assert.ok(tac.hover && Math.abs(tac.hover.x - (hr.x0 + hr.x1) / 2) < 1e-9);
  tac.exit();
});

test('HD-3D room: disposal frees the kit once, never touches shared figure materials, and exit frees the renderer and canvases', async () => {
  const ops = office(), tac = room(ops);
  await tac.enter(null, { detail: 'hd', three: T });
  for (let i = 0; i < 3; i++) frame(tac);
  const kit = tac.kit, gl = FakeGL.last, canvas = tac.canvas, overlay = tac.overlay;
  let kitDisposed = 0; const realDispose = kit.dispose.bind(kit); kit.dispose = () => { kitDisposed++; realDispose(); };
  const mats = []; tac.scene.traverse((o) => { if (o.name?.startsWith('operative:')) o.traverse((m) => m.material && mats.push([m.material, m.material.color?.getHex(), m.material.userData.shared])); });
  assert.ok(mats.length > 100 && mats.every(([, , shared]) => shared), 'figure materials are the kit\'s shared ones');
  const before = new Set(mats.map(([m]) => m.uuid));
  // a member leaving frees only its own seat (the figure detaches; shared geometry stays)
  const gone = [...ops.ents.values()].find((e) => e.kind !== 'handler');
  gone.leaving = true;
  frame(tac);
  assert.equal(tac.agents.size, 7);
  assert.equal(kit.disposed, false, 'one member leaving does not free the kit');
  tac.exit();
  assert.equal(kitDisposed, 1, 'kit.dispose exactly once');
  assert.equal(kit.disposed, true);
  assert.equal(tac.kit, null);
  assert.equal(gl.disposed, 1); assert.equal(gl.lost, 1, 'renderer disposed and the context released');
  assert.ok(canvas.removed && overlay.removed, 'canvases removed');
  assert.equal(tac.agents.size, 0);
  for (const [m, hex] of mats) assert.equal(m.color?.getHex(), hex, 'no figure material was recoloured');
  assert.equal(before.size > 0, true);
  // entering again builds a fresh kit (the old one is spent)
  await tac.enter(null, { detail: 'hd', three: T });
  frame(tac);
  assert.notEqual(tac.kit, kit); assert.equal(tac.agents.size, 7);
  tac.exit();
});

test('2D and 3D views: the room is exactly the sprite room (sprite planes, no figures, no lights, the cyan control-room look)', async () => {
  const ops = office(), tac = room(ops);
  await tac.enter(null, { detail: 'standard', three: T });
  for (let i = 0; i < 3; i++) frame(tac);
  assert.equal(tac.hd, false);
  let figures = 0, planes = 0, lights = 0;
  tac.scene.traverse((o) => {
    if (o.name?.startsWith('operative:')) figures++;
    if (o.isMesh && o.material?.alphaTest === 0.5) planes++;
    if (o.isLight) lights++;
  });
  assert.equal(figures, 0); assert.equal(planes, 8); assert.equal(lights, 0);
  assert.equal(tac.kit, null); assert.equal(tac.F, null);
  assert.equal(tac.scene.fog.color.getHexString(), '06121c', 'the original deep blue');
  const a = [...tac.agents.values()][0];
  assert.deepEqual([a.headY, a.footY], [state.SPRITE_HEAD_Y, SEAT_Y]);
  assert.ok(a.pose.face, 'the sprite pose still carries the face the sprite shows');
  const s = tac.stats();
  console.log(`TOR 2D/3D sprites, 8 seated (stand-in renderer): ${s.calls} draw calls, ${s.triangles} triangles`);
  tac.exit();
  const hdModules = await loadFigureModules(); assert.ok(hdModules.FigureKit);
});

test('the default detail is the sprite room: enter() with no options seats sprites', async () => {
  const ops = office(), tac = room(ops);
  await tac.enter(null, { three: T });
  frame(tac);
  assert.equal(tac.hd, false); assert.equal(tac.agents.size, 8);
  tac.exit();
});

// ───────────────────────── Task 8: the room follows the selected project ─────────────────────────

function twoProjects() {
  const ops = new Ops(new World(map));
  for (const [s, project, subs] of [['s1', 'alpha', ['forger', 'sweeper']], ['s2', 'beta', ['tracker']]]) {
    ops.apply({ at: NOW, event: 'SessionStart', session: s, project }, { instant: true });
    for (const subagent of subs) ops.apply({ at: NOW, event: 'PreToolUse', session: s, tool: 'Task', subagent }, { instant: true });
  }
  return ops;
}

test('followProject: the table seats only the followed session (its Handler and operatives); the other project never sits at it', async () => {
  const ops = twoProjects(), tac = room(ops);
  await tac.enter(null, { three: T });
  tac.followProject('s1', 'alpha');
  frame(tac);
  assert.equal(tac.focus, 's1');
  assert.equal(tac.agents.size, 3, 'the Handler and two operatives of s1');
  assert.ok([...tac.agents.values()].every((a) => a.e.session === 's1'));
  tac.followProject('s2', 'beta');
  frame(tac);
  assert.equal(tac.agents.size, 2, 'the Handler and one operative of s2');
  assert.ok([...tac.agents.values()].every((a) => a.e.session === 's2'));
  assert.equal(tac.hud.title.textContent, 'TACTICAL OPS ROOM · beta');
  tac.exit();
});

test('followProject(undefined): the table stays empty and says waiting for the project; the room does not jump to another session', async () => {
  const ops = twoProjects(), tac = room(ops);
  await tac.enter(null, { three: T });
  tac.followProject(undefined, 'gamma');
  for (let i = 0; i < 3; i++) frame(tac);                    // ensureFocus runs every frame: it must not re-pick s1 or s2
  assert.equal(tac.focus, null);
  assert.equal(tac.agents.size, 0);
  assert.equal(tac.waitingFor, 'gamma');
  assert.equal(tac.hud.title.textContent, 'TACTICAL OPS ROOM · gamma');
  tac.followProject('s1', 'gamma');                          // its Handler sent its first event: the label goes
  frame(tac);
  assert.equal(tac.waitingFor, '');
  assert.equal(tac.agents.size, 3);
  tac.exit();
});

test('a session picked by hand (the switcher, an external session) ends the following; unfollow gives the room its own choice back', async () => {
  const ops = twoProjects(), tac = room(ops);
  await tac.enter(null, { three: T });
  tac.followProject('s1', 'alpha');
  tac.setSession('s2');
  assert.equal(tac.following, false);
  frame(tac);
  assert.equal(tac.focus, 's2');
  tac.followProject(undefined, 'gamma');
  tac.unfollow();
  frame(tac);
  assert.ok(['s1', 's2'].includes(tac.focus), 'the room picks a live session again');
  tac.exit();
});

// ───────────────────────── source guards ─────────────────────────

test('one seam keyed on detail: the figure code is loaded only on demand and only for hd; the sprite look constants stay in tactical.js', () => {
  const tac = src('tactical.js');
  assert.ok(!/^import[^;]*(figure3d|tactical-figures|from '\.\/pose\.js')/m.test(tac), 'no static import of the figure code (the 2D and 3D rooms never load it)');
  assert.match(tac, /import\('\.\/tactical-figures\.js'\)/);
  assert.match(tac, /loadFigureModules\(\)/);
  assert.match(tac, /async enter\(sessionId, \{ detail = 'standard', three = null \} = \{\}\)/, 'the default is the sprite room');
  assert.match(tac, /get hd\(\) \{ return this\.detail === 'hd'; \}/);
  assert.equal(tac.match(/if \(this\.hd\) \{/g).length >= 2, true);
  for (const m of ['#addAgent(e)', '#placeAgent(a, e, slot, t)', '#freeAgent(a)']) assert.ok(tac.includes(m), `${m} is a seam method`);
  assert.match(tac, /const STD_LOOK = Object\.freeze\(\{[^}]*'#06121c'|const STD_LOOK = Object\.freeze\(\{\s*deep: DEEP/, 'the sprite room keeps its original colours');
  assert.match(tac, /gridEdge: '#0f4156', gridLine: '#0a2a3a'/);
  assert.match(tac, /tableBody: '#34414f', puck: '#16303f'/);
  assert.match(tac, /top: '#6a4a35'/);
  assert.match(tac, /catch \(err\) \{\s*console\.warn\('Tactical Operations Room: figures unavailable, using sprites:'/, 'the figure code failing to load falls back to the sprites');
});

test('disposal order: figures detach, the kit is freed once, the figure materials are never mutated or disposed one by one', () => {
  const tac = src('tactical.js');
  const td = tac.slice(tac.indexOf('#teardown() {'), tac.indexOf('stats() {'));
  assert.equal(td.match(/this\.kit\?\.dispose\(\)/g).length, 1, 'kit.dispose once');
  assert.ok(td.indexOf('#freeAgent(a)') < td.indexOf('this.kit?.dispose()'), 'the figures detach before the kit is freed');
  assert.match(td, /this\.kit = null/);
  assert.ok(!/figure\.root\.traverse|\.material\.dispose/.test(td), 'no figure material is disposed from a traversal');
  assert.ok(!/\.material\.(color|emissive)\b[^;]*=/.test(tac) && !/material\.color\.set/.test(tac), 'no material colour is mutated');
  assert.match(tac, /if \(a\.figure\) \{ a\.figure\.dispose\(\); return; \}/, 'a figure only detaches');
  assert.ok(!/chair/i.test(tac.replace(/\/\/.*$/gm, '')), 'still no chairs (decisions.md 2026-11-18)');
});

test('main.js hands the room the detail of the office view; the room is chosen once at enter', () => {
  const main = src('main.js');
  assert.match(main, /tacticalDetail/);
  assert.match(main, /\{ detail: tacticalDetail\(viewIntent\) \}\)/);
  assert.match(main, /let viewIntent = '2d'/);
  assert.match(main, /viewIntent = mode;\s*\n\s*switching = true/, 'the intent is known before the (slow) HD-3D load starts');
  assert.match(main, /viewIntent = mode;   \/\/ after a failed HD-3D load this is 2D/, 'a failed HD-3D load seats sprites');
});

test('the figure module is pure: no three.js, no DOM, only the pure modules', () => {
  const s = src('tactical-figures.js');
  const imports = [...s.matchAll(/^import .* from '([^']+)'/gm)].map((m) => m[1]);
  assert.deepEqual(imports.sort(), ['./pose.js', './scene-style.js', './tactical-state.js']);
  assert.ok(!/document|window|THREE|three/.test(s.replace(/\/\/.*$/gm, '')));
});
