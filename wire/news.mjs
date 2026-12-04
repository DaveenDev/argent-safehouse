// Lobby news: the Wire fetches headlines from the publishers listed in wire/news-sources.json and keeps the best
// ones in memory (never on disk). The Ops Room reads GET /news; agents on a break in the Lounge chat about them.
// Zero dependencies (Node 20+ global fetch). Feed text is untrusted DATA: it is parsed to plain text, never executed,
// and the Ops Room renders it with textContent only. Outbound rules: URLs come ONLY from the sources file (never from a
// request or from feed content), https only (http only when `allowHttp`, tests), 8 s timeout, 1 MB cap, at most 3
// redirects, no cookies or credentials, a generic User-Agent.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

export const TITLE_MAX = 140;
export const SUMMARY_MAX = 240;
export const FETCH_TIMEOUT_MS = 8000;
export const MAX_BYTES = 1_000_000;
export const MAX_REDIRECTS = 3;
export const KEEP_ITEMS = 60;
export const KEEP_MS = 48 * 3600_000;
export const TOP_N = 12;
export const HN_TOP = 15;
export const PER_SOURCE_TOP = 3;
const PER_FEED = 30;
const TEXT_SCAN_MAX = 40_000;
const USER_AGENT = 'argent-safehouse-news';
const CATEGORIES = new Set(['world', 'tech', 'business', 'science', 'local']);
const TYPES = new Set(['rss', 'atom', 'hn']);

// ───────────────────────────── text helpers (pure) ─────────────────────────────

const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', hellip: '…', mdash: '—', ndash: '–', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', copy: '©', reg: '®', trade: '™', bull: '•', middot: '·', laquo: '«', raquo: '»', times: '×', euro: '€', pound: '£',
  eacute: 'é', egrave: 'è', agrave: 'à', aacute: 'á', iacute: 'í', oacute: 'ó', uacute: 'ú', ntilde: 'ñ', ccedil: 'ç', uuml: 'ü', ouml: 'ö', auml: 'ä' };

export function decodeEntities(s) {
  return String(s).replace(/&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([a-zA-Z]{2,8}));/g, (m, dec, hex, name) => {
    if (name) return Object.hasOwn(NAMED, name) ? NAMED[name] : m;
    const cp = dec ? Number(dec) : parseInt(hex, 16);
    return cp > 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff) ? String.fromCodePoint(cp) : '';
  });
}

const squash = (s) => s.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
const clip = (s, max) => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s);

// All scanning below is indexOf-based and moves forward only: an opener with no closer (a hostile 1 MB body of "<item "
// or "<![CDATA[") costs one pass, never a pass per opener.
const lowerAscii = (s) => {                                      // must keep the length: indexes found in it are used on the original
  const l = s.toLowerCase();
  return l.length === s.length ? l : s.replace(/[A-Z]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 32));
};
const BLOCK_TAGS = new Set(['p', 'br', 'div', 'li', 'ul', 'ol', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'figure', 'figcaption', 'blockquote', 'tr', 'td']);

/** Remove every <...> tag (and the content of script and style). Block tags become a space. A "<" with no ">" is plain text. */
function stripTags(s) {
  const lower = lowerAscii(s);
  let out = '', i = 0;
  for (;;) {
    const lt = s.indexOf('<', i);
    if (lt < 0) return out + s.slice(i);
    if (!/[a-zA-Z/!?]/.test(s[lt + 1] ?? '')) { out += s.slice(i, lt + 1); i = lt + 1; continue; }   // "5 < 6": a literal, not a tag
    const gt = s.indexOf('>', lt + 1);
    if (gt < 0) return out + s.slice(i);                           // no ">" anywhere after: the rest is text
    out += s.slice(i, lt);
    const m = /^<(\/?)([a-zA-Z][a-zA-Z0-9]*)/.exec(s.slice(lt, lt + 24));
    const name = m ? m[2].toLowerCase() : '';
    i = gt + 1;
    if ((name === 'script' || name === 'style') && !m[1]) {
      const close = lower.indexOf('</' + name, i);                 // forward scan; none left: drop the rest
      if (close < 0) return out;
      const end = s.indexOf('>', close);
      i = end < 0 ? s.length : end + 1;
      out += ' ';
    } else if (BLOCK_TAGS.has(name)) out += ' ';
  }
}

