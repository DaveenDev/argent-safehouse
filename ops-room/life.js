// Office life: seven off-duty residents who keep the office alive while no real agent is working.
// DOM-free (Node tests drive it on a simulated clock, like range.js and news.js).
//
// The residents are NOT entities of the Ops state: they live in `life.list`, never in `ops.ents`, the Roster, the
// Kanban, the Wire ticker, the Clearance count or the stage aria-label. They never call `ops.note` or `onSpawn`.
// The renderers draw them next to the real agents with `drawAgent`; all their chatter is canvas text (decorative).
//
// Gate: they are present only while the office is idle (see isIdle). Real agents always win: a scene whose spot a
// real agent takes is abandoned, and when real work starts every resident walks to the entrance and fades out.
// prefers-reduced-motion: no walking, no fading, no ball animation: residents are placed on their scene spots.
import { scriptFor, castTalk, StoryMemory, KEEP_FOR_AGENTS, ROLES } from './news.js';

export const STORE_KEY = 'argent.life';
export const COUNT = 7;
export const TALK_MAX = 25;               // limit of the small-talk and template quips (Wire-written talk lines are longer: see news.js TALK_LINE_MAX)
export const APPEAR_AFTER_MS = 6000;      // the office must stay idle this long (on top of the Range idle threshold)
export const DWELL_MIN_MS = 20_000;
export const DWELL_MAX_MS = 60_000;
const GATHER_MAX_MS = 45_000;
const HUDDLE_EVERY_MS = 100_000;
const PICKLE_EVERY_MS = 120_000;          // a 2v2 game needs 4 free residents: after this long the pairs wait for it too
const SPEED = 2.6;                        // tiles per second: calmer than the real agents (5)
const FADE_S = 0.6;

/** Seven fixed residents: generic names, tones taken from the existing agent palette, no real roles. */
export const RESIDENTS = [
  { name: 'Ada', tone: 'cartographer' }, { name: 'Bo', tone: 'sweeper' }, { name: 'Cy', tone: 'courier' },
  { name: 'Di', tone: 'chameleon' }, { name: 'Eli', tone: 'tracker' }, { name: 'Flo', tone: 'explore' }, { name: 'Gus', tone: 'plan' },
];

// Office small talk: [icon, text] lines (text at most TALK_MAX characters). Line i is spoken by participant i % n.
export const TALK = {
  coffee: [
    [['☕', 'Fresh pot is ready'], ['😮', 'You are a lifesaver'], ['☕', 'Strong stuff today'], ['🙂', 'Needed that']],
    [['☕', 'Oat milk or regular?'], ['🙂', 'Regular, I am boring'], ['😄', 'Nothing wrong with it'], ['☕', 'Cheers']],
    [['😴', 'Is it Friday yet?'], ['😅', 'Not even close'], ['☕', 'Then I need two cups'], ['😄', 'Make that three']],
    [['☕', 'The machine is smug'], ['😂', 'It knows our secrets'], ['🙂', 'Same time tomorrow?']],
  ],
  chat: [
    [['🌤️', 'Nice light today'], ['🙂', 'The plants approve'], ['🌿', 'They grew again'], ['😄', 'Spooky']],
    [['📬', 'Quiet morning'], ['🙂', 'I will take it'], ['🤫', 'Do not jinx it']],
    [['🎧', 'Any good playlists?'], ['🎵', 'Lo-fi, always lo-fi'], ['👍', 'Send it over']],
    [['🍜', 'Lunch plans?'], ['🍜', 'Noodles, obviously'], ['😋', 'I am in']],
  ],
  huddle: [
    [['📌', 'Quick sync, everyone'], ['👍', 'Go ahead'], ['📋', 'Lunch at noon?'], ['🙌', 'Count me in']],
    [['💡', 'Idea for Friday'], ['🤔', 'Go on'], ['🎲', 'A game tournament'], ['😄', 'I call winner']],
    [['📣', 'Stand-up time'], ['😅', 'Nothing to report'], ['👏', 'Best kind of update']],
    [['🪴', 'Who waters the plants?'], ['🙋', 'I did on Monday'], ['😄', 'Rota, then'], ['👍', 'Agreed']],
  ],
};
export const PLAY_TALK = [['🏓', 'Nice shot!'], ['😅', 'Lucky one'], ['🏓', 'Rematch?'], ['😄', 'Point to me'], ['🙌', 'Great rally'], ['😮', 'Whoa, that spin']];

