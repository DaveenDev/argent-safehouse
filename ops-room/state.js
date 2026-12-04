// Ops state machine: Wire events -> characters, spots and a plain-words log.
// State comes only from events (plus elapsed time), so replaying a dead drop reproduces the scene.
// Pure module (no DOM) so it can be tested in Node.

export const AWAY_MS = 30 * 60_000;
export const GONE_MS = 6 * 3600_000;
export const BUBBLE_MS = 8_000;
const WALK_SPEED = 5;          // tiles per second
const BRIEF_HOLD_MS = 1_600;   // operative lingers in the Tactical Operations Room (zone id 'briefing') before walking to a desk
const DEDUPE_MS = 10 * 60_000;

const READ  = new Set(['Read', 'Grep', 'Glob', 'LS', 'WebSearch', 'WebFetch', 'NotebookRead', 'ToolSearch']);
const WRITE = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const SHELL = new Set(['Bash', 'PowerShell', 'BashOutput']);
const TASK  = new Set(['Task', 'Agent']);
export const TEST_RE = /\b(test|tests|jest|vitest|pytest|mocha|playwright|cypress|lint|eslint|prettier\s+--check|tsc|typecheck|clippy|go\s+vet|ruff|mypy|phpunit|rspec)\b/i;

export const STATE_LABEL = {
  arriving: 'arriving', briefed: 'reading the brief', reading: 'reading', typing: 'typing',
  terminal: 'at the terminal', testing: 'running tests', vault: 'in the Vault', briefing: 'in Tactical Ops',
  clearance: 'needs Clearance', shredding: 'shredding', break: 'mission complete', working: 'working',
  leaving: 'leaving', idle: 'idle', training: 'idle · training 🥷', watching: 'idle · watching', play: 'idle · pickleball 🏓',
};

export function codename(type) {
  const t = String(type || 'operative').split(':').pop();
  return t.split('-').map((w) => (w ? w[0].toUpperCase() + w.slice(1) : w)).join('-');
}

/** Ticker line text: demo lines carry a visible prefix. */
export const tickerText = (l) => `${l.demo ? 'DEMO · ' : ''}${l.text}`;

const base = (p) => String(p ?? '').split('/').pop();

export class Ops {
  constructor(world) {
    this.world = world;
    this.ents = new Map();      // id -> entity
    this.sessions = new Map();  // session id -> { id, project, handler, ops: [], stopped: [], posted: [], lastAt }
    this.taken = new Map();     // seat/spot id -> entity id
    this.log = [];              // newest first, max 50
    this.seq = 0;
    this.now = 0;
    this.onSpawn = null;        // (op, session) => void, called once when an operative is created
  }

  reset() {
    this.ents.clear(); this.sessions.clear(); this.taken.clear(); this.log = [];
  }

  // ───────────────────────────── events ─────────────────────────────

  apply(ev, { instant = false } = {}) {
    if (!ev || !ev.session || !ev.event) return;
    const at = ev.at ?? this.now;
    this.now = Math.max(this.now, at);
    const ctx = { at, instant };

    if (ev.event === 'SessionEnd') return this.#endSession(ev, ctx);

    const s = this.#session(ev);
    s.lastAt = at;
    s.lastEvent = ev.event;
    const h = this.#ensureHandler(s, ev, ctx);

    switch (ev.event) {
      case 'SessionStart':
        this.#say(h, '👋', ev.source === 'resume' ? 'back on duty' : 'reporting in', at);
        this.#go(h, 'desk', ctx, 'arriving');
        this.#log(at, h, `arrived (${s.project ?? 'no project'})`, 'start');
        break;

      case 'UserPromptSubmit':
        h.missionStart = at; h.missionEnd = null;
        this.#say(h, '📄', 'new brief', at);
        this.#go(h, 'desk', ctx, 'briefed');
        this.#log(at, h, 'received a new brief', 'brief');
        break;

      case 'PreToolUse': this.#preTool(s, h, ev, ctx); break;
      case 'PostToolUse': this.#postTool(s, h, ev, ctx); break;

      case 'Notification': {
        const a = this.#actor(s, h, ev, ctx);
        a.bubble = { icon: '❗', text: ev.note || 'needs you', at, sticky: true };
        this.#go(a, 'clearance', ctx, 'clearance');
        this.#log(at, a, `needs Clearance${ev.note ? `: ${ev.note}` : ''}`, 'alert');
        break;
      }

      case 'PreCompact':
        this.#say(h, '🗑️', 'shredding context', at);
        this.#go(h, 'shredder', ctx, 'shredding');
        this.#log(at, h, 'fed old context to the Shredder', 'shred');
        break;

      case 'Stop':
        h.missionEnd = at;
        this.#say(h, '☕', 'mission complete', at);
        this.#go(h, 'lounge', ctx, 'break');
        this.#log(at, h, 'completed the mission', 'done');
        break;

      case 'SubagentStart': this.#bindOrSpawn(s, h, ev.agent, ev.agentType, ctx); break;
      case 'SubagentStop': this.#subagentStop(s, h, ev, ctx); break;
      default: break;
    }
  }

