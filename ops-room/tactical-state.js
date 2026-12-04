// Tactical Operations Room: the pure decisions (seating, who speaks, when to auto-enter).
// No DOM, no three.js, so it can be tested in Node. tactical.js draws what this decides.
import { codename, BUBBLE_MS } from './state.js';

// ───────────────────────── titles ─────────────────────────

export const SENIOR_TITLES = {
  forger: 'Sr. Programmer',
  counterintel: 'Sr. Security Officer',
  cartographer: 'Sr. Recon Analyst',
  sweeper: 'QA Lead',
  chameleon: 'Sr. Designer',
  tracker: 'Sr. Debugger',
};

/** Senior title for an operative type ('forger', 'plugin:forger'...). Unknown types: "Sr. <Codename>". */
export function seniorTitle(type) {
  const key = String(type || 'operative').split(':').pop().toLowerCase();
  return SENIOR_TITLES[key] ?? `Sr. ${codename(type)}`;
}

// ───────────────────────── aliases ─────────────────────────
// Two operatives with the same codename (two Forgers) get a short alias under it. It comes from the agent's id, so it
// stays the same for as long as that agent lives; it is only shown while the codename is shared.
export const ALIASES = ['Ash', 'Birch', 'Cedar', 'Dune', 'Ember', 'Fox', 'Gale', 'Hawk', 'Iris', 'Jade', 'Kite', 'Lynx',
  'Moss', 'Nova', 'Onyx', 'Pike', 'Quill', 'Raven', 'Sage', 'Thorn', 'Vale', 'Wren', 'Zephyr'];

function hashId(id) { let h = 5381; for (const ch of String(id)) h = (h * 33 + ch.charCodeAt(0)) >>> 0; return h; }

/** Map of agent id -> alias, only for members whose codename is shared with another member. The Handler never gets one. */
export function duplicateAliases(members) {
  const groups = new Map();
  for (const m of members) {
    if (m.kind === 'handler') continue;
    const k = String(m.type ?? m.name ?? '').split(':').pop().toLowerCase();
    groups.set(k, [...(groups.get(k) ?? []), m]);
  }
  const out = new Map(), used = new Set();
  for (const g of groups.values()) {
    if (g.length < 2) continue;
    for (const m of g) {
      let i = hashId(m.id) % ALIASES.length;
      for (let n = 0; n < ALIASES.length && used.has(ALIASES[i]); n++) i = (i + 1) % ALIASES.length;
      used.add(ALIASES[i]); out.set(m.id, ALIASES[i]);
    }
  }
  return out;
}

// ───────────────────────── seating ─────────────────────────
// Nine fixed slots on an arc round the back of the table (up to about 216 degrees, 9 o'clock round to 3 o'clock; the front stays clear for the camera and the YOU marker). Slot 0 (the middle, facing the camera) is the Handler;
// operatives take 1, 2, 3... which alternate right/left of it. A seat never moves while its owner stays.

export const MAX_SEATS = 9;
export const SLOT_STEP_DEG = 27;          // at SEAT_R this is about 2.2 units between neighbours: a little over one sprite width (2.1)

// Layout of the scene, shared with tactical.js and checked in tests (the orb must never hide the Handler's face).
export const SEAT_R = 4.6, SEAT_Y = 0.5;   // ring the agents stand on, and the height of their feet: lower and the table hides the legs from the camera (checked in the browser); there are no chairs
export const ORB_Y = 2.0, ORB_FOOT = 1.35; // orb centre height, and its visible footprint radius (rings + soft glow core)
export const PITCH0 = 0.66, CAM_FOV = 38, CAM_DIST_MIN = 15, CAM_AIM = { x: 0, y: 1.1, z: -0.3 };

// Seated sprite: 32x48 pixels, drawn upright (a vertical plane that only turns left/right, never tips back with the camera).
// Same world size as before (about 2 units wide), twice the pixels. `feet` is the pixel row of the seat; `headRow` the top of the hair.
export const SPRITE = { w: 32, h: 52, feet: 50, headRow: 10, px: 0.0625 };   // full body: legs and shoes under the torso, `feet` is the floor row
export const SPRITE_WORLD_W = SPRITE.w * SPRITE.px;                      // 2.0: seats are at least this far apart
export const SPRITE_HEAD_Y = SEAT_Y + (SPRITE.feet - SPRITE.headRow) * SPRITE.px;   // world height of the top of the head
export const SPRITE_HIT_HALF = 0.9;                                      // half width of the hover/click area, world units
export const SPRITE_FORWARD = 0.3;                                       // the plane stands this far in front of the seat point (towards the table)

