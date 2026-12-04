// Lobby news, Ops Room side. DOM-free (Node tests import it on a simulated clock, like range.js).
//   NewsFeed    polls the Wire's GET /news, remembers the on/off choice (localStorage argent.news), serves canned
//               stories in demo/replay so no request goes out.
//   LoungeChat  when two or more agents (or one agent and an office resident) stand within NEAR_TILES, they chat about a
//               story in speech bubbles. A lone real agent keeps waiting in the Lounge (see waiting) and one resident
//               is sent over to it. Lines: the Wire's written script (item.talk, up to 90 characters a line), else
//               three template lines by mood and role (short quips). The full line goes to the Wire ticker (ops.note).
//   StoryMemory the one place that picks a story and remembers it for 6 h; the residents (life.js) use it too.
// Story text is untrusted DATA from the Wire: it only ever reaches textContent or canvas text, never markup.
import { hash } from './render.js';

export const STORE_KEY = 'argent.news';
export const POLL_MS = 10 * 60_000;
export const EMPTY_RETRY_MS = [30_000, 60_000, 120_000];
export const SCRIPT_RETRY_MS = [90_000, 180_000];   // stories but no written chat scripts yet (the Wire writes them in the background): look again, twice
export const FETCH_TIMEOUT_MS = 15_000;   // a hung Wire must not leave a poll pending (and `busy` set) for ever
export const DISCUSSED_MS = 6 * 3600_000;
export const MOODS = ['positive', 'tech', 'business', 'serious', 'general'];
const CATEGORIES = ['world', 'tech', 'business', 'science', 'local'];
const QUIP_MAX = 25;     // the canvas bubble shows 26 characters
const FULL_MAX = 140;    // the Tactical chat limit

const clip = (s, max) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t; };

/** href that is safe to put in a link: http or https only, else ''. */
export function safeHref(url) {
  try { const u = new URL(String(url ?? '')); return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : ''; } catch { return ''; }
}

