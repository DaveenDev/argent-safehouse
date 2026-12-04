// Tactical globe: the spy-briefing version of the table's intel display (see tactical.js, "the orb").
// A latitude/longitude graticule, sparse procedural land dots, a radar sweep and one ping per seated agent.
// Pure data builders (no three.js, no DOM: tested in tests/globe.test.mjs) and thin three.js wrappers that take `T`.
// Everything is procedural and additive; the back of the globe is dimmed in the shader so it reads as a world, not a cage.
import { hash } from './render.js';

const DEG = Math.PI / 180;
const TAU = Math.PI * 2;

/** Murmur-style finaliser: FNV hashes of ids that differ in one letter come out well spread. */
function mix(h) {
  h ^= h >>> 16; h = Math.imul(h, 0x85ebca6b); h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35); h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** Where an agent's ping sits: latitude/longitude in degrees, derived only from its id (stable across reloads). */
export function pingLatLon(id) {
  const sMin = Math.sin(-48 * DEG), sMax = Math.sin(66 * DEG);        // land-ish band: no pings on the poles
  const sin = sMin + (sMax - sMin) * mix(hash(`${id}|lat`));          // uniform on the sphere inside the band
  return { lat: Math.asin(sin) / DEG, lon: mix(hash(`${id}|lon`)) * 360 - 180 };
}

/** Point on a sphere of radius `r` (y up) for a latitude/longitude in degrees. */
export function spherePoint(lat, lon, r = 1) {
  const la = lat * DEG, lo = lon * DEG;
  return { x: r * Math.cos(la) * Math.cos(lo), y: r * Math.sin(la), z: -r * Math.cos(la) * Math.sin(lo) };
}

/** A ping's position on the globe surface (radius `r`), plus the lat/lon it came from. */
export function pingPosition(id, r = 1) {
  const { lat, lon } = pingLatLon(id);
  return { ...spherePoint(lat, lon, r), lat, lon };
}

/**
 * Graticule as line-segment endpoints (pairs of vertices): parallels every `step` degrees except the poles, and
 * half-meridians pole to pole every `step` degrees. `weights` is 1 for the equator and prime meridian, lower elsewhere.
 */
export function graticule(r = 1, step = 30, seg = 72) {
  const pos = [], w = [];
  const add = (a, b, weight) => { pos.push(a.x, a.y, a.z, b.x, b.y, b.z); w.push(weight, weight); };
  for (let lat = -90 + step; lat < 90; lat += step) {
    for (let i = 0; i < seg; i++) add(spherePoint(lat, (i / seg) * 360, r), spherePoint(lat, ((i + 1) / seg) * 360, r), lat === 0 ? 1 : 0.55);
  }
  const half = Math.ceil(seg / 2);
  for (let lon = 0; lon < 360; lon += step) {
    for (let i = 0; i < half; i++) add(spherePoint(-90 + (i / half) * 180, lon, r), spherePoint(-90 + ((i + 1) / half) * 180, lon, r), lon === 0 ? 1 : 0.55);
  }
  return { positions: new Float32Array(pos), weights: new Float32Array(w) };
}

/** Sparse "land": Fibonacci-sphere dots kept where they fall inside a few seeded, wobbly blobs (continents, roughly). */
export function landPoints(r = 1, n = 1500) {
  const rnd = (k) => mix(hash(`land|${k}`));
  const blobs = Array.from({ length: 9 }, (_, i) => {
    const c = spherePoint(Math.asin(rnd(`la${i}`) * 1.5 - 0.75) / DEG, rnd(`lo${i}`) * 360, 1);
    return { c, rad: 0.22 + rnd(`r${i}`) * 0.32, ph: rnd(`p${i}`) * TAU };
  });
  const out = [], golden = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < n; i++) {
    const y = 1 - (2 * (i + 0.5)) / n, rr = Math.sqrt(1 - y * y), th = i * golden;
    const x = Math.cos(th) * rr, z = Math.sin(th) * rr;
    let land = false;
    for (const b of blobs) {
      const ang = Math.acos(Math.max(-1, Math.min(1, x * b.c.x + y * b.c.y + z * b.c.z)));
      const wob = 1 + 0.32 * Math.sin(4.3 * x + b.ph) * Math.sin(5.1 * z - b.ph) + 0.18 * Math.sin(7 * y + b.ph * 2);
      if (ang < b.rad * wob) { land = true; break; }
    }
    if (land) out.push(x * r, y * r, z * r);
  }
  return new Float32Array(out);
}

