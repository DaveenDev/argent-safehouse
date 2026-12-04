// Operative poses for the HD-3D view. Pure module: no three.js, no DOM (Node tests drive it with plain objects).
// poseOf(entity, ops, reduced) reads only fields that already exist (state, walking, chatter, away, ops.sitting) and
// returns a shared, frozen pose description: it never allocates and never invents activity.
// applyPose(joints, pose, t, phase) writes joint rotations (figure3d.js joints) and allocates nothing.
// Reduced motion: every pose is static (no walking, swinging, typing or breathing motion), but still distinct.
import { REVIEWS, GOT_IT } from './work-chat.js';

/** How long after a spoken line the figure keeps talking (the line itself stays up for CHATTER_MS = 6 s in render.js). */
export const TALK_MS = 6000;

/** kind -> redraw period in ms while animated (0 = never animates). Walking needs every frame, calm poses far fewer. */
export const PERIOD_MS = Object.freeze({ rest: 0, idle: 160, walk: 33, type: 66, read: 120, think: 120, talk: 66, collab: 66, play: 50 });

// the shared pose objects: POSES[kind][seated ? 1 : 0][reduced ? 1 : 0]
export const POSES = {};
for (const [kind, periodMs] of Object.entries(PERIOD_MS)) {
  POSES[kind] = Object.freeze([0, 1].map((seated) => Object.freeze([0, 1].map((reduced) => Object.freeze({
    kind, seated: !!seated, reduced: !!reduced, animated: !reduced && periodMs > 0, periodMs: reduced ? 0 : periodMs,
  })))));
}
Object.freeze(POSES);   // shared by every figure: nothing may change a pose in place

// Chatter lines that are a real handoff or review (work-chat.js: brief, got it, report, review). Sync lines are plain talk.
const COLLAB_TEXT = new Set([...REVIEWS, ...GOT_IT].map((l) => l[1]).concat('Report is ready'));
const isCollab = (c) => COLLAB_TEXT.has(c.text) || String(c.text).startsWith('Brief for ');

const TYPING = new Set(['typing', 'working', 'terminal', 'testing']);
const READING = new Set(['reading', 'vault']);
const THINKING = new Set(['briefed', 'briefing']);

/** The seated pose kind a work state calls for ('type', 'read' or 'think'), or null for plain sitting. Shared by poseOf and the Tactical room. */
export function seatedKindOf(state) {
  return TYPING.has(state) ? 'type' : READING.has(state) ? 'read' : THINKING.has(state) ? 'think' : null;
}

/** True while the entity is speaking: a work-chat line or a lounge-chat bubble (bubble.news) on a real agent, or the bubble of an ambient resident. */
function talking(e, now) {
  const line = e.kind === 'resident' ? e.bubble : (e.chatter || (e.bubble?.news ? e.bubble : null));
  if (!line || !now) return false;   // no line, or no clock to measure it against
  const age = now - line.at;
  return age > -2000 && age < TALK_MS;
}

/**
 * The pose of an entity right now, from existing fields only. `ops` supplies sitting(e) and the clock (ops.now, wall-clock
 * ms). `reduced` = prefers-reduced-motion: the pose is the same shape but static. Returns one of the shared POSES.
 */
export function poseOf(e, ops, reduced = false) {
  const r = reduced ? 1 : 0;
  if (!e) return POSES.idle[0][r];
  const seat = !e.walking && ops?.sitting?.(e) ? 1 : 0;
  if (e.away) return POSES.rest[seat][r];
  if (e.walking) return reduced ? POSES.idle[0][1] : POSES.walk[0][0];   // reduced motion: no walking animation
  if (talking(e, ops?.now ?? 0)) return POSES[e.kind !== 'resident' && e.chatter && isCollab(e.chatter) ? 'collab' : 'talk'][seat][r];
  const st = e.state;
  if (TYPING.has(st)) return seat ? POSES.type[1][r] : POSES.idle[0][r];
  if (READING.has(st)) return POSES.read[seat][r];
  if (THINKING.has(st)) return POSES.think[seat][r];
  if (st === 'play') return POSES.play[0][r];
  return POSES.idle[seat][r];
}

const rot = (j, x, y, z) => { if (j) { const r = j.rotation; if (r.set) r.set(x, y, z); else { r.x = x; r.y = y; r.z = z; } } };

/**
 * Write a pose onto a figure's joints at time t (seconds). `phase` (radians, per entity) keeps neighbours out of step.
 * Every joint is written on every call, so switching poses leaves nothing behind. No allocations.
 */