/** "just now", "12 min ago", "3 h ago", "2 d ago". */
export function ageText(ms) {
  if (!Number.isFinite(ms)) return '';
  const m = Math.floor(Math.max(0, ms) / 60_000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  return h < 48 ? `${h} h ago` : `${Math.floor(h / 24)} d ago`;
}

export const TALK_LINE_MAX = 90;   // one written line (the Wire cuts at the same length)
// cut by code points, never inside a surrogate pair
const clipLine = (s) => { const t = s.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').replace(/\s+/g, ' ').trim(); const cp = Array.from(t); return cp.length > TALK_LINE_MAX ? `${cp.slice(0, TALK_LINE_MAX - 1).join('').trimEnd()}…` : t; };

/** A Wire-written script [{ s: 0|1|2, t }]: 4 to 6 well-formed lines by at least two speakers (extra lines are dropped), else null (templates are used). */
export function cleanTalk(talk) {
  if (!Array.isArray(talk)) return null;
  const lines = [];
  for (const l of talk) {
    if (!l || !Number.isInteger(l.s) || l.s < 0 || l.s > 2 || typeof l.t !== 'string') continue;
    const t = clipLine(l.t);
    if (t) lines.push({ s: l.s, t });
    if (lines.length === 6) break;
  }
  return lines.length >= 4 && new Set(lines.map((l) => l.s)).size >= 2 ? lines : null;
}

/**
 * Map a script's speakers onto `n` participants so that every participant that can speak does. Returns
 * { cast, lines: [{ who, text }] }: `cast` is how many participants take part (fewer than n when the script has fewer
 * speakers, so nobody stands there mute); `who` is 0..cast-1.
 */
export function castTalk(talk, n) {
  const order = [];
  for (const l of talk) if (!order.includes(l.s)) order.push(l.s);
  const cast = Math.max(1, Math.min(n, order.length));
  return { cast, lines: talk.map((l) => ({ who: order.indexOf(l.s) % cast, text: l.t })) };
}

/**
 * The 6 h memory of told stories, and the one way to choose the next one. Shared by the Lounge chat and the office
 * residents (life.js), so both prefer a Wire-written script and neither repeats a story.
 */
export class StoryMemory {
  constructor(ttlMs = DISCUSSED_MS) { this.told = new Map(); this.ttlMs = ttlMs; }
  has(id) { return this.told.has(id); }
  /** Stories nobody told within the memory time. */
  fresh(stories, now) {
    for (const [id, at] of this.told) if (now - at > this.ttlMs) this.told.delete(id);
    return (stories ?? []).filter((s) => s && !this.told.has(s.id));
  }
  /**
   * Choose a story and mark it told: a random one with a written script, else the best-scored (templates). null: none
   * left, or no more than `keep` left (the residents keep a few back for a real agent that stands waiting).
   */
  take(stories, now, rng = Math.random, keep = 0) {
    const fresh = this.fresh(stories, now);
    if (fresh.length <= keep) return null;
    const scripted = fresh.filter((s) => s.talk?.length);
    const story = scripted.length ? scripted[Math.floor(rng() * scripted.length)] : [...fresh].sort((a, b) => b.score - a.score)[0] ?? null;
    if (story) this.told.set(story.id, now);
    return story;
  }
}

/** Validate what the Wire sent: only well-formed stories survive, every field is plain clipped text. */
export function cleanItems(list) {
  const out = [];
  for (const i of Array.isArray(list) ? list : []) {
    if (!i || typeof i.title !== 'string' || !i.title.trim()) continue;
    const url = safeHref(i.url);
    if (!url) continue;
    const at = Date.parse(i.publishedAt);
    const item = {
      id: clip(typeof i.id === 'string' ? i.id : url, 64), title: clip(i.title, 140), source: clip(i.source, 40), url,
      category: CATEGORIES.includes(i.category) ? i.category : 'world', mood: MOODS.includes(i.mood) ? i.mood : 'general',
      publishedAt: Number.isFinite(at) ? at : null, summary: clip(i.summary, 240), score: Number.isFinite(i.score) ? i.score : 0,
    };
    const talk = cleanTalk(i.talk);
    if (talk) item.talk = talk;
    out.push(item);
  }
  return out;
}

/** A few canned stories for demo/replay: nothing goes out on the network. `now` stamps their age. */
export function cannedStories(now) {
  const mk = (id, title, source, category, mood, ageMin, summary) => ({ id: `demo-${id}`, title, source, category, mood, url: `https://example.com/demo/${id}`, publishedAt: now - ageMin * 60_000, summary, score: 60 - id });
  return [
    mk(1, 'Local team ships a tool that explains its own error messages', 'Demo Daily', 'tech', 'tech', 25, 'Sample story for the demo, not real news.'),
    mk(2, 'Volunteers rescue a stranded sea turtle and release it at dawn', 'Demo Daily', 'world', 'positive', 70, 'Sample story for the demo, not real news.'),
    mk(3, 'Coffee prices settle as harvest forecasts improve', 'Demo Business', 'business', 'business', 110, 'Sample story for the demo, not real news.'),
    mk(4, 'City opens a new bridge ahead of schedule in Davao', 'Demo Local', 'local', 'general', 160, 'Sample story for the demo, not real news.'),
    mk(5, 'Floods close roads across the region as rescue crews respond', 'Demo Daily', 'world', 'serious', 200, 'Sample story for the demo, not real news.'),
  ];
}

export class NewsFeed {
  constructor({ fetchFn = (...a) => fetch(...a), storage, now = () => Date.now(), timeoutMs = FETCH_TIMEOUT_MS } = {}) {
    this.fetchFn = fetchFn; this.now = now; this.timeoutMs = timeoutMs;
    this.storage = storage === undefined ? NewsFeed.defaultStorage() : storage;
    this.enabled = this.#load();            // the human's choice: on unless they turned it off
    this.canned = false;                    // demo / replay: canned stories, no request
    this.status = 'idle';                   // idle | loading | ok | offline | disabled (the Wire has news switched off)
    this.items = [];
    this.updatedAt = null;
    this.listeners = new Set();
    this.busy = false;
    this.retries = 0;                       // empty polls in a row (see start)
    this.scriptRetries = 0;                 // polls in a row that had stories but no scripts (see start)
    this.timer = null;
  }

  /**
   * Poll now, then keep polling: every POLL_MS, but while the Wire has no stories yet (its first fetch may still be
   * running) retry after 30 s, 60 s and 120 s first. Stories without any chat script (the Wire writes them in the
   * background after a refresh) are looked at again after 90 s and 180 s, so a page opened right after a Wire start does
   * not keep template chat for 10 minutes. `setTimer` is injectable for tests.
   */
  start(setTimer = (fn, ms) => setTimeout(fn, ms)) {
    const run = async () => {
      await this.poll();
      const live = this.enabled && !this.canned && this.status !== 'disabled';
      const empty = live && !this.items.length;
      const unscripted = live && this.items.length > 0 && !this.items.some((s) => s.talk?.length);
      let delay = POLL_MS;
      if (empty && this.retries < EMPTY_RETRY_MS.length) delay = EMPTY_RETRY_MS[this.retries++];
      else if (unscripted && this.scriptRetries < SCRIPT_RETRY_MS.length) { this.retries = 0; delay = SCRIPT_RETRY_MS[this.scriptRetries++]; }
      else { this.retries = 0; this.scriptRetries = 0; }
      this.timer = setTimer(run, delay);
    };
    return run();
  }

  static defaultStorage() { try { return typeof localStorage !== 'undefined' ? localStorage : null; } catch { return null; } }
  #load() { try { return this.storage?.getItem(STORE_KEY) !== '0'; } catch { return true; } }
  onChange(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  #emit() { for (const fn of this.listeners) fn(this); }

  /** Stories the chat and the panel may use right now: none while off. */
  stories() { return this.enabled ? this.items : []; }

  setEnabled(on) {
    on = !!on;
    if (on === this.enabled) return;
    this.enabled = on;
    try { this.storage?.setItem(STORE_KEY, on ? '1' : '0'); } catch { /* private mode: fine */ }
    this.#emit();
    if (on) this.poll();
  }

  setCanned(on) {
    on = !!on;
    if (on === this.canned) return;
    this.canned = on;
    if (on) { this.items = cannedStories(this.now()); this.status = 'ok'; this.updatedAt = this.now(); this.#emit(); }
    else { this.items = []; this.status = 'idle'; this.#emit(); this.poll(); }
  }

  /** Ask the Wire for the headlines. Never throws. A failed poll keeps the stories it already has. */
  async poll() {
    if (!this.enabled || this.canned || this.busy) return;
    this.busy = true;
    if (!this.items.length) { this.status = 'loading'; this.#emit(); }
    try {
      const r = await this.fetchFn('/news', { cache: 'no-store', signal: AbortSignal.timeout(this.timeoutMs) });
      if (!r.ok) throw new Error(String(r.status));
      const j = await r.json();
      if (this.canned) return;                                   // demo started while the request was out
      if (j?.enabled === false) { this.status = 'disabled'; this.items = []; }
      else { this.items = cleanItems(j?.items); this.status = 'ok'; this.updatedAt = this.now(); }
    } catch { if (!this.canned) this.status = this.items.length ? 'ok' : 'offline'; }
    finally { this.busy = false; this.#emit(); }
  }

  /** One line of plain words for the panel's empty and error states, or '' when there are stories. */
  emptyText() {
    if (!this.enabled) return 'News is off';
    if (this.items.length) return '';
    return { disabled: 'News is switched off on this Wire (ARGENT_NEWS=0)', offline: 'Cannot reach the Wire: no news right now', loading: 'Loading stories…' }[this.status] ?? 'No stories yet';
  }
}

// ───────────────────────────── scripts: templates by mood and role ─────────────────────────────

export const ROLES = ['developer', 'ops', 'curious'];
// 'quip|full line'. {h} is the headline, {src} the source name.
const OPENERS = {
  tech: ['Did you see: {h}?', 'Hot off {src}: {h}', 'Apparently: {h}. Thoughts?', 'Tech desk says: {h}'],
  positive: ['Good news for once: {h}', 'Did you see: {h}? Nice.', 'Cheerful one from {src}: {h}'],
  business: ['Money talk on {src}: {h}', 'Did you see: {h}?', '{src} reports: {h}. Worth a look?'],
  general: ['Did you see: {h}?', 'Reading {src}: {h}', 'Random headline: {h}'],
  serious: ['Sobering one on {src}: {h}', 'Heavy news today: {h}', 'Not a light one, but: {h}'],
};
const CAT_OPENERS = { local: ['Close to home: {h}', 'Local news: {h}'], world: ['From around the world: {h}'], science: ['Science corner: {h}'] };
const REPLIES = {
  tech: {
    developer: ['Ship it already|Honestly, I want to read the changelog before I believe any of it.', 'Link the repo|Link the repo and I will form an opinion.'],
    ops: ['Who is on call?|Cool, but who gets paged when it falls over at 3 a.m.?', 'Check the SLA first|Nice demo. What does it cost to run and how does it fail?'],
    curious: ['How does it work?|Hold on, how does that actually work under the hood?', 'Tell me more!|Okay now I need to read the whole article.'],
  },
  positive: {
    developer: ['Nice, a good one|Finally something that is not a stack trace.', 'Made my day|That deserves a merge party.'],
    ops: ['All green today|Love a status page with nothing red on it.', 'Take the win|Noted. Logging it as an incident-free headline.'],
    curious: ['Really? Aww|Wait, really? Tell me everything.', 'Love that!|More like this, please.'],
  },
  business: {
    developer: ['Budget talk...|As long as it funds the roadmap I am listening.', 'Number go up?|So does that mean a bigger compute budget?'],
    ops: ['Mind the burn rate|Fine, just keep an eye on the burn rate.', 'Costs, always costs|Every headline is a cost line to me.'],
    curious: ['Who wins here?|Who actually benefits from that, though?', 'Huh, interesting|Never thought about it from that angle.'],
  },
  general: {
    developer: ['Huh, noted|Huh. Adding that to my pile of things to read.', 'Back to code soon|Good to know. Back to the keyboard soon.'],
    ops: ['Noted for the log|Noted. Filing it under not my pager.', 'Keep an eye on it|Keep an eye on it, that is all I will say.'],
    curious: ['What is the story?|Wait, what is the backstory there?', 'Why now, I wonder|Why is that coming out right now, I wonder.'],
  },
  serious: {
    developer: ['That is rough|That is rough. Hope everyone is okay.', 'Thinking of them|Hard to read. Thinking of everyone affected.'],
    ops: ['Sobering stuff|Sobering. Puts our small outages in perspective.', 'Stay safe, all|I hope the responders have what they need.'],
    curious: ['Hope they are okay|I hope everyone involved is okay.', 'Hoping for updates|I will keep an eye out for updates on that.'],
  },
};
const CLOSERS = {
  light: {
    developer: ['Back to the code|Anyway, back to the code.', 'Coffee refill?|Coffee refill, then back to it.', 'Ping me if it ships|Ping me if it actually ships.'],
    ops: ['Back on watch|Right, back to watching the dashboards.', 'Logging it|Logged. Back to the queue.', 'Break ends soon|Break is almost over, finish your coffee.'],
    curious: ['Good chat!|Fun chat, let us do it again.', 'Reading more later|I am going to read the full story later.', 'Share more news?|Send me anything else you find.'],
  },
  sober: {
    developer: ['Take care|Take care of yourselves out there.', 'A quiet moment|Let us take a quiet moment, then back to work.'],
    ops: ['Stay safe|Stay safe, everyone.', 'Back on watch|Back on watch. Stay safe.'],
    curious: ['Thanks for sharing|Thanks for sharing that, even if it is heavy.', 'Be kind today|Be kind to each other today.'],
  },
};

/** Which role an agent plays in the chat: stable per entity. */
export const roleOf = (id) => ROLES[(hash(`news-role:${id}`) >>> 0) % ROLES.length];

/**
 * The three lines of a conversation about `story`: [{ who: 0|1, icon, quip, full }]. `pick(list, slot)` chooses a
 * variant (injectable so tests and the chat can avoid repeats). Pure.
 */
export function scriptFor(story, roleA, roleB, pick = (list) => list[0]) {
  const mood = MOODS.includes(story.mood) ? story.mood : 'general';
  const sober = mood === 'serious';
  const h = clip(story.title, 95).replace(/[.!?…]+$/, '');
  const fill = (t) => t.replaceAll('{h}', h).replaceAll('{src}', story.source || 'the news');
  const openers = [...OPENERS[mood], ...(sober ? [] : CAT_OPENERS[story.category] ?? [])];
  const open = fill(pick(openers, `open:${mood}`));
  const [rq, rf] = pick(REPLIES[mood][roleB], `reply:${mood}:${roleB}`).split('|');
  const [cq, cf] = pick(CLOSERS[sober ? 'sober' : 'light'][roleA], `close:${sober}:${roleA}`).split('|');
  return [
    { who: 0, icon: '📰', quip: clip(h, QUIP_MAX), full: clip(open, FULL_MAX) },
    { who: 1, icon: '💬', quip: clip(rq, QUIP_MAX), full: clip(rf, FULL_MAX) },
    { who: 0, icon: sober ? '🕊️' : '☕', quip: clip(cq, QUIP_MAX), full: clip(cf, FULL_MAX) },
  ];
}

// ───────────────────────────── the lounge conversation ─────────────────────────────

export const NEAR_TILES = 4;            // 2 or 3 idle agents within this many tiles of each other can chat
export const WAIT_MAX_MS = 90_000;      // a lone agent is kept in the Lounge this long while a resident comes over
export const KEEP_FOR_AGENTS = 2;       // stories the residents leave untold (in scenes and in chats among themselves) for a real agent that waits
export const MEET_MAX_MS = 60_000;     // a resident sent over gives up (and is released) after this long
const HANDLER_FREE = new Set(['break', 'training', 'watching']);
const OP_FREE = new Set(['idle', 'break']);

export class LoungeChat {
  /**
   * ops: the Ops state. feed: a NewsFeed. busy(entity): true when the entity is seated at a Tactical meeting.
   * life: the office residents (life.js, optional; main.js sets `lc.life` once it exists). rng: () => 0..1 (injectable).
   * Times are wall-clock ms, the same clock as ops.tick.
   */
  constructor(ops, feed, { rng = Math.random, busy = () => false, life = null, memory = new StoryMemory(), minGapMs = 60_000, jitterMs = 30_000, armMs = 3000, lineGapMs = 4500, talkGapMs = 6000, waitMs = WAIT_MAX_MS } = {}) {
    this.ops = ops; this.feed = feed; this.rng = rng; this.busy = busy; this.life = life; this.memory = memory;
    this.minGapMs = minGapMs; this.jitterMs = jitterMs; this.armMs = armMs; this.lineGapMs = lineGapMs; this.talkGapMs = talkGapMs; this.waitMs = waitMs;
    this.convo = null;                  // { ids: [2 or 3 ids], story, lines, i, nextAt, gap }
    this.nextStartAt = 0;
    this.armedAt = null;                // when a nearby group of eligible agents was first seen
    this.discussed = memory.told;       // story id -> when (shared with the office residents)
    this.last = new Map();              // template slot -> last variant index (so lines do not repeat back to back)
    this.started = 0;                   // conversations started (tests, debugging)
    this.nowMs = 0;
    this.waitSince = new Map();         // real agent id -> when it first stood free to chat (see waiting)
    this.meet = null;                   // { rid, aid, at }: a resident sent over to a lone real agent
  }

  /** True while this entity is in a conversation: the Range leaves it where it is. */
  holds(id) { return !!this.convo && this.convo.ids.includes(id); }

  /**
   * True while a lone real agent on a break waits for a partner (a resident is on its way or about to arrive) and a story
   * is ready: the Range leaves it in the Lounge, for at most `waitMs` since it first stood free.
   */
  waiting(e) {
    const since = this.waitSince.get(e.id);
    return since !== undefined && e.state === 'break' && this.nowMs - since < this.waitMs && this.#canChat(this.nowMs) && this.#partnerPossible(e);
  }

  /** A resident is on the floor or already sent over, or will arrive soon. While ANOTHER session works none comes (Life only shows them in an idle office): the Range may take the agent. */
  #partnerPossible(e) {
    if (this.meet || this.life?.list.some((r) => r.mode === 'in' && !r.exiting)) return true;
    const idleMs = this.life?.idleAfterMs?.() ?? 20_000;
    for (const [sid, s] of this.ops.sessions) if (sid !== e.session && this.nowMs - s.lastAt <= idleMs) return false;
    return true;
  }

  /** Chat is possible at all: news on, office residents there to talk to, and a story nobody told in 6 h. */
  #canChat(now) { return this.feed.enabled && !!this.life?.enabled && this.memory.fresh(this.feed.stories(), now).length > 0; }

  /** A real agent that is free to chat, even if it is still walking to its spot. */
  #waitable(e) {
    if (e.kind === 'resident' || e.leaving || e.away || this.busy(e)) return false;
    return (e.kind === 'handler' ? HANDLER_FREE : OP_FREE).has(e.state);
  }

  /** A real agent (ops.ents) or an office resident (life.byId) by id. */
  #ent(id) { return this.ops.ents.get(id) ?? this.life?.byId.get(id) ?? null; }

  /** Free to talk: a real agent that is not working, or a resident that is in no scene. Never while walking or busy. */
  #eligible(e) {
    if (e.kind === 'resident') return e.mode === 'in' && !e.scene && !e.walking && e.alpha >= 1;
    if (e.walking || e.leaving || e.away || this.busy(e)) return false;
    return (e.kind === 'handler' ? HANDLER_FREE : OP_FREE).has(e.state);
  }

  /** Eligible entities, in a stable order (real agents first). Residents already held by this chat count as eligible. */
  #pool() {
    const pool = [...this.ops.ents.values()].filter((e) => this.#eligible(e));
    for (const r of this.life?.idleResidents() ?? []) pool.push(r);
    const sent = this.meet && this.life?.byId.get(this.meet.rid);          // the resident we sent over counts once it stands there
    if (sent && !pool.includes(sent) && this.#eligible(sent)) pool.push(sent);
    return pool;
  }

  /** Look after a resident sent to a lone agent: let go of it when the agent is gone, or after MEET_MAX_MS. */
  #tendMeet(now) {
    const m = this.meet;
    if (!m) return;
    const agent = this.ops.ents.get(m.aid);
    const joined = this.convo?.ids.includes(m.rid);
    if (joined || !this.life?.byId.has(m.rid)) { this.meet = null; return; }   // the chat holds it now, or it left the floor
    if (now - m.at > MEET_MAX_MS || !agent || !this.#waitable(agent) || !this.feed.enabled) { this.life.release(m.rid); this.meet = null; }
  }

  /** A lone real agent and no partner in reach: send one office resident over to stand next to it. */
  #fetchPartner(lone, now) {
    if (this.meet || !this.life?.list.length || !this.#canChat(now)) return;
    const r = this.life.summon(lone, now);
    if (r) this.meet = { rid: r.id, aid: lone.id, at: now };
  }

  /** Groups of 2 or 3 within NEAR_TILES of their first member. Greedy, nobody is in two groups. */
  #groups(pool) {
    const used = new Set(), groups = [];
    const dist = (a, b) => Math.hypot(a.x + (a.dx ?? 0) - (b.x + (b.dx ?? 0)), a.y - b.y);
    for (const a of pool) {
      if (used.has(a)) continue;
      const near = pool.filter((b) => b !== a && !used.has(b) && dist(a, b) <= NEAR_TILES).sort((p, q) => dist(a, p) - dist(a, q)).slice(0, 2);
      if (!near.length) continue;
      const g = [a, ...near];
      for (const e of g) used.add(e);
      groups.push(g);
    }
    return groups;
  }

  #pick = (list, slot) => {
    let i = Math.floor(this.rng() * list.length);
    if (list.length > 1 && this.last.get(slot) === i) i = (i + 1) % list.length;
    this.last.set(slot, i);
    return list[i];
  };

  #finish(clear) {
    const c = this.convo;
    if (!c) return;
    this.convo = null;
    for (const id of c.ids) {
      this.waitSince.set(id, -Infinity);         // had its chat: the Range may have it now
      const e = this.#ent(id);
      if (e?.kind === 'resident') this.life?.release(id);
      if (clear && e?.bubble?.news) e.bubble = null;
    }
  }

  /** Stop the conversation and take our bubbles back down. */
  abort() { this.#finish(true); }

  /** Call right after `ops.apply(ev)`: an agent that gets work (or any event) leaves the chat at once. */
  onEvent(ev) {
    const c = this.convo;
    if (!c || !ev?.session) return;
    if (c.ids.some((id) => this.ops.ents.get(id)?.session === ev.session)) this.abort();
  }

  update(now) {
    const ops = this.ops;
    this.nowMs = now;
    for (const e of ops.ents.values()) {
      if (this.#waitable(e)) { if (!this.waitSince.has(e.id)) this.waitSince.set(e.id, now); }
      else this.waitSince.delete(e.id);
    }
    this.#tendMeet(now);
    if (this.convo) {
      const c = this.convo;
      const alive = this.feed.enabled && c.ids.every((id) => { const e = this.#ent(id); return e && this.#eligible(e); });
      if (!alive) { this.abort(); return; }
      if (now >= c.nextAt) {
        const line = c.lines[c.i++];
        const e = this.#ent(c.ids[line.who]);
        if (e.kind !== 'resident') ops.note(e, line.full, 'news');         // the ticker, and the Tactical chat via the matching time (residents stay off the Wire)
        e.bubble = { icon: line.icon, text: line.quip, at: ops.now, news: true };
        if (c.i >= c.lines.length) { this.#finish(false); return; }        // the last bubble stays up for its normal time
        c.nextAt = now + c.gap * (0.85 + 0.3 * this.rng());
      }
      return;
    }
    if (!this.feed.enabled || now < this.nextStartAt) { this.armedAt = null; return; }
    const pool = this.#pool();
    const groups = this.#groups(pool);
    const real = (e) => e.kind !== 'resident';
    const lone = pool.find((e) => real(e) && !groups.some((g) => g.includes(e)));
    const wantsPartner = !!lone && !groups.some((g) => g.some(real));     // a real agent stands alone and no real agent chats
    if (wantsPartner) this.#fetchPartner(lone, now);
    if (!groups.length || (wantsPartner && this.meet)) { this.armedAt = null; return; }   // a resident is on its way: do not start without the real agent
    this.armedAt ??= now;
    if (now - this.armedAt < this.armMs) return;                          // let "mission complete" be read first
    const withReal = groups.filter((g) => g.some(real));                  // a chat with a real agent comes first
    const from = withReal.length ? withReal : groups;
    let g = from[Math.floor(this.rng() * from.length)];
    const story = this.memory.take(this.feed.stories(), now, this.rng, g.some(real) ? 0 : KEEP_FOR_AGENTS);   // residents among themselves leave a few stories for the real agents
    if (!story) return;
    let lines, gap;
    if (story.talk?.length) {
      const cast = castTalk(story.talk, g.length);                        // every person who is in the chat gets a line
      g = g.slice(0, cast.cast);
      lines = cast.lines.map((l) => ({ who: l.who, icon: '💬', quip: l.text, full: l.text })); gap = this.talkGapMs;
    } else {                                                              // templates have two speakers
      const [a, rest] = [g[0], g.slice(1)];
      const b = rest.find((e) => roleOf(e.id) !== roleOf(a.id)) ?? rest[Math.floor(this.rng() * rest.length)];
      g = [a, b];
      lines = scriptFor(story, roleOf(a.id), roleOf(b.id), this.#pick); gap = this.lineGapMs;
    }
    this.armedAt = null;
    this.nextStartAt = now + this.minGapMs + this.rng() * this.jitterMs;
    this.started++;
    this.convo = { ids: g.map((e) => e.id), story, lines, i: 0, nextAt: now, gap };
    for (const e of g) if (e.kind === 'resident') this.life.hold(e.id);
    this.update(now);                                                     // first line right away
  }
}