/**
 * Radar in the XZ plane, as non-indexed triangles with a brightness (0..1) per vertex: a sweep wedge that fades from a
 * bright leading edge (at angle 0) to nothing `arc` radians behind it, a thin outer ring, an inner ring and 12 ticks.
 * The wedge is the only part that matters when it turns; the rings are static detail that turns with it.
 */
export function radarData(r = 1.15, { arc = Math.PI * 0.55, steps = 28, ticks = 12, ringSeg = 96 } = {}) {
  const pos = [], shade = [];
  const at = (a, rad) => [Math.cos(a) * rad, 0, Math.sin(a) * rad];
  const quad = (a0, a1, r0, r1, sh) => {                                      // a ring slice
    const p00 = at(a0, r0), p01 = at(a0, r1), p10 = at(a1, r0), p11 = at(a1, r1);
    pos.push(...p00, ...p01, ...p11, ...p00, ...p11, ...p10); shade.push(sh, sh, sh, sh, sh, sh);
  };
  for (let i = 0; i < steps; i++) {
    const s0 = 1 - i / steps, s1 = 1 - (i + 1) / steps;                       // head to tail
    const a0 = -(i / steps) * arc, a1 = -((i + 1) / steps) * arc;
    pos.push(0, 0, 0, ...at(a0, r), ...at(a1, r));
    shade.push(((s0 + s1) / 2) ** 2 * 0.25, s0 * s0 * 0.85, s1 * s1 * 0.85);
  }
  quad(-0.012, 0.0, 0, r, 1);                                                 // the leading edge: a hair line from the centre
  for (let i = 0; i < ringSeg; i++) {
    const a0 = (i / ringSeg) * TAU, a1 = ((i + 1) / ringSeg) * TAU;
    quad(a0, a1, r - 0.014, r, 0.5);
    quad(a0, a1, r * 0.6 - 0.008, r * 0.6, 0.2);
  }
  for (let k = 0; k < ticks; k++) { const a = (k / ticks) * TAU; quad(a - 0.006, a + 0.006, r - 0.09, r, 0.8); }
  return { positions: new Float32Array(pos), shade: new Float32Array(shade) };
}

/** '#rrggbb' to [r, g, b] in 0..1 (plain sRGB numbers: the globe shaders write them as they are). */
export function rgbOf(hex) {
  const n = parseInt(hex.replace('#', ''), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => v / 255);
}

// ───────────────────────── three.js wrappers (T is the three module; the caller owns what comes back) ─────────────────────────

const VIEW_FADE = `
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vec4 cv = modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0);                      // the globe's centre in view space
  float facing = dot(normalize(mv.xyz - cv.xyz), normalize(-mv.xyz));
  vFade = mix(uBack, 1.0, smoothstep(-0.12, 0.18, facing));                  // far side of the sphere dims to uBack`;

/** Additive line/triangle material with a per-vertex colour (`aCol`) and a dimmed far side (uBack = 1 turns that off). */
export function lineMaterial(T, { opacity = 1, back = 0.2 } = {}) {
  return new T.ShaderMaterial({
    uniforms: { uOpacity: { value: opacity }, uBack: { value: back } },
    vertexShader: `attribute vec3 aCol; uniform float uBack; varying vec3 vCol; varying float vFade;
      void main() { vCol = aCol; ${VIEW_FADE}
        gl_Position = projectionMatrix * mv; }`,
    fragmentShader: `uniform float uOpacity; varying vec3 vCol; varying float vFade;
      void main() { gl_FragColor = vec4(vCol, uOpacity * vFade); }`,
    transparent: true, blending: T.AdditiveBlending, depthWrite: false, side: T.DoubleSide, fog: false,
  });
}

