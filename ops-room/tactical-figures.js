// Tactical Operations Room in HD-3D: the pure decisions for drawing the seated agents as the low-poly operative figures
// (figure3d.js) instead of the pixel sprites. No three.js and no DOM here, so Node tests can check seat, pose, yaw, height
// and the spy palette; tactical.js only applies them. Loaded lazily with the figure code, only for detail 'hd'.
//
// The seam in tactical.js is one choice keyed on detail: 'standard' (2D and 3D views) keeps the sprites, 'hd' (HD-3D) uses this.
// There are no chairs (the boss removed them): a figure sits in the sitting pose with its feet on SEAT_Y, like the sprites.
import { SEAT_Y, SPRITE_HIT_HALF, seatPose, slotAngle } from './tactical-state.js';
import { POSES, seatedKindOf } from './pose.js';
import { LIGHT, fillDir, rimDir } from './scene-style.js';

/** Figures are built about 1.6 tall (figure3d.js) and drawn this much larger: a seated one is about as tall as the sprite was. */
export const FIG_SCALE = 2.0;
/** Radius of the ring the figures sit on (the table edge is 3.4): knees end up at the table edge, neighbours stay about 2 apart. */
export const FIG_R = 4.3;
/** Half width of the hover/click area in world units: the same as the sprite's, so hits feel the same in both. */
export const FIG_HIT_HALF = SPRITE_HIT_HALF;

// Measured from figure3d.js: with the sitting pose (pose.js: hips at -1.5, knees at +1.5) the soles are PELVIS_TO_SOLE * k below
// the hips joint, and the hips joint is HIP_Y * k above the figure's feet in its standing build (k = height / 1.6).
const NOMINAL = 1.6, HIP_Y = 0.78, PELVIS_TO_SOLE = 0.4455;

/** Where the seat of a slot is: x/z on the figure ring. */
export function figureSpot(slot) { const p = seatPose(slot, FIG_R); return { x: p.x, z: p.z }; }

/** Yaw (radians, +Z forward figure) that turns a sitter to look at the table centre. The middle seat (the Handler) faces the camera. */
export function figureYaw(slot) { return -slotAngle(slot); }

/** Height of the root (the figure's standing origin) that puts the soles of a seated figure of `height` on SEAT_Y. */
export function seatedRootY(height, scale = FIG_SCALE) { return SEAT_Y + (PELVIS_TO_SOLE - HIP_Y) * (height / NOMINAL) * scale; }

/** World height of the top of a seated figure's head (its own `height`, scaled): where the name tag and bubbles anchor. */
export function seatedHeadY(height, scale = FIG_SCALE) { return seatedRootY(height, scale) + height * scale; }

/**
 * The shared pose of a seated agent: talking while it has the floor, else by its work state (typing, reading, thinking), else
 * plain sitting. Always a frozen POSES entry (never allocates, never changed in place). Reduced motion gives the static version.
 */
export function tablePose(e, speaking = false, reduced = false) {
  const r = reduced ? 1 : 0;
  if (speaking) return POSES.talk[1][r];
  return POSES[seatedKindOf(e?.state) ?? 'idle'][1][r];
}

/** The scene colours of the room in HD-3D: charcoal, navy, slate, silver and restrained gold (no bright colours, no cyan). */
export const HD_LOOK = Object.freeze({
  deep: '#0d1118',                                        // clear colour and fog
  gridBg: '#0d1118', gridEdge: '#2a313b', gridLine: '#1c2230',
  wallBg: '#161c27', wallRgb: '154,178,207',              // steelBlue panels, drawn thin
  titleFill: '#0d1118', title: '#b4bac4', titleFrame: '#b08d57', wallStrip: '#232a34',
  tableBody: '#2b2f36', puck: '#1c1f24',
  top: '#3a424e', grain: 'rgba(15,18,24,0.3)', sheenHi: 'rgba(210,220,235,0.14)',   // table top: graphite
});

/** Light rig of the room: a dark room, so the night rig of the office with faces filled from the camera side (see lightDirs). */
export const HD_LIGHT = Object.freeze({
  sky: LIGHT.night.sky, ground: LIGHT.night.ground, hemiI: LIGHT.night.hemiI,
  fill: LIGHT.night.fill, fillI: LIGHT.night.fillI, rim: LIGHT.night.rim, rimI: LIGHT.night.rimI,
});

/** Fill and rim light directions (unit vectors toward the light) for a camera at `cam` looking at `aim`, so faces stay lit while orbiting. */
export function lightDirs(cam, aim) {
  const v = { x: cam.x - aim.x, z: cam.z - aim.z };
  return { fill: fillDir(v), rim: rimDir(v) };
}