/** Replace CDATA sections by their content in one forward pass; null when there is none. */
function unCdata(s) {
  if (s.indexOf('<![CDATA[') < 0) return null;
  let out = '', i = 0;
  for (;;) {
    const a = s.indexOf('<![CDATA[', i);
    if (a < 0) return out + s.slice(i);
    out += s.slice(i, a);
    const b = s.indexOf(']]>', a + 9);
    if (b < 0) return out + s.slice(a + 9);                        // unterminated: the rest is content
    out += s.slice(a + 9, b);
    i = b + 3;
  }
}

/**
 * Markup (escaped, or inside CDATA) -> plain text on one line, entities decoded exactly once.
 * CDATA content is raw HTML: strip its tags, then decode. Ordinary text holds escaped HTML (&lt;p&gt;): decode once to
 * get the tags, then strip them. So "&amp;lt;b&amp;gt;" stays the literal text "&lt;b&gt;" and is never read as a tag.
 */
export function plainText(raw) {
  const s = String(raw ?? '').slice(0, TEXT_SCAN_MAX);              // only 140 or 240 characters are kept: never scan a whole 1 MB body
  const c = unCdata(s);
  let t = c !== null ? decodeEntities(stripTags(c)) : stripTags(decodeEntities(s));
  t = t.includes('<') ? t.split('<').join('‹') : t;                 // what is left (unclosed, or a decoded "&lt;b&gt;") must not look like a tag downstream
  return squash(t);
}

/** http/https URL without credentials or fragment, or '' (javascript:, data:, relative, junk). */
export function safeUrl(raw) {
  const t = squash(decodeEntities(String(raw ?? '')));
  if (!t || t.length > 2000) return '';
  try {
    const u = new URL(t);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return '';
    u.username = ''; u.password = ''; u.hash = '';
    return u.href;
  } catch { return ''; }
}

const idOf = (url) => createHash('sha1').update(url).digest('hex').slice(0, 12);
const titleKey = (t) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const urlKey = (u) => u.replace(/^https?:\/\//, '').replace(/\/+$/, '');

/** Body of the first <name ...>...</name> in block (namespace prefixes allowed in name). '' when none or unclosed. lower is lowerAscii(block). */
function tagBody(block, name, lower = lowerAscii(block)) {
  const nm = name.toLowerCase(), open = '<' + nm;
  let i = 0;
  for (;;) {
    const a = lower.indexOf(open, i);
    if (a < 0) return '';
    const after = lower[a + open.length];
    if (after !== '>' && after !== '/' && !(after && /\s/.test(after))) { i = a + open.length; continue; }
    const gt = lower.indexOf('>', a + open.length);
    if (gt < 0) return '';
    if (lower[gt - 1] === '/') { i = gt + 1; continue; }            // <link href="..."/> has no body: look further
    const close = lower.indexOf('</' + nm, gt + 1);
    return close < 0 ? '' : block.slice(gt + 1, close);
  }
}

/** The href of an Atom <link>: rel=alternate (or no rel) first, else the first one with an href. */
function atomLink(block, lower = lowerAscii(block)) {
  let best = '', i = 0;
  for (let n = 0; n < 20; n++) {
    const a = lower.indexOf('<link', i);
    if (a < 0) break;
    const gt = lower.indexOf('>', a + 5);
    if (gt < 0) break;
    i = gt + 1;
    const attrs = block.slice(a + 5, gt);
    const href = /\bhref\s*=\s*("([^"]*)"|'([^']*)')/i.exec(attrs);
    if (!href) continue;
    const rel = /\brel\s*=\s*["']([^"']*)["']/i.exec(attrs)?.[1] ?? 'alternate';
    if (rel === 'alternate') return href[2] ?? href[3];
    best ||= href[2] ?? href[3];
  }
  return best;
}

