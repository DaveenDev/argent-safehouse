// HD-3D scene style: the spy-toned palette, floor tones, light rig, camera limits and figure scale of render3d.js in its
// 'hd' detail, as pure data and functions (no three.js, no DOM, no imports) so Node tests can check what the renderer will
// show. The 2D renderer never reads this file. render3d.js imports it statically only because it is tiny and dependency-free.
// The plain 3D view (detail 'standard') keeps its own look and limits in render3d.js and never reads these values.
//
// Palette rule (same family as operatives.js PALETTE): charcoal, black, navy, slate, silver and restrained Argent gold,
// plus ONE cool teal that is used only for emissive trim and screens. Nothing else is bright.

/** Figures are drawn this much larger than their nominal size (figure3d.js stays 1.6 tall; the renderer scales the root). */
export const FIGURE_SCALE = 1.4;

/**
 * Camera limits per detail. Zoom 1 = the whole office in view (orthographic), so the zoom factor is the "distance" of an
 * orthographic camera. 'hd' zooms far enough to read a face: at zoomMax a head fills about a quarter to a third of the
 * viewport. The depth range of an orthographic camera does not depend on the zoom, so 'hd' tightens near/far around the
 * office (camera 120 units away, scene within about +-70) for better depth precision close up (no z-fighting of the floor
 * decals); 'standard' keeps the original 0.1 / 400.
 */
export const VIEW_LIMITS = Object.freeze({
  standard: Object.freeze({ zoomMin: 1, zoomMax: 2.5, pitchMin: 0.5, pitchMax: 1.3, near: 0.1, far: 400, camKey: 'argent.camera' }),
  hd: Object.freeze({ zoomMin: 1, zoomMax: 42, pitchMin: 0.2, pitchMax: 1.3, near: 10, far: 320, camKey: 'argent.camera.hd' }),
});
/** Close-up on a face: how much world height the viewport shows (a head is about 0.4 tall), and the camera tilt. */
export const FOCUS = Object.freeze({ viewHeight: 1.35, pitch: 0.3 });

/** The one cool accent: glowing trim, strips and monitors. */
export const TEAL = Object.freeze({ bright: '#3fe0cf', trim: '#2aa8a6', dim: '#1b6d70' });

/**
 * Scene colours of the HD-3D view, by role. render3d.js keeps the plain 3D view's colours under the same keys (STD_COL),
 * so one build routine serves both modes; a test checks the two tables have the same keys.
 */
export const COL = Object.freeze({
  base: '#15171b', wall: '#323a46', plinth: '#232a34', cap: '#9aa5b4', panel: '#3b4452', rail: '#1c1f24', mullion: '#8a94a2', glassPost: '#8a94a2',
  door: '#8a6d44', trunk: '#232a34',
  wood: '#7a6648', woodDark: '#4e4231', white: '#59616d', offwhite: '#4a525e', top: '#6f7885', tableSkin: '#a08a62',
  steel: '#8a94a2', dark: '#1c1f24', slot: '#15171b', chair: '#2f353f', seatB: '#34465f', stool: '#3d4b5e', chairBase: '#1c1f24', stand: '#3d4450',
  partition: '#3d4b5e', tableWood: '#8a7550', legGrey: '#8a94a2', monitor: '#1c1f24', keyboard: '#8a94a2',
  sofa: '#34465f', sofaDark: '#283649', beige: '#6a7384', beigeDark: '#566074', cushionLight: '#6a7384', planter: '#5e4d36', cabinet: '#6b5a40',
  pot: '#aeb5bf', gold: '#b08d57', goldLight: '#d2b373',
  sheet: '#aab2bd', ppTop: '#26405f', ppTopSkin: '#2e4a6e', ppLine: '#d5dae1', ppNet: '#aab2bd', rackBody: '#1c1f24', ledA: '#3fe0cf', ledB: '#d2b373',
  cushion: '#2a3a52', handle: '#aab2bd', islandBase: '#4a525e', islandTop: '#59616d', fruit: '#b08d57', seam: '#1c1f24', handleGold: '#b08d57',
  tvBody: '#1c1f24', tvScreen: '#1b6d70', elevLight: '#d2b373', elevSeam: '#3d4b5e', slatBack: '#4e4231', slat: '#7a6648',
  tPost: '#4e4231', tBack: '#6b5a40', tRing1: '#b08d57', tRing2: '#e6d5ab', tEye: '#d2b373', bbA: '#6b5a40', bbTop: '#4e4231', bbS1: '#b08d57', bbS2: '#8a7550',
  boardWood: '#4e4231', boardFace: '#1c1f24', recFront: '#4e4231', recSlat: '#7a6648',
  // pickleball court: a mid navy-slate surface (figures stay readable on it, see FLOOR), silver lines, charcoal net, pale-gold ball
  pbSurface: '#4d6084', pbKitchen: '#43557a', pbLine: '#aab2bd', pbNet: '#23262b', pbPost: '#8a94a2', pbBall: '#e6d5ab',
  leaves: Object.freeze(['#2f5b55', '#3b7068', '#264a47', '#4a8479']),
  sky: Object.freeze(['#222a38', '#1d2533', '#283243', '#242d3c']),   // skyline silhouettes beyond the windows
});