/**
 * Is the office idle? Idle = no session had an event within `idleAfterMs` (the Range threshold) and nothing waits
 * at the Clearance Desk. Zero sessions is idle.
 */
export function isIdle(ops, now, idleAfterMs) {
  for (const s of ops.sessions.values()) if (now - s.lastAt <= idleAfterMs) return false;
  for (const e of ops.ents.values()) if (e.state === 'clearance' && !e.leaving) return false;
  return true;
}

/** The saved choice: on unless the human turned it off. */
export function loadLifeEnabled(storage = defaultStorage()) {
  try { return storage?.getItem(STORE_KEY) !== '0'; } catch { return true; }
}
function defaultStorage() { try { return typeof localStorage !== 'undefined' ? localStorage : null; } catch { return null; } }

/** Small seeded generator (mulberry32): same seed, same office. */
export function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const clip = (s) => { const t = String(s ?? ''); return t.length > TALK_MAX ? `${t.slice(0, TALK_MAX - 1).trimEnd()}…` : t; };

/**
 * The pickleball rally over the net, shared by the Court (court.js, 1v1 between real agents) and the 2v2 resident scene: the
 * ball in tile units {x, y, h} written into `out`, h = height above the court surface. `rect` is the court furniture
 * {x, y, w, h}; the ball flies between the baseline players (1.5 tiles inside each end) and clears the net at mid-court.
 * A pure function of the clock `t` (seconds). `calm` (reduced motion): the ball holds still beside the net.
 */
export function rallyBall(out, rect, t, calm, players = 2) {
  const cx = rect.x + rect.w / 2, cy = rect.y + rect.h / 2;
  if (calm) { out.x = cx - 1.3; out.y = cy; out.h = 0.2; return out; }
  const x0 = rect.x + 1.5, x1 = rect.x + rect.w - 1.5;
  const p = (t * 0.7) % 2, tri = p < 1 ? p : 2 - p;   // one crossing about every 1.4 s
  out.x = x0 + tri * (x1 - x0);
  out.y = cy + (players > 2 ? 0.9 : 0.5) * Math.sin(t * 1.3);   // doubles spread wider
  out.h = 0.15 + 0.55 * Math.sin(tri * Math.PI);
  return out;
}

// scene types: how many residents, how many may run at once, and how often it is picked
const TYPES = [
  { id: 'coffee', need: 2, cap: 2, w: 3 }, { id: 'news', need: 2, cap: 1, w: 3 }, { id: 'play', need: 2, cap: 1, w: 3 },
  { id: 'pickle', need: 4, cap: 1, w: 3 },
  { id: 'huddle', need: 3, cap: 1, w: 2 }, { id: 'sit', need: 1, cap: 1, w: 1 }, { id: 'wander', need: 1, cap: 1, w: 1 },
];
// spot groups: [kind, [indices that form one group]]
const PAIRS = { coffee: ['coffee', [[0, 1], [2, 3]]], news: ['lounge', [[0, 2], [3, 1]]], play: ['play', [[0, 1]]], pickle: ['pickle_2v2', [[0, 1, 2, 3]]] };
// the two ball games share one ball: only one of them runs at a time
const BALL_GAMES = new Set(['play', 'pickle']);
const SIT_KINDS = ['lounge', 'touchdown', 'lab'];
const WANDER_KINDS = ['huddle', 'coffee'];