/** Slot index -> angle in radians from the far side of the table (+ is to the viewer's right). */
export function slotAngle(slot) {
  const k = slot === 0 ? 0 : (slot % 2 === 1 ? (slot + 1) / 2 : -slot / 2);
  return (k * SLOT_STEP_DEG * Math.PI) / 180;
}

/** Where a seat is: x/z on a circle of `radius` around the table, and which way the sprite faces. */
export function seatPose(slot, radius) {
  const a = slotAngle(slot);
  const side = Math.abs(a) > (40 * Math.PI) / 180;
  return { x: Math.sin(a) * radius, z: -Math.cos(a) * radius, angle: a, face: side ? (a > 0 ? 'l' : 'r') : 'd' };
}

/** Where the upright sprite plane stands: on the chair, nudged towards the table so the backrest is always behind it. */
export function spriteSpot(slot, radius = SEAT_R) {
  const p = seatPose(slot, radius - SPRITE_FORWARD);
  return { x: p.x, z: p.z };
}

/** The hover/click rectangle of one agent on screen (CSS px): `half` px either side of the head, from above the name tag down to the feet. */
export function agentRect(head, foot, half, fs) { return { x0: head.x - half, x1: head.x + half, y0: head.y - fs * 3.2, y1: foot.y }; }
/** Is the point p ({x, y} or null) inside the rectangle r? */
export function inRect(p, r) { return !!p && p.x >= r.x0 && p.x <= r.x1 && p.y >= r.y0 && p.y <= r.y1; }

const wrapPi =(a) => { while (a > Math.PI) a -= 2 * Math.PI; while (a < -Math.PI) a += 2 * Math.PI; return a; };

/** Yaw (radians, about the vertical axis) that turns a plane towards the camera's horizontal direction. Never tilts. */
export function billboardYaw(px, pz, camX, camZ) { return Math.atan2(camX - px, camZ - pz); }

/**
 * Which way a sitter shows to the camera: it looks at the table centre, the plane turns to the camera.
 * 'd' = face to camera, 'l' / 'r' = profile (looking towards the viewer's left / right), 'u' = back of the head.
 */
export function faceToward(px, pz, camX, camZ) {
  const look = Math.atan2(-px, -pz);                          // the sitter looks at the table centre
  const delta = wrapPi(look - billboardYaw(px, pz, camX, camZ));
  const a = Math.abs(delta);
  if (a < (40 * Math.PI) / 180) return 'd';
  if (a > (125 * Math.PI) / 180) return 'u';
  return delta < 0 ? 'l' : 'r';
}

/**
 * Keep seats stable as people come and go.
 * `prev` is the previous Map(id -> slot); `members` is [{ id, kind }] (the Handler first).
 * Returns { seats: Map(id -> slot), overflow: n } where overflow counts operatives with no seat.
 */
export function assignSeats(prev, members) {
  const seats = new Map();
  const used = new Set();
  const ids = new Set(members.map((m) => m.id));
  for (const m of members) if (m.kind === 'handler') { seats.set(m.id, 0); used.add(0); }
  for (const m of members) {
    if (seats.has(m.id)) continue;
    const s = prev?.get(m.id);
    if (s != null && ids.has(m.id) && s > 0 && s < MAX_SEATS && !used.has(s)) { seats.set(m.id, s); used.add(s); }
  }
  let overflow = 0;
  for (const m of members) {
    if (seats.has(m.id)) continue;
    let s = 1;
    while (s < MAX_SEATS && used.has(s)) s++;
    if (s >= MAX_SEATS) { overflow++; continue; }
    seats.set(m.id, s); used.add(s);
  }
  return { seats, overflow };
}

// ───────────────────────── who speaks ─────────────────────────

/**
 * The member with the most recent bubble speaks. Members: [{ id, at, text }] with `at` = bubble time (0 = none).
 * Ties go to the earlier member (the Handler comes first, so it speaks when it briefs an operative).
 * `speaking` is false once the line is older than `holdMs`: the orb goes back to its idle hum.
 */
export function pickSpeaker(members, now, holdMs = BUBBLE_MS) {
  let best = null;
  for (const m of members) if (m.at > 0 && (!best || m.at > best.at)) best = m;
  if (!best) return { id: null, speaking: false, text: '' };
  return { id: best.id, speaking: now - best.at < holdMs, text: best.text ?? '' };
}

