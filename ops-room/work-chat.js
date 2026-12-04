// Working scenes: short bubble exchanges between REAL agents while they work. View only.
//   handoff   a Handler (or operative) briefs a new operative: "Brief for X" then "Got it".
//   review    an operative reports back: a still-working agent of another role nearby answers ("Looks good").
//   sync      three or more agents of one session are working: now and then two swap a quick status.
// Nobody moves and no state, Wire line or Roster row changes: the lines go to `entity.chatter`, a separate field that
// only `bubbleOf` reads (a newer real bubble, an alert or "away" always wins). DOM-free; times are wall-clock ms.
// Only LIVE events call onEvent (main.js), so a snapshot replay never makes noise.
import { seeded, TALK_MAX } from './life.js';

export const REVIEWS = [['👍', 'Looks good'], ['🔎', 'Found 2 issues'], ['🛠️', 'Small fixes needed'], ['👏', 'Nice work'], ['🤔', 'Let me double-check'], ['🔎', 'Found 1 nit']];
export const GOT_IT = [['📎', 'Got it'], ['👍', 'On it'], ['📝', 'Understood']];
export const SYNC = { ask: ['🔄', 'Quick sync?'], yes: ['👍', 'Sure, go ahead'], status: ['📌', 'All on track'] };
const NEAR_TILES = 14;
const WORKING = new Set(['working', 'typing', 'reading', 'terminal', 'testing']);
const TASK = new Set(['Task', 'Agent']);

const clip = (s) => { const t = String(s ?? ''); return t.length > TALK_MAX ? `${t.slice(0, TALK_MAX - 1).trimEnd()}…` : t; };

export class WorkChat {
  constructor(ops, { rng, seed = Date.now(), enabled = true, syncMinMs = 90_000, checkMs = 5000 } = {}) {
    this.ops = ops; this.rng = rng ?? seeded(seed); this.enabled = enabled;
    this.syncMinMs = syncMinMs; this.checkMs = checkMs;
    this.queue = [];            // { at, id, icon, text }
    this.reported = new WeakSet();   // operatives whose report already got an exchange
    this.syncAt = new Map();    // session id -> next sync time
    this.nextCheck = 0;
    this.clock = 0;
    this.said = 0;              // lines shown (tests)
  }

  setEnabled(on) {
    on = !!on;
    if (on === this.enabled) return;
    this.enabled = on;
    if (!on) { this.queue.length = 0; this.syncAt.clear(); for (const e of this.ops.ents.values()) e.chatter = null; }
  }

  #say(e, line, at) { if (e) this.queue.push({ at, id: e.id, icon: line[0], text: clip(line[1]) }); }
  #pick(list) { return list[Math.floor(this.rng() * list.length)]; }

  /** Call right after `ops.apply(ev)` for a LIVE event. `now` is wall-clock ms. */
  onEvent(ev, now = this.clock) {
    if (!this.enabled || !ev?.session) return;
    const ops = this.ops, s = ops.sessions.get(ev.session);
    if (!s) return;
    if (ev.event === 'PreToolUse' && TASK.has(ev.tool)) {
      const h = ops.ents.get(s.handler);
      const briefer = (ev.agent && s.ops.map((id) => ops.ents.get(id)).find((o) => o?.agentId === ev.agent)) || h;
      // the operative just briefed: the newest one of the briefed type (ops.apply already spawned it)
      const type = ev.subagent || 'general-purpose';
      const mine = s.ops.map((id) => ops.ents.get(id)).filter((o) => o && o !== briefer);
      const op = [...mine].reverse().find((o) => o.type === type) ?? mine[mine.length - 1];
      if (!briefer || !op || op === briefer) return;
      this.#say(briefer, ['📋', `Brief for ${op.name}`], now);
      this.#say(op, this.#pick(GOT_IT), now + 1500);
      return;
    }
    if (ev.event === 'SubagentStop' || (ev.event === 'PostToolUse' && TASK.has(ev.tool))) {
      // the leaving operative this event is about: by agent id first, then by type, then any (never write onto the entity)
      const gone = [...ops.ents.values()].filter((e) => e.session === ev.session && e.leaving && !this.reported.has(e));
      const reporter = (ev.agent && gone.find((e) => e.agentId === ev.agent)) || gone.find((e) => ev.agentType && e.type === ev.agentType) || gone[0];
      if (!reporter) return;
      this.reported.add(reporter);
      let best = null, bd = NEAR_TILES;
      for (const e of [ops.ents.get(s.handler), ...s.ops.map((id) => ops.ents.get(id))]) {
        if (!e || e.leaving || e === reporter || e.type === reporter.type || !WORKING.has(e.state)) continue;
        const d = Math.hypot(e.x - reporter.x, e.y - reporter.y);
        if (d <= bd) { best = e; bd = d; }
      }
      if (!best) return;
      this.#say(reporter, ['📨', 'Report is ready'], now);
      this.#say(best, this.#pick(REVIEWS), now + 2000);
    }
  }

  /** Call every frame (cheap): shows due lines, and now and then starts a sync. */
  update(now) {
    this.clock = now;
    if (!this.enabled) return;
    const q = this.queue;
    for (let i = 0; i < q.length;) {
      if (q[i].at > now) { i++; continue; }
      const m = q.splice(i, 1)[0];
      const e = this.ops.ents.get(m.id);
      if (e) { e.chatter = { icon: m.icon, text: m.text, at: now }; this.said++; }
    }
    if (now < this.nextCheck) return;
    this.nextCheck = now + this.checkMs;
    for (const id of [...this.syncAt.keys()]) if (!this.ops.sessions.has(id)) this.syncAt.delete(id);
    for (const s of this.ops.sessions.values()) {
      const crew = [];
      for (const e of this.ops.ents.values()) if (e.session === s.id && !e.leaving && !e.away && WORKING.has(e.state)) crew.push(e);
      if (crew.length < 3) { this.syncAt.delete(s.id); continue; }
      const due = this.syncAt.get(s.id);
      if (due === undefined) { this.syncAt.set(s.id, now + 30_000); continue; }
      if (now < due) continue;
      const a = crew.splice(Math.floor(this.rng() * crew.length), 1)[0], b = crew[Math.floor(this.rng() * crew.length)];
      this.#say(a, SYNC.ask, now); this.#say(b, SYNC.yes, now + 1800); this.#say(a, SYNC.status, now + 3600);
      this.syncAt.set(s.id, now + this.syncMinMs + this.rng() * 60_000);
    }
  }
}
