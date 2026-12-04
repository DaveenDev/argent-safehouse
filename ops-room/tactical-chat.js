// Tactical Operations Room chat: message history, text wrapping, bubble layout and the "reported back" linger.
// Pure module (no DOM, no three.js) so it can be tested in Node. tactical.js draws what this decides.

export const MAX_MESSAGE_CHARS = 140;      // one wire line in the history
export const MAX_REPORT_CHARS = 1200;      // a spoken report or explanation in the Transcript (never truncated below its own cap)

/** Collapse whitespace and cut to `max` characters with an ellipsis. */
export function clampText(text, max = MAX_MESSAGE_CHARS) {
  const t = String(text ?? '').replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
}

/**
 * Word-wrap to `cols` characters per line (the HUD font is monospace, so this is exact), at most `maxLines`.
 * Words longer than a line are broken. If text is left over, the last line ends in an ellipsis.
 */
export function wrapLines(text, cols, maxLines) {
  const words = String(text ?? '').split(/\s+/).filter(Boolean);
  const lines = [];
  let cur = '';
  const push = () => { if (cur) lines.push(cur); cur = ''; };
  for (let w of words) {
    while (w.length > cols) {                       // break a long word
      if (cur) push();
      lines.push(w.slice(0, cols)); w = w.slice(cols);
    }
    if (!cur) cur = w;
    else if (cur.length + 1 + w.length <= cols) cur += ` ${w}`;
    else { push(); cur = w; }
  }
  push();
  if (lines.length <= maxLines) return lines;
  const out = lines.slice(0, maxLines);
  const last = out[maxLines - 1];
  out[maxLines - 1] = `${last.length >= cols ? last.slice(0, cols - 1) : last}…`;
  return out;
}

/**
 * Stop neighbouring stacks of bubbles from overlapping. Rects: [{ id, x, y, w, h }] with x the centre and y the
 * bottom edge, in the order of priority (the first keeps its place). A stack that collides is lifted above the
 * one it hits. Returns Map(id -> dy) with dy <= 0.
 */
export function layoutStacks(rects, gap = 4) {
  const placed = [];
  const out = new Map();
  for (const r of rects) {
    let y = r.y;
    for (let guard = 0; guard <= rects.length; guard++) {
      const hit = placed.find((p) => Math.abs(p.x - r.x) < (p.w + r.w) / 2 + gap && y > p.y - p.h - gap && y - r.h < p.y + gap);
      if (!hit) break;
      y = hit.y - hit.h - gap;
    }
    placed.push({ x: r.x, y, w: r.w, h: r.h });
    out.set(r.id, y - r.y);
  }
  return out;
}

/** Message history for the room, in time order: the boss's lines and the agents' spoken reports and answers. Never the Wire log (read/ran/edited lines). */
export class ChatLog {
  constructor(max = 300) { this.max = max; this.msgs = []; this.n = 0; }

  #add(m, max = MAX_MESSAGE_CHARS) {
    this.msgs.push({ n: ++this.n, ...m, text: clampText(m.text, max) });
    if (this.msgs.length > this.max) this.msgs.splice(0, this.msgs.length - this.max);
  }

  /**
   * A spoken report (an issue report or an explanation) for the Transcript: complete, once. It is not cut to MAX_MESSAGE_CHARS
   * (that limit is for one wire line); an explanation has its own cap (MAX_REPORT_CHARS). It is never turned into a bubble:
   * bubbles come from the ReportDirector (tactical-reports.js), the Transcript keeps the full history.
   */
  addReport(session, { id, name, title, kind = 'report', text, at }) {
    this.#add({ session, id, who: name, title, kind, at, icon: '', text }, MAX_REPORT_CHARS);
    return this.n;
  }

  addYou(session, text, at) {
    this.#add({ session, id: 'you', who: 'You', title: 'Boss', kind: 'you', at, icon: '💬', text });
    return this.n;
  }

  /** Delivery state of one of the boss's messages ('pending' | 'queued' | 'delivered'), by message number. */
  setStatus(n, delivery) { const m = this.msgs.find((x) => x.n === n); if (m) m.delivery = delivery; }

  /** The last `n` messages of one author that are younger than `maxAge`, oldest first. */
  recent(session, id, n, now, maxAge = 45_000) {
    const out = [];
    for (let i = this.msgs.length - 1; i >= 0 && out.length < n; i--) {
      const m = this.msgs[i];
      if (m.session === session && m.id === id && now - m.at <= maxAge) out.unshift(m);
    }
    return out;
  }

  /** All messages of a session in time order. */
  forSession(session) {
    return this.msgs.filter((m) => m.session === session).sort((a, b) => a.at - b.at || a.n - b.n);
  }

  /** The author of the newest message in a session (null if none). */
  latestAuthor(session) {
    let best = null;
    for (const m of this.msgs) if (m.session === session && (!best || m.at >= best.at)) best = m;
    return best ? { id: best.id, at: best.at } : null;
  }
}