export class Life {
  /**
   * world, ops: the Ops room (ops is only READ). Options: seed (number) or rng; calm () => reduced motion;
   * idleAfterMs () => Range idle threshold; stories () => news stories for chats (may be empty); enabled, storage, force.
   */
  constructor(world, ops, {
    seed = Date.now(), rng, calm = () => false, idleAfterMs = () => 20_000, stories = () => [], enabled, storage,
    force = false, count = COUNT, appearAfterMs = APPEAR_AFTER_MS, memory = new StoryMemory(),
  } = {}) {
    this.world = world; this.ops = ops;
    this.rng = rng ?? seeded(seed);
    this.calm = calm; this.idleAfterMs = idleAfterMs; this.stories = stories;
    this.storage = storage === undefined ? defaultStorage() : storage;
    this.enabled = enabled ?? loadLifeEnabled(this.storage);
    this.force = force;                 // preview: ignore the idle gate (?life=on)
    this.count = Math.min(count, RESIDENTS.length);
    this.appearAfterMs = appearAfterMs;

    this.all = RESIDENTS.map((r, i) => ({
      id: `r${i + 1}`, kind: 'resident', type: `staff:${r.tone}`, name: r.name, session: 'life', ambient: true,
      x: 0, y: 0, dx: 0, face: 'd', path: [], goal: null, walking: false, state: 'idle', bubble: null, cup: false, alpha: 0,
      mode: 'out', exiting: false, leaveAt: 0, scene: null, spot: null, restUntil: 0, held: false,
    }));
    this.list = [];                     // the residents on the floor now (renderers read this)
    this.byId = new Map();
    this.taken = new Map();             // spot id -> resident id (our own reservations; ops.taken is only read)
    this.scenes = [];
    this.idleSince = null;
    this.nextSpawnAt = 0;
    this.nextPlanAt = 0;
    this.lastHuddleAt = 0;              // a huddle needs 3 free residents: after HUDDLE_EVERY_MS the pairs wait for it
    this.lastPickleAt = 0;              // pickleball 2v2 needs 4: the same fairness rule with PICKLE_EVERY_MS
    this.now = 0;
    this.memory = memory;               // news stories already told (6 h), shared with the Lounge chat
    this.started = {};                  // scene type -> count (tests, debugging)
    this.pingpong = world.map.furniture.find((f) => f.type === 'pingpong') ?? null;
    this.pickleball = world.map.furniture.find((f) => f.type === 'pickleball') ?? null;   // the court room (court.js): 2v2 while idle
    this._ball = { x: 0, y: 0, h: 0 };
    this._cball = { x: 0, y: 0, h: 0 };
  }

  /** Switch on or off (the checkbox). Off removes everybody at once. */
  setEnabled(on) {
    on = !!on;
    if (on === this.enabled) return;
    this.enabled = on;
    try { this.storage?.setItem(STORE_KEY, on ? '1' : '0'); } catch { /* private mode: fine */ }
    if (!on) this.#clear();
  }

  // ───────────────────────────── the frame ─────────────────────────────