  #preTool(s, h, ev, ctx) {
    const { at } = ctx;
    const a = this.#actor(s, h, ev, ctx);
    const tool = ev.tool ?? '';
    const t = ev.target;
    a.target = t;
    a.tool = tool;      // the last tool this agent used: the roster and the Kanban show a short form of it
    if (ev.cover) a.cover = ev.cover;

    if (TASK.has(tool)) {
      const type = ev.subagent || 'general-purpose';
      this.#say(a, '📋', `briefing ${codename(type)}`, at);
      this.#go(a, 'briefing', ctx, 'briefing');
      const op = this.#spawnOp(s, h, type, ctx, { bg: !!ev.bg, desc: ev.desc });
      this.#log(at, a, `briefed ${op.name}${ev.desc ? `: ${ev.desc}` : ''}`, 'task');
      return;
    }
    if (ev.dossier) {
      this.#say(a, '🗂️', base(t) || 'Dossier', at);
      this.#go(a, 'vault', ctx, 'vault');
      this.#log(at, a, `checked the Dossier (${base(t)})`, 'vault');
      return;
    }
    if (READ.has(tool)) {
      this.#say(a, '🔍', tool === 'Read' ? base(t) : t, at);
      this.#go(a, 'desk', ctx, 'reading');
      const verb = { Read: `read ${base(t)}`, Grep: `searched for “${t}”`, Glob: `scanned ${t}`,
        WebSearch: `searched the web: ${t}`, WebFetch: `pulled ${t}` }[tool] ?? `looked up ${t ?? tool}`;
      this.#log(at, a, verb, 'read');
      return;
    }
    if (WRITE.has(tool)) {
      this.#say(a, '⌨️', base(t), at);
      this.#go(a, 'desk', ctx, 'typing');
      this.#log(at, a, `${tool === 'Write' ? 'wrote' : 'edited'} ${base(t)}`, 'write');
      return;
    }
    if (SHELL.has(tool)) {
      const cmd = String(t ?? '');
      const cover = /cover\.sh\s+(\S+)\s+(\S+)/.exec(cmd);
      if (cover) {
        const who = s.ops.map((id) => this.ents.get(id)).find((o) => o && o.type.split(':').pop() === cover[1]) ?? a;
        who.branch = `mission/${cover[1]}/${cover[2]}`;
      }
      if (/burn\.sh/.test(cmd)) a.branch = null;
      if (TEST_RE.test(cmd)) {
        this.#say(a, '🧪', cmd, at);
        this.#go(a, 'lab', ctx, 'testing');
        this.#log(at, a, `ran tests in ${s.project ?? 'the project'}/`, 'test');
      } else {
        this.#say(a, '>_', cmd, at);
        this.#go(a, 'desk', ctx, 'terminal');
        this.#log(at, a, `ran \`${cmd}\``, 'shell');
      }
      return;
    }
    const short = tool.startsWith('mcp__') ? tool.split('__').slice(1).join(' › ') : tool;
    this.#say(a, '⚙️', short, at);
    this.#go(a, 'desk', ctx, 'working');
    if (tool !== 'TodoWrite') this.#log(at, a, `used ${short}`, 'tool');
  }

  #postTool(s, h, ev, ctx) {
    const a = this.#actor(s, h, ev, ctx);
    if (TASK.has(ev.tool) && !ev.bg) {
      const type = ev.subagent || 'general-purpose';
      if (!this.#consume(s.stopped, type, ctx.at)) {
        const op = this.#oldestOp(s, type);
        if (op) { this.#retireOp(s, op, ctx); s.posted.push({ type: op.type, at: ctx.at }); }
      }
    }
    // tool finished (after any Clearance was granted): back to the desk
    if (a.state !== 'break') this.#go(a, 'desk', ctx, 'working');
  }

  #subagentStop(s, h, ev, ctx) {
    let op = ev.agent ? s.ops.map((id) => this.ents.get(id)).find((o) => o?.agentId === ev.agent) : null;
    if (!op) {
      if (this.#consume(s.posted, ev.agentType, ctx.at)) return; // PostToolUse already retired it
      op = this.#oldestOp(s, ev.agentType) ?? (ev.agentType ? null : this.#oldestOp(s));
    }
    if (!op) return;
    this.#retireOp(s, op, ctx);
    if (!op.bg) s.stopped.push({ type: op.type, at: ctx.at });
  }

  #endSession(ev, ctx) {
    const s = this.sessions.get(ev.session);
    if (!s) return;
    const h = this.ents.get(s.handler);
    for (const id of s.ops) { const o = this.ents.get(id); if (o) this.#leave(o, ctx); }
    if (h) { this.#leave(h, ctx); this.#log(ctx.at, h, 'left the safehouse', 'end'); }
    this.sessions.delete(ev.session);
  }

  // ───────────────────────────── entities ─────────────────────────────

  #session(ev) {
    let s = this.sessions.get(ev.session);
    if (!s) {
      s = { id: ev.session, project: ev.project, handler: null, ops: [], stopped: [], posted: [], lastAt: ev.at };
      this.sessions.set(ev.session, s);
    }
    // A session keeps the first project it reports: its shell may `cd` into subfolders later.
    if (!s.project && ev.project && !ev.agent && !ev.cover) s.project = ev.project;
    return s;
  }

  #newEnt(props) {
    const e = {
      id: `e${++this.seq}`, x: 0, y: 0, dx: 0, face: 'd', path: [], goal: null,
      seat: null, spot: null, state: 'idle', bubble: null, target: null, tool: null, branch: null, cover: null,
      missionStart: null, missionEnd: null, pending: null, leaving: false, walking: false, ...props,
    };
    this.ents.set(e.id, e);
    return e;
  }

  #ensureHandler(s, ev, ctx) {
    let h = s.handler && this.ents.get(s.handler);
    if (h) return h;
    h = this.#newEnt({ kind: 'handler', type: 'handler', name: 'Handler', session: s.id, missionStart: ctx.at });
    s.handler = h.id;
    h.seat = this.#allocHandlerSeat(h);
    const door = this.#pickSpot('entrance', h, false);
    if (ctx.instant || !door) this.#place(h, h.seat);
    else { this.#place(h, door); this.#go(h, 'desk', ctx, 'arriving'); }
    return h;
  }

  #spawnOp(s, h, type, ctx, extra = {}) {
    const op = this.#newEnt({
      kind: 'op', type, name: codename(type), session: s.id, parent: h.id, missionStart: ctx.at,
      agentId: null, ...extra,
    });
    s.ops.push(op.id);
    try { this.onSpawn?.(op, s); } catch { /* an observer must never break the scene */ }
    op.seat = this.#allocOpSeat(op, h);
    if (ctx.instant) { this.#place(op, op.seat); op.state = 'working'; return op; }
    const spot = this.#pickSpot('briefing', op, true);
    if (spot) { this.#place(op, spot); op.spot = spot; }
    else this.#place(op, this.world.spots.briefing[0]);
    op.state = 'briefed';
    this.#say(op, '📋', extra.desc || 'new mission', ctx.at);
    op.pending = { place: 'desk', state: 'working', at: ctx.at + BRIEF_HOLD_MS };
    return op;
  }

  /** Find the operative an event belongs to (agent_id / agent_type), or the handler. */
  #actor(s, h, ev, ctx) {
    if (!ev.agent) return h;
    return this.#bindOrSpawn(s, h, ev.agent, ev.agentType, ctx);
  }

  #bindOrSpawn(s, h, agentId, agentType, ctx) {
    const ops = s.ops.map((id) => this.ents.get(id)).filter((o) => o && !o.leaving);
    let op = agentId && ops.find((o) => o.agentId === agentId);
    if (op) return op;
    op = ops.find((o) => !o.agentId && (!agentType || o.type === agentType));
    if (!op) op = this.#spawnOp(s, h, agentType || 'operative', ctx);
    if (agentId) op.agentId = agentId;
    return op;
  }

  #oldestOp(s, type) {
    return s.ops.map((id) => this.ents.get(id)).find((o) => o && !o.leaving && (!type || o.type === type)) ?? null;
  }

  #consume(list, type, at) {
    for (let i = list.length - 1; i >= 0; i--) if (at - list[i].at > DEDUPE_MS) list.splice(i, 1);
    const i = list.findIndex((x) => !type || x.type === type);
    if (i < 0) return false;
    list.splice(i, 1);
    return true;
  }

  #retireOp(s, op, ctx) {
    s.ops = s.ops.filter((id) => id !== op.id);
    op.missionEnd = ctx.at;
    this.#say(op, '✅', 'reported back', ctx.at);
    this.#log(ctx.at, op, 'reported back', 'done');
    this.#leave(op, ctx);
  }

  #leave(e, ctx) {
    e.leaving = true;
    e.pending = null;
    this.#release(e, true);
    if (ctx.instant) { this.#remove(e); return; }
    const door = this.#pickSpot('entrance', e, false);
    if (!door) { this.#remove(e); return; }
    this.#walkTo(e, door);
    e.state = 'leaving';
  }

  #remove(e) {
    this.#release(e, true);
    this.ents.delete(e.id);
  }

  // ───────────────────────────── places ─────────────────────────────

  #allocHandlerSeat(h) {
    const free = (p) => p.seats.filter((st) => !this.taken.has(st.id)).length;
    const hasHandler = (p) => p.seats.some((st) => this.ents.get(this.taken.get(st.id))?.kind === 'handler');
    const pods = [...this.world.pods].sort((a, b) =>
      (hasHandler(a) - hasHandler(b)) || (free(b) - free(a)) || (a.n - b.n));
    for (const p of pods) {
      const st = p.seats.find((x) => !this.taken.has(x.id));
      if (st) { this.taken.set(st.id, h.id); return st; }
    }
    return this.#overflowSeat(h);
  }

  #allocOpSeat(op, h) {
    const pod = h.seat?.pod;
    const order = [
      ...(pod != null ? this.world.pods[pod].seats : []),
      ...this.world.deskSeats,
    ];
    for (const st of order) if (!this.taken.has(st.id)) { this.taken.set(st.id, op.id); return st; }
    return this.#overflowSeat(op);
  }

  #overflowSeat(e) {
    for (const kind of ['touchdown', 'canteen', 'lounge', 'briefing']) {
      const st = this.#pickSpot(kind, e, true);
      if (st) return st;
    }
    return this.world.spots.briefing[0];
  }

  #pickSpot(kind, e, reserve) {
    const list = this.world.spots[kind] ?? [];
    if (!reserve && kind === 'entrance') return list[Number(e.id.slice(1)) % list.length] ?? null;
    const st = list.find((x) => !this.taken.has(x.id) || this.taken.get(x.id) === e.id) ?? (reserve ? null : list[0]);
    if (st && reserve) this.taken.set(st.id, e.id);
    return st ?? null;
  }

  #release(e, all = false) {
    if (e.spot && this.taken.get(e.spot.id) === e.id) this.taken.delete(e.spot.id);
    e.spot = null;
    if (all && e.seat && this.taken.get(e.seat.id) === e.id) this.taken.delete(e.seat.id);
  }

  #go(e, place, ctx, state) {
    if (e.leaving) return;
    if (state) e.state = state;
    e.pending = null;
    let dest;
    if (place === 'desk') { this.#release(e); dest = e.seat; }
    else {
      if (e.spot?.kind === place) dest = e.spot;
      else {
        this.#release(e);
        dest = this.#pickSpot(place, e, true) ?? (place === 'lounge' ? this.#pickSpot('canteen', e, true) : null);
        if (!dest) dest = this.world.spots[place]?.[0] ?? e.seat;
        else e.spot = dest;
      }
    }
    if (!dest) return;
    if (ctx.instant) this.#place(e, dest);
    else this.#walkTo(e, dest);
  }

  #place(e, spot) {
    e.x = spot.x; e.y = spot.y; e.dx = spot.dx ?? 0; e.face = spot.face ?? 'd';
    e.path = []; e.goal = spot; e.walking = false;
  }

  #walkTo(e, spot) {
    e.goal = spot;
    const p = this.world.path({ x: e.x, y: e.y }, spot);
    if (p === null) { this.#place(e, spot); return; }
    e.path = p;
    e.walking = p.length > 0;
    if (!e.walking) { e.face = spot.face ?? e.face; }
  }

  #say(e, icon, text, at) {
    e.bubble = { icon, text: text ? String(text).slice(0, 40) : '', at };
  }

  #log(at, e, text, kind) {
    const who = e.kind === 'handler' ? `Handler·${this.sessions.get(e.session)?.project ?? '?'}` : e.name;
    const demo = String(e.session ?? '').startsWith('demo:');   // demo sessions are client-only: tag them so the ticker never passes them off as live
    this.log.unshift({ at, who, text, kind, ent: e.id, demo });
    if (this.log.length > 50) this.log.length = 50;
  }

  // ───────────────────────────── time ─────────────────────────────

  // ───────────── hooks for add-ons (the Range): move an entity without touching `taken` ─────────────

  /** Walk `e` to an arbitrary spot object and set its state. Does not reserve the spot. */
  walk(e, spot, state) {
    if (e.leaving) return;
    e.pending = null;
    this.#release(e);
    if (state) e.state = state;
    this.#walkTo(e, spot);
  }

  /** Send `e` to a named place ('desk', 'clearance', ...) now, with a walk. */
  send(e, place, state) { this.#go(e, place, { at: this.now, instant: false }, state); }

  /** Add a plain-words line to the Wire ticker. */
  note(e, text, kind) { this.#log(this.now, e, text, kind); }

  /** Advance animation. `now` is wall-clock ms. */
  tick(dt, now) {
    this.now = Math.max(this.now, now);
    for (const s of [...this.sessions.values()]) {
      if (now - s.lastAt > GONE_MS) this.#endSession({ session: s.id }, { at: now, instant: true });
    }
    for (const e of [...this.ents.values()]) {
      const s = this.sessions.get(e.session);
      e.away = !!s && now - s.lastAt > AWAY_MS && !e.walking;

      if (e.pending && now >= e.pending.at) {
        const p = e.pending; e.pending = null;
        this.#go(e, p.place, { at: now, instant: false }, p.state);
      }
      if (e.walking) this.#step(e, dt);
      else if (e.leaving) this.#remove(e);
    }
  }

  /** Resolve all pending moves instantly (used after a snapshot fast-forward). */
  settle(now) {
    for (const e of [...this.ents.values()]) {
      if (e.pending) { const p = e.pending; e.pending = null; e.state = p.state; this.#go(e, p.place, { at: now, instant: true }); }
      if (e.walking && e.goal) this.#place(e, e.goal);
      if (e.leaving) this.#remove(e);
    }
  }

  #step(e, dt) {
    let budget = WALK_SPEED * dt;
    while (budget > 0 && e.path.length) {
      const n = e.path[0];
      const ddx = n.x - e.x, ddy = n.y - e.y;
      const d = Math.hypot(ddx, ddy);
      if (Math.abs(ddx) > Math.abs(ddy)) e.face = ddx > 0 ? 'r' : 'l';
      else if (ddy !== 0) e.face = ddy > 0 ? 'd' : 'u';
      if (d <= budget) { e.x = n.x; e.y = n.y; budget -= d; e.path.shift(); }
      else { e.x += (ddx / d) * budget; e.y += (ddy / d) * budget; budget = 0; }
    }
    // ease the half-tile seat offset in during the final steps
    const tdx = e.goal?.dx ?? 0;
    e.dx += Math.sign(tdx - e.dx) * Math.min(Math.abs(tdx - e.dx), dt * 2);
    if (!e.path.length) {
      e.walking = false;
      e.dx = tdx;
      if (e.goal?.face) e.face = e.goal.face;
    }
  }

  // ───────────────────────────── views ─────────────────────────────

  roster() {
    const out = [];
    for (const s of this.sessions.values()) {
      const h = this.ents.get(s.handler);
      if (!h) continue;
      out.push({ session: s, handler: h, ops: s.ops.map((id) => this.ents.get(id)).filter(Boolean) });
    }
    return out;
  }

  sitting(e) { return !e.walking && !!e.goal && e.x === e.goal.x && e.y === e.goal.y &&
    ['desk', 'briefing', 'lab', 'lounge', 'canteen', 'touchdown'].includes(e.goal.kind); }
}