/** Soft round points with a per-vertex colour (`aCol`) and size (`aSize`, world units); uScale = half the drawing-buffer height. */
export function pointMaterial(T, map, { opacity = 1, back = 0.2 } = {}) {
  return new T.ShaderMaterial({
    uniforms: { uMap: { value: map }, uOpacity: { value: opacity }, uBack: { value: back }, uScale: { value: 300 } },
    vertexShader: `attribute vec3 aCol; attribute float aSize; uniform float uBack; uniform float uScale; varying vec3 vCol; varying float vFade;
      void main() { vCol = aCol; ${VIEW_FADE}
        gl_PointSize = max(1.0, aSize * uScale / -mv.z);
        gl_Position = projectionMatrix * mv; }`,
    fragmentShader: `uniform sampler2D uMap; uniform float uOpacity; varying vec3 vCol; varying float vFade;
      void main() { float a = texture2D(uMap, gl_PointCoord).a; gl_FragColor = vec4(vCol, a * uOpacity * vFade); }`,
    transparent: true, blending: T.AdditiveBlending, depthWrite: false, fog: false,
  });
}

/** Per-vertex colour attribute: `rgb` scaled by each weight. */
function weighted(T, rgb, weights) {
  const a = new Float32Array(weights.length * 3);
  weights.forEach((w, i) => { a[i * 3] = rgb[0] * w; a[i * 3 + 1] = rgb[1] * w; a[i * 3 + 2] = rgb[2] * w; });
  return new T.BufferAttribute(a, 3);
}

export function graticuleGeometry(T, r, rgb) {
  const g = graticule(r);
  const geo = new T.BufferGeometry();
  geo.setAttribute('position', new T.BufferAttribute(g.positions, 3));
  geo.setAttribute('aCol', weighted(T, rgb, g.weights));
  return geo;
}

export function landGeometry(T, r, rgb) {
  const p = landPoints(r);
  const n = p.length / 3;
  const geo = new T.BufferGeometry();
  geo.setAttribute('position', new T.BufferAttribute(p, 3));
  geo.setAttribute('aCol', weighted(T, rgb, new Float32Array(n).fill(0.95)));
  geo.setAttribute('aSize', new T.BufferAttribute(new Float32Array(n).fill(0.1), 1));
  return geo;
}

export function radarGeometry(T, r, rgb) {
  const d = radarData(r);
  const geo = new T.BufferGeometry();
  geo.setAttribute('position', new T.BufferAttribute(d.positions, 3));
  geo.setAttribute('aCol', weighted(T, rgb, d.shade));
  return geo;
}

/** Room for `max` pings, two vertices each (a big soft halo and a small bright core); the caller fills them. */
export function pingGeometry(T, max) {
  const geo = new T.BufferGeometry();
  geo.setAttribute('position', new T.BufferAttribute(new Float32Array(max * 2 * 3), 3));
  geo.setAttribute('aCol', new T.BufferAttribute(new Float32Array(max * 2 * 3), 3));
  geo.setAttribute('aSize', new T.BufferAttribute(new Float32Array(max * 2), 1));
  geo.setDrawRange(0, 0);
  return geo;
}

/** Write the ping positions (halo at 2i, core at 2i+1) for the given agent ids; shows only those. */
export function placePings(geo, ids, r) {
  const p = geo.attributes.position.array;
  ids.forEach((id, i) => {
    const q = pingPosition(id, r);
    for (const k of [2 * i, 2 * i + 1]) { p[k * 3] = q.x; p[k * 3 + 1] = q.y; p[k * 3 + 2] = q.z; }
  });
  geo.attributes.position.needsUpdate = true;
  geo.setDrawRange(0, ids.length * 2);
}

/**
 * Ping look for one frame. `state`: 'working' (pulses), 'reported' (steady, smaller), 'speaking' (bright, large).
 * Returns { halo, core, haloSize, coreSize }: brightness multipliers and world sizes. `still` = no pulse (reduced motion).
 */
export function pingLook(state, t, phase, still) {
  const pulse = still ? 1 : 0.5 + 0.5 * Math.sin(t * 2.4 + phase);
  if (state === 'speaking') return { halo: 1, core: 1, haloSize: still ? 0.46 : 0.42 + 0.08 * pulse, coreSize: 0.13 };
  if (state === 'reported') return { halo: 0.45, core: 0.7, haloSize: 0.22, coreSize: 0.09 };
  return { halo: still ? 0.8 : 0.35 + 0.55 * pulse, core: 0.9, haloSize: still ? 0.34 : 0.26 + 0.12 * pulse, coreSize: 0.11 };
}