/** Which session to show: the last delegating Handler if it is still around, else the most recently active. */
export function pickSession(sessions, lastDelegating = null) {
  const ok = sessions.filter((s) => s.hasHandler !== false);          // a session without a Handler has nobody to talk to
  if (lastDelegating && ok.some((s) => s.id === lastDelegating)) return lastDelegating;
  let best = null;
  for (const s of ok) if (!best || s.lastAt > best.lastAt) best = s;
  return best?.id ?? null;
}

/** What the empty table says: waiting for a followed project's Handler, or the general "no Handler" line. */
export function emptyTableText(waitingFor = '') {
  return waitingFor ? `waiting for ${waitingFor}: its Handler has not started a session yet` : 'No Handler on duty. The orb is waiting for a session.';
}

/** The session to show now: keep the current one while it is alive with a Handler, else pick again. */
export function resolveFocus(focus, sessions, lastDelegating = null) {
  const cur = sessions.find((s) => s.id === focus);
  if (cur && cur.hasHandler !== false) return focus;
  return pickSession(sessions, lastDelegating);
}

// ───────────────────────── auto-enter ─────────────────────────

const AUTO_KEY = 'argent.tacticalAuto';

export function loadAutoEnter(storage = globalThis.localStorage) {
  try { const v = storage?.getItem(AUTO_KEY); return v === null || v === undefined ? true : v !== 'off'; } catch { return true; }
}
export function saveAutoEnter(on, storage = globalThis.localStorage) {
  try { storage?.setItem(AUTO_KEY, on ? 'on' : 'off'); } catch { /* private mode: fine */ }
}

const TASK = new Set(['Task', 'Agent']);
/** A Handler (not a subagent) launching a subagent. */
export const isDelegation = (ev) => ev?.event === 'PreToolUse' && TASK.has(ev.tool) && !ev.agent;

/**
 * Decides when the page should switch to the Tactical Operations Room on its own.
 * A "delegation" is one run of Task calls by a Handler: it ends at its next prompt, Stop, start or end.
 * If the user leaves the room by hand, the rest of that delegation does not pull them back; a new one may.
 */
export class AutoEnter {
  constructor(enabled = true) {
    this.enabled = enabled;
    this.inRoom = false;
    this.pinned = false;           // the user picked a session in the switcher (or is typing): stop following delegations
    this.pinnedSession = null;
    this.lastDelegating = null;
    this.episode = new Map();      // session -> delegation counter
    this.suppressed = new Map();   // session -> episode the user walked out of
  }

  #ep(s) { return this.episode.get(s) ?? 0; }

  /**
   * Feed every live Wire event. Returns { action: 'enter' | 'focus', session } or null. officeShown: Command is the page
   * on screen. An automatic entry only happens there; on another page the delegation is noted and nothing is queued.
   */
  onEvent(ev, { officeShown = true } = {}) {
    const s = ev?.session;
    if (!s) return null;
    if (['UserPromptSubmit', 'Stop', 'SessionStart', 'SessionEnd'].includes(ev.event)) {
      this.episode.set(s, this.#ep(s) + 1);
      this.suppressed.delete(s);
      if (ev.event === 'SessionEnd' && this.lastDelegating === s) this.lastDelegating = null;
      if (ev.event === 'SessionEnd' && this.pinnedSession === s) this.unpin();   // the pinned session is over: follow again
      return null;
    }
    if (!isDelegation(ev)) return null;
    this.lastDelegating = s;
    if (!this.enabled || this.suppressed.get(s) === this.#ep(s)) return null;
    if (this.inRoom) return this.pinned ? null : { action: 'focus', session: s };
    return officeShown ? { action: 'enter', session: s } : null;
  }

  entered() { this.inRoom = true; this.unpin(); }

  /** `manual` = the user left (button or Esc). Silences the delegation(s) that brought them here. */
  exited({ manual = false, session = null } = {}) {
    this.inRoom = false; this.unpin();
    if (!manual) return;
    for (const s of new Set([session, this.lastDelegating].filter(Boolean))) this.suppressed.set(s, this.#ep(s));
  }

  pin(session = null) { this.pinned = true; this.pinnedSession = session; }

  unpin() { this.pinned = false; this.pinnedSession = null; }
}
