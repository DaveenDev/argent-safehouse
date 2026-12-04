// Ops Room 3D view: a low-poly office from map.json under an orthographic orbit camera. One class, two levels of detail,
// the same layout (map.json, walk grid, rooms) in both:
//   detail 'standard' ("3D"): the original diorama; the 2D pixel agents stand in it as billboard sprites; zoom 1x-2.5x.
//   detail 'hd' ("HD-3D"): a spy-toned scene with richer props and light, the stylized low-poly operatives (figure3d.js,
//     posed by pose.js), a camera that zooms in to faces, and demand-driven drawing (demand.js): frame() syncs the scene
//     every tick but only draws when something changed or a visible figure is animating, so a quiet office costs no GPU.
// Same inputs as the 2D renderer (World + Ops state); the Wire and events are untouched.
// three.js is loaded lazily, only when a 3D view is switched on: ./vendor/three.module.min.js (vendored, no CDN).
import {
  drawAgent, drawBubble, bubbleOf, bubbleText, displayName, drawNameTag, drawZoneLabel, drawPlate, podLabel, placeClear, zoneLabelRect, plateRect, FONT, hash,
} from './render.js';
import { reducedMotion, pulse as pulseOf } from './motion.js';
import {
  COL as HD_COL, SCREEN as HD_SCREEN, TEAL, FLOOR, FLOOR_SEAM, FIGURE_SCALE, VIEW_LIMITS, FOCUS, lightingAt, rimDir, fillDir,
} from './scene-style.js';   // pure data, no imports
// figure3d.js, pose.js and demand.js are NOT imported here: tactical.js imports this file for loadThree, so a static import
// would pull them (and the figure code) into the 2D page. createRenderer3D loads them on demand, for the 'hd' detail only.

// Only the vendored copy (three 0.170.0): a CDN fallback loaded by import() cannot carry an integrity hash, so there is none.
const THREE_SOURCES = [
  './vendor/three.module.min.js',
];

let THREE_CACHE = null;

/** Load (once) and return the three.js module. Shared with the Tactical Operations Room. */
export async function loadThree() {
  let lastErr = null;
  if (!THREE_CACHE) {
    for (const src of THREE_SOURCES) {
      try { THREE_CACHE = await import(src); break; } catch (e) { lastErr = e; }
    }
  }
  if (!THREE_CACHE) throw new Error(`three.js could not be loaded (${lastErr?.message ?? 'unknown error'})`);
  return THREE_CACHE;
}

/** The HD-3D-only modules (figures, poses, demand gate), loaded together with three.js and never by the 2D page or the plain 3D view. */
export async function loadFigureModules() {
  const [fig, pose, demand] = await Promise.all([import('./figure3d.js'), import('./pose.js'), import('./demand.js')]);
  return { FigureKit: fig.FigureKit, poseOf: pose.poseOf, applyPose: pose.applyPose, needsFrame: demand.needsFrame, onScreen: demand.onScreen };
}

/** detail: 'standard' (the plain 3D view, sprite agents) or 'hd' (HD-3D, figures). */
export async function createRenderer3D(world, canvas, overlay, { detail = 'standard' } = {}) {
  const hd = detail === 'hd';
  const [THREE, mods] = await Promise.all([loadThree(), hd ? loadFigureModules() : null]);
  return new Renderer3D(THREE, world, canvas, overlay, mods, { detail: hd ? 'hd' : 'standard' });
}

// Heights in tile units (1 tile = 1 unit)
const WALL_H = 1.5, LOW_H = 0.35, DESK_H = 0.74;
// Seat height: the plain 3D view keeps the original 0.42. HD-3D draws the figures FIGURE_SCALE larger, so its seat is higher and
// a seated figure's feet still reach the floor. A seated figure's pelvis rests on the chair (seat top = seat + 0.07).
const SEAT_STD = 0.42, SEAT_HD = 0.53;
// Labels and bubbles sit above the figure's real head: base + height + HEAD_PAD.
const HEAD_PAD = 0.08, TURN_RATE = 10;
const SPRITE_W = 16, SPRITE_H = 24, FEET = 22;   // the plain 3D view's billboard sprites
const FACE_YAW = { d: 0, u: Math.PI, r: Math.PI / 2, l: -Math.PI / 2 };   // entity.face -> yaw of a +Z-forward figure
// camera: yaw around the office, pitch above the floor (radians), zoom 1 = whole office in view
const HOME = { yaw: Math.atan2(-0.42, 1), pitch: 0.84, zoom: 1, tx: null, tz: null };

/**
 * The plain 3D view's colours, by the same keys as scene-style.js COL (the HD-3D palette), so one build routine serves both
 * modes. These are the original values of the 3D view; do not change them for the look of HD-3D.
 */
export const STD_COL = Object.freeze({
  base: '#2a2e34', wall: '#e9e6e0', plinth: '#e9e6e0', cap: '#3d4248', panel: '#e9e6e0', rail: '#3d4248', mullion: '#3d4248', glassPost: '#5f7682',
  door: '#b8875a', trunk: '#5a4632',
  wood: '#c9a273', woodDark: '#a07a4c', white: '#f6f5f2', offwhite: '#e4e2dc', top: '#f6f5f2', tableSkin: '#caa679',
  steel: '#b7bcc1', dark: '#2b2e33', slot: '#111316', chair: '#4a4e55', seatB: '#6c7a4a', stool: '#4a4e55', chairBase: '#2f3237', stand: '#5c616a',
  partition: '#97a983', tableWood: '#caa679', legGrey: '#9a9ea4', monitor: '#23272d', keyboard: '#c9cbcf',
  sofa: '#6f7c50', sofaDark: '#5a6640', beige: '#d9d1c4', beigeDark: '#c3b9aa', cushionLight: '#dcd6c8', planter: '#b8894f', cabinet: '#c9a06c',
  pot: '#efece6', gold: '#c9a240', goldLight: '#ffcf6b',
  sheet: '#f6f5f2', ppTop: '#2f7d5b', ppTopSkin: '#2f7d5b', ppLine: '#e9f0ec', ppNet: '#dfe3e6', rackBody: '#23262b', ledA: '#5fd17a', ledB: '#ffb84d',
  cushion: '#334a3c', handle: '#e9ecef', islandBase: '#e1ddd5', islandTop: '#fbfaf8', fruit: '#7fb24a', seam: '#cfcac0', handleGold: '#c9a240',
  tvBody: '#1b1e22', tvScreen: '#2f4558', elevLight: '#ffcf6b', elevSeam: '#7d838a', slatBack: '#7a5532', slat: '#c9965e',
  tPost: '#6f4d2c', tBack: '#8a6a2a', tRing1: '#cfa850', tRing2: '#f0e2ae', tEye: '#c2392f', bbA: '#b8964a', bbTop: '#6d5530', bbS1: '#cdae62', bbS2: '#9d7f3c',
  boardWood: '#7a5532', boardFace: '#23302a', recFront: '#a77d4b', recSlat: '#c9a06e',
  pbSurface: '#4d6084', pbKitchen: '#43557a', pbLine: '#aab2bd', pbNet: '#23262b', pbPost: '#8a94a2', pbBall: '#e6d5ab',   // the court keeps the spy palette in both modes
  leaves: Object.freeze(['#4e7a37', '#6b9b46', '#3b5f2c', '#86b35a']),
  sky: Object.freeze(['#9fb0bd', '#8ea1b0', '#b3c1cb', '#a3b4c2']),
});
const STD_SCREEN = { terminal: '#57e389', typing: '#6cc6ff', reading: '#ffd27a', briefed: '#ffffff', working: '#a7b8ff' };
const STD_LIGHT = {   // the plain 3D view's light by time of day (the sun direction comes from scene-style.js lightingAt, unchanged)
  day:    { sun: '#fff4e0', sunI: 2.1, sky: '#e8eef5', ground: '#6b6f74', hemiI: 1.05, glass: '#bfe0ec', op: 0.26 },
  golden: { sun: '#ffb27a', sunI: 1.7, sky: '#f3dccb', ground: '#5d5660', hemiI: 0.85, glass: '#f3c9a0', op: 0.32 },
  night:  { sun: '#8fa6ff', sunI: 0.35, sky: '#fff1dc', ground: '#3a3f4a', hemiI: 0.95, glass: '#1d2a44', op: 0.55 },
};

/** HD-3D: what lies beyond the windows by time of day: the backdrop colour and the tint of the skyline (day = the stage colour, unchanged). */
const OUTSIDE = {
  day:    { back: '#14171b', city: '#ffffff' },
  golden: { back: '#2a2026', city: '#f1cdb4' },
  night:  { back: '#080c18', city: '#5c6b94' },
};

