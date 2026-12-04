// The Pickleball Court: two real Handlers on a break play 1v1 while OTHER sessions are working.
// A VIEW-only feature, modelled on the Range (range.js): it reads Ops state, walks idle Handlers to the court spots and
// draws the ball. It never talks to the Wire and never writes anywhere. Logic is DOM-free (testable in Node).
//
// Singles run only while the office is NOT idle (life.js isIdle): the two players have been idle for the Range threshold,
// somebody else is still working. When the whole office goes idle the match ends (the Range takes the idle Handlers, and
// the resident staff play 2v2 on the same court, see life.js 'pickle'). A player whose session gets a new event leaves at once.
import { AWAY_MS } from './state.js';
import { isIdle, rallyBall, seeded } from './life.js';

export const MATCH_MIN_MS = 60_000;
export const MATCH_MAX_MS = 120_000;
export const REST_MS = 30_000;            // between two matches
const SCAN_MS = 200;                      // eligibility check interval (wall clock)

export class Court {
  /**
   * ops, world: the Ops room. Options: idleAfterMs () => Range idle threshold; seed; calm () => reduced motion; enabled.
   * `hold(entity)` (set by main.js): true keeps a Handler out of the match (the lounge chat sets it).
   * `life` (set by main.js): the resident staff, whose 2v2 ball is shared through ball().
   * `range` (set by main.js): the Range; its trainers are candidates too and hand their lane back (range.release).
   */
  constructor(ops, world, { idleAfterMs = () => 20_000, seed = Date.now(), calm = () => false, enabled = true } = {}) {
    this.ops = ops; this.world = world;
    this.idleAfterMs = idleAfterMs; this.calm = calm;
    this.enabled = enabled;
    this.rng = seeded(seed);
    this.spots = world.spots.pickle_1v1 ?? [];
    this.rect = world.map.furniture.find((f) => f.type === 'pickleball') ?? null;
    this.match = null;                    // { phase: 'gather' | 'play', players: [{ sid, h, spot }], since, until }
    this.restUntil = 0;
    this.lastPlayers = [];                // session ids of the last match: others get the next turn
    this.noted = new Map();               // session id -> lastAt already noted in the Wire ticker
    this.lastScan = -Infinity;
    this.started = 0;                     // matches started (tests, debugging)
    this.wall = 0;
    this.hold = null;
    this.life = null;
    this.range = null;
    this._ball = { x: 0, y: 0, h: 0 };
  }

  // ───────────────────────────── public API ─────────────────────────────

  setEnabled(on) {
    on = !!on;
    if (on === this.enabled) return;
    this.enabled = on;
    if (!on && this.match) this.#end(this.wall);
  }

  /** True while `sessionId` is a player of the current match (the Range skips such a Handler). */
  holds(sessionId) { return !!this.match?.players.some((p) => p.sid === sessionId); }

  /** Match state: { phase, players: [session ids], until } or null. */
  state() { return this.match ? { phase: this.match.phase, players: this.match.players.map((p) => p.sid), until: this.match.until } : null; }

  /** Call right after `ops.apply(ev)`: a new event takes the player off the court in the same frame. */
  onEvent(ev) {
    if (!ev?.session) return;
    this.wall = ev.at ?? this.wall;
    if (ev.event === 'SessionEnd') this.noted.delete(ev.session);
    const m = this.match;
    const i = m ? m.players.findIndex((p) => p.sid === ev.session) : -1;
    if (i < 0) return;
    const p = m.players[i];
    const h = this.ops.ents.get(p.h);
    if (ev.event === 'Stop') {            // duplicate Stop: Ops sent it to the lounge, put it back on the court
      if (h && !h.leaving) this.ops.walk(h, this.spots[p.spot], 'play');
      return;
    }
    if (h && !h.leaving && h.state === 'play') this.ops.send(h, 'desk', 'break');   // an event that Ops left standing (a subagent start)
    this.#end(this.wall);                 // the other player goes back to the lounge
  }