/** Up to max <tag ...>...</tag> blocks, found by forward scanning. An unclosed opener ends the search. */
function blocksOf(text, lower, tag, max) {
  const out = [], open = '<' + tag, close = '</' + tag;
  let i = 0;
  while (out.length < max) {
    const a = lower.indexOf(open, i);
    if (a < 0) break;
    const after = lower[a + open.length];
    if (after !== '>' && !(after && /\s/.test(after))) { i = a + open.length; continue; }
    const b = lower.indexOf(close, a + open.length);
    if (b < 0) break;
    const gt = lower.indexOf('>', b);
    const end = gt < 0 ? text.length : gt + 1;
    out.push(text.slice(a, end));
    i = end;
  }
  return out;
}

function when(...vals) {
  for (const v of vals) {
    const t = Date.parse(plainText(v));
    if (Number.isFinite(t)) return t;
  }
  return null;
}

/** RSS 2.0 or Atom text -> [{ id, title, source, category, url, publishedAt, summary }]. Tolerant: bad items are skipped. */
export function parseFeed(xml, { name = '', category = 'world', now = Date.now() } = {}) {
  const text = String(xml ?? '');
  const out = [];
  const lowerText = lowerAscii(text);
  let blocks = blocksOf(text, lowerText, 'item', PER_FEED);
  if (!blocks.length) blocks = blocksOf(text, lowerText, 'entry', PER_FEED);
  for (const b of blocks) {
    const lb = lowerAscii(b);
    const tag = (n) => tagBody(b, n, lb);
    const title = clip(plainText(tag('title')), TITLE_MAX);
    let url = safeUrl(plainText(tag('link')) || atomLink(b, lb));
    if (!url) { const g = plainText(tag('guid')); url = safeUrl(/^https?:/i.test(g) ? g : ''); }
    if (!title || !url) continue;
    const t = when(tag('pubDate'), tag('dc:date'), tag('published'), tag('updated')) ?? now;
    let summary = plainText(tag('description') || tag('summary') || tag('content:encoded') || tag('content'));
    if (summary === title) summary = '';
    out.push({ id: idOf(url), title, source: name, category, url, publishedAt: new Date(Math.min(t, now)).toISOString(), summary: clip(summary, SUMMARY_MAX) });
  }
  return out;
}

// ───────────────────────────── scoring (heuristic, no LLM) ─────────────────────────────

const BOOSTS = [
  [/\b(?:AI|A\.I\.|artificial intelligence|LLMs?|Anthropic|Claude|OpenAI|ChatGPT|Gemini|Copilot|AGI|machine learning)\b/, 28],
  [/\b(?:Davao|Mindanao)\b/i, 30],
  [/\b(?:Philippines?|Filipino|Filipinos|Manila|Cebu|Pinoy|PH)\b/, 18],
  [/\b(?:open[- ]source|startup|launch(?:es|ed)?|chip|robot|space|NASA|quantum|Linux|Rust|JavaScript|TypeScript|Python)\b/i, 8],
  [/\b(?:breakthrough|discovery|wins?|record|rescued|celebrates?|cure|milestone|first ever)\b/i, 10],
];
const POSITIVE = /\b(?:breakthrough|discovery|wins?|record|rescued|celebrates?|cure|milestone|first ever|joy|hope)\b/i;
const TRAGEDY = /\b(?:kill(?:ed|s|ing)?|dead|deaths?|dies|died|dying|massacre|shooting|shot dead|bomb(?:ing|ed)?|attacks?|terror(?:ism|ist)?|war|crash(?:es|ed)?|earthquake|tsunami|typhoon|flood(?:s|ing)?|famine|victims?|murder(?:ed)?|casualties|hostages?|explosions?|disaster|fatal|tragedy|suicide|rape|abuse|genocide|wildfire|collapse)\b/i;