/** Monitor colour per activity (cyan-teal for work, gold for reading, silver for a briefing). */
export const SCREEN = Object.freeze({ terminal: '#3fe0cf', typing: '#7fcbe8', reading: '#e0c283', briefed: '#e8edf2', working: '#9fb0e8' });

/**
 * Floor tones per floor type: three tones, one per tile in a 4 x 4 patch (seams between the tiles). Every tone sits in a
 * narrow mid-value band on purpose: figures are either dark (relative luminance <= 0.04) or light (>= 0.33), so a mid
 * floor separates both. See contrast() and the tests.
 */
export const FLOOR = Object.freeze({
  carpet: Object.freeze(['#606a7a', '#5a6474', '#66707f']),
  carpet_dark: Object.freeze(['#556484', '#5b6a8a', '#5a6474']),
  wood: Object.freeze(['#6c6354', '#756b5a', '#706757']),
  rug: Object.freeze(['#586a8c', '#5b6a8a', '#556484']),
  marble: Object.freeze(['#66707f', '#5f6674', '#606a7a']),
});
export const FLOOR_SEAM = '#2a313b';

/** Relative luminance (WCAG) of a #rrggbb colour. */
export function luminance(hex) {
  const n = parseInt(String(hex).replace('#', ''), 16);
  const lin = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
}

/** WCAG contrast ratio between two colours, 1 (identical) to 21. */
export function contrast(a, b) {
  const x = luminance(a), y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

/** The lowest contrast a figure's torso colour may have against any floor tone (documented threshold, WCAG ratio). */
export const MIN_FIGURE_CONTRAST = 1.8;

/** Light rig per time-of-day mode. sun casts the shadows; rim and fill are shadowless and keep figure edges and faces readable. */
export const LIGHT = Object.freeze({
  day:    { sun: '#fff4e0', sunI: 2.0, sky: '#e8eef5', ground: '#8a909a', hemiI: 1.1, rim: '#bcd6ff', rimI: 0.8, fill: '#e8edf5', fillI: 1.0, glass: '#9fc4d6', op: 0.26 },
  golden: { sun: '#ffb27a', sunI: 1.6, sky: '#f3dccb', ground: '#6d6670', hemiI: 1.0, rim: '#b5c8e8', rimI: 0.8, fill: '#f0e4d8', fillI: 0.9, glass: '#d9b48f', op: 0.32 },
  night:  { sun: '#8fa6ff', sunI: 0.5, sky: '#cfd8ea', ground: '#555c6a', hemiI: 1.15, rim: '#a8c4ee', rimI: 1.0, fill: '#d4dcec', fillI: 1.0, glass: '#1d2a44', op: 0.55 },
});

/** Mode and sun direction (unit vector, from the scene toward the sun) for a local hour 0-24: low at the edges of the day. */
export function lightingAt(hr) {
  let mode = 'night';
  if (hr >= 7.5 && hr < 17) mode = 'day';
  else if ((hr >= 17 && hr < 19.5) || (hr >= 6 && hr < 7.5)) mode = 'golden';
  const dayT = Math.min(1, Math.max(0, (hr - 6) / 14));
  const az = Math.PI * (0.15 + 0.7 * dayT);
  const el = mode === 'night' ? 0.9 : 0.35 + Math.sin(dayT * Math.PI) * 0.75;
  const v = [Math.cos(az), Math.sin(el) * 1.4, Math.sin(az) * 0.6 + 0.4], n = Math.hypot(...v);
  return { mode, dir: v.map((c) => c / n), ...LIGHT[mode] };
}

const unit = (v) => { const n = Math.hypot(...v) || 1; return v.map((c) => c / n); };

/** Rim light direction (toward the light): from behind the figures as seen by the camera, a little to one side, above. cam = camera direction vector. */
export function rimDir(cam) {
  const h = unit([cam.x, 0, cam.z]);
  return unit([-h[0] * 0.8 - h[2] * 0.4, 0.6, -h[2] * 0.8 + h[0] * 0.4]);
}

/** Fill light direction: from the camera side, lower, so the faces turned to the camera are not left to the hemisphere light. */
export function fillDir(cam) {
  const h = unit([cam.x, 0, cam.z]);
  return unit([h[0] * 0.7 + h[2] * 0.3, 0.5, h[2] * 0.7 - h[0] * 0.3]);
}

/** Rough diffuse brightness of a surface with relative luminance `albedo` and unit normal n under a mode's rig (no shadows). */
export function litLuma(albedo, n, light, cam) {
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const lum = (c) => luminance(c);
  const t = 0.5 + 0.5 * n[1];
  const hemi = light.hemiI * (lum(light.ground) * (1 - t) + lum(light.sky) * t);
  const sun = light.sunI * Math.max(0, dot(n, light.dir)) * lum(light.sun);
  const rim = light.rimI * Math.max(0, dot(n, rimDir(cam))) * lum(light.rim);
  const fill = light.fillI * Math.max(0, dot(n, fillDir(cam))) * lum(light.fill);
  return albedo * (hemi + sun + rim + fill);
}
