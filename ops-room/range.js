// The Range: idle agents practise shuriken and kunai throwing until real work arrives.
// A VIEW-only feature: it reads Ops state, moves idle handlers around the Range and draws.
// It never talks to the Wire and never writes anywhere except (optionally) localStorage.
// Logic is DOM-free (testable in Node); drawing methods take a canvas context.
import { AWAY_MS, BUBBLE_MS } from './state.js';
import { hash, colorFor, skinFor } from './render.js';

export const IDLE_AFTER_MS = 20_000;
const T = 16;
const POOL = 16;           // max projectiles alive at once
const FX_POOL = 12;        // puffs + floating numbers
const SCAN_MS = 200;       // idle check interval (wall clock)
const STORE_KEY = 'argent.range';

const WINDUP = 0.25;       // s
const FOLLOW = 0.22;       // s of follow-through pose after a release
const VOLLEY_GAP = 0.1;    // s between projectiles in a volley
const SHURIKEN_SPEED = 8 * T;  // px/s
const KUNAI_SPEED = 6 * T;
const KUNAI_ARC = 4;       // px peak height of the arc
const R_BULL = 1.8, R_INNER = 3.6, R_OUTER = 6; // art px from the disc centre
const MISS_STAY = 1.0, FADE = 0.4;

const FLY = 1, STUCK = 2;
const SHURIKEN = 0, KUNAI = 1;