/** { score, mood } for one item. mood: positive | tech | business | serious | general. Higher score = tell the others first. */
export function scoreItem(item, now = Date.now(), weight = 1, extra = 0) {
  const text = `${item.title} ${item.summary ?? ''}`;
  const ageH = Math.max(0, (now - Date.parse(item.publishedAt)) / 3600_000);
  let score = 40 * Math.max(0, 1 - ageH / 48) + 10 * weight + extra;
  for (const [re, w] of BOOSTS) if (re.test(text)) score += w;
  const serious = TRAGEDY.test(item.title);
  if (serious) score -= 30;
  let mood = 'general';
  if (serious) mood = 'serious';
  else if (POSITIVE.test(text)) mood = 'positive';
  else if (item.category === 'tech' || item.category === 'science' || BOOSTS[0][0].test(text)) mood = 'tech';
  else if (item.category === 'business') mood = 'business';
  return { score: Math.round(score * 10) / 10, mood };
}

// ───────────────────────────── sources file ─────────────────────────────

/** Read and validate the sources file. Bad entries are dropped; a missing or bad file gives []. */
export function loadSources(file) {
  let list;
  try { list = JSON.parse(readFileSync(file, 'utf8')); } catch { return []; }
  if (!Array.isArray(list)) return [];
  return list.filter((s) => s && typeof s.name === 'string' && typeof s.url === 'string' && CATEGORIES.has(s.category) && TYPES.has(s.type))
    .map((s) => ({ name: s.name.slice(0, 40), category: s.category, type: s.type, url: s.url, weight: Number.isFinite(s.weight) ? Math.min(2, Math.max(0.2, s.weight)) : 1 }));
}

// ───────────────────────────── outbound fetch ─────────────────────────────

/** Thrown for a policy violation on the outbound path (the caller skips the source). */
export class NewsFetchError extends Error { constructor(msg) { super(msg); this.name = 'NewsFetchError'; } }

function v4Blocked(a, b, c = 1) {
  return a === 0 || a === 10 || a === 127 || a >= 224                       // this-net, RFC1918 10/8, loopback, multicast and reserved
    || (a === 100 && b >= 64 && b <= 127)                                   // CGNAT 100.64/10
    || (a === 169 && b === 254)                                             // link-local
    || (a === 198 && (b === 18 || b === 19))                                // benchmarking 198.18/15
    || (a === 192 && b === 0 && c === 0)                                    // IETF protocol assignments 192.0.0/24
    || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);       // RFC1918
}