export function applyPose(J, pose, t, phase = 0) {
  const A = pose.animated ? 1 : 0, seated = pose.seated;
  const breath = A * Math.sin(t * 1.7 + phase);
  // defaults: standing, arms hanging a little away from the body
  let spX = 0.012 * breath, spY = 0, hdX = -0.008 * breath, hdY = 0;
  let shLx = 0, shRx = 0, shLz = 0.07, shRz = -0.07, elLx = -0.12, elRx = -0.12, wrLx = 0, wrRx = 0;
  let hipLx = 0, hipRx = 0, knLx = 0, knRx = 0, hipsY = 0, hipsBob = 0;

  switch (pose.kind === 'walk' && !pose.animated ? 'idle' : pose.kind) {   // a static walk is just standing
    case 'rest':   // away: head down, no motion at all
      hdX = 0.3; spX = 0.05;
      if (seated) { shLx = shRx = -0.3; elLx = elRx = -1.0; }
      break;
    case 'idle':
      hipsY = 0.012 * A * Math.sin(t * 0.6 + phase);
      if (seated) { shLx = shRx = -0.3; elLx = elRx = -1.0; }   // hands in the lap
      break;
    case 'walk': {
      const w = t * 13 + phase, s = Math.sin(w), c = Math.cos(w);
      hipLx = -0.55 * s; hipRx = 0.55 * s;
      knLx = 0.08 + 0.5 * Math.max(0, c); knRx = 0.08 + 0.5 * Math.max(0, -c);
      shLx = 0.5 * s; shRx = -0.5 * s;
      elLx = -0.3 - 0.15 * Math.max(0, -s); elRx = -0.3 - 0.15 * Math.max(0, s);
      spX = 0.05; spY = 0.1 * s; hipsY = -0.06 * s; hdY = -0.05 * s;
      hipsBob = -0.015 + 0.03 * Math.abs(c);
      break;
    }
    case 'type':   // seated at the desk: forearms forward over the keyboard, wrists tapping, a glance at the screen
      shLx = shRx = -0.5; shLz = 0.1; shRz = -0.1; elLx = elRx = -1.2;
      wrLx = -0.1 + 0.18 * A * Math.sin(t * 24 + phase); wrRx = -0.1 + 0.18 * A * Math.sin(t * 24 + phase + 1.7);
      spX = 0.09; hdX = 0.15 + 0.02 * A * Math.sin(t * 0.9 + phase); hdY = 0.05 * A * Math.sin(t * 0.5 + phase);
      break;
    case 'read':   // holding the prop (tablet, papers) up at the chest, reading with a slow nod
      shLx = -0.55; elLx = -1.5; wrLx = -0.2; shRx = -0.5; elRx = -1.4;
      spX = 0.05; hdX = 0.28 + 0.03 * A * Math.sin(t * 0.8 + phase); hdY = 0.03 * A * Math.sin(t * 0.4 + phase);
      break;
    case 'think':  // a pause: one hand to the chin, the other arm across, head tilting slightly
      shRx = -0.7; elRx = -2.0; wrRx = -0.3; shLx = -0.4; elLx = -1.3;
      hdX = 0.1; hdY = 0.18 * A * Math.sin(t * 0.5 + phase); spX = 0.03;
      break;
    case 'talk':   // subtle head and body motion; one hand gestures when standing, hands stay on the desk when seated
      hdY = 0.14 * A * Math.sin(t * 2.3 + phase); hdX = 0.02 + 0.06 * A * Math.sin(t * 3.1 + phase * 2); spY = 0.06 * A * Math.sin(t * 1.3 + phase);
      if (seated) { shLx = shRx = -0.5; elLx = elRx = -1.2; wrLx = wrRx = -0.1; spX = 0.06; }
      else { shRx = -0.45 + 0.12 * A * Math.sin(t * 2.6 + phase); elRx = -0.9 + 0.25 * A * Math.sin(t * 2.6 + phase + 1); }
      break;
    case 'collab': // a real handoff or review: nodding, a hand raised toward the other person
      hdY = 0.1 * A * Math.sin(t * 2 + phase); hdX = 0.05 + 0.1 * A * Math.sin(t * 2.8 + phase); spY = 0.08 * A * Math.sin(t * 1.3 + phase);
      if (seated) { shLx = -0.5; elLx = -1.2; shRx = -0.8 + 0.1 * A * Math.sin(t * 2.4 + phase); elRx = -0.9; spX = 0.06; }
      else { shRx = -0.85 + 0.15 * A * Math.sin(t * 2.4 + phase); elRx = -0.6 + 0.2 * A * Math.sin(t * 2.4 + phase + 1); shLx = -0.3; elLx = -0.5; }
      break;
    case 'play':   // ping-pong: the right arm swings the paddle
      shRx = -0.9 + 0.75 * A * Math.sin(t * 7 + phase); elRx = -0.7; spX = 0.12; spY = -0.25 * A * Math.sin(t * 7 + phase);
      hipLx = hipRx = -0.2; knLx = knRx = 0.25;
      break;
    default: break;
  }
  if (seated && pose.kind !== 'walk') { hipLx = hipRx = -1.5; knLx = knRx = 1.5; }   // thighs forward, shins down

  // hand props: only the paddle while playing; the held prop (tablet, folder) is put away when seated, except while reading
  const playing = pose.kind === 'play';
  const held = J.wristL?.userData?.held, paddle = J.wristR?.userData?.paddle;
  if (held) held.visible = !playing && (!seated || pose.kind === 'read');
  if (paddle) { paddle.visible = playing; paddle.scale.setScalar(playing ? 1 : 0); }   // scaled away too, so a hidden paddle never counts in a bounding box

  const hips = J.hips;
  if (hips) {
    rot(hips, 0, hipsY, 0);
    hips.position.y = (hips.userData?.restY ?? hips.position.y) + hipsBob;
  }
  rot(J.spine, spX, spY, 0);
  rot(J.neck, 0, 0, 0);
  rot(J.head, hdX, hdY, 0);
  rot(J.shoulderL, shLx, 0, shLz); rot(J.shoulderR, shRx, 0, shRz);
  rot(J.elbowL, elLx, 0, 0); rot(J.elbowR, elRx, 0, 0);
  rot(J.wristL, wrLx, 0, 0); rot(J.wristR, wrRx, 0, 0);
  rot(J.hipL, hipLx, 0, 0); rot(J.hipR, hipRx, 0, 0);
  rot(J.kneeL, knLx, 0, 0); rot(J.kneeR, knRx, 0, 0);
  rot(J.ankleL, 0, 0, 0); rot(J.ankleR, 0, 0, 0);
}