  /** Advance the Court. `now` is wall-clock ms (same clock as event times). */
  update(dt, now) {
    this.wall = now;
    if (!this.enabled || this.spots.length < 2) return;
    if (this.match) { this.#tick(now); return; }
    if (now < this.restUntil || now - this.lastScan < SCAN_MS) return;
    this.lastScan = now;
    this.#scan(now);
  }

  /** The pickleball in tile units {x, y, h} (reused object): the 1v1 rally, else the residents' 2v2 ball, else null. */
  ball(t) {
    if (this.match?.phase === 'play' && this.rect) return rallyBall(this._ball, this.rect, t, this.calm(), 2);
    return this.life?.courtBall(t) ?? null;
  }

  // ───────────────────────────── matches ─────────────────────────────

  #scan(now) {
    const ops = this.ops, idleMs = this.idleAfterMs();
    if (isIdle(ops, now, idleMs)) return;                       // singles only while somebody else works
    // The same test as the Range scan. An idle Handler is also a candidate while it practises at the Range: the Range takes a
    // lone idle Handler after 20 s, so two Handlers that go idle at different times would otherwise never be free together.
    const ready = [];
    for (const s of ops.sessions.values()) {
      if (s.lastEvent !== 'Stop') continue;
      const idle = now - s.lastAt;
      if (idle < idleMs || idle >= AWAY_MS) continue;
      const h = ops.ents.get(s.handler);
      if (!h || h.leaving || h.away || this.hold?.(h)) continue;
      const atRange = !!this.range?.stateOf(s.id) && (h.state === 'training' || h.state === 'watching');
      if (h.state !== 'break' && !atRange) continue;
      ready.push([s, h, atRange]);
    }
    if (ready.length < 2) return;
    // lounge first (the Range keeps its trainers when it can), then new faces before the last match's players
    ready.sort((a, b) => Number(a[2]) - Number(b[2]) || Number(this.lastPlayers.includes(a[0].id)) - Number(this.lastPlayers.includes(b[0].id)));
    this.#start(ready[0], ready[1], now);
  }

  #start(a, b, now) {
    const players = [a, b].map(([s, h], i) => ({ sid: s.id, h: h.id, spot: i }));
    this.match = { phase: 'gather', players, since: now, until: 0 };
    this.started++;
    this.lastPlayers = players.map((p) => p.sid);
    for (const [[s, h], i] of [[a, 0], [b, 1]]) {
      this.range?.release(s.id);                                // a Range trainer hands its lane back
      this.ops.walk(h, this.spots[i], 'play');
      if (this.noted.get(s.id) !== s.lastAt) {                  // once per idle period
        this.noted.set(s.id, s.lastAt);
        this.ops.note(h, 'went to play pickleball', 'court');
      }
    }
  }

  #tick(now) {
    const m = this.match, ops = this.ops;
    for (const p of m.players) {
      const h = ops.ents.get(p.h), s = ops.sessions.get(p.sid);
      if (!h || h.leaving || !s || h.state !== 'play' || now - s.lastAt >= AWAY_MS) { this.#end(now); return; }
    }
    if (isIdle(ops, now, this.idleAfterMs())) { this.#end(now); return; }   // the office is idle: the match is over
    if (m.phase === 'gather') {
      if (m.players.some((p) => ops.ents.get(p.h).walking)) return;
      m.phase = 'play';
      m.until = now + MATCH_MIN_MS + this.rng() * (MATCH_MAX_MS - MATCH_MIN_MS);
    } else if (now >= m.until) this.#end(now);
  }

  /** The match is over: whoever is still playing walks back to the lounge, then the court rests. */
  #end(now) {
    const m = this.match;
    if (!m) return;
    this.match = null;
    this.restUntil = now + REST_MS;
    for (const p of m.players) {
      const h = this.ops.ents.get(p.h);
      if (h && !h.leaving && h.state === 'play') this.ops.send(h, 'lounge', 'break');
    }
  }

  // ───────────────────────────── drawing ─────────────────────────────

  /** 2D: the ball and its shadow, in map pixels (the renderer passes its 16 px tile). */
  drawWorld(g, t, T = 16) {
    const b = this.ball(t);
    if (!b) return;
    g.fillStyle = 'rgba(0,0,0,0.3)'; g.fillRect(Math.round(b.x * T) - 1, Math.round(b.y * T), 3, 1);
    g.fillStyle = '#e6d5ab'; g.fillRect(Math.round(b.x * T) - 1, Math.round(b.y * T - b.h * T) - 1, 2, 2);
  }
}