/** Expand an IPv6 literal (no brackets) to 8 numbers, or null when it is not one. */
function v6Parts(h) {
  if (!/^[0-9a-f:.]+$/i.test(h) || !h.includes(':')) return null;
  let tail = [];
  const m = /^(.*:)(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(h);                    // ::ffff:1.2.3.4 form
  if (m) { h = m[1] + ((+m[2] << 8) | +m[3]).toString(16) + ':' + ((+m[4] << 8) | +m[5]).toString(16); }
  const halves = h.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const fill = halves.length === 2 ? 8 - head.length - tail.length : 0;
  if (fill < 0 || (halves.length === 1 && head.length !== 8)) return null;
  const all = [...head, ...Array(fill).fill('0'), ...tail].map((x) => parseInt(x || '0', 16));
  return all.length === 8 && all.every((n) => n >= 0 && n <= 0xffff) ? all : null;
}

/**
 * True for a host the news fetcher must never contact: localhost, *.localhost, and IP literals in loopback, private
 * (RFC1918, ULA), link-local, CGNAT, unspecified, multicast ranges, v4 and v6 (including v4-mapped and NAT64 forms).
 * Names that merely resolve to such an address are not caught here (no DNS lookup): the sources file is the trust anchor.
 */
export function blockedHost(hostname) {
  const h = String(hostname).toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  if (!h || h === 'localhost' || h.endsWith('.localhost')) return true;
  const q = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(h);
  if (q) return v4Blocked(+q[1], +q[2], +q[3]);
  const p = v6Parts(h);
  if (!p) return false;
  if (p.every((n) => n === 0) || (p.slice(0, 7).every((n) => n === 0) && p[7] === 1)) return true;    // :: and ::1
  if ((p[0] & 0xfe00) === 0xfc00 || (p[0] & 0xffc0) === 0xfe80 || (p[0] & 0xff00) === 0xff00) return true;   // ULA, link-local, multicast
  if ((p[0] & 0xffc0) === 0xfec0) return true;                                                       // site-local fec0::/10 (deprecated)
  if (p[0] === 0x64 && p[1] === 0xff9b && p[2] === 1) return true;                                    // local-use NAT64 64:ff9b:1::/48
  const embedded = p.slice(0, 5).every((n) => n === 0) && (p[5] === 0xffff || p[5] === 0)            // ::ffff:a.b.c.d (mapped) and ::a.b.c.d (IPv4-compatible, ::/96)
    || (p[0] === 0x64 && p[1] === 0xff9b && p.slice(2, 6).every((n) => n === 0));                      // 64:ff9b::/96
  return embedded && v4Blocked(p[6] >> 8, p[6] & 255, p[7] >> 8);
}

/** GET a text body under the outbound rules. Throws on any violation (the caller skips the source). */
export async function fetchText(url, { allowHttp = false, allowLocalFixtures = false, timeoutMs = FETCH_TIMEOUT_MS, maxBytes = MAX_BYTES, fetchImpl = fetch } = {}) {
  const signal = AbortSignal.timeout(timeoutMs);
  let cur = url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const u = new URL(cur);
    if (u.protocol !== 'https:' && !(allowHttp && u.protocol === 'http:')) throw new NewsFetchError('https only');
    // every hop, the first URL included. Tests may reach their fixtures on http://127.0.0.1 only; https to a private host stays blocked
    const fixture = allowLocalFixtures && u.protocol === 'http:' && u.hostname === '127.0.0.1';
    if (!fixture && blockedHost(u.hostname)) throw new NewsFetchError('blocked host');
    const res = await fetchImpl(u.href, { redirect: 'manual', signal, credentials: 'omit', headers: { 'User-Agent': USER_AGENT, Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml, application/json, */*;q=0.5' } });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      try { await res.body?.cancel(); } catch { /* gone */ }
      if (!loc) throw new NewsFetchError('redirect without location');
      cur = new URL(loc, u).href;
      continue;
    }
    if (!res.ok) { try { await res.body?.cancel(); } catch { /* gone */ } throw new Error(`status ${res.status}`); }
    const chunks = []; let size = 0;
    if (res.body) {
      for await (const c of res.body) {
        size += c.length;
        if (size > maxBytes) { chunks.push(c.subarray(0, c.length - (size - maxBytes))); try { await res.body.cancel(); } catch { /* gone */ } break; }   // cut: parse what we have
        chunks.push(c);
      }
    }
    return Buffer.concat(chunks).toString('utf8');
  }
  throw new NewsFetchError('too many redirects');
}

async function hnItems(source, opts, now) {
  const ids = JSON.parse(await fetchText(source.url, opts));
  if (!Array.isArray(ids)) return [];
  const take = ids.filter((n) => Number.isSafeInteger(n) && n > 0).slice(0, HN_TOP);
  const rows = await Promise.all(take.map(async (id) => {               // item URLs derive from the sources-file URL plus a validated integer
    try { return { id, r: JSON.parse(await fetchText(new URL(`item/${id}.json`, source.url).href, opts)) }; } catch { return null; }
  }));
  const out = [];
  for (const row of rows) {
    const r = row?.r;
    if (!r || r.type !== 'story' || r.dead || r.deleted || typeof r.title !== 'string') continue;
    const title = clip(plainText(r.title), TITLE_MAX);
    const url = safeUrl(r.url) || `https://news.ycombinator.com/item?id=${row.id}`;
    if (!title) continue;
    const t = Number.isFinite(r.time) ? Math.min(r.time * 1000, now) : now;
    out.push({ id: idOf(url), title, source: source.name, category: source.category, url, publishedAt: new Date(t).toISOString(), summary: '', points: Number(r.score) || 0 });
  }
  return out;
}

// ───────────────────────────── the news keeper ─────────────────────────────

/**
 * createNews({ sources, enabled, intervalMin, allowHttp, allowLocalFixtures, timeoutMs, now, fetchImpl })
 *   start()    first poll now, then every intervalMin (unref'd timer)
 *   refresh()  poll every source once (a failing source is skipped, never throws)
 *   snapshot() { enabled, updatedAt, items } with the top TOP_N by score
 */
export function createNews({ sources = [], enabled = true, intervalMin = 20, allowHttp = false, allowLocalFixtures = false, timeoutMs = FETCH_TIMEOUT_MS, maxBytes = MAX_BYTES, now = Date.now, fetchImpl = fetch, debug = false, log = console.error } = {}) {
  const store = new Map();            // id -> item (with score, mood), memory only
  let updatedAt = null, timer = null, inflight = null, talk = null;
  const minutes = Math.max(5, Number(intervalMin) || 20);
  const opts = { allowHttp, allowLocalFixtures, timeoutMs, maxBytes, fetchImpl };

  async function pull(s) {
    const t = now();
    try {
      if (s.type === 'hn') return (await hnItems(s, opts, t)).map((i) => ({ ...i, _w: s.weight }));
      const xml = await fetchText(s.url, opts);
      return parseFeed(xml, { name: s.name, category: s.category, now: t }).map((i) => ({ ...i, _w: s.weight }));
    } catch (err) {
      if (debug) log(`news: skipped ${s.name} (${err?.name ?? 'Error'})`);   // source name and error class only: no URL, no message
      return [];
    }
  }

  function merge(found) {
    const t = now();
    const urls = new Set([...store.values()].map((i) => urlKey(i.url)));
    const titles = new Set([...store.values()].map((i) => titleKey(i.title)));
    for (const i of found) {
      const uk = urlKey(i.url), tk = titleKey(i.title);
      if (urls.has(uk) || titles.has(tk)) continue;                      // dedupe by url and by normalised title
      urls.add(uk); titles.add(tk);
      const { _w, points, ...item } = i;
      store.set(item.id, { ...item, _w, _pts: points ? Math.min(15, Math.round(Math.log10(1 + points) * 5)) : 0 });
    }
    for (const [id, i] of store) if (t - Date.parse(i.publishedAt) > KEEP_MS) store.delete(id);
    const newest = [...store.values()].sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt));
    for (const i of newest.slice(KEEP_ITEMS)) store.delete(i.id);
  }

  function refresh() {
    if (!enabled) return Promise.resolve();
    inflight ??= (async () => {
      try {
        const lists = await Promise.all(sources.map(pull));
        merge(lists.flat());
        updatedAt = new Date(now()).toISOString();
        if (talk) talk.collect().catch(() => {});       // conversations are written in the background; never awaited here
      } finally { inflight = null; }
    })().catch(() => { inflight = null; });
    return inflight;
  }

  function snapshot() {
    if (!enabled) return { enabled: false, updatedAt: null, items: [] };
    const t = now();
    const items = [...store.values()].map((i) => {
      const { score, mood } = scoreItem(i, t, i._w, i._pts);
      const { _w, _pts, ...pub } = i;
      const script = talk?.get(i.id);
      return { ...pub, score, mood, ...(script ? { talk: script } : {}) };
    }).sort((a, b) => b.score - a.score);
    const per = new Map();            // at most PER_SOURCE_TOP per publisher, so one busy feed cannot fill the list
    const top = items.filter((i) => { const n = (per.get(i.source) ?? 0) + 1; per.set(i.source, n); return n <= PER_SOURCE_TOP; }).slice(0, TOP_N);
    return { enabled: true, updatedAt, items: top };
  }

  return {
    refresh, snapshot,
    attachTalk(t) { talk = t ?? null; },               // wire/news-talk.mjs: { collect(), get(id) }
    start() {
      if (!enabled || timer) return;
      refresh();
      timer = setInterval(refresh, minutes * 60_000);
      timer.unref();
    },
    stop() { clearInterval(timer); timer = null; },
  };
}