  update(dt, now) {
    this.now = now;
    if (!this.enabled) { if (this.list.length) this.#clear(); return; }
    const idle = this.force || isIdle(this.ops, now, this.idleAfterMs());
    this.idleSince = idle ? (this.idleSince ?? now) : null;
    if (!idle) this.#dismiss(now);
    else if (this.force || now - this.idleSince >= this.appearAfterMs) {
      this.#arrive(now);
      if (now >= this.nextPlanAt) this.#plan(now);
    }
    this.#tickScenes(now);
    for (let i = this.list.length - 1; i >= 0; i--) this.#move(this.list[i], dt, now);
  }

  /** Residents free to join a lounge chat: on the floor, settled, in no scene and not already held. */
  idleResidents() {
    return this.list.filter((r) => r.mode === 'in' && !r.scene && !r.held && !r.walking && r.alpha >= 1);
  }

  /** A resident stands still while it talks to someone (the lounge chat): no scene is planned for it. */
  hold(id) { const r = this.byId.get(id); if (r) r.held = true; }
  release(id) { const r = this.byId.get(id); if (r) { r.held = false; r.restUntil = Math.max(r.restUntil, this.now + 1500); } }

  /**
   * Send one resident to stand next to `target` (a real agent waiting for someone to talk to), so a lounge chat can form.
   * Prefers a resident that is in no scene, then one that is alone, then any (its scene is abandoned). The resident is
   * held (no new scene) until `release`. Returns it, or null when nobody can come or there is no free tile near the target.
   */
  summon(target, now) {
    if (!this.enabled) return null;
    const rank = (r) => (!r.scene ? 0 : r.scene.rs.length === 1 ? 1 : r.scene.phase === 'gather' ? 2 : 3);
    const cands = this.list.filter((r) => r.mode === 'in' && !r.exiting && !r.held).sort((a, b) => rank(a) - rank(b));
    for (const r of cands) {
      const tile = this.#standNear(target, r);
      if (!tile) continue;
      if (r.scene) this.#end(r.scene, now, true);
      this.#unspot(r);
      r.held = true; r.cup = false; r.bubble = null; r.state = 'idle';
      this.#walkTo(r, tile);
      return r;
    }
    return null;
  }

  /** A free walkable tile within 3 tiles of `target` that `r` can reach: nearest first, not on anyone, on a taken spot or on a court spot. */
  #standNear(target, r) {
    const w = this.world, cx = Math.round(target.x), cy = Math.round(target.y);
    const used = new Set();
    for (const e of [...this.ops.ents.values(), ...this.list]) if (e !== r) used.add(`${Math.round(e.x)},${Math.round(e.y)}`);
    for (const s of Object.values(w.spots).flat()) if (this.taken.has(s.id) || this.ops.taken.has(s.id)) used.add(`${s.x},${s.y}`);
    for (const s of [...(w.spots.pickle_1v1 ?? []), ...(w.spots.pickle_2v2 ?? [])]) used.add(`${s.x},${s.y}`);   // the court spots stay free for a match, taken or not
    const cand = [];
    for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) {
      const x = cx + dx, y = cy + dy, d = Math.hypot(dx, dy);
      if (d < 1 || d > 3 || !w.walkable(x, y) || used.has(`${x},${y}`)) continue;
      cand.push({ x, y, d });
    }
    cand.sort((a, b) => a.d - b.d || Math.hypot(a.x - r.x, a.y - r.y) - Math.hypot(b.x - r.x, b.y - r.y));
    for (const c of cand) {
      if (w.path({ x: r.x, y: r.y }, c) === null) continue;
      const ddx = target.x - c.x, ddy = target.y - c.y;
      const face = Math.abs(ddx) >= Math.abs(ddy) ? (ddx >= 0 ? 'r' : 'l') : (ddy >= 0 ? 'd' : 'u');
      return { id: `meet:${r.id}`, kind: 'meet', x: c.x, y: c.y, dx: 0, face };
    }
    return null;
  }

  /** The ping-pong ball in tile units {x, y, h} (reused object), or null when nobody is playing. */
  ball(t) {
    const f = this.pingpong;
    if (!f) return null;
    let playing = false;
    for (let i = 0; i < this.scenes.length; i++) if (this.scenes[i].type === 'play' && this.scenes[i].phase === 'act') playing = true;
    if (!playing) return null;
    const b = this._ball, x0 = f.x + 0.3, x1 = f.x + (f.w ?? 1) - 0.3, cy = f.y + (f.h ?? 1) / 2;
    if (this.calm()) { b.x = (x0 + x1) / 2; b.y = cy; b.h = 0.1; return b; }
    const p = (t * 0.9) % 2, tri = p < 1 ? p : 2 - p;
    b.x = x0 + tri * (x1 - x0); b.y = cy + 0.12 * Math.sin(t * 3); b.h = 0.1 + 0.3 * Math.sin(tri * Math.PI);
    return b;
  }

  /** The pickleball in tile units {x, y, h} (reused object) while the residents play 2v2, else null. The Court (court.js) adds its own 1v1 ball. */
  courtBall(t) {
    const f = this.pickleball;
    if (!f) return null;
    for (let i = 0; i < this.scenes.length; i++) if (this.scenes[i].type === 'pickle' && this.scenes[i].phase === 'act') return rallyBall(this._cball, f, t, this.calm(), 4);
    return null;
  }

  /** 2D: the ball and its shadow, in map pixels (the renderer passes its 16 px tile). */
  drawWorld(g, t, T = 16) {
    const b = this.ball(t);
    if (!b) return;
    g.fillStyle = 'rgba(0,0,0,0.25)'; g.fillRect(Math.round(b.x * T) - 1, Math.round(b.y * T), 3, 1);
    g.fillStyle = '#ffffff'; g.fillRect(Math.round(b.x * T) - 1, Math.round(b.y * T - b.h * T) - 1, 2, 2);
  }

  // ───────────────────────────── arriving and leaving ─────────────────────────────

  #arrive(now) {
    const door = this.world.spots.entrance ?? [];
    while (this.list.length < this.count && now >= this.nextSpawnAt) {
      const r = this.all.find((x) => !this.byId.has(x.id));
      if (!r) break;
      const d = door[this.all.indexOf(r) % Math.max(1, door.length)] ?? { x: 3, y: 22, face: 'd' };
      Object.assign(r, {
        mode: 'in', exiting: false, alpha: this.calm() ? 1 : 0, scene: null, spot: null, state: 'idle', cup: false, bubble: null,
        x: d.x, y: d.y, dx: d.dx ?? 0, face: d.face ?? 'd', path: [], goal: d, walking: false, restUntil: now + 400,
      });
      if (!this.list.length) this.lastHuddleAt = this.lastPickleAt = now;
      this.list.push(r); this.byId.set(r.id, r);
      this.#park(r);
      this.nextSpawnAt = this.calm() ? now : now + 1200 + this.rng() * 1500;
    }
  }

  /** A resident with no scene waits on a free sit or wander spot, never on the entrance tiles. */
  #park(r) {
    const spots = [...this.#groups('sit', 1), ...this.#groups('wander', 1)].map((g) => g[0]);
    if (!spots.length) return;
    const s = spots[Math.floor(this.rng() * spots.length)];
    r.spot = s; this.taken.set(s.id, r.id);
    this.#walkTo(r, s);
  }

  /** Real activity: abandon every scene, then each resident leaves in turn (staggered). */
  #dismiss(now) {
    if (!this.list.length) return;
    while (this.scenes.length) this.#end(this.scenes[0], now, true);
    this.list.forEach((r, i) => { if (r.mode !== 'leaving') { r.mode = 'leaving'; r.leaveAt = now + i * 300; r.bubble = null; } });
  }

  #remove(r) {
    const i = this.list.indexOf(r);
    if (i >= 0) this.list.splice(i, 1);
    this.byId.delete(r.id);
    this.#unspot(r);
    Object.assign(r, { mode: 'out', alpha: 0, scene: null, held: false, bubble: null, cup: false, state: 'idle', walking: false, path: [] });
  }

  #clear() {
    this.scenes.length = 0;
    for (const r of [...this.list]) this.#remove(r);
    this.taken.clear();
    this.idleSince = null;
  }

  // ───────────────────────────── movement ─────────────────────────────

  #place(r, spot) {
    r.x = spot.x; r.y = spot.y; r.dx = spot.dx ?? 0; r.face = spot.face ?? r.face; r.path = []; r.goal = spot; r.walking = false;
  }

  #walkTo(r, spot) {
    r.goal = spot;
    if (this.calm()) { this.#place(r, spot); return; }
    const p = this.world.path({ x: r.x, y: r.y }, spot);
    if (p === null) { this.#place(r, spot); return; }
    r.path = p;
    r.walking = p.length > 0;
    if (!r.walking) r.face = spot.face ?? r.face;
  }

  #move(r, dt, now) {
    if (r.mode === 'leaving') {
      if (now < r.leaveAt) { this.#step(r, dt); return; }
      if (!r.exiting) {
        r.exiting = true; r.cup = false; r.state = 'idle'; r.bubble = null; this.#unspot(r);
        const door = this.world.spots.entrance ?? [];
        const d = door[this.all.indexOf(r) % Math.max(1, door.length)];
        if (this.calm() || !d) { this.#remove(r); return; }
        this.#walkTo(r, d);
      }
      this.#step(r, dt);
      if (!r.walking) { r.alpha -= dt / FADE_S; if (r.alpha <= 0) this.#remove(r); }
      return;
    }
    if (r.alpha < 1) r.alpha = Math.min(1, r.alpha + dt / FADE_S);
    this.#step(r, dt);
  }

  #step(r, dt) {
    if (!r.walking) return;
    if (this.calm() && r.goal) { this.#place(r, r.goal); return; }   // reduced motion switched on mid-walk: stop walking
    let budget = SPEED * dt;
    while (budget > 0 && r.path.length) {
      const n = r.path[0], ddx = n.x - r.x, ddy = n.y - r.y, d = Math.hypot(ddx, ddy);
      if (Math.abs(ddx) > Math.abs(ddy)) r.face = ddx > 0 ? 'r' : 'l';
      else if (ddy !== 0) r.face = ddy > 0 ? 'd' : 'u';
      if (d <= budget) { r.x = n.x; r.y = n.y; budget -= d; r.path.shift(); }
      else { r.x += (ddx / d) * budget; r.y += (ddy / d) * budget; budget = 0; }
    }
    const tdx = r.goal?.dx ?? 0;
    r.dx += Math.sign(tdx - r.dx) * Math.min(Math.abs(tdx - r.dx), dt * 2);
    if (!r.path.length) { r.walking = false; r.dx = tdx; if (r.goal?.face) r.face = r.goal.face; }
  }

  // ───────────────────────────── scenes ─────────────────────────────

  #isFree(s) { return !this.taken.has(s.id) && !this.ops.taken.has(s.id); }

  #unspot(r) {
    if (r.spot && this.taken.get(r.spot.id) === r.id) this.taken.delete(r.spot.id);
    r.spot = null;
  }

  /** Candidate spot groups for a scene type: every group has all its spots free. */
  #groups(type, n) {
    const sp = this.world.spots;
    if (PAIRS[type]) {
      const [kind, idx] = PAIRS[type];
      return idx.map((g) => g.map((i) => sp[kind]?.[i])).filter((g) => g.every((s) => s && this.#isFree(s)));
    }
    if (type === 'huddle') {
      const free = (sp.huddle ?? []).filter((s) => this.#isFree(s));
      return free.length >= n ? [free.slice(0, n)] : [];
    }
    const kinds = type === 'sit' ? SIT_KINDS : WANDER_KINDS;
    return kinds.flatMap((k) => sp[k] ?? []).filter((s) => this.#isFree(s)).map((s) => [s]);
  }

  #plan(now) {
    this.nextPlanAt = now + 800 + this.rng() * 1200;
    const free = this.list.filter((r) => r.mode === 'in' && !r.scene && !r.held && !r.walking && now >= r.restUntil && r.alpha >= 1);
    if (!free.length) return;
    const calm = this.calm();
    const loners = this.scenes.filter((s) => s.rs.length === 1).length;   // one resident at a time sits or wanders alone
    // fairness: pairs would keep everybody busy and a huddle (3 free at once) would starve, so after a while they wait for it
    const huddleDue = now - this.lastHuddleAt > HUDDLE_EVERY_MS && !this.scenes.some((s) => s.type === 'huddle');
    const canPickle = this.count >= 4 && !!this.pickleball && (this.world.spots.pickle_2v2?.length ?? 0) >= 4;   // no court on the map: nothing waits for a game
    const pickleDue = canPickle && !huddleDue && now - this.lastPickleAt > PICKLE_EVERY_MS && !this.scenes.some((s) => s.type === 'pickle');
    const ballGame = this.scenes.find((s) => BALL_GAMES.has(s.type))?.type;   // one ball: ping-pong and pickleball never run together
    let cands = TYPES.filter((t) => t.need <= free.length && !(calm && t.id === 'wander') && !(t.need === 1 && loners >= 1) &&
      !(BALL_GAMES.has(t.id) && ballGame && ballGame !== t.id) &&
      !(huddleDue && t.id !== 'huddle' && free.length - t.need < 3) && !(pickleDue && t.id !== 'pickle' && free.length - t.need < 4) &&
      this.scenes.filter((s) => s.type === t.id).length < t.cap);
    if (huddleDue && cands.some((t) => t.id === 'huddle')) cands = cands.filter((t) => t.id === 'huddle');
    else if (pickleDue && cands.some((t) => t.id === 'pickle')) cands = cands.filter((t) => t.id === 'pickle');
    while (cands.length) {
      const total = cands.reduce((a, t) => a + t.w, 0);
      let pick = this.rng() * total, t = cands[0];
      for (const c of cands) { pick -= c.w; if (pick < 0) { t = c; break; } }
      const n = t.id === 'huddle' && free.length >= 4 && this.rng() < 0.4 ? 4 : t.need;
      const groups = this.#groups(t.id, n);
      if (groups.length) { this.#start(t.id, groups[Math.floor(this.rng() * groups.length)], free, now); return; }
      cands = cands.filter((c) => c !== t);
    }
  }

  #start(type, spots, free, now) {
    const pool = [...free], rs = [];
    for (let i = 0; i < spots.length; i++) rs.push(pool.splice(Math.floor(this.rng() * pool.length), 1)[0]);
    const sc = { type, rs, spots, phase: 'gather', since: now, until: 0, nextAt: 0, lines: null, i: 0 };
    this.scenes.push(sc);
    this.started[type] = (this.started[type] ?? 0) + 1;
    if (type === 'huddle') this.lastHuddleAt = now;
    if (type === 'pickle') this.lastPickleAt = now;
    rs.forEach((r, i) => {
      this.#unspot(r);   // leave a parking spot (see #park) before taking the scene spot
      r.scene = sc; r.spot = spots[i]; this.taken.set(spots[i].id, r.id);
      this.#walkTo(r, spots[i]);
    });
  }

  #tickScenes(now) {
    for (let i = this.scenes.length - 1; i >= 0; i--) {
      const sc = this.scenes[i];
      if (!sc) continue;
      if (sc.spots.some((s) => this.ops.taken.has(s.id)) || sc.rs.some((r) => r.mode !== 'in')) { this.#end(sc, now, true); continue; }   // a real agent wins
      if (sc.phase === 'gather') {
        if (sc.rs.every((r) => !r.walking)) this.#act(sc, now);
        else if (now - sc.since > GATHER_MAX_MS) this.#end(sc, now, true);
        continue;
      }
      if (now >= sc.until) { this.#end(sc, now); continue; }
      this.#talk(sc, now);
    }
  }

  #act(sc, now) {
    sc.phase = 'act';
    const span = sc.type === 'wander' ? [10_000, 25_000] : [DWELL_MIN_MS, DWELL_MAX_MS];
    sc.until = now + span[0] + this.rng() * (span[1] - span[0]);
    sc.nextAt = now + 500 + this.rng() * 800;
    if (sc.type === 'coffee') for (const r of sc.rs) r.cup = true;
    if (sc.type === 'wander' && sc.spots[0].kind === 'coffee') sc.rs[0].cup = true;
    if (BALL_GAMES.has(sc.type)) for (const r of sc.rs) r.state = 'play';
    if (sc.type === 'coffee' || sc.type === 'news' || sc.type === 'huddle') sc.lines = this.#script(sc);
  }

  #talk(sc, now) {
    if (now < sc.nextAt) return;
    if (BALL_GAMES.has(sc.type)) {
      const [icon, text] = PLAY_TALK[Math.floor(this.rng() * PLAY_TALK.length)];
      sc.rs[sc.i++ % sc.rs.length].bubble = { icon, text: clip(text), at: now };
      sc.nextAt = now + 7000 + this.rng() * 5000;
      return;
    }
    if (!sc.lines || sc.i >= sc.lines.length) return;
    const l = sc.lines[sc.i++];
    sc.rs[l.who % sc.rs.length].bubble = { icon: l.icon, text: l.long ? l.text : clip(l.text), at: now };   // a Wire-written line keeps up to 90 characters; only template quips are cut
    sc.nextAt = now + (l.long ? 5500 : 3500) + this.rng() * 1500;
  }

  #end(sc, now, abort = false) {
    const i = this.scenes.indexOf(sc);
    if (i >= 0) this.scenes.splice(i, 1);
    for (const r of sc.rs) {
      if (r.scene !== sc) continue;
      this.#unspot(r);
      r.scene = null; r.cup = false; if (r.state === 'play') r.state = 'idle';
      r.restUntil = now + 2000 + this.rng() * 5000;
      if (abort) r.bubble = null;
    }
  }

  /**
   * Lines for a coffee, news or huddle scene: a real story when there is one (pairs), else office small talk. The story
   * comes from the shared StoryMemory: a Wire-written script (full 90 character lines) first, templates (quips) otherwise.
   */
  #script(sc) {
    const n = sc.rs.length;
    if (n === 2 && (sc.type === 'news' || (sc.type === 'coffee' && this.rng() < 0.4))) {
      const story = this.memory.take(this.stories() ?? [], this.now, this.rng, KEEP_FOR_AGENTS);
      if (story?.talk?.length) return castTalk(story.talk, 2).lines.map((l) => ({ who: l.who, icon: '💬', text: l.text, long: true }));
      if (story) {
        const pick = (l) => l[Math.floor(this.rng() * l.length)];
        const a = ROLES[Number(sc.rs[0].id.slice(1)) % ROLES.length], b = ROLES[Number(sc.rs[1].id.slice(1)) % ROLES.length];
        return scriptFor(story, a, b, pick).map((l) => ({ who: l.who, icon: l.icon, text: l.quip }));
      }
    }
    const set = TALK[sc.type === 'news' ? 'chat' : sc.type];
    const convo = set[Math.floor(this.rng() * set.length)];
    return convo.slice(0, Math.min(convo.length, 3 + (this.rng() < 0.5 ? 1 : 0))).map(([icon, text], i) => ({ who: i % n, icon, text }));
  }
}