export const REPLY_TTL_MS = 10 * 60_000;   // an arm nobody answered expires

/**
 * Lets the Handler's reply to the boss into the Transcript, and nothing else of its text. arm(session, now, mode) when a boss
 * message to that Handler was accepted. The mode says which Stop is the reply, so a Stop written before the message is never it:
 *   'live'   the Handler is about to start a turn with the message (inbox delivered on a prompt; console send while idle):
 *            the next Stop of the session.
 *   'prompt' the Handler is busy (console send mid-turn): the current turn's Stop is not the reply; wait for the next
 *            UserPromptSubmit (prompt()), then it is 'live'.
 *   'block'  delivered by the inbox's Stop-block: the Stop that blocked (stop_hook_active false) is the old turn, whichever order
 *            the events arrive in; the Stop that follows carries stop_hook_active true and is the reply.
 * take() is called for EVERY Handler Stop: it returns true once, when that Stop is the reply, and disarms (a Stop without text
 * still spends it). No arm, a wrong Stop, a repeated session+at, or a TTL older than REPLY_TTL_MS returns false.
 */
export class ReplyGate {
  constructor() { this.armed = new Map(); this.seen = new Map(); }
  arm(session, now = Date.now(), mode = 'live') {
    if (session) this.armed.set(session, { at: now, mode: mode === 'block' || mode === 'prompt' ? mode : 'live' });
  }
  /** A Handler UserPromptSubmit: a busy-armed message is now the turn being run. */
  prompt(session) { const a = this.armed.get(session); if (a?.mode === 'prompt') a.mode = 'live'; }
  take(session, at, hookActive = false) {
    const a = this.armed.get(session);
    if (!a) return false;
    if (at - a.at > REPLY_TTL_MS) { this.armed.delete(session); return false; }
    if (this.seen.get(session) === at) return false;
    if (a.mode === 'live' || (a.mode === 'block' && hookActive)) {
      this.seen.set(session, at);
      this.armed.delete(session);
      return true;
    }
    return false;
  }
}

/**
 * Keeps an operative at the table for a few seconds after it leaves, so its "reported back" bubble can be read.
 * `update(members, now)` returns the members plus anyone still lingering.
 */
export class Linger {
  constructor(holdMs = 6000) { this.holdMs = holdMs; this.prev = new Map(); this.ghosts = new Map(); }

  update(members, now) {
    const cur = new Map(members.map((e) => [e.id, e]));
    for (const [id, e] of this.prev) {
      if (cur.has(id) || this.ghosts.has(id) || e.kind !== 'op') continue;
      if (e.bubble?.at && now - e.bubble.at < this.holdMs) this.ghosts.set(id, { e, until: now + this.holdMs });
    }
    for (const [id, g] of this.ghosts) if (cur.has(id) || now >= g.until) this.ghosts.delete(id);
    this.prev = cur;
    return [...members, ...[...this.ghosts.values()].map((g) => g.e)];
  }
}