export class Renderer3D {
  constructor(THREE, world, canvas, overlay, mods, { detail = 'standard' } = {}) {
    this.T = THREE; this.world = world; this.canvas = canvas; this.overlay = overlay; this.M = mods ?? {};
    this.detail = detail === 'hd' ? 'hd' : 'standard';
    const hd = this.hd = this.detail === 'hd';
    this.col = hd ? HD_COL : STD_COL;          // scene colours by role
    this.screenCol = hd ? HD_SCREEN : STD_SCREEN;
    this.lim = VIEW_LIMITS[this.detail];       // zoom, tilt and depth limits of this detail
    this.seatH = hd ? SEAT_HD : SEAT_STD;
    this.octx = overlay.getContext('2d');
    this.dirty = true;            // something changed since the last draw (HD-3D draws on demand, see frame())
    this.hover = null; this.selected = null;
    this.agents = new Map();      // entity id -> { sprite, ... } (standard) or { figure, pose, ... } (hd), plus shadow, ring, x, z, sitting
    this.kit = hd ? new this.M.FigureKit(THREE) : null;   // hd: shared figure geometry and materials, disposed once in dispose()
    this.mergeFigures = true;          // one draw call per joint; false keeps every part separate (measurement only)
    this.hour = -1;
    this.drawn = 0; this.lastDraw = -Infinity; this.animPeriod = Infinity; this.reduced = false;
    this.camMoving = false; this.waiting = false; this.screenKey = null; this.boardV = -1; this.ballOn = false; this.cballOn = false; this.focused = null;
    this._v = new THREE.Vector3(); this._c = new THREE.Color();
    this._p1 = { x: 0, y: 0 }; this._p2 = { x: 0, y: 0 };

    const r = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'low-power' });
    r.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFSoftShadowMap;
    r.shadowMap.autoUpdate = false;           // the office is static; re-render shadows only when the sun moves
    this.renderer = r;

    this.scene = new THREE.Scene();
    this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, this.lim.near, this.lim.far);
    this.center = new THREE.Vector3(world.w / 2, 0, world.h / 2);
    // orbit camera: `view` is where it is, `goal` where it is heading (eased in frame())
    this.view = { ...HOME };
    try { Object.assign(this.view, JSON.parse(localStorage.getItem(this.lim.camKey)) ?? {}); } catch { /* none saved */ }
    if (hd) this.view.zoom = Math.min(this.view.zoom, 4);   // a saved face close-up is not where the office should open
    this.#clamp(this.view);
    this.goal = { ...this.view };
    this.near = '';
    this.ray = new THREE.Raycaster();
    this.ground = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    this.#placeCamera();

    this.geo = {
      box: new THREE.BoxGeometry(1, 1, 1),
      cyl: new THREE.CylinderGeometry(0.5, 0.5, 1, 14),
      ico: new THREE.IcosahedronGeometry(0.5, 0),
      disc: new THREE.CircleGeometry(0.5, 20).rotateX(-Math.PI / 2),
      ring: new THREE.RingGeometry(0.34, 0.42, 28).rotateX(-Math.PI / 2),
      plane: new THREE.PlaneGeometry(1, 1),
    };
    if (hd) this.geo.flat = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);   // lies on the floor: contact shadows and light pools
    if (hd) {
      // the blob shadow and the selection rings are shared by every figure (never the figure materials)
      const mk = (opts) => { const m = new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, ...opts }); m.userData.shared = true; return m; };
      this.shadowMat = mk({ color: '#000', opacity: 0.28 });
      this.ringMat = { selected: mk({ color: '#ffc857' }), hover: mk({ color: '#ffffff' }) };
    }
    this.batches = { box: [], cyl: [], ico: [], glass: [] };
    this.#lights();
    this.#build();
    // a restored WebGL context comes back empty: draw again, and redraw the shadow map too (autoUpdate is off)
    this.onRestore = () => { this.dirty = true; this.renderer.shadowMap.needsUpdate = true; };
    canvas.addEventListener?.('webglcontextrestored', this.onRestore);
  }

  // hover and selection only matter to the picture when they change: setting them asks for a draw (HD-3D draws on demand)
  get hover() { return this._hover; }
  set hover(v) { v = v ?? null; if (v !== this._hover) { this._hover = v; this.dirty = true; } }
  get selected() { return this._selected; }
  set selected(v) { v = v ?? null; if (v !== this._selected) { this._selected = v; this.dirty = true; } }

  /** Ask for the next frame to be drawn (settings, visibility, a view that was covered coming back). */
  invalidate() { this.dirty = true; }

  // ───────────────────────── scene ─────────────────────────

  #lights() {
    const T = this.T;
    this.hemi = new T.HemisphereLight('#e8eef5', this.hd ? '#8a909a' : '#6b6f74', 1.0);
    this.sun = new T.DirectionalLight('#fff4e0', 2.0);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    Object.assign(this.sun.shadow.camera, { left: -34, right: 34, top: 34, bottom: -34, near: 1, far: 260 });
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.03;
    this.sun.target.position.copy(this.center);
    this.scene.add(this.hemi, this.sun, this.sun.target);
    if (!this.hd) return;
    // HD-3D: two shadowless lights that follow the camera (placed in #placeCamera): a rim from behind and a fill from the camera
    // side, so figure edges and faces stay readable against the floor. Only the sun casts shadows (shadow map settings unchanged).
    this.rim = new T.DirectionalLight('#bcd6ff', 0.8);
    this.fill = new T.DirectionalLight('#e8edf5', 0.6);
    this.rim.target.position.copy(this.center); this.fill.target.position.copy(this.center);
    this.scene.add(this.rim, this.rim.target, this.fill, this.fill.target);
    this.#rig(this.dir);
  }

  // batched primitives: one instanced draw call per primitive type
  // `this.grp` ('N|cut', 'E|hide'…) files items into a per-side batch, so the side facing the
  // camera can be cut down (walls) or hidden (skyline) as the camera orbits
  #push(batch, item) { (this.batches[this.grp ? `${batch}|${this.grp}` : batch] ??= []).push(item); }
  B(x, z, w, d, y, h, color, batch = 'box') { this.#push(batch, { p: [x + w / 2, y + h / 2, z + d / 2], s: [w, h, d], color }); }
  C(cx, cz, r, y, h, color) { this.#push('cyl', { p: [cx, y + h / 2, cz], s: [r * 2, h, r * 2], color }); }
  I(cx, y, cz, r, color, rot = 0) { this.#push('ico', { p: [cx, y, cz], s: [r * 2, r * 1.7, r * 2], color, rot }); }
  // The calls below exist for HD-3D; in the plain 3D view they draw nothing (or the plain shape), so one routine builds both.
  /** Glowing trim or strip (unlit; all of it is one instanced draw). Plain 3D: the plain box in `std`. */
  E(x, z, w, d, y, h, color, std) { if (this.hd) this.B(x, z, w, d, y, h, color, 'glow'); else this.B(x, z, w, d, y, h, std); }
  /** Glowing trim, HD-3D branches only (call it inside this.hd checks). */
  G(x, z, w, d, y, h, color) { this.B(x, z, w, d, y, h, color, 'glow'); }
  /** Soft contact shadow on the floor under a footprint (fake ambient occlusion): one instanced draw for the whole scene. */
  A(x, z, w, d, pad = 0.18) { if (this.hd) (this.batches.ao ??= []).push({ p: [x + w / 2, 0.011, z + d / 2], s: [w + pad * 2, 1, d + pad * 2], color: '#000000' }); }
  /** A subtle pool of light on the floor (additive, one instanced draw). */
  L(x, z, w, d, color) { if (this.hd) (this.batches.pool ??= []).push({ p: [x + w / 2, 0.013, z + d / 2], s: [w, 1, d], color }); }
  /** A slab with a thin lighter skin on top (HD-3D): the top edge reads as a bevel. Plain 3D: just the slab. */
  S(x, z, w, d, y, h, color, top) {
    this.B(x, z, w, d, y, h, color);
    if (this.hd) this.B(x + 0.025, z + 0.025, w - 0.05, d - 0.05, y + h, 0.012, top ?? this.col.top);
  }
  /** Extra detail that only HD-3D builds: fn runs in the 'hd' detail, nothing happens in the plain view. */
  hdOnly(fn) { if (this.hd) fn(); }

  #build() {
    const T = this.T, w = this.world, m = w.map, COL = this.col;

    // diorama base
    this.B(-0.6, -0.6, w.w + 1.2, w.h + 1.2, -0.7, 0.68, COL.base);
    this.#floors();
    this.#walls();
    this.#city();
    for (const d of m.decor) this.#decor(d);
    for (const p of w.pods) this.#pod(p);
    this.#chairs();
    for (const f of m.furniture) this.#furniture(f);
    this.hdOnly(() => this.#details());

    // flush batches into instanced meshes
    const lambert = new T.MeshLambertMaterial({ color: '#ffffff' });
    const glass = new T.MeshLambertMaterial({ color: '#ffffff', transparent: true, opacity: 0.28, depthWrite: false });
    this.glassMat = glass;
    const extra = {};
    if (this.hd) {
      extra.glow = new T.MeshBasicMaterial({ color: '#ffffff' });   // unlit: the trim and strips glow whatever the light is
      const tex = this.#shadowTexture();
      extra.ao = new T.MeshBasicMaterial({ color: '#ffffff', map: tex, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1 });
      extra.pool = new T.MeshBasicMaterial({ color: '#ffffff', map: tex, transparent: true, depthWrite: false, blending: T.AdditiveBlending, polygonOffset: true, polygonOffsetFactor: -2 });
      extra.win = new T.MeshBasicMaterial({ color: '#ffffff' });   // lit skyline windows, shown at night only
      extra.win.visible = false;
      this.winMat = extra.win;
      this.skyMat = new T.MeshLambertMaterial({ color: '#ffffff' });   // the skyline and trees beyond the windows: tinted by the time of day
    }
    this.sides = [];
    for (const [key, list] of Object.entries(this.batches)) {
      if (!list.length) continue;
      const [name, side, how, tag] = key.split('|');
      const geo = { glass: this.geo.box, glow: this.geo.box, win: this.geo.box, ao: this.geo.flat, pool: this.geo.flat }[name] ?? this.geo[name];
      const mat = name === 'glass' ? glass : extra[name] ?? (tag === 'sky' && this.skyMat ? this.skyMat : lambert);
      const mesh = new T.InstancedMesh(geo, mat, list.length);
      if (side) this.sides.push({ side, how, mesh });
      const mtx = new T.Matrix4(), q = new T.Quaternion(), e = new T.Euler(), c = new T.Color();
      list.forEach((it, i) => {
        q.setFromEuler(e.set(0, it.rot ?? 0, 0));
        mtx.compose(new T.Vector3(...it.p), q, new T.Vector3(...it.s));
        mesh.setMatrixAt(i, mtx);
        mesh.setColorAt(i, c.set(it.color || '#ffffff'));
      });
      const solid = !['glass', 'glow', 'win', 'ao', 'pool'].includes(name);
      mesh.castShadow = solid;
      mesh.receiveShadow = solid;
      if (name === 'glass') mesh.renderOrder = 2;
      if (name === 'ao') mesh.renderOrder = 1;
      if (name === 'pool') mesh.renderOrder = 1;
      this.scene.add(mesh);
    }
    this.batches = null;

    // monitor screens: one instance per desk seat, coloured live by the occupant's activity
    const seats = w.deskSeats;
    this.screens = new T.InstancedMesh(this.geo.box, new T.MeshBasicMaterial({ color: '#ffffff' }), seats.length);
    const mtx = new T.Matrix4(), c = new T.Color('#1d2126');
    seats.forEach((s, i) => {
      const p = w.pods[s.pod];
      const z = s.row === 0 ? p.y + 0.775 : p.y + 1.225;
      mtx.compose(new T.Vector3(p.x + s.desk * 2 + 1, DESK_H + 0.24, z), new T.Quaternion(), new T.Vector3(0.52, 0.26, 0.012));
      this.screens.setMatrixAt(i, mtx);
      this.screens.setColorAt(i, c);
    });
    this.scene.add(this.screens);
    this.screenKey = seats.map(() => '#1d2126');   // last colour written per monitor: only changes touch the GPU

    // Clearance Desk beacon
    const rec = m.furniture.find((f) => f.type === 'reception');
    this.idleBeacon = this.hd ? TEAL.trim : '#3d6b45';
    this.beacon = new T.Mesh(this.geo.ico, new T.MeshBasicMaterial({ color: this.idleBeacon }));
    this.beaconGlow = new T.Mesh(this.geo.disc, new T.MeshBasicMaterial({ color: '#ff463c', transparent: true, opacity: 0.35, depthWrite: false, blending: T.AdditiveBlending }));
    if (rec) {
      this.beacon.position.set(rec.x + rec.w - 0.35, 1.15, rec.y + 0.45);
      this.beacon.scale.setScalar(0.16);
      this.beaconGlow.position.set(rec.x + rec.w - 0.35, 1.07, rec.y + 0.45);
      this.scene.add(this.beacon, this.beaconGlow);
    }

    // ping-pong ball (life.js moves it while two residents play)
    this.ball = new T.Mesh(this.geo.ico, new T.MeshBasicMaterial({ color: '#ffffff' }));
    this.ball.scale.setScalar(0.1);
    this.ball.visible = false;
    this.scene.add(this.ball);
    // pickleball (court.js: 1v1 between two real agents, or the residents' 2v2)
    this.cball = new T.Mesh(this.geo.ico, new T.MeshBasicMaterial({ color: COL.pbBall }));
    this.cball.scale.setScalar(0.12);
    this.cball.visible = false;
    this.scene.add(this.cball);
  }

  /** The soft square falloff of a contact shadow or light pool: stacked, shrinking translucent rectangles (alpha builds toward the middle). */
  #shadowTexture() {
    const cv = document.createElement('canvas');
    cv.width = cv.height = 32;
    const g = cv.getContext('2d');
    g.clearRect(0, 0, 32, 32);
    for (let i = 0; i < 14; i++) { g.fillStyle = 'rgba(0,0,0,0.04)'; g.fillRect(i, i, 32 - i * 2, 32 - i * 2); }
    const tex = new this.T.CanvasTexture(cv);
    tex.colorSpace = this.T.SRGBColorSpace;
    return tex;
  }

  #floors() {
    const T = this.T, hd = this.hd;
    this.floorTex = {};
    this.world.map.floors.forEach((f, i) => {
      const tex = (hd ? this.#floorTextureHd(f.type) : this.#floorTextureStd(f.type)).clone();
      if (hd) tex.repeat.set(f.w / 4, f.h / 4);   // one HD texture patch is 4 x 4 tiles
      else tex.repeat.set(f.w, f.h);
      tex.needsUpdate = true;
      const mat = new T.MeshLambertMaterial({ map: tex });
      const mesh = new T.Mesh(this.geo.plane, mat);
      mesh.rotation.x = -Math.PI / 2;
      mesh.scale.set(f.w, f.h, 1);
      mesh.position.set(f.x + f.w / 2, 0.002 * i, f.y + f.h / 2);
      mesh.receiveShadow = true;
      this.scene.add(mesh);
      // HD-3D: a rug gets a thin gold border
      if (hd && f.type === 'rug') for (const [x, z, w, d] of [[f.x + 0.3, f.y + 0.3, f.w - 0.6, 0.06], [f.x + 0.3, f.y + f.h - 0.36, f.w - 0.6, 0.06], [f.x + 0.3, f.y + 0.3, 0.06, f.h - 0.6], [f.x + f.w - 0.36, f.y + 0.3, 0.06, f.h - 0.6]]) this.B(x, z, w, d, 0.012, 0.004, '#8a6d44');
    });
  }

  /** The plain 3D view's floor: a 32 px tile per map tile. */
  #floorTextureStd(type) {
    if (this.floorTex[type]) return this.floorTex[type];
    const T = this.T, cv = document.createElement('canvas');
    cv.width = cv.height = 32;
    const g = cv.getContext('2d');
    let s = hash(type) || 1;
    const rnd = () => ((s = Math.imul(s ^ (s >>> 15), 2246822507) + 0x9e3779b9 >>> 0) / 4294967296);
    const base = { carpet: '#7c8085', carpet_dark: '#686c72', wood: '#c9a273', rug: '#d9d1c2', marble: '#e3dcd1' }[type] ?? '#888';
    g.fillStyle = base; g.fillRect(0, 0, 32, 32);
    if (type.startsWith('carpet') || type === 'rug') {
      for (let i = 0; i < 110; i++) { g.fillStyle = rnd() < 0.5 ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.09)'; g.fillRect((rnd() * 32) | 0, (rnd() * 32) | 0, 1, 1); }
    } else if (type === 'wood') {
      g.fillStyle = '#b28a5c';
      for (let y = 0; y < 32; y += 8) { g.fillRect(0, y, 32, 1); g.fillRect(((y / 8) % 2) * 16 + 5, y, 1, 8); }
    } else if (type === 'marble') {
      g.fillStyle = '#d2c8ba'; g.fillRect(0, 0, 32, 1); g.fillRect(0, 0, 1, 32);
      g.fillStyle = 'rgba(160,150,135,0.25)'; for (let i = 0; i < 10; i++) g.fillRect(4 + i * 2, 8 + i, 2, 1);
    }
    const tex = new T.CanvasTexture(cv);
    tex.wrapS = tex.wrapT = T.RepeatWrapping;
    tex.magFilter = T.NearestFilter;
    tex.colorSpace = T.SRGBColorSpace;
    this.floorTex[type] = tex;
    return tex;
  }

  /** HD-3D floor: a 4 x 4 tile patch, three tones scattered over the tiles (scene-style.js FLOOR), seams between the tiles, a little grain per type. */
  #floorTextureHd(type) {
    if (this.floorTex[type]) return this.floorTex[type];
    const T = this.T, cv = document.createElement('canvas');
    const S = 32, N = 4;
    cv.width = cv.height = S * N;
    const g = cv.getContext('2d');
    let s = hash(type) || 1;
    const rnd = () => ((s = Math.imul(s ^ (s >>> 15), 2246822507) + 0x9e3779b9 >>> 0) / 4294967296);
    const tones = FLOOR[type] ?? FLOOR.carpet;
    let last = -1;
    for (let ty = 0; ty < N; ty++) for (let tx = 0; tx < N; tx++) {
      let k = (rnd() * tones.length) | 0;
      if (k === last) k = (k + 1) % tones.length;   // neighbours differ more often than not
      last = k;
      const x0 = tx * S, y0 = ty * S;
      g.fillStyle = tones[k]; g.fillRect(x0, y0, S, S);
      if (type === 'wood') {
        g.fillStyle = 'rgba(0,0,0,0.16)';
        for (let y = 8; y < S; y += 8) g.fillRect(x0, y0 + y, S, 1);
        g.fillRect(x0 + ((y0 / 8 + ty) % 2) * 14 + 6, y0, 1, 8);
      } else if (type === 'marble') {
        g.fillStyle = 'rgba(255,255,255,0.10)';
        for (let i = 0; i < 9; i++) g.fillRect(x0 + 4 + i * 2, y0 + 8 + i, 2, 1);
      } else {
        for (let i = 0; i < 26; i++) { g.fillStyle = rnd() < 0.5 ? 'rgba(255,255,255,0.07)' : 'rgba(0,0,0,0.09)'; g.fillRect(x0 + ((rnd() * S) | 0), y0 + ((rnd() * S) | 0), 1, 1); }
      }
      // seam: a dark groove on the top and left edge of the tile, a faint light lip beside it
      g.fillStyle = FLOOR_SEAM; g.fillRect(x0, y0, S, 1); g.fillRect(x0, y0, 1, S);
      g.fillStyle = 'rgba(255,255,255,0.08)'; g.fillRect(x0 + 1, y0 + 1, S - 1, 1); g.fillRect(x0 + 1, y0 + 1, 1, S - 1);
    }
    const tex = new T.CanvasTexture(cv);
    tex.wrapS = tex.wrapT = T.RepeatWrapping;
    tex.magFilter = T.NearestFilter;
    tex.colorSpace = T.SRGBColorSpace;
    this.floorTex[type] = tex;
    return tex;
  }

  #walls() {
    const w = this.world, COL = this.col, hd = this.hd;
    const k = (x, y) => (w.inBounds(x, y) ? w.kind[w.idx(x, y)] : null);
    const glassy = (x, y) => k(x, y) === 'glass' || k(x, y) === 'door';
    const open = (x, y) => w.inBounds(x, y) && k(x, y) !== 'wall';
    for (let y = 0; y < w.h; y++) for (let x = 0; x < w.w; x++) {
      const kind = k(x, y);
      if (!kind) continue;
      if (kind === 'wall') {
        // outer walls go in a per-side batch: whichever side faces the camera is cut down
        const side = x === 0 ? 'W' : x === w.w - 1 ? 'E' : y === 0 ? 'N' : y === w.h - 1 ? 'S' : null;
        this.grp = side && `${side}|cut`;
        if (hd) {
          this.B(x - 0.02, y - 0.02, 1.04, 1.04, 0, 0.09, COL.plinth);                    // a darker plinth: the wall is a raised slab
          this.B(x, y, 1, 1, 0.09, WALL_H - 0.09, COL.wall);                              // the slab
          this.B(x - 0.03, y - 0.03, 1.06, 1.06, WALL_H, 0.07, COL.cap);                  // a lighter cap, proud of the slab
          this.G(x - 0.025, y - 0.025, 1.05, 1.05, 0.14, 0.025, TEAL.dim);                // thin glowing trim near the base
          const o = [open(x - 1, y), open(x + 1, y), open(x, y - 1), open(x, y + 1)];
          if (o.some(Boolean)) {
            if ((x + y) % 2 === 0) {   // inset wall panels on the faces that look into a room
              if (o[0]) this.B(x - 0.02, y + 0.12, 0.02, 0.76, 0.35, 0.8, COL.panel);
              if (o[1]) this.B(x + 1, y + 0.12, 0.02, 0.76, 0.35, 0.8, COL.panel);
              if (o[2]) this.B(x + 0.12, y - 0.02, 0.76, 0.02, 0.35, 0.8, COL.panel);
              if (o[3]) this.B(x + 0.12, y + 1, 0.76, 0.02, 0.35, 0.8, COL.panel);
            }
            if ((x + y) % 3 === 0) {   // a light strip near the top of the wall
              if (o[0]) this.G(x - 0.03, y + 0.2, 0.03, 0.6, WALL_H - 0.16, 0.025, TEAL.trim);
              if (o[1]) this.G(x + 1, y + 0.2, 0.03, 0.6, WALL_H - 0.16, 0.025, TEAL.trim);
              if (o[2]) this.G(x + 0.2, y - 0.03, 0.6, 0.03, WALL_H - 0.16, 0.025, TEAL.trim);
              if (o[3]) this.G(x + 0.2, y + 1, 0.6, 0.03, WALL_H - 0.16, 0.025, TEAL.trim);
            }
          }
        } else {
          this.B(x, y, 1, 1, 0, WALL_H, COL.wall);
          this.B(x - 0.01, y - 0.01, 1.02, 1.02, WALL_H, 0.07, COL.cap);
        }
        this.grp = null;
        if (hd && (open(x + 1, y) || open(x - 1, y) || open(x, y + 1) || open(x, y - 1))) this.A(x, y, 1, 1, 0.3);   // contact shadow where a wall meets the floor
      } else if (kind === 'window') {
        const vertical = x === 0 || x === w.w - 1;
        this.B(x, y, 1, 1, 0, 0.28, COL.wall);
        if (vertical) this.B(x + 0.45, y, 0.1, 1, 0.28, WALL_H - 0.28, '', 'glass');
        else this.B(x, y + 0.45, 1, 0.1, 0.28, WALL_H - 0.28, '', 'glass');
        if (hd) { this.B(x - 0.03, y - 0.03, 1.06, 1.06, WALL_H, 0.07, COL.cap); this.G(x - 0.025, y - 0.025, 1.05, 1.05, 0.14, 0.025, TEAL.dim); }
        else this.B(x - 0.01, y - 0.01, 1.02, 1.02, WALL_H, 0.07, COL.cap);
        if ((vertical ? y : x) % 3 === 0) this.B(vertical ? x + 0.4 : x, vertical ? y : y + 0.4, vertical ? 0.2 : 0.08, vertical ? 0.08 : 0.2, 0.28, WALL_H - 0.28, COL.mullion);
      } else if (kind === 'glass' || kind === 'door') {
        const horiz = glassy(x - 1, y) || glassy(x + 1, y);
        const [bx, bz, bw, bd] = horiz ? [x, y + 0.46, 1, 0.08] : [x + 0.46, y, 0.08, 1];
        this.B(bx, bz, bw, bd, WALL_H - 0.06, 0.06, COL.rail);          // top rail
        if (kind === 'door') {
          // open door leaf, swung into the room
          if (horiz) this.B(x + 0.02, y + 0.5, 0.06, 0.85, 0, 1.3, COL.door); else this.B(x + 0.5, y + 0.02, 0.85, 0.06, 0, 1.3, COL.door);
          if (hd) {   // HD-3D: a door frame, two posts and a lintel with a small gold lamp
            const [ax, az, aw, ad] = horiz ? [x, y + 0.43, 0.08, 0.14] : [x + 0.43, y, 0.14, 0.08];
            this.B(ax, az, aw, ad, 0, WALL_H, COL.rail);
            this.B(horiz ? x + 0.92 : ax, horiz ? az : y + 0.92, aw, ad, 0, WALL_H, COL.rail);
            if (horiz) this.G(x + 0.3, y + 0.46, 0.4, 0.08, WALL_H - 0.02, 0.025, COL.goldLight); else this.G(x + 0.46, y + 0.3, 0.08, 0.4, WALL_H - 0.02, 0.025, COL.goldLight);
          }
          continue;
        }
        if (hd) this.G(bx - (horiz ? 0 : 0.01), bz - (horiz ? 0.01 : 0), bw + (horiz ? 0 : 0.02), bd + (horiz ? 0.02 : 0), WALL_H - 0.07, 0.015, TEAL.trim);   // glowing edge along the top of the glass
        this.B(bx, bz, bw, bd, 0, 0.05, COL.rail);                      // floor rail
        this.B(bx, bz, bw, bd, 0.05, WALL_H - 0.11, '', 'glass');
        if ((horiz ? x : y) % 3 === 0) this.B(horiz ? x : x + 0.44, horiz ? y + 0.44 : y, horiz ? 0.05 : 0.12, horiz ? 0.12 : 0.05, 0, WALL_H, COL.glassPost);
      }
    }
    if (hd) this.#wallArt(k);
  }

  /** HD-3D: wall-mounted screens and maps on the wall that bounds each room (hidden with the wall when that wall is cut down). */
  #wallArt(k) {
    const w = this.world, COL = this.col;
    const art = [['briefing', 11, 'screen'], ['briefing', 2, 'map'], ['lab', 3, 'screen'], ['lab', 7, 'map'], ['canteen', 19, 'map'], ['canteen', 26, 'screen'], ['lounge', 33, 'screen'], ['lounge', 40, 'map']];
    for (const [id, x, kind] of art) {
      const z = w.zones.find((zn) => zn.id === id);
      if (!z) continue;
      const wy = z.y - 1;
      let ok = true;
      for (let i = 0; i < 2; i++) if (k(x + i, wy) !== 'wall' || w.grid[w.idx(x + i, z.y)] !== 0) ok = false;
      for (const d of w.map.decor) if (d.type === 'tv' && x + 2 > d.x && x < d.x + (d.w ?? 1) && wy === d.y) ok = false;
      if (!ok) continue;
      this.grp = wy === 0 ? 'N|hide' : null;
      const fz = z.y;   // the wall's south face (z = row + 1 of the wall row)
      this.B(x + 0.1, fz, 1.8, 0.04, 0.55, 0.8, COL.rail);                              // frame
      if (kind === 'screen') {
        this.G(x + 0.16, fz + 0.04, 1.68, 0.012, 0.61, 0.68, TEAL.dim);
        this.G(x + 0.3, fz + 0.05, 0.7, 0.012, 1.05, 0.03, TEAL.bright);               // a line of text on the screen
        this.G(x + 0.3, fz + 0.05, 1.1, 0.012, 0.95, 0.02, TEAL.trim);
      } else {
        this.B(x + 0.16, fz + 0.04, 1.68, 0.012, 0.61, 0.68, '#3b4a63');               // a map: navy board, gold routes and pins
        this.B(x + 0.4, fz + 0.052, 1.1, 0.01, 0.95, 0.02, COL.gold);
        this.B(x + 0.8, fz + 0.052, 0.02, 0.01, 0.7, 0.4, COL.gold);
        this.G(x + 1.2, fz + 0.052, 0.06, 0.012, 1.0, 0.06, COL.goldLight);
        this.G(x + 0.55, fz + 0.052, 0.06, 0.012, 0.75, 0.06, TEAL.bright);
      }
      this.grp = null;
    }
  }

  #city() {
    const COL = this.col;
    // a soft skyline beyond the windows (north and east)
    let s = 7;
    const rnd = () => ((s = Math.imul(s ^ (s >>> 15), 2246822507) + 0x9e3779b9 >>> 0) / 4294967296);
    // each side's skyline is hidden while the camera looks across it
    const tones = COL.sky;
    this.grp = 'N|hide|sky';
    const lit = [];   // HD-3D: the faces toward the office, for the night windows (own generator: the skyline layout above is unchanged)
    for (let i = 0; i < 18; i++) {
      const bw = 2 + rnd() * 3, bh = 3 + rnd() * 9;
      const bx = -2 + i * 2.9, bz = -9 - rnd() * 6, bd = 2 + rnd() * 3;
      this.B(bx, bz, bw, bd, -0.7, bh, tones[i % 4]);
      lit.push({ north: true, x: bx, z: bz + bd, span: bw, h: bh });
    }
    for (let i = 0; i < 14; i++) {
      const x = 2 + i * 3.4, z = -3.2 - rnd() * 1.5;
      this.C(x, z, 0.1, -0.7, 1.3, COL.trunk);
      this.I(x, 1.0, z, 0.9 + rnd() * 0.4, COL.leaves[i % 4], rnd() * 3);
    }
    this.grp = 'E|hide|sky';
    for (let i = 0; i < 12; i++) {
      const bw = 2 + rnd() * 3, bh = 3 + rnd() * 9;
      const bx = this.world.w + 5 + rnd() * 6, bd = 2 + rnd() * 3;
      this.B(bx, -2 + i * 3, bd, bw, -0.7, bh, tones[i % 4]);
      lit.push({ north: false, x: bx, z: -2 + i * 3, span: bw, h: bh });
    }
    if (this.hd) {
      // HD-3D night: some windows of the skyline glow warm (their own batch and material, shown only at night, see #lighting)
      let s2 = 91;
      const r2 = () => ((s2 = Math.imul(s2 ^ (s2 >>> 15), 2246822507) + 0x9e3779b9 >>> 0) / 4294967296);
      for (const b of lit) {
        const grp = b.north ? 'N|hide|sky' : 'E|hide|sky';
        this.grp = grp;
        for (let wy = 0.3; wy < b.h - 1.4; wy += 1.3) {
          for (let o = 0.35; o < b.span - 0.6; o += 0.95) {
            if (r2() < 0.5) continue;
            if (b.north) this.B(b.x + o, b.z + 0.01, 0.42, 0.05, wy, 0.55, '#ffd98a', 'win');
            else this.B(b.x - 0.06, b.z + o, 0.05, 0.42, wy, 0.55, '#ffd98a', 'win');
          }
        }
      }
    }
    this.grp = null;
  }

  #decor(d) {
    const COL = this.col;
    const x = d.x, y = d.y, w = d.w ?? 1;
    if (d.type === 'tv') {
      this.B(x + 0.3, y + 0.98, w - 0.6, 0.06, 0.55, 0.75, COL.tvBody);
      this.E(x + 0.38, y + 1.03, w - 0.76, 0.02, 0.6, 0.65, TEAL.dim, COL.tvScreen);
    } else if (d.type === 'elevator') {
      this.B(x + 0.1, y + 0.96, w - 0.2, 0.1, 0, 1.35, COL.door);
      this.B(x + 0.25, y + 1.0, w - 0.5, 0.08, 0, 1.2, COL.steel);
      this.B(x + w / 2 - 0.015, y + 1.07, 0.03, 0.02, 0, 1.2, COL.elevSeam);
      this.E(x + w / 2 - 0.08, y + 1.04, 0.16, 0.04, 1.27, 0.05, COL.goldLight, COL.elevLight);
    } else if (d.type === 'slats') {
      this.B(x, y + 0.98, w, 0.04, 0, WALL_H, COL.slatBack);
      for (let i = 0; i < w * 4; i++) this.B(x + i * 0.25 + 0.04, y + 1.0, 0.14, 0.1, 0, WALL_H, COL.slat);
    }
  }

  #pod(p) {
    const COL = this.col, SK = this.hd ? 0.012 : 0;
    let n = 0;
    for (let d = 0; d < 4; d++) for (let row = 0; row < 2; row++, n++) {
      const dx = p.x + d * 2, dz = p.y + row;
      this.S(dx + 0.03, dz + 0.03, 1.94, 0.94, DESK_H - 0.04, 0.04, COL.white);
      this.B(dx + 1.45, row === 0 ? dz + 0.08 : dz + 0.47, 0.45, 0.45, 0, DESK_H - 0.04, COL.offwhite);  // pedestal
      this.B(dx + 0.1, row === 0 ? dz + 0.1 : dz + 0.86, 0.05, 0.05, 0, DESK_H - 0.04, COL.legGrey);      // leg
      this.A(dx + 0.03, dz + 0.03, 1.94, 0.94, 0.14);
      // monitor body + stand + keyboard
      const mz = row === 0 ? p.y + 0.785 : p.y + 1.17;
      this.B(dx + 0.72, mz, 0.56, 0.045, DESK_H + 0.1, 0.3, COL.monitor);
      this.B(dx + 0.96, row === 0 ? mz + 0.04 : mz - 0.04, 0.08, 0.05, DESK_H, 0.12, COL.stand);
      this.B(dx + 0.78, row === 0 ? dz + 0.3 : dz + 0.55, 0.44, 0.14, DESK_H + SK, 0.015, COL.keyboard);
      if (this.hd) this.#deskDetail(dx, dz, row, mz, n);
    }
    // privacy partition along the spine, with a glowing strip along its top (HD-3D)
    this.B(p.x, p.y + 0.96, 8, 0.08, DESK_H, 0.34, COL.partition);
    this.B(p.x, p.y + 0.95, 8, 0.1, DESK_H + 0.34, 0.03, COL.stand);
    if (this.hd) this.G(p.x + 0.05, p.y + 0.96, 7.9, 0.08, DESK_H + 0.37, 0.012, TEAL.dim);
    this.L(p.x - 0.5, p.y - 1.2, 9, 4.4, '#0d3436');   // a pool of cool light over the pod
  }

  /** HD-3D desk props: drawers, monitor bezel and base, key rows, a mouse, mugs, papers, lamps. All instanced boxes and cylinders. */
  #deskDetail(dx, dz, row, mz, n) {
    const COL = this.col;
    const frontZ = row === 0 ? dz + 0.08 : dz + 0.92;           // the pedestal face toward the aisle
    for (let i = 0; i < 3; i++) {                               // drawers: three fronts with handles
      this.B(dx + 1.48, row === 0 ? frontZ - 0.012 : frontZ, 0.39, 0.012, 0.1 + i * 0.2, 0.17, COL.dark);
      this.B(dx + 1.6, row === 0 ? frontZ - 0.02 : frontZ + 0.012, 0.15, 0.008, 0.17 + i * 0.2, 0.015, COL.handleGold);
    }
    const screenZ = row === 0 ? mz - 0.01 : mz + 0.055;         // the screen face (a little in front of the body)
    const bz = screenZ;
    // bezel around the screen
    this.B(dx + 0.7, bz - 0.01, 0.6, 0.02, DESK_H + 0.09, 0.02, COL.monitor);
    this.B(dx + 0.7, bz - 0.01, 0.6, 0.02, DESK_H + 0.37, 0.02, COL.monitor);
    this.B(dx + 0.7, bz - 0.01, 0.03, 0.02, DESK_H + 0.09, 0.3, COL.monitor);
    this.B(dx + 1.27, bz - 0.01, 0.03, 0.02, DESK_H + 0.09, 0.3, COL.monitor);
    this.B(dx + 0.9, row === 0 ? mz + 0.02 : mz - 0.02, 0.2, 0.14, DESK_H + 0.012, 0.012, COL.stand);   // stand base
    for (let i = 0; i < 3; i++) this.B(dx + 0.81, row === 0 ? dz + 0.33 + i * 0.035 : dz + 0.58 + i * 0.035, 0.38, 0.02, DESK_H + 0.027, 0.006, COL.dark);   // key rows
    this.B(dx + 1.28, row === 0 ? dz + 0.36 : dz + 0.62, 0.06, 0.1, DESK_H + 0.012, 0.02, COL.dark);   // mouse
    if (n % 3 === 0) { this.C(dx + 0.45, row === 0 ? dz + 0.42 : dz + 0.5, 0.035, DESK_H + 0.012, 0.07, COL.pot); this.B(dx + 0.485, row === 0 ? dz + 0.405 : dz + 0.485, 0.02, 0.012, DESK_H + 0.04, 0.03, COL.pot); }   // a mug with a handle
    if (n % 2 === 0) { this.B(dx + 0.2, row === 0 ? dz + 0.35 : dz + 0.4, 0.2, 0.28, DESK_H + 0.012, 0.006, COL.sheet); this.B(dx + 0.23, row === 0 ? dz + 0.37 : dz + 0.42, 0.2, 0.28, DESK_H + 0.018, 0.006, COL.pot); }   // papers
    if (n % 4 === 1) {   // a desk lamp: base, arm, shade with a warm light underneath
      const lz = row === 0 ? dz + 0.25 : dz + 0.75;
      this.C(dx + 1.75, lz, 0.06, DESK_H + 0.012, 0.015, COL.dark);
      this.B(dx + 1.745, lz - 0.01, 0.01, 0.02, DESK_H + 0.025, 0.3, COL.stand);
      this.B(dx + 1.69, row === 0 ? lz - 0.07 : lz - 0.07, 0.12, 0.14, DESK_H + 0.32, 0.03, COL.dark);
      this.G(dx + 1.7, row === 0 ? lz - 0.06 : lz - 0.06, 0.1, 0.12, DESK_H + 0.31, 0.012, COL.goldLight);
    }
  }

  #chairs() {
    const w = this.world, COL = this.col, SEAT_H = this.seatH, hd = this.hd;
    const chair = (s, color) => {
      const cx = s.x + 0.5 + (s.dx ?? 0), cz = s.y + 0.5;
      this.A(cx - 0.25, cz - 0.25, 0.5, 0.5, 0.12);
      this.C(cx, cz, 0.24, 0, 0.04, COL.chairBase);
      this.C(cx, cz, 0.04, 0.04, SEAT_H - 0.04, COL.stand);
      this.B(cx - 0.25, cz - 0.25, 0.5, 0.5, SEAT_H, 0.07, color);
      const back = { d: [cx - 0.25, cz - 0.3, 0.5, 0.07], u: [cx - 0.25, cz + 0.23, 0.5, 0.07], r: [cx - 0.3, cz - 0.25, 0.07, 0.5], l: [cx + 0.23, cz - 0.25, 0.07, 0.5] }[s.face] ?? [cx - 0.25, cz - 0.3, 0.5, 0.07];
      this.B(back[0], back[1], back[2], back[3], SEAT_H + 0.05, 0.42, color);
      if (!hd) return;
      for (let i = 0; i < 5; i++) {   // five casters on the star base
        const a = i * Math.PI * 0.4 + 0.3;
        this.B(cx + Math.cos(a) * 0.21 - 0.025, cz + Math.sin(a) * 0.21 - 0.025, 0.05, 0.05, 0, 0.04, COL.dark);
      }
      const side = s.face === 'r' || s.face === 'l';   // armrests along the two sides of the seat
      for (const sx of [-1, 1]) {
        if (side) { this.B(cx - 0.17, cz + sx * 0.27 - 0.02, 0.34, 0.04, SEAT_H + 0.2, 0.025, COL.dark); this.B(cx - 0.02, cz + sx * 0.27 - 0.02, 0.04, 0.04, SEAT_H + 0.07, 0.13, COL.dark); }
        else { this.B(cx + sx * 0.27 - 0.02, cz - 0.17, 0.04, 0.34, SEAT_H + 0.2, 0.025, COL.dark); this.B(cx + sx * 0.27 - 0.02, cz - 0.02, 0.04, 0.04, SEAT_H + 0.07, 0.13, COL.dark); }
      }
    };
    for (const s of w.deskSeats) chair(s, COL.chair);
    for (const s of w.spots.briefing) chair(s, COL.seatB);
    for (const s of w.spots.lab.slice(0, 6)) chair(s, COL.seatB);
    for (const s of w.spots.touchdown) chair(s, COL.seatB);
    for (const s of w.spots.canteen) {
      const cx = s.x + 0.5, cz = s.y + 0.5;
      this.C(cx, cz, 0.05, 0, 0.62, COL.chairBase);
      this.C(cx, cz, 0.2, 0.62, 0.06, COL.stool);
    }
  }

  #plant(x, z, y0 = 0, scale = 1) {
    const COL = this.col;
    if (!y0) this.A(x - 0.2, z - 0.2, 0.4, 0.4, 0.12);
    this.C(x, z, 0.2 * scale, y0, 0.38 * scale, COL.pot);
    this.I(x, y0 + 0.62 * scale, z, 0.4 * scale, COL.leaves[(x * 7 + z) % 4 | 0], x + z);
    this.I(x - 0.12 * scale, y0 + 0.86 * scale, z + 0.06, 0.26 * scale, COL.leaves[(x * 3 + z + 1) % 4 | 0], x * z);
    if (this.hd) {   // leaf clusters around the crown
      for (let i = 0; i < 4; i++) {
        const a = i * Math.PI / 2 + x;
        this.I(x + Math.cos(a) * 0.22 * scale, y0 + (0.5 + (i % 2) * 0.22) * scale, z + Math.sin(a) * 0.22 * scale, 0.17 * scale, COL.leaves[(i + 1) % 4], a * 3);
      }
    }
  }

  #furniture(f) {
    const COL = this.col, SK = this.hd ? 0.012 : 0, hd = this.hd;
    const x = f.x, y = f.y, w = f.w ?? 1, h = f.h ?? 1;
    if (f.type !== 'plant' && f.type !== 'range_target' && f.type !== 'range_board' && f.type !== 'pickleball' && f.type !== 'pickle_net') this.A(x, y, w, h, 0.16);   // contact shadow under the footprint (not under the flat court)
    switch (f.type) {
      case 'pickleball': {   // a flat court (below the figures' blob shadows at 0.012), silver lines, kitchen zones, a charcoal net on two posts with a gold band
        const cx = x + w / 2, k = 1.75, Y = 0.008, line = (lx, lz, lw, ld) => this.B(lx, lz, lw, ld, Y, 0.003, COL.pbLine);
        this.B(x, y, w, h, 0, Y, COL.pbSurface);
        this.B(cx - k, y + 0.05, k * 2, h - 0.1, Y, 0.001, COL.pbKitchen);
        line(x + 0.08, y + 0.08, w - 0.16, 0.05); line(x + 0.08, y + h - 0.13, w - 0.16, 0.05);       // sidelines
        line(x + 0.08, y + 0.08, 0.05, h - 0.16); line(x + w - 0.13, y + 0.08, 0.05, h - 0.16);       // baselines
        line(cx - k, y + 0.08, 0.05, h - 0.16); line(cx + k - 0.05, y + 0.08, 0.05, h - 0.16);         // kitchen lines
        line(x + 0.13, y + h / 2 - 0.025, cx - k - x - 0.13, 0.05); line(cx + k, y + h / 2 - 0.025, x + w - 0.13 - cx - k, 0.05);   // centre service lines
        this.B(cx - 0.04, y - 0.12, 0.08, 0.08, 0, 0.62, COL.pbPost); this.B(cx - 0.04, y + h + 0.04, 0.08, 0.08, 0, 0.62, COL.pbPost);
        this.B(cx - 0.012, y - 0.08, 0.024, h + 0.16, 0.1, 0.5, COL.pbNet);
        this.B(cx - 0.022, y - 0.08, 0.044, h + 0.16, 0.6, 0.04, COL.gold);
        break;
      }
      case 'conf_table':
      {   // a round table, like the lab's
        const cx = x + w / 2, cz = y + h / 2, r = Math.min(w, h) / 2 - 0.1;
        this.C(cx, cz, r, 0.7, 0.06, COL.tableWood);
        if (hd) {
          this.C(cx, cz, r - 0.05, 0.76, 0.012, COL.tableSkin);
          this.C(cx, cz, r + 0.01, 0.74, 0.02, COL.gold);                                   // gold edge ring
          this.C(cx, cz, r - 0.03, 0.745, 0.025, COL.tableWood);
          this.L(x - 0.5, y - 0.5, w + 1, h + 1, '#3a2f16');                                // a warm pool of light over the table
        }
        this.C(cx, cz, 0.2, 0, 0.7, COL.dark);                                               // pedestal
        for (let i = 0; i < 4; i++) {
          const a = i * Math.PI / 2 + 0.6;
          this.B(cx + Math.cos(a) * (r - 0.55) - 0.225, cz + Math.sin(a) * (r - 0.55) - 0.16, 0.45, 0.32, 0.76 + SK, 0.01, COL.sheet);
        }
        break;
      }
      case 'round_table':
        this.C(x + w / 2, y + h / 2, Math.min(w, h) / 2 - 0.15, 0.7, 0.05, COL.tableWood);
        if (hd) this.C(x + w / 2, y + h / 2, Math.min(w, h) / 2 - 0.2, 0.75, 0.012, COL.tableSkin);
        this.C(x + w / 2, y + h / 2, 0.07, 0, 0.7, COL.dark);
        break;
      case 'coffee_table':
        this.C(x + w / 2, y + h / 2, 0.45, 0.35, 0.05, COL.tableWood);
        this.C(x + w / 2, y + h / 2, 0.06, 0, 0.35, COL.dark);
        break;
      case 'pingpong':   // top, edge line, net, two legs
        this.S(x + 0.1, y + 0.1, w - 0.2, h - 0.2, 0.7, 0.05, COL.ppTop, COL.ppTopSkin);
        this.B(x + 0.1, y + h / 2 - 0.02, w - 0.2, 0.04, 0.75 + SK, hd ? 0.012 : 0.03, COL.ppLine);
        this.B(x + w / 2 - 0.02, y + 0.05, 0.04, h - 0.1, 0.75 + SK, 0.14, COL.ppNet);
        this.B(x + 0.2, y + 0.2, 0.08, 0.08, 0, 0.7, COL.dark);
        this.B(x + w - 0.28, y + h - 0.28, 0.08, 0.08, 0, 0.7, COL.dark);
        break;
      case 'rack':
        this.B(x + 0.05, y + 0.1, w - 0.1, h - 0.3, 0, 1.7, COL.rackBody);
        for (let i = 0; i < 6; i++) this.E(x + 0.2 + i * 0.28, y + 0.79, 0.05, 0.02, 0.4 + (i % 3) * 0.4, 0.05, i % 3 ? TEAL.bright : COL.goldLight, i % 3 ? COL.ledA : COL.ledB);
        if (hd) {
          for (let i = 0; i < 8; i++) this.B(x + 0.15, y + 0.795, w - 0.3, 0.012, 0.15 + i * 0.2, 0.025, COL.dark);   // vent slits
          this.G(x + 0.05, y + 0.1, w - 0.1, 0.02, 1.7, 0.02, TEAL.dim);
        }
        break;
      case 'bench':
        this.S(x + 0.05, y, 0.9, h, DESK_H - 0.04, 0.04, COL.white);
        this.B(x + 0.1, y + 0.1, 0.05, 0.05, 0, DESK_H, COL.legGrey);
        this.B(x + 0.1, y + h - 0.15, 0.05, 0.05, 0, DESK_H, COL.legGrey);
        for (let i = 0; i < h; i++) this.B(x + 0.15, y + i + 0.2, 0.05, 0.6, DESK_H + SK, 0.36, COL.cushion);
        break;
      case 'fridge':
        this.B(x + 0.05, y + 0.05, 0.9, h - 0.1, 0, 1.85, COL.steel);
        this.B(x + 0.95, y + 0.5, 0.03, 0.05, 0.9, 0.5, COL.handle);
        break;
      case 'counter':
        this.B(x, y, w, 0.85, 0, 0.85, COL.woodDark);
        this.S(x, y, w, 0.9, 0.85, 0.05, COL.white);
        this.B(x, y, w, 0.4, 1.25, 0.6, COL.cabinet);                          // wall cabinets
        this.B(x + 4.2, y + 0.2, 0.6, 0.45, 0.885 + SK, 0.02, COL.steel);      // sink
        this.B(x + 8.2, y + 0.15, 0.4, 0.4, 0.9 + SK, 0.45, COL.dark);         // coffee machine
        if (hd) {
          this.G(x + 8.3, y + 0.55, 0.2, 0.02, 1.2, 0.03, TEAL.bright);        // its status light
          for (let i = 0; i < Math.floor(w / 1.5); i++) { this.B(x + 0.3 + i * 1.5, y + 0.84, 1.2, 0.012, 0.15, 0.6, COL.dark); this.B(x + 0.8 + i * 1.5, y + 0.835, 0.2, 0.01, 0.65, 0.02, COL.handleGold); }   // drawer fronts and handles
          for (let i = 0; i < 4; i++) this.C(x + 2 + i * 0.35, y + 0.45, 0.035, 0.912, 0.07, i % 2 ? COL.pot : COL.gold);   // mugs
        }
        break;
      case 'island':
        this.B(x + 0.1, y + 0.15, w - 0.2, h - 0.3, 0, 0.9, COL.islandBase);
        this.S(x, y + 0.05, w, h - 0.1, 0.9, 0.06, COL.islandTop, COL.white);
        this.C(x + w / 2, y + h / 2, 0.22, 0.96 + SK, 0.08, COL.white);
        for (let i = 0; i < 4; i++) this.I(x + w / 2 - 0.1 + (i % 2) * 0.2, 1.08, y + h / 2 - 0.08 + (i >> 1) * 0.16, 0.08, COL.fruit);
        if (hd) this.L(x - 0.4, y - 0.4, w + 0.8, h + 0.8, '#3a2f16');
        break;
      case 'sofa':
        this.B(x, y + 0.05, w, 0.9, 0, 0.42, COL.sofa);
        this.B(x, y - 0.2, w, 0.3, 0, 0.88, COL.sofaDark);
        this.B(x - 0.1, y - 0.2, 0.3, 1.15, 0, 0.62, COL.sofaDark);
        this.B(x + w - 0.2, y - 0.2, 0.3, 1.15, 0, 0.62, COL.sofaDark);
        this.B(x + 0.4, y + 0.05, 0.45, 0.2, 0.42, 0.35, COL.cushionLight);
        this.B(x + w - 0.85, y + 0.05, 0.45, 0.2, 0.42, 0.35, COL.cushionLight);
        if (hd) { this.B(x + w / 2 - 0.01, y + 0.06, 0.02, 0.88, 0.42, 0.01, COL.sofaDark); this.B(x - 0.1, y - 0.2, 0.3, 1.15, 0.62, 0.03, COL.beigeDark); this.B(x + w - 0.2, y - 0.2, 0.3, 1.15, 0.62, 0.03, COL.beigeDark); }
        break;
      case 'armchair': {
        this.B(x + 0.1, y + 0.1, 0.8, 0.8, 0, 0.4, COL.beige);
        const west = x < this.world.w * 0.75 && x < 36;
        this.B(west ? x + 0.02 : x + 0.78, y + 0.1, 0.2, 0.8, 0, 0.82, COL.beigeDark);
        break;
      }
      case 'plant': this.#plant(x + 0.5, y + 0.5); break;
      case 'planter':
        this.B(x + 0.1, y, w - 0.2, h, 0, 0.55, COL.planter);
        if (hd) this.B(x + 0.07, y - 0.02, w - 0.14, h + 0.04, 0.55, 0.04, COL.cabinet);   // rim
        for (let i = 0; i < h * 2; i++) this.I(x + 0.5 + ((i % 2) ? 0.08 : -0.08), 0.7, y + 0.25 + i * 0.5, 0.3, COL.leaves[i % 4], i);
        if (hd) for (let i = 0; i < h * 2; i++) this.I(x + 0.5 + ((i % 2) ? -0.15 : 0.15), 0.9, y + 0.4 + i * 0.5, 0.2, COL.leaves[(i + 2) % 4], i * 2);
        break;
      case 'cabinet':
        this.B(x + 0.05, y, 0.9, h, 0, 1.4, COL.white);
        if (hd) this.B(x + 0.02, y - 0.01, 0.96, h + 0.02, 1.4, 0.03, COL.top);
        for (let i = 0; i <= h; i++) this.B(x + 0.03, y + i - 0.01, 0.02, 0.02, 0, 1.4, COL.seam);
        for (let i = 0; i < h; i++) this.B(x + 0.02, y + i + 0.45, 0.02, 0.1, 0.7, 0.04, COL.handleGold);
        break;
      case 'credenza': {
        const vertical = h > w;
        if (vertical) this.B(x + 0.1, y, 0.8, h, 0, 0.6, COL.cabinet); else this.B(x, y + 0.1, w, 0.8, 0, 0.6, COL.cabinet);
        if (vertical) for (let i = 0; i < h; i += 3) this.#plant(x + 0.5, y + i + 0.6, 0.6, 0.7);
        break;
      }
      case 'shredder':
        this.B(x + 0.2, y + 0.25, 0.6, 0.5, 0, 0.7, COL.dark);
        this.B(x + 0.28, y + 0.3, 0.44, 0.06, 0.7, 0.01, COL.slot);
        if (hd) this.G(x + 0.3, y + 0.26, 0.12, 0.02, 0.5, 0.03, TEAL.bright);   // status light on the front
        break;
      case 'range_target':   // post + square straw plate (rings) facing the throwers (west)
        this.B(x + 0.43, y + 0.44, 0.14, 0.12, 0, 0.55, COL.tPost);
        this.B(x + 0.4, y + 0.12, 0.1, 0.76, 0.47, 0.76, COL.tBack);
        this.B(x + 0.36, y + 0.16, 0.08, 0.68, 0.51, 0.68, COL.tRing1);
        this.B(x + 0.32, y + 0.28, 0.08, 0.44, 0.63, 0.44, COL.tRing2);
        this.B(x + 0.28, y + 0.39, 0.08, 0.22, 0.74, 0.22, COL.tEye);
        break;
      case 'backboard':      // straw backboard behind the targets
        this.B(x + 0.05, y, 0.25, h, 0, 1.3, COL.bbA);
        this.B(x + 0.05, y, 0.25, h, 1.3, 0.05, COL.bbTop);
        for (let i = 0; i < h * 3; i++) this.B(x + 0.03, y + 0.15 + i * 0.33, 0.03, 0.2, 0.2 + (i % 4) * 0.25, 0.04, i % 2 ? COL.bbS1 : COL.bbS2);
        break;
      case 'range_board':    // scoreboard sign; the text is drawn on the overlay (Range.drawOverlay3D)
        this.B(x + 0.35, y + 0.95, 0.12, 0.12, 0, 0.8, COL.boardWood);
        this.B(x + w - 0.47, y + 0.95, 0.12, 0.12, 0, 0.8, COL.boardWood);
        this.B(x + 0.1, y + 0.93, w - 0.2, 0.16, 0.75, 0.85, COL.boardWood);
        this.B(x + 0.2, y + 1.08, w - 0.4, 0.035, 0.85, 0.65, COL.boardFace);
        break;
      case 'reception':
        this.B(x, y + 0.2, w, 0.6, 0, 1.0, COL.recFront);
        for (let i = 0; i < w * 3; i++) this.B(x + i / 3 + 0.05, y + 0.78, 0.18, 0.04, 0.05, 0.9, COL.recSlat);
        if (hd) { this.G(x, y + 0.78, w, 0.03, 0.96, 0.02, COL.gold); this.L(x - 0.6, y - 0.6, w + 1.2, 2.4, '#3a2f16'); }   // gold strip along the front, a warm pool of light
        this.S(x - 0.1, y + 0.1, w + 0.2, 0.8, 1.0, 0.06, COL.white);
        this.B(x + 0.8, y + 0.2, 0.6, 0.05, 1.06 + SK, 0.35, COL.monitor);
        if (hd) { this.B(x + 1.0, y + 0.3, 0.2, 0.14, 1.072, 0.012, COL.stand); this.B(x + 0.6, y + 0.4, 0.3, 0.2, 1.072, 0.006, COL.keyboard); }
        break;
      default: break;
    }
  }

  /** HD-3D only: details that are not tied to one piece of furniture. */
  #details() {
    const w = this.world, COL = this.col;
    // light pools: the lab, the canteen and the lounge get a cool pool each
    for (const id of ['lab', 'canteen', 'lounge']) {
      const z = w.zones.find((zn) => zn.id === id);
      if (z) this.L(z.x + 1, z.y + 1, z.w - 2, z.h - 2, '#0c2d30');
    }
    void COL;
  }
  // ───────────────────────── lighting by local time ─────────────────────────

  #lighting(now) {
    const d = new Date(now), hr = d.getHours() + d.getMinutes() / 60;
    const key = Math.floor(hr * 4);           // re-light every 15 minutes
    if (key === this.hour) return;
    this.hour = key;
    this.dirty = true;
    // the sun sweep (east in the morning, south, west in the evening) is scene-style.js lightingAt; the colours and strengths
    // are the HD-3D rig there, or STD_LIGHT (the original) in the plain 3D view
    const base = lightingAt(hr), mode = base.mode;
    const L = this.hd ? base : { dir: base.dir, mode, ...STD_LIGHT[mode] };
    this.sun.position.copy(this.center).addScaledVector(this._v.set(...L.dir), 90);
    this.sun.color.set(L.sun); this.sun.intensity = L.sunI;
    if (this.hd) {
      this.rim.color.set(L.rim); this.rim.intensity = L.rimI;
      this.fill.color.set(L.fill); this.fill.intensity = L.fillI;
      // the world beyond the windows follows the day too (as the 2D view's sky does): backdrop, skyline tint, lit windows at night
      const out = OUTSIDE[mode];
      this.renderer.setClearColor(out.back, 1);
      this.skyMat?.color.set(out.city);
      if (this.winMat) this.winMat.visible = mode === 'night';
    }
    this.hemi.color.set(L.sky); this.hemi.groundColor.set(L.ground); this.hemi.intensity = L.hemiI;
    this.glassMat.color.set(L.glass); this.glassMat.opacity = L.op;
    this.renderer.shadowMap.needsUpdate = true;
    this.mode = mode;
  }

  // ───────────────────────── per frame ─────────────────────────

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    const w = Math.max(1, rect.width), h = Math.max(1, rect.height);
    this.css = { w, h };
    this.renderer.setSize(w, h, false);
    const dpr = window.devicePixelRatio || 1;
    this.dpr = dpr;
    this.overlay.width = Math.round(w * dpr); this.overlay.height = Math.round(h * dpr);
    this.#placeCamera();
    this.dirty = true;
  }

  // ───────────────────────── camera ─────────────────────────

  /** Keep a view inside its limits; a little pan at 1×, more as the zoom reveals, never off the office. */
  #clamp(v) {
    const L = this.lim;
    v.pitch = Math.min(L.pitchMax, Math.max(L.pitchMin, v.pitch));
    v.zoom = Math.min(L.zoomMax, Math.max(L.zoomMin, v.zoom));
    const slack = Math.min(1, 0.3 + (1 - 1 / v.zoom)), W = this.world.w, H = this.world.h;
    v.tx = Math.min(W / 2 + (W / 2) * slack, Math.max(W / 2 - (W / 2) * slack, v.tx ?? W / 2));
    v.tz = Math.min(H / 2 + (H / 2) * slack, Math.max(H / 2 - (H / 2) * slack, v.tz ?? H / 2));
    return v;
  }

  /**
   * The orthographic frustum that fits the whole building for a camera 120 units from the office centre looking along
   * (yaw, pitch): its size, and the offset (cx, cy) of the building's middle from the view axis (the picture is framed around
   * (cx, cy), not around the axis; zoom scales about that point). Also returns the direction from the target to the camera.
   */
  #frustum(yaw, pitch) {
    const T = this.T;
    const dir = new T.Vector3(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch));
    const cam = this._fitCam ??= new T.OrthographicCamera();   // scratch camera: the real one is placed in #placeCamera
    // fit the whole building at zoom 1 (measured from the centre), keeping the aspect ratio
    cam.position.copy(this.center).addScaledVector(dir, 120);
    cam.lookAt(this.center);
    cam.updateMatrixWorld();
    const inv = cam.matrixWorldInverse, p = new T.Vector3();
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const x of [-0.6, this.world.w + 0.6]) for (const y of [-0.7, WALL_H + 1.2]) for (const z of [-0.6, this.world.h + 0.6]) {
      p.set(x, y, z).applyMatrix4(inv);
      minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x); minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
    }
    const css = this.css ?? { w: 1, h: 1 };
    let vw = (maxX - minX) * 1.03, vh = (maxY - minY) * 1.03;
    const aspect = css.w / css.h;
    if (vw / vh < aspect) vw = vh * aspect; else vh = vw / aspect;
    return { dir, vw, vh, cx: (minX + maxX) / 2, cy: (minY + maxY) / 2 };
  }

  #placeCamera() {
    const T = this.T, cam = this.camera, v = this.view;
    const { dir, vw, vh, cx, cy } = this.#frustum(v.yaw, v.pitch);
    const css = this.css ?? { w: 1, h: 1 };
    this.fitH = vh;   // world height seen at zoom 1 (the close-up zoom is derived from it)
    // then slide the camera to the panned target, keeping the same framing offsets
    cam.position.set(v.tx, 0, v.tz).addScaledVector(dir, 120);
    cam.lookAt(v.tx, 0, v.tz);
    cam.updateMatrixWorld();
    Object.assign(cam, { left: cx - vw / 2, right: cx + vw / 2, top: cy + vh / 2, bottom: cy - vh / 2, zoom: v.zoom });
    cam.updateProjectionMatrix();
    this.ppu = (css.h / vh) * v.zoom;  // CSS px per world unit
    this.dir = dir;
    this.#rig(dir);
    this.#cutNearWalls(dir);
  }

  /** Aim the HD-3D rim and fill lights relative to the camera (they exist once #lights has run). Moving a light draws nothing by itself. */
  #rig(dir) {
    if (!this.rim) return;
    this.rim.position.copy(this.center).addScaledVector(this._v.set(...rimDir(dir)), 90);
    this.fill.position.copy(this.center).addScaledVector(this._v.set(...fillDir(dir)), 90);
  }

  /** Cut down the outer walls (and hide the skyline) on the sides facing the camera. */
  #cutNearWalls(dir) {
    const near = (dir.x < -0.25 ? 'W' : '') + (dir.x > 0.25 ? 'E' : '') + (dir.z < -0.25 ? 'N' : '') + (dir.z > 0.25 ? 'S' : '');
    if (!this.sides || near === this.near) return;   // sides exist once the scene is built
    this.near = near;
    for (const { side, how, mesh } of this.sides ?? []) {
      const on = near.includes(side);
      if (how === 'hide') mesh.visible = !on;
      else mesh.scale.y = on ? LOW_H / WALL_H : 1;
    }
    this.renderer.shadowMap.needsUpdate = true;
  }

  /** Ease `view` toward `goal`; returns true while still moving. */
  #ease(dt) {
    const v = this.view, g = this.goal, k = reducedMotion() ? 1 : 1 - Math.exp(-dt * 14);   // reduced motion: the camera jumps to its goal
    let moving = false;
    for (const key of ['yaw', 'pitch', 'zoom', 'tx', 'tz']) {
      const d = g[key] - v[key];
      if (Math.abs(d) < 1e-4) { v[key] = g[key]; continue; }
      v[key] += d * k; moving = true;
    }
    return moving;
  }

  #groundAt(cssX, cssY) {
    const ndc = new this.T.Vector2((cssX / this.css.w) * 2 - 1, -(cssY / this.css.h) * 2 + 1);
    this.ray.setFromCamera(ndc, this.camera);
    return this.ray.ray.intersectPlane(this.ground, new this.T.Vector3());
  }

  #save() {
    this.focused = null;   // any manual camera move ends a close-up
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      const { yaw, pitch, zoom, tx, tz } = this.goal;
      try { localStorage.setItem(this.lim.camKey, JSON.stringify({ yaw, pitch, zoom, tx, tz })); } catch { /* private mode */ }
    }, 400);
  }

  /** Drag to orbit: dx turns around the office, dy tilts (within limits). Instant. */
  orbit(dxPx, dyPx) {
    this.goal.yaw -= dxPx * 0.008;
    this.goal.pitch += dyPx * 0.006;
    this.#clamp(this.goal);
    Object.assign(this.view, { yaw: this.goal.yaw, pitch: this.goal.pitch });
    this.camDirty = true;
    this.#save();
  }

  /** Drag to pan (only once zoomed in). Instant. */
  pan(fromX, fromY, toX, toY) {
    if (!this.css) return;
    const a = this.#groundAt(fromX, fromY), b = this.#groundAt(toX, toY);
    if (!a || !b) return;
    this.goal.tx -= b.x - a.x; this.goal.tz -= b.z - a.z;
    this.#clamp(this.goal);
    Object.assign(this.view, { tx: this.goal.tx, tz: this.goal.tz });
    this.camDirty = true;
    this.#save();
  }

  /** Zoom by `factor`, keeping the floor point under (cssX, cssY) in place (eased). */
  zoomAt(factor, cssX, cssY) {
    if (!this.css) return;
    const g = this.goal, z0 = g.zoom;
    g.zoom = Math.min(this.lim.zoomMax, Math.max(this.lim.zoomMin, z0 * factor));
    const p = cssX == null ? null : this.#groundAt(cssX, cssY);
    if (p) { g.tx = p.x - (p.x - g.tx) * (z0 / g.zoom); g.tz = p.z - (p.z - g.tz) * (z0 / g.zoom); }
    this.#clamp(g);
    this.#save();
  }

  /** Turn by `rad` around the office (eased). */
  turn(rad) { this.goal.yaw += rad; this.#save(); }

  resetView() {
    // turn the short way round to the home angle
    const full = Math.PI * 2, d = ((HOME.yaw - this.goal.yaw) % full + full + Math.PI) % full - Math.PI;
    Object.assign(this.goal, { ...HOME, yaw: this.goal.yaw + d });
    this.#clamp(this.goal);
    this.#save();
  }

  get zoom() { return this.goal.zoom; }

  /**
   * HD-3D only: move the camera to a face-level close-up of an agent (eased; a jump under reduced motion, see #ease). The
   * camera turns to the figure's front, tilts to FOCUS.pitch and zooms until a head fills about a quarter to a third of the
   * viewport. Home (resetView) or any pan, tilt or zoom ends it. Returns false when there is no such figure or no HD view.
   */
  focusOn(id) {
    const a = this.hd && this.css ? this.agents.get(id) : null;
    if (!a) return false;
    const g = this.goal, full = Math.PI * 2;
    const want = a.yaw + 0.3;   // a little off the front: a face reads better in three-quarter view
    g.yaw += ((want - g.yaw) % full + full + Math.PI) % full - Math.PI;
    g.pitch = FOCUS.pitch;
    // Aim at the ground point T that puts the face in the middle of the picture. The picture is framed around (cx, cy) in view
    // space, not around the view axis (see #frustum), so solve (F - T) . right = cx and (F - T) . up = cy for T on the floor.
    const T3 = this.T, fr = this.#frustum(g.yaw, g.pitch);
    const f = fr.dir.clone().negate(), right = new T3.Vector3().crossVectors(f, new T3.Vector3(0, 1, 0)).normalize();
    const up = new T3.Vector3().crossVectors(right, f).normalize();
    const Fy = (a.sitting ? a.seatY : 0) + a.faceY, rhs = fr.cy - up.y * Fy, det = right.x * up.z - right.z * up.x;
    g.tx = a.x - (fr.cx * up.z - right.z * rhs) / det;
    g.tz = a.z - (right.x * rhs - up.x * fr.cx) / det;
    g.zoom = fr.vh / FOCUS.viewHeight;
    this.#clamp(g);
    this.focused = id;
    this.dirty = true;
    return true;
  }

  /**
   * One tick of the view. Plain 3D: syncs the sprites and draws every tick, like the 2D view. HD-3D: syncs the scene from the
   * Ops state every call (cheap, no GPU work), then draws only when needsFrame() says so: something changed since the last
   * draw, the camera is still moving, or a visible figure, the Clearance beacon, the Range or a pulsing alert is animating
   * (at that thing's own rate, not every tick). Returns true when a frame was drawn. `now` is wall-clock ms, `t` seconds.
   */
  frame(ops, now, t) {
    if (!this.css) this.resize();
    const dt = Math.min(0.1, t - (this.lastT ?? t));
    this.lastT = t;
    const moving = this.#ease(dt);
    if (moving || this.camDirty) { this.#placeCamera(); this.camDirty = false; this.dirty = true; }
    this.#lighting(now);
    if (!this.hd) return this.#frameStd(ops, now, t);
    this.animPeriod = Infinity;
    const reduced = reducedMotion();
    if (reduced !== this.reduced) { this.reduced = reduced; this.dirty = true; }
    this.#syncAgents(ops, now, t, dt, reduced);
    this.#syncScreens(ops);
    const ball = this.life?.ball(t);
    if (!!ball !== this.ballOn) { this.ballOn = !!ball; this.dirty = true; }
    if (ball && !reduced) this.#animate(33);                         // the ball flies (reduced motion: it holds still, no redraws)
    const cball = this.court?.ball(t);
    if (!!cball !== this.cballOn) { this.cballOn = !!cball; this.dirty = true; }
    if (cball && !reduced) this.#animate(33);                        // the pickleball too
    let waiting = false;
    for (const e of ops.ents.values()) if (e.state === 'clearance' && !e.leaving) { waiting = true; break; }
    if (waiting !== this.waiting) { this.waiting = waiting; this.dirty = true; }
    if (waiting && !reduced) this.#animate(33);                      // the beacon pulses
    const rg = this.range;
    if (rg && (rg.liveP || rg.liveF)) this.#animate(33);             // projectiles and score puffs fly
    if (rg && rg.boardV !== this.boardV) { this.boardV = rg.boardV; this.dirty = true; }

    const hidden = typeof document !== 'undefined' && document.hidden === true;
    if (!this.M.needsFrame({ hidden, dirty: this.dirty, camMoving: moving, animPeriodMs: this.animPeriod, sinceLastMs: (t - this.lastDraw) * 1000 })) return false;
    this.#draw(ops, now, t, waiting, reduced);
    this.dirty = false; this.lastDraw = t; this.drawn++;
    return true;
  }

  /** Something visible animates: it needs a frame every `ms` milliseconds. */
  #animate(ms) { if (ms < this.animPeriod) this.animPeriod = ms; }

  /** The plain 3D view's tick: the original behaviour, a full draw every tick. */
  #frameStd(ops, now, t) {
    this.#syncSprites(ops, t);
    this.#syncScreens(ops);
    const ball = this.life?.ball(t);
    this.ball.visible = !!ball;
    if (ball) this.ball.position.set(ball.x, 0.8 + ball.h, ball.y);
    const cball = this.court?.ball(t);
    this.cball.visible = !!cball;
    if (cball) this.cball.position.set(cball.x, 0.02 + cball.h, cball.y);

    const waiting = [...ops.ents.values()].some((e) => e.state === 'clearance' && !e.leaving);
    const p = pulseOf(t, 6, reducedMotion());
    this.beacon.material.color.set(waiting ? '#ff4d3f' : this.idleBeacon);
    this.beaconGlow.visible = waiting;
    this.beaconGlow.scale.setScalar(1.6 + p * 0.8);
    this.beaconGlow.material.opacity = 0.2 + 0.3 * p;

    this.renderer.render(this.scene, this.camera);
    this.#overlay(ops, now, t, waiting);
    this.drawn++;
    return true;
  }

  #draw(ops, now, t, waiting, reduced) {
    // pose the figures that changed pose or are animating on screen (off-screen figures hold their last pose)
    for (const a of this.agents.values()) {
      if (a.pose && (a.pose !== a.applied || a.live)) { this.M.applyPose(a.figure.joints, a.pose, t, a.phase); a.applied = a.pose; }
    }
    const p = pulseOf(t, 6, reducedMotion());
    this.beacon.material.color.set(waiting ? '#ff4d3f' : this.idleBeacon);
    this.beaconGlow.visible = waiting;
    this.beaconGlow.scale.setScalar(1.6 + p * 0.8);
    this.beaconGlow.material.opacity = 0.2 + 0.3 * p;
    this.ball.visible = this.ballOn;
    const ball = this.ballOn ? this.life.ball(t) : null;
    if (ball) this.ball.position.set(ball.x, 0.8 + ball.h, ball.y);
    this.cball.visible = this.cballOn;
    const cball = this.cballOn ? this.court.ball(t) : null;
    if (cball) this.cball.position.set(cball.x, 0.02 + cball.h, cball.y);

    this.renderer.render(this.scene, this.camera);
    this.#overlay(ops, now, t, waiting);
  }

  // ── plain 3D: the 2D pixel agents as billboard sprites (the original code) ──

  #syncSprites(ops, t) {
    const T = this.T;
    for (const [id, a] of this.agents) {
      if (!ops.ents.has(id) && !this.life?.byId.has(id)) {
        this.scene.remove(a.sprite, a.shadow, a.ring);
        a.tex.dispose(); a.sprite.material.dispose(); a.shadow.material.dispose(); a.ring.material.dispose();
        this.agents.delete(id);
      }
    }
    // the ambient residents (life.js) are drawn like the real agents, from their own list
    for (const e of this.life?.list.length ? [...ops.ents.values(), ...this.life.list] : ops.ents.values()) {
      let a = this.agents.get(e.id);
      if (!a) {
        const cv = document.createElement('canvas'); cv.width = SPRITE_W; cv.height = SPRITE_H;
        const tex = new T.CanvasTexture(cv);
        tex.magFilter = T.NearestFilter; tex.minFilter = T.NearestFilter; tex.colorSpace = T.SRGBColorSpace; tex.generateMipmaps = false;
        const sprite = new T.Sprite(new T.SpriteMaterial(e.kind === 'resident' ? { map: tex, transparent: true, alphaTest: 0.02 } : { map: tex, alphaTest: 0.5 }));   // residents fade (alpha is drawn into the texture)
        sprite.center.set(0.5, (SPRITE_H - FEET) / SPRITE_H);
        sprite.scale.set(SPRITE_W / 16, SPRITE_H / 16, 1);
        const shadow = new T.Mesh(this.geo.disc, new T.MeshBasicMaterial({ color: '#000', transparent: true, opacity: 0.28, depthWrite: false }));
        shadow.scale.set(0.62, 1, 0.4);
        const ring = new T.Mesh(this.geo.ring, new T.MeshBasicMaterial({ color: '#ffc857', transparent: true, depthWrite: false }));
        a = { sprite, tex, ctx: cv.getContext('2d'), shadow, ring, top: 1.25, hitTop: 1.2, screenTop: 1.2, seatY: SEAT_STD - 0.12 };
        this.agents.set(e.id, a);
        this.scene.add(sprite, shadow, ring);
      }
      const sitting = ops.sitting(e);
      const x = e.x + 0.5 + e.dx, z = e.y + 0.5;
      a.ctx.clearRect(0, 0, SPRITE_W, SPRITE_H);
      drawAgent(a.ctx, e, SPRITE_W / 2, FEET, t, sitting);
      a.tex.needsUpdate = true;
      a.sprite.position.set(x, sitting ? a.seatY : 0, z);
      a.shadow.position.set(x, 0.012, z);
      a.shadow.rotation.y = this.view.yaw;     // keep the blob shadow's long axis across the screen
      a.shadow.visible = !sitting;
      a.ring.position.set(x, 0.015, z);
      a.ring.visible = this.hover === e.id || this.selected === e.id;
      a.ring.material.color.set(this.selected === e.id ? '#ffc857' : '#ffffff');
      a.x = x; a.z = z; a.sitting = sitting;
    }
  }

  // ── HD-3D: the figures ──

  #addAgent(e) {
    const F = FIGURE_SCALE;
    const figure = this.kit.create(e, { merge: this.mergeFigures });
    const hipY = figure.hipY;
    const shadow = new this.T.Mesh(this.geo.disc, this.shadowMat);
    shadow.scale.set(0.62 * F, 1, 0.4 * F);
    const ring = new this.T.Mesh(this.geo.ring, this.ringMat.selected);
    ring.scale.setScalar(F);
    ring.visible = false;
    figure.root.scale.setScalar(F);                  // figure3d.js builds the nominal size; the scene draws it larger
    const a = {
      figure, shadow, ring, x: NaN, z: NaN, sitting: null, pose: null, applied: null, live: false, bAt: NaN, bText: null,
      seatY: this.seatH + 0.07 + 0.03 - hipY * F,    // root height that puts the (scaled) pelvis on the chair
      top: figure.height * F + HEAD_PAD,             // head top above the root, for labels and bubbles
      hitTop: figure.height * F + HEAD_PAD,
      screenTop: figure.height * F,
      faceY: figure.height * F * 0.91,               // eye level above the root, for the close-up
      phase: (hash(e.id) % 628) / 100,               // keeps neighbours out of step
      yaw: FACE_YAW[e.face] ?? 0, alpha: NaN, focus: 0,
    };
    figure.root.rotation.y = a.yaw;
    this.agents.set(e.id, a);
    this.scene.add(figure.root, shadow, ring);
    return a;
  }

  /** Per-agent removal: the figure only detaches (shared geometry and materials belong to the kit). */
  #removeAgent(id, a) {
    a.figure.dispose();
    this.scene.remove(a.shadow, a.ring);
    this.agents.delete(id);
    this.dirty = true;
  }

  #syncAgents(ops, now, t, dt, reduced) {
    for (const [id, a] of this.agents) {
      if (!ops.ents.has(id) && !this.life?.byId.has(id)) this.#removeAgent(id, a);
    }
    for (const e of ops.ents.values()) this.#syncOne(e, ops, now, dt, reduced);
    // the ambient residents (life.js) are drawn like the real agents, from their own list
    for (const e of this.life?.list ?? []) this.#syncOne(e, ops, now, dt, reduced);
  }

  #syncOne(e, ops, now, dt, reduced) {
    const F = FIGURE_SCALE;
    let a = this.agents.get(e.id);
    if (!a) { a = this.#addAgent(e); this.dirty = true; }
    const f = a.figure.root, sitting = ops.sitting(e);
    const x = e.x + 0.5 + e.dx, z = e.y + 0.5;
    if (x !== a.x || z !== a.z || sitting !== a.sitting) {
      a.x = x; a.z = z; a.sitting = sitting;
      f.position.set(x, sitting ? a.seatY : 0, z);
      a.shadow.position.set(x, 0.012, z);
      a.ring.position.set(x, 0.015, z);
      a.shadow.visible = !sitting;
      this.dirty = true;
    }
    a.shadow.rotation.y = this.view.yaw;     // keep the blob shadow's long axis across the screen
    // turn toward the face direction (the 4 compass faces of the 2D sim): eased, or at once under reduced motion
    const want = FACE_YAW[e.face] ?? 0;
    let d = want - a.yaw;
    if (d !== 0) {
      d = ((d + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI;
      const step = TURN_RATE * dt;
      a.yaw = reduced || Math.abs(d) <= step ? want : a.yaw + Math.sign(d) * step;
      f.rotation.y = a.yaw; this.dirty = true;
      if (a.yaw !== want) this.#animate(33);
    }
    // residents arrive and leave with a grow-in (the figure materials are shared, so they cannot fade individually)
    const al = e.alpha === undefined ? 1 : Math.min(1, Math.max(0, e.alpha));
    if (al !== a.alpha) {
      a.alpha = al;
      f.visible = al > 0.01;
      const s = al * al * (3 - 2 * al);
      f.scale.set(F, F * Math.max(0.001, s), F);
      a.shadow.scale.set(0.62 * F * s, 1, 0.4 * F * s);
      this.dirty = true;
    }
    // pose: chosen from the entity every tick; animated poses only count while the figure is on screen
    const pose = this.M.poseOf(e, ops, reduced);
    if (pose !== a.pose) { a.pose = pose; this.dirty = true; }
    a.live = false;
    if (pose.animated && f.visible && this.#onScreen(x, sitting ? a.seatY + a.top * 0.5 : a.top * 0.5, z)) { a.live = true; this.#animate(pose.periodMs); }
    // selection and hover: only the ring changes, never a figure material
    const focus = this.selected === e.id ? 2 : this.hover === e.id ? 1 : 0;
    if (focus !== a.focus) {
      a.focus = focus;
      a.ring.visible = focus > 0;
      a.ring.material = focus === 2 ? this.ringMat.selected : this.ringMat.hover;
      this.dirty = true;
    }
    // bubbles: a changed or expired bubble redraws the overlay; an alert bubble pulses
    const b = bubbleOf(e, now);
    const bAt = b ? (b.at ?? 0) : -1, bText = b ? b.text : null;
    if (bAt !== a.bAt || bText !== a.bText) { a.bAt = bAt; a.bText = bText; this.dirty = true; }
    if (b && e.state === 'clearance' && !reduced) this.#animate(33);
  }

  /** Is a world point inside (or just outside) the canvas? Used to stop animating figures nobody can see. */
  #onScreen(x, y, z) {
    const v = this._v.set(x, y, z).project(this.camera);
    return this.M.onScreen(v.x, v.y);
  }

  #syncScreens(ops) {
    let changed = false;
    this.world.deskSeats.forEach((s, i) => {
      const e = ops.ents.get(ops.taken.get(s.id));
      let col = '#1d2126';
      if (e && !e.leaving) {
        if (e.away) col = '#0b0c0f';
        else if (!e.walking && e.goal === s && this.screenCol[e.state]) col = this.screenCol[e.state];
      }
      if (this.screenKey[i] !== col) { this.screenKey[i] = col; this.screens.setColorAt(i, this._c.set(col)); changed = true; }
    });
    if (changed) { this.screens.instanceColor.needsUpdate = true; this.dirty = true; }
  }

  /** World point -> CSS px (relative to the stage). Pass `out` in hot paths to avoid an allocation. */
  #project(x, y, z, out = { x: 0, y: 0 }) {
    const v = this._v.set(x, y, z).project(this.camera);
    out.x = (v.x + 1) / 2 * this.css.w; out.y = (1 - v.y) / 2 * this.css.h;
    return out;
  }

  #overlay(ops, now, t, waiting) {
    const c = this.octx, d = this.dpr;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, this.overlay.width, this.overlay.height);
    c.setTransform(d, 0, 0, d, 0, 0);
    const fs = Math.max(9, Math.min(13, Math.round(this.ppu * 0.34)));
    c.font = `600 ${fs}px ${FONT}`;
    c.textBaseline = 'middle';

    const bounds = { w: this.css.w, h: this.css.h };
    const order = [...this.agents.entries()].sort((a, b) => this.#depth(a[1]) - this.#depth(b[1]));
    // pass 1: where every figure and bubble is, so room and project labels can keep clear of them
    const drawn = [], obstacles = [], half = Math.max(fs * 1.2, this.ppu * 0.3);
    for (const [id, a] of order) {
      const e = this.#ent(ops, id);
      if (!e) continue;
      const head = { ...this.#project(a.x, this.#topOf(a), a.z, this._p1) };
      const foot = { ...this.#project(a.x, 0, a.z, this._p2) };
      const b = bubbleOf(e, now);
      const text = b ? bubbleText(b, e.state === 'clearance') : null;
      drawn.push({ id, e, head, foot, b, text });
      obstacles.push({ x: head.x - half, y: head.y, w: half * 2, h: Math.max(fs, foot.y - head.y + fs * 1.6) });
      if (text) obstacles.push(drawBubble(c, head.x, head.y, text, fs, e.state === 'clearance', t, { ...bounds, dry: true }));
    }
    for (const zn of this.world.zones) {
      if (zn.id === 'floor') continue;
      const p = this.#project(zn.x + 0.25, 0.02, zn.y + 0.45);
      const r = placeClear(zoneLabelRect(c, p.x, p.y, zn.name, fs), obstacles, bounds);
      drawZoneLabel(c, r.x, r.y + fs * 0.75, zn.name, fs, zn.id === 'clearance' && waiting);
      obstacles.push(r);                                  // later labels (ENTRANCE beside CLEARANCE DESK) keep clear of this one
    }
    for (const pod of this.world.pods) {
      const label = podLabel(pod, ops);
      if (!label) continue;
      const p = this.#project(pod.x + 4, DESK_H + 0.75, pod.y + 1);
      const r = placeClear(plateRect(c, p.x, p.y, label, fs), obstacles, bounds);
      drawPlate(c, r.x + r.w / 2, r.y + fs * 0.7, label, fs);
    }
    this.range?.drawOverlay3D(c, (x, y, z) => this.#project(x, y, z), t);   // projectiles, puffs, scores, RANGE BOARD
    c.textAlign = 'center';
    for (const { id, e, head, foot, b, text } of drawn) {
      const focus = this.hover === id || this.selected === id;
      if (focus || !b) drawNameTag(c, foot.x, foot.y + fs * 0.9, displayName(e, ops, { hover: focus }), fs, e.kind === 'handler');
      if (b) drawBubble(c, head.x, head.y, text, fs, e.state === 'clearance', t, bounds);
    }
    c.textAlign = 'left';
  }

  /** CSS px (relative to the stage) -> entity under the pointer. In HD-3D the box also covers the name label under the feet. */
  hitTest(ops, cssX, cssY) {
    if (!this.css) return null;
    let best = null, bestZ = -Infinity;
    const label = this.hd ? Math.max(9, Math.min(13, Math.round(this.ppu * 0.34))) * 1.4 : 0;
    for (const [id, a] of this.agents) {
      const e = this.#ent(ops, id);
      if (!e) continue;
      const base = a.sitting ? a.seatY : 0;
      const foot = this.#project(a.x, base, a.z, this._p2), head = this.#project(a.x, base + a.hitTop, a.z, this._p1);
      const half = this.ppu * 0.38 * (this.hd ? FIGURE_SCALE : 1), depth = this.#depth(a);
      if (cssX >= foot.x - half && cssX <= foot.x + half && cssY >= head.y && cssY <= foot.y + 4 + label && depth > bestZ) { best = e; bestZ = depth; }
    }
    return best;
  }

  /** A real agent or an ambient resident by id. */
  #ent(ops, id) { return ops.ents.get(id) ?? this.life?.byId.get(id); }

  /** CSS px (relative to the stage) -> true when the pointer is over the conference table (a ray against its box, top at 0.76). */
  hitTable(cssX, cssY) {
    const r = this.css ? this.world.tableRect() : null;
    if (!r) return false;
    const T = this.T;
    this.tableBox ??= new T.Box3(new T.Vector3(r.x, 0, r.y), new T.Vector3(r.x + r.w, 0.76, r.y + r.h));
    this.ray.setFromCamera(new T.Vector2((cssX / this.css.w) * 2 - 1, -(cssY / this.css.h) * 2 + 1), this.camera);
    return this.ray.ray.intersectBox(this.tableBox, new T.Vector3()) !== null;
  }

  /** Larger = nearer the camera. */
  #depth(a) { return a.x * this.dir.x + a.z * this.dir.z; }

  screenOf(e) {
    const a = this.agents.get(e.id);
    if (!a || !this.css) return { x: 0, y: 0 };
    const p = this.#project(a.x, (a.sitting ? a.seatY : 0) + a.screenTop, a.z);
    return { x: p.x, y: p.y + 14 };
  }

  /** Height of the label anchor above the floor (labels and bubbles). A seated figure sits lower. */
  #topOf(a) { return (a.sitting ? a.seatY : 0) + a.top; }

  stats() {
    const i = this.renderer.info;
    return { calls: i.render.calls, triangles: i.render.triangles, geometries: i.memory.geometries, textures: i.memory.textures, drawn: this.drawn };
  }

  /**
   * Free everything. HD-3D, in this order: (1) every figure detaches (frees nothing), (2) the kit frees the shared figure
   * geometry and materials exactly once, (3) the rest of the scene is traversed, skipping anything flagged shared. Plain 3D:
   * the sprites, their textures and materials are freed by the traversal.
   */
  dispose() {
    this.canvas.removeEventListener?.('webglcontextrestored', this.onRestore);
    if (this.hd) {
      for (const a of this.agents.values()) { a.figure.dispose(); this.scene.remove(a.shadow, a.ring); }
      this.agents.clear();
      this.kit.dispose();
      this.shadowMat.dispose(); this.ringMat.selected.dispose(); this.ringMat.hover.dispose();
    }
    this.scene.traverse((o) => {
      if (o.material) {
        for (const mt of [].concat(o.material)) { if (mt.userData?.shared) continue; mt.map?.dispose(); mt.dispose(); }
      }
    });
    for (const g of Object.values(this.geo)) g.dispose();
    for (const t of Object.values(this.floorTex ?? {})) t.dispose();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    this.octx.setTransform(1, 0, 0, 1, 0, 0);
    this.octx.clearRect(0, 0, this.overlay.width, this.overlay.height);
    this.agents.clear();
  }
}