const rnd = (o) => {      // mulberry32 on the object's own `seed`
  o.seed = (o.seed + 0x6D2B79F5) | 0;
  let t = Math.imul(o.seed ^ (o.seed >>> 15), 1 | o.seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const between = (o, a, b) => a + (b - a) * rnd(o);

/** Same session id -> same skill (0.55 .. 0.90). */
export function skillOf(sessionId) { return 0.55 + 0.35 * ((hash(`skill:${sessionId}`) >>> 4) % 1001) / 1000; }

const dayOf = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

const makeProj = () => ({
  on: false, kind: 0, lane: 0, owner: null, born: 0, state: 0, hit: false, pts: 0, vanish: false,
  x0: 0, y0: 0, x1: 0, y1: 0, t0: 0, dur: 1, phase: 0, landedAt: 0, fadeFrom: Infinity, spin: 0, ang: 0,
});
const makeFx = () => ({ on: false, kind: 0, lane: 0, x: 0, y: 0, t0: 0, dur: 0.6, text: '', born: 0 });

const _pos = { x: 0, y: 0, a: 0 };

export class Range {
  constructor(ops, world, { idleAfterMs = IDLE_AFTER_MS, enabled = true, storage } = {}) {
    this.ops = ops; this.world = world;
    this.idleAfterMs = idleAfterMs;
    this.enabled = enabled;
    this.storage = storage === undefined ? Range.defaultStorage() : storage;

    const sp = world.spots, fur = world.map.furniture;
    const byY = (a, b) => a.y - b.y;
    this.lanes = [];
    for (const mark of [...(sp.range ?? [])].sort(byY)) {
      const pick = (sp.range_pick ?? []).find((s) => s.y === mark.y);
      const tgt = fur.find((f) => f.type === 'range_target' && f.y === mark.y);
      if (!pick || !tgt) continue;
      this.lanes.push({
        mark, pick, row: mark.y, tx: tgt.x * T + T / 2, ty: tgt.y * T + 6,
        x0: (mark.x + 0.5) * T + 7, y0: mark.y * T + 4,
      });
    }
    const bb = fur.find((f) => f.type === 'backboard');
    const tx0 = this.lanes[0]?.tx ?? 0;
    this.back = bb ? { x: bb.x * T, top: bb.y * T + 2, bottom: (bb.y + (bb.h ?? 1)) * T - 2 } : { x: tx0 + 10, top: 0, bottom: 9999 };
    this.sign = fur.find((f) => f.type === 'range_board') ?? null;
    this.watchSpots = [...(sp.range_watch ?? [])];

    this.recs = new Map();                              // session id -> record
    this.laneOwner = this.lanes.map(() => null);
    this.watchOwner = this.watchSpots.map(() => null);
    this.pool = Array.from({ length: POOL }, makeProj);
    this.fx = Array.from({ length: FX_POOL }, makeFx);
    this.liveP = 0; this.liveF = 0;
    this.clock = 0;       // animation clock (s), advances only while something is going on
    this.seq = 0;
    this.thrown = 0;      // total projectiles released (debug/tests)
    this.noted = new Map();
    this.lastScan = -Infinity;
    this.wall = Date.now();
    this.board = this.#load(this.wall);
    this.boardV = 0;
    this.boardSlots = {};
    this.sprites = null;
    this.hold = null;       // (entity) => true keeps an idle agent in the lounge (the lounge chat sets it)
    this.courtHolds = null; // (sessionId) => true when the Pickleball Court (court.js) has that agent in a match: the Range leaves it alone
  }

  static defaultStorage() { try { return typeof localStorage !== 'undefined' ? localStorage : null; } catch { return null; } }

  // ───────────────────────────── public API ─────────────────────────────

  setIdleAfter(ms) { if (ms > 0) this.idleAfterMs = ms; }

  setEnabled(on) {
    on = !!on;
    if (on === this.enabled) return;
    this.enabled = on;
    if (!on) {
      for (const rec of [...this.recs.values()]) {
        const h = this.ops.ents.get(rec.h);
        this.#drop(rec, false);
        if (h && !h.leaving) this.ops.send(h, 'desk', 'break');
      }
    }
  }

  /** Training state of a session: { kind, lane, phase, roundScore, throws } or null. */
  stateOf(sessionId) {
    const r = this.recs.get(sessionId);
    return r ? { kind: r.kind, lane: r.lane, phase: r.phase, roundScore: r.roundScore, throws: r.throws } : null;
  }

  /** The Pickleball Court (court.js) takes this agent over: its Range record goes (a watcher is promoted) and it stays where it stands. */
  release(sessionId) {
    const rec = this.recs.get(sessionId);
    if (rec) this.#drop(rec, true);
  }

  /** Today's top scores: [[name, score], ...] (best first, max 3). */
  topScores() {
    return Object.entries(this.board.best).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, 3);
  }

  /** Call right after `ops.apply(ev)`: cancels training in the same frame. */
  onEvent(ev) {
    if (!ev?.session) return;
    this.wall = ev.at ?? this.wall;
    if (ev.event === 'SessionEnd') this.noted.delete(ev.session);
    const rec = this.recs.get(ev.session);
    if (!rec) return;
    if (ev.event === 'Stop') {          // duplicate Stop: Ops sent it to the lounge, put it back
      const h = this.ops.ents.get(rec.h);
      if (h && !h.leaving) this.#resume(rec, h);
      return;
    }
    const h = this.ops.ents.get(rec.h);
    this.#drop(rec, true);
    if (ev.event === 'SessionEnd') return;   // Ops walks it out
    if (h && !h.leaving && (h.state === 'training' || h.state === 'watching')) this.ops.send(h, 'desk', 'break');
  }

  /** Advance the Range. `dt` seconds, `now` wall-clock ms (same clock as event times). */
  /** True while a Range round or a projectile is on the floor: the 2D office then redraws every frame (office-demand.js). */
  active() { return !!(this.recs.size || this.liveP || this.liveF); }

  update(dt, now) {
    this.wall = now;
    if (this.enabled && this.lanes.length && now - this.lastScan >= SCAN_MS) { this.lastScan = now; this.#scan(now); }
    if (!this.recs.size && !this.liveP && !this.liveF) return;   // nothing happening: free
    let left = Math.min(dt, 5);
    while (left > 1e-9) { const d = Math.min(left, 0.1); left -= d; this.#advance(d, now); }
  }

  // ───────────────────────────── idle detection ─────────────────────────────

  #scan(now) {
    const ops = this.ops;
    const day = dayOf(now);   // daily reset even when nobody scores (tab left open past midnight)
    if (day !== this.board.day) { this.board = { day, best: {} }; this.boardV++; }
    for (const s of ops.sessions.values()) {
      if (this.recs.has(s.id) || s.lastEvent !== 'Stop' || this.courtHolds?.(s.id)) continue;
      const idle = now - s.lastAt;
      if (idle < this.idleAfterMs || idle >= AWAY_MS) continue;
      const h = ops.ents.get(s.handler);
      if (!h || h.leaving || h.away || h.state !== 'break' || this.hold?.(h)) continue;
      this.#assign(s, h);
    }
  }

  #assign(s, h) {
    const lane = this.laneOwner.indexOf(null);
    const rec = { sid: s.id, h: h.id, kind: 'watch', lane: -1, spot: -1, phase: 'watch', t: 0, seed: hash(`${s.id}:${s.lastAt}`) | 0,
      skill: skillOf(s.id), weapon: 1, setLeft: 0, roundLeft: 0, volley: false, relLeft: 0, roundScore: 0, throws: 0, follow: 0, cheer: 0 };
    if (lane >= 0) {
      rec.kind = 'train'; rec.lane = lane; this.laneOwner[lane] = s.id;
      this.#newRound(rec);
      this.ops.walk(h, this.lanes[lane].mark, 'training');
      rec.phase = 'toMark';
    } else {
      const w = this.watchOwner.indexOf(null);
      if (w < 0) return;                       // standing room only: stay in the lounge
      rec.spot = w; this.watchOwner[w] = s.id;
      rec.cheer = between(rec, 3, 8);
      this.ops.walk(h, this.watchSpots[w], 'watching');
    }
    this.recs.set(s.id, rec);
    if (this.noted.get(s.id) !== s.lastAt) {   // once per idle period
      this.noted.set(s.id, s.lastAt);
      this.ops.note(h, 'went to the Range', 'range');
    }
  }

  #resume(rec, h) {
    if (rec.kind === 'train') {
      const lane = this.lanes[rec.lane];
      this.ops.walk(h, rec.phase === 'toPick' || rec.phase === 'collect' ? lane.pick : lane.mark, 'training');
    } else this.ops.walk(h, this.watchSpots[rec.spot], 'watching');
  }

  #drop(rec, promote) {
    this.recs.delete(rec.sid);
    for (const p of this.pool) {
      if (!p.on || p.owner !== rec.sid) continue;
      p.owner = null;
      if (p.state === FLY) p.vanish = true;
      else p.fadeFrom = Math.min(p.fadeFrom, this.clock + MISS_STAY);
    }
    if (rec.kind === 'train') {
      this.laneOwner[rec.lane] = null;
      if (promote) this.#promote(rec.lane);
    } else if (rec.spot >= 0) this.watchOwner[rec.spot] = null;
  }

  #promote(laneIdx) {
    for (const w of this.recs.values()) {
      if (w.kind !== 'watch') continue;
      const h = this.ops.ents.get(w.h);
      if (!h || h.leaving) continue;
      this.watchOwner[w.spot] = null; w.spot = -1;
      w.kind = 'train'; w.lane = laneIdx; this.laneOwner[laneIdx] = w.sid;
      this.#newRound(w);
      this.ops.walk(h, this.lanes[laneIdx].mark, 'training');
      w.phase = 'toMark';
      return;
    }
  }

  // ───────────────────────────── simulation ─────────────────────────────

  #newRound(rec) {
    rec.roundLeft = 4 + Math.floor(rnd(rec) * 3);   // 4..6 throws
    rec.roundScore = 0;
    rec.weapon = KUNAI;                              // newSet() flips to shuriken first
    this.#newSet(rec);
  }

  #newSet(rec) {
    rec.weapon = rec.weapon === SHURIKEN ? KUNAI : SHURIKEN;
    rec.setLeft = rec.weapon === SHURIKEN ? 2 + Math.floor(rnd(rec) * 2) : 1 + Math.floor(rnd(rec) * 2);
    rec.volley = rec.weapon === SHURIKEN && rnd(rec) < 0.3;
  }

  #advance(dt, now) {
    this.clock += dt;
    const ops = this.ops;
    for (const rec of [...this.recs.values()]) {
      const h = ops.ents.get(rec.h);
      const s = ops.sessions.get(rec.sid);
      const want = rec.kind === 'train' ? 'training' : 'watching';
      if (!h || h.leaving || !s || h.state !== want) { this.#drop(rec, true); continue; }
      if (now - s.lastAt >= AWAY_MS) { this.#drop(rec, true); ops.send(h, 'desk', 'break'); continue; }
      if (rec.follow > 0) rec.follow -= dt;
      if (rec.kind === 'watch') this.#watch(rec, h, dt, now);
      else this.#train(rec, h, dt);
    }
    this.#advanceProjectiles();
    for (const f of this.fx) if (f.on && this.clock >= f.t0 + f.dur) { f.on = false; this.liveF--; }
  }

  #watch(rec, h, dt, now) {
    if (h.walking) return;
    rec.cheer -= dt;
    if (rec.cheer <= 0) {
      rec.cheer = between(rec, 6, 12);
      if (!this.hold?.(h)) h.bubble = { icon: '👏', text: '', at: now - (BUBBLE_MS - 2000) };   // shows for ~2 s; never over a chat bubble
    }
  }

  #train(rec, h, dt) {
    const lane = this.lanes[rec.lane];
    switch (rec.phase) {
      case 'toMark':
        if (h.walking) break;
        rec.phase = 'wait'; rec.t = between(rec, 0.8, 1.6);
        break;
      case 'wait':
        rec.t -= dt;
        if (rec.t <= 0) { rec.phase = 'windup'; rec.t = WINDUP; }
        break;
      case 'windup':
        rec.t -= dt;
        if (rec.t > 0) break;
        rec.relLeft = rec.volley ? Math.min(rec.setLeft, rec.roundLeft) : 1;
        this.#throwOne(rec, lane);
        rec.t = VOLLEY_GAP;
        this.#afterRelease(rec);
        break;
      case 'volley':
        rec.t -= dt;
        if (rec.t > 0) break;
        this.#throwOne(rec, lane);
        rec.t = VOLLEY_GAP;
        this.#afterRelease(rec);
        break;
      case 'landing':
        if (this.pool.some((p) => p.on && p.owner === rec.sid && p.state === FLY)) break;
        rec.phase = 'toPick';
        this.ops.walk(h, lane.pick, 'training');
        break;
      case 'toPick':
        if (h.walking) break;
        rec.phase = 'collect'; rec.t = 0.3;
        break;
      case 'collect':
        rec.t -= dt;
        if (rec.t > 0) break;
        if (this.#collectOne(rec.lane)) { rec.t = 0.3; break; }
        this.#newRound(rec);
        rec.phase = 'toMark';
        this.ops.walk(h, lane.mark, 'training');
        break;
      default: break;
    }
  }

  #afterRelease(rec) {
    if (rec.relLeft > 0) { rec.phase = 'volley'; return; }
    rec.follow = FOLLOW;
    if (rec.roundLeft <= 0) { rec.phase = 'landing'; return; }
    if (rec.setLeft <= 0) this.#newSet(rec);
    rec.phase = 'wait'; rec.t = between(rec, 1.5, 3);
  }

  #throwOne(rec, lane) {
    rec.relLeft--; rec.setLeft--; rec.roundLeft--; rec.throws++;
    this.#spawn(rec, lane);
  }

  #collectOne(laneIdx) {
    let best = null;
    for (const p of this.pool) if (p.on && p.state === STUCK && p.hit && p.lane === laneIdx && (!best || p.born < best.born)) best = p;
    if (!best) return false;
    best.on = false; this.liveP--;
    return true;
  }

  #spawn(rec, lane) {
    let p = null;
    for (const q of this.pool) if (!q.on) { p = q; break; }
    if (!p) for (const q of this.pool) if (q.state === STUCK && (!p || q.born < p.born)) p = q;   // recycle the oldest landed
    if (!p) return false;                                                                          // all in flight: skip
    if (!p.on) this.liveP++;
    const kunai = rec.weapon === KUNAI;
    p.on = true; p.kind = kunai ? KUNAI : SHURIKEN; p.lane = rec.lane; p.owner = rec.sid; p.born = ++this.seq;
    p.state = FLY; p.vanish = false; p.fadeFrom = Infinity; p.t0 = this.clock;
    p.x0 = lane.x0; p.y0 = lane.y0; p.phase = rnd(rec) * 6.28; p.spin = 0;

    // Accuracy: Rayleigh scatter around the bullseye; skill shrinks sigma (monotonic).
    const sigma = 1 + (1 - rec.skill) * 9;
    const r = sigma * Math.sqrt(-2 * Math.log(1 - rnd(rec) * 0.999999));
    const th = rnd(rec) * Math.PI * 2;
    const dy = r * Math.sin(th);
    if (r <= R_OUTER) {
      p.hit = true; p.pts = r <= R_BULL ? 10 : r <= R_INNER ? 5 : 2;
      p.x1 = lane.tx + r * Math.cos(th); p.y1 = lane.ty + dy;
    } else {
      p.hit = false; p.pts = 0;
      const off = Math.max(7, Math.abs(dy)) * (dy < 0 ? -1 : 1);
      p.x1 = this.back.x + 1;
      p.y1 = Math.min(this.back.bottom, Math.max(this.back.top, lane.ty + off));
    }
    p.dur = Math.hypot(p.x1 - p.x0, p.y1 - p.y0) / (kunai ? KUNAI_SPEED : SHURIKEN_SPEED);
    this.thrown++;
    return true;
  }

  #advanceProjectiles() {
    for (const p of this.pool) {
      if (!p.on) continue;
      if (p.state === FLY) {
        if (this.clock < p.t0 + p.dur) continue;
        if (p.vanish) { p.on = false; this.liveP--; continue; }
        this.#land(p);
      } else if (this.clock >= p.fadeFrom + FADE) { p.on = false; this.liveP--; }
    }
  }

  #land(p) {
    p.state = STUCK; p.landedAt = this.clock;
    this.#pose(p, 1, this.clock - p.t0);
    p.ang = _pos.a;
    p.spin = p.kind === SHURIKEN ? 4 * Math.PI * p.dur + p.phase : 0;
    if (!p.hit) { p.fadeFrom = this.clock + MISS_STAY; return; }
    this.#fx(0, p.x1, p.y1, '', p.lane);
    this.#fx(1, p.x1, p.y1 - 6, `+${p.pts}`, p.lane);
    const rec = this.recs.get(p.owner);
    if (rec) this.#score(rec, p.pts);
  }

  #fx(kind, x, y, text, lane) {
    let f = null;
    for (const q of this.fx) if (!q.on) { f = q; break; }
    if (!f) for (const q of this.fx) if (!f || q.born < f.born) f = q;
    if (!f.on) this.liveF++;
    f.on = true; f.kind = kind; f.lane = lane; f.x = x; f.y = y; f.t0 = this.clock; f.text = text; f.born = ++this.seq;
    f.dur = kind === 0 ? 0.14 : 0.6;
  }

  // ───────────────────────────── scores ─────────────────────────────

  #score(rec, pts) {
    rec.roundScore += pts;
    const project = this.ops.sessions.get(rec.sid)?.project ?? '?';
    const name = `Handler·${project}`;
    const day = dayOf(this.wall);
    if (day !== this.board.day) this.board = { day, best: {} };
    if (rec.roundScore > (this.board.best[name] ?? 0)) {
      this.board.best[name] = rec.roundScore;
      this.boardV++;
      this.#save();
    }
  }

  #load(ms) {
    const day = dayOf(ms);
    try {
      const o = JSON.parse(this.storage?.getItem(STORE_KEY) ?? 'null');
      if (o && o.day === day && o.best && typeof o.best === 'object') {
        const best = {};
        for (const [k, v] of Object.entries(o.best)) if (Number.isFinite(v)) best[String(k).slice(0, 60)] = v;
        return { day, best };
      }
    } catch { /* unreadable: start fresh */ }
    return { day, best: {} };
  }

  #save() { try { this.storage?.setItem(STORE_KEY, JSON.stringify(this.board)); } catch { /* storage full or blocked */ } }

  // ───────────────────────────── geometry shared by 2D and 3D drawing ─────────────────────────────

  /** Write the position (art px) and heading of projectile `p` at clock time `c` into _pos. */
  #pose(p, forceS, el) {
    const s = forceS ?? Math.min(1, Math.max(0, el / p.dur));
    const dx = p.x1 - p.x0, dy = p.y1 - p.y0;
    if (p.kind === KUNAI) {
      _pos.x = p.x0 + dx * s;
      _pos.y = p.y0 + dy * s - 4 * KUNAI_ARC * s * (1 - s);
      _pos.a = Math.atan2(dy - 4 * KUNAI_ARC * (1 - 2 * s), dx);
    } else {
      _pos.x = p.x0 + dx * s;
      _pos.y = p.y0 + dy * s + 0.7 * Math.sin(s * 19 + p.phase) * Math.sin(Math.PI * s);
      _pos.a = 4 * Math.PI * el + p.phase;
    }
  }

  /** Current pose of a live projectile -> _pos (x, y art px; a radians; plus alpha via return). Returns alpha or -1 when hidden. */
  #current(p) {
    const c = this.clock;
    if (p.state === FLY) { this.#pose(p, undefined, c - p.t0); return 1; }
    _pos.x = p.x1; _pos.y = p.y1;
    if (p.kind === KUNAI) {
      const u = c - p.landedAt;
      _pos.a = p.ang + 0.3 * Math.exp(-4 * u) * Math.sin(2 * Math.PI * 5 * u);
    } else _pos.a = p.spin;
    return c > p.fadeFrom ? Math.max(0, 1 - (c - p.fadeFrom) / FADE) : 1;
  }

  // ───────────────────────────── drawing ─────────────────────────────

  #makeSprites() {
    if (this.sprites || typeof document === 'undefined') return;
    const mk = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return [c, c.getContext('2d')]; };
    const [sc, s] = mk(9, 9);
    s.fillStyle = '#9ea7b0';
    s.beginPath();
    const pts = [[4.5, 0.5], [5.6, 3.4], [8.5, 4.5], [5.6, 5.6], [4.5, 8.5], [3.4, 5.6], [0.5, 4.5], [3.4, 3.4]];
    pts.forEach(([x, y], i) => (i ? s.lineTo(x, y) : s.moveTo(x, y)));
    s.closePath(); s.fill();
    s.fillStyle = '#3d444c'; s.fillRect(4, 4, 1, 1);
    s.fillStyle = '#eef3f7'; s.fillRect(4, 1, 1, 1);           // 1 px highlight
    const [kc, k] = mk(9, 3);
    k.fillStyle = '#b4bbc2'; k.fillRect(0, 1, 1, 1); k.fillRect(1, 0, 1, 1); k.fillRect(1, 2, 1, 1); k.fillRect(2, 1, 1, 1);   // ring pommel
    k.fillStyle = '#6b4a2b'; k.fillRect(3, 0, 2, 3);                                                                          // wrapped grip
    k.fillStyle = '#35261a'; k.fillRect(4, 0, 1, 1); k.fillRect(3, 2, 1, 1);
    k.fillStyle = '#2b2f36'; k.fillRect(5, 0, 2, 3); k.fillRect(7, 1, 2, 1);                                                  // dark blade
    k.fillStyle = '#6c7682'; k.fillRect(5, 0, 1, 1);
    this.sprites = [sc, kc];
  }

  /** Art-pixel layer, after the characters. */
  drawWorld(g, now, t) {
    if (!this.recs.size && !this.liveP && !this.liveF) return;
    this.#makeSprites();
    if (!this.sprites) return;
    for (const rec of this.recs.values()) {
      if (rec.kind === 'train' && (rec.phase === 'windup' || rec.follow > 0)) this.#arm(g, rec);
    }
    for (const p of this.pool) {
      if (!p.on) continue;
      const alpha = this.#current(p);
      if (alpha <= 0) continue;
      g.save();
      if (alpha < 1) g.globalAlpha = alpha;
      g.translate(Math.round(_pos.x), Math.round(_pos.y));
      g.rotate(_pos.a);
      if (p.kind === KUNAI) g.drawImage(this.sprites[1], -8.5, -1.5);
      else g.drawImage(this.sprites[0], -4.5, -4.5);
      g.restore();
    }
    for (const f of this.fx) {
      if (!f.on || f.kind !== 0) continue;
      const u = (this.clock - f.t0) / f.dur;
      const r = u < 0.5 ? 3 : 5;
      g.fillStyle = u < 0.5 ? '#f0dc8a' : 'rgba(214,184,96,0.55)';
      g.fillRect(Math.round(f.x) - r, Math.round(f.y) - r, r * 2, r * 2 - 2);
      g.fillStyle = '#c9a24a';
      g.fillRect(Math.round(f.x) - r - 1, Math.round(f.y) + (u < 0.5 ? -1 : 1), 1, 1);
      g.fillRect(Math.round(f.x) + r, Math.round(f.y) + (u < 0.5 ? 1 : -2), 1, 1);
    }
  }

  #arm(g, rec) {
    const e = this.ops.ents.get(rec.h);
    if (!e || e.walking) return;
    const px = Math.round((e.x + 0.5 + e.dx) * T), feet = Math.round((e.y + 1) * T - 3);
    const ty = feet - 11;
    const suit = colorFor(e.type), skin = skinFor(e);
    const spr = this.sprites[rec.weapon === KUNAI ? 1 : 0];
    if (rec.phase === 'windup') {
      const k = (WINDUP - rec.t) / WINDUP;
      if (k < 0.7) {      // arm cocked behind and above the shoulder, weapon in hand
        g.fillStyle = suit; g.fillRect(px - 1, ty - 4, 3, 6);
        g.fillStyle = skin; g.fillRect(px - 1, ty - 6, 3, 2);
        if (rec.weapon === KUNAI) g.drawImage(spr, px - 3, ty - 8); else g.drawImage(spr, px - 3, ty - 12);
      } else {            // snapping forward
        g.fillStyle = suit; g.fillRect(px + 1, ty - 3, 4, 3);
        g.fillStyle = skin; g.fillRect(px + 5, ty - 4, 2, 2);
        if (rec.weapon === KUNAI) g.drawImage(spr, px + 6, ty - 6); else g.drawImage(spr, px + 5, ty - 10);
      }
    } else {              // follow-through: arm extended toward the target
      g.fillStyle = suit; g.fillRect(px + 3, ty + 1, 5, 2);
      g.fillStyle = skin; g.fillRect(px + 8, ty + 1, 2, 2);
    }
  }

  /** Screen space, after labels: floating scores and the RANGE BOARD text. */
  drawScreen(c, view) {
    this.#drawBoard(c, view);
    if (!this.liveF) return;
    const s = view.scale;
    c.save();
    c.font = `700 ${Math.max(9, Math.round(s * 5))}px "JetBrains Mono", ui-monospace, Consolas, monospace`;
    c.textAlign = 'center'; c.textBaseline = 'middle';
    c.lineWidth = Math.max(2, s * 0.8); c.strokeStyle = 'rgba(20,16,10,0.85)';
    for (const f of this.fx) {
      if (!f.on || f.kind !== 1) continue;
      const u = Math.min(1, (this.clock - f.t0) / f.dur);
      const x = view.ox + f.x * s, y = view.oy + (f.y - 10 * u) * s;
      c.globalAlpha = 1 - u;
      c.strokeText(f.text, x, y);
      c.fillStyle = f.text === '+10' ? '#ffd84a' : f.text === '+5' ? '#fff1b0' : '#e8e2d0';
      c.fillText(f.text, x, y);
    }
    c.restore();
  }

  /** Board text canvas for a slot ('2d' | '3d'), re-rendered only when size or scores change. */
  #boardCanvas(slot, pw, ph) {
    pw = Math.max(1, pw); ph = Math.max(1, ph);
    const st = this.boardSlots[slot] ?? (this.boardSlots[slot] = { cv: document.createElement('canvas'), key: '' });
    const key = `${pw}x${ph}|${this.boardV}`;
    if (key === st.key) return st.cv;
    st.key = key;
    const cv = st.cv;
    cv.width = pw; cv.height = ph;
    const g = cv.getContext('2d');
    const fs = Math.max(6, Math.floor(ph / 4.6));
    g.font = `700 ${fs}px "JetBrains Mono", ui-monospace, Consolas, monospace`;
    g.textBaseline = 'middle';
    g.fillStyle = '#f2d98a'; g.textAlign = 'center';
    g.fillText('RANGE BOARD', pw / 2, ph * 0.14);
    g.textAlign = 'left';
    const rows = this.topScores();
    for (let i = 0; i < 3; i++) {
      const y = ph * (0.38 + i * 0.25);
      g.fillStyle = '#e9e2d0';
      if (!rows[i]) { g.fillStyle = '#7d8a7f'; g.fillText(`${i + 1} -`, 2, y); continue; }
      const score = String(rows[i][1]);
      let shown = rows[i][0].replace(/^Handler·/, '');
      const room = pw - g.measureText(`${i + 1} `).width - g.measureText(score).width - fs;
      while (shown.length > 1 && g.measureText(shown).width > room) shown = shown.slice(0, -1);
      g.fillText(`${i + 1} ${shown}`, 2, y);
      g.textAlign = 'right'; g.fillStyle = '#ffd84a'; g.fillText(score, pw - 2, y); g.textAlign = 'left';
    }
    return cv;
  }

  #drawBoard(c, view) {
    if (!this.sign || typeof document === 'undefined') return;
    const s = view.scale;
    const cv = this.#boardCanvas('2d', Math.round((this.sign.w ?? 3) * T * s - 8 * s), Math.round(18 * s));
    c.drawImage(cv, Math.round(view.ox + (this.sign.x * T + 4) * s), Math.round(view.oy + (this.sign.y * T + 4) * s));
  }

  // ───────────────────────────── 3D overlay ─────────────────────────────
  // The 3D view has no projectile meshes: they are drawn as 2D sprites on its overlay canvas.
  // `project(tileX, height, tileY)` -> { x, y } in CSS px (the caller's overlay is already scaled by the DPR).

  /** Lane art coordinates -> world (tile units, height) for the 3D view. */
  #h3(lane, y) { return 0.8 - (y - lane.ty) / T; }

  /** Screen heading of a projectile's path, from two nearby points on it. */
  #heading3(p, project) {
    const lane = this.lanes[p.lane];
    const s = p.state === FLY ? Math.min(1, Math.max(0.06, (this.clock - p.t0) / p.dur)) : 1;
    this.#pose(p, s, 0);
    const a = project(_pos.x / T, this.#h3(lane, _pos.y), lane.row + 0.5);
    this.#pose(p, s - 0.05, 0);
    const b = project(_pos.x / T, this.#h3(lane, _pos.y), lane.row + 0.5);
    return Math.atan2(a.y - b.y, a.x - b.x);
  }

  drawOverlay3D(c, project, t) {
    if (typeof document === 'undefined') return;
    if (this.sign) this.#drawBoard3(c, project);
    if (!this.liveP && !this.liveF) return;
    this.#makeSprites();
    if (!this.sprites) return;
    const o = project(0, 0, 0), ex = project(1, 0, 0);
    const ppu = Math.hypot(ex.x - o.x, ex.y - o.y);      // CSS px per tile
    const k = ppu / T;                                    // CSS px per art px
    for (const p of this.pool) {
      if (!p.on) continue;
      const alpha = this.#current(p);
      if (alpha <= 0) continue;
      const lane = this.lanes[p.lane];
      const spin = _pos.a, px = _pos.x, py = _pos.y;
      const pt = project(px / T, this.#h3(lane, py), lane.row + 0.5);
      let ang = spin;
      if (p.kind === KUNAI) ang = this.#heading3(p, project) + (p.state === STUCK ? spin - p.ang : 0);
      c.save();
      c.globalAlpha = alpha;
      c.translate(pt.x, pt.y); c.rotate(ang); c.scale(k * 1.4, k * 1.4);
      c.imageSmoothingEnabled = false;
      if (p.kind === KUNAI) c.drawImage(this.sprites[1], -8.5, -1.5);
      else c.drawImage(this.sprites[0], -4.5, -4.5);
      c.restore();
    }
    if (!this.liveF) return;
    c.save();
    c.textAlign = 'center'; c.textBaseline = 'middle';
    c.font = `700 ${Math.max(10, Math.round(ppu * 0.32))}px "JetBrains Mono", ui-monospace, Consolas, monospace`;
    c.lineWidth = 3; c.strokeStyle = 'rgba(20,16,10,0.85)';
    for (const f of this.fx) {
      if (!f.on) continue;
      const u = Math.min(1, (this.clock - f.t0) / f.dur);
      const lane = this.lanes[f.lane];
      const pt = project(f.x / T, this.#h3(lane, f.y), lane.row + 0.5);
      if (f.kind === 0) {
        const r = (u < 0.5 ? 3 : 5) * k * 1.4;
        c.fillStyle = u < 0.5 ? '#f0dc8a' : 'rgba(214,184,96,0.55)';
        c.fillRect(pt.x - r, pt.y - r, r * 2, r * 1.7);
        continue;
      }
      c.globalAlpha = 1 - u;
      const y = pt.y - u * ppu * 0.6;
      c.strokeText(f.text, pt.x, y);
      c.fillStyle = f.text === '+10' ? '#ffd84a' : f.text === '+5' ? '#fff1b0' : '#e8e2d0';
      c.fillText(f.text, pt.x, y);
    }
    c.restore();
  }

  /** RANGE BOARD text laid on the sign's south face (the face the 3D camera sees), skewed to the projection. */
  #drawBoard3(c, project) {
    const sg = this.sign, w = sg.w ?? 3;
    const x0 = sg.x + 0.2, x1 = sg.x + w - 0.2, z = sg.y + 1.115, hTop = 1.5, hBot = 0.85;
    const tl = project(x0, hTop, z), tr = project(x1, hTop, z), bl = project(x0, hBot, z);
    const ax = tr.x - tl.x, ay = tr.y - tl.y, bx = bl.x - tl.x, by = bl.y - tl.y;
    const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    // 8 px steps keep the cached board canvas stable while the 3D camera eases
    const pw = Math.round(Math.hypot(ax, ay) * dpr / 8) * 8, ph = Math.round(Math.hypot(bx, by) * dpr / 8) * 8;
    if (pw < 8 || ph < 8) return;
    const cv = this.#boardCanvas('3d', pw, ph);
    c.save();
    c.transform(ax / pw, ay / pw, bx / ph, by / ph, tl.x, tl.y);
    c.drawImage(cv, 0, 0);
    c.restore();
  }
}
