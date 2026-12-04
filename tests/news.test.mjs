import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer, request as httpRequest } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseFeed, plainText, safeUrl, scoreItem, loadSources, fetchText, createNews } from '../wire/news.mjs';

const SERVER = fileURLToPath(new URL('../wire/server.mjs', import.meta.url));
const SOURCES = fileURLToPath(new URL('../wire/news-sources.json', import.meta.url));
const HOOK_TOKEN = 'hook-token-test', BOSS = 'boss-token-test';
let nextPort = 19000 + Math.floor(Math.random() * 900);

const NOW = Date.parse('2026-11-18T08:00:00Z');
const rss = (items) => `<?xml version="1.0"?><rss version="2.0"><channel><title>T</title>${items}</channel></rss>`;
const item = (title, link, extra = '') => `<item><title>${title}</title><link>${link}</link>${extra}</item>`;
const ago = (h) => new Date(NOW - h * 3600_000).toUTCString();

// ───────────── parser (pure) ─────────────

test('RSS 2.0: CDATA, entities, HTML stripped, caps, fields', () => {
  const long = 'x'.repeat(300);
  const xml = rss(
    item('<![CDATA[Tom &amp; Jerry <b>win</b>]]>', 'https://ex.test/a?x=1#frag',
      `<description><![CDATA[<p>Hello <a href="https://evil.test">there</a>&#8230; &amp; more</p><script>alert(1)</script>]]></description><pubDate>${ago(2)}</pubDate>`) +
    item('Caf&eacute; &amp; &lt;b&gt;bold&lt;/b&gt; &#x1F600; &unknown;', 'https://ex.test/b', `<description>&lt;p&gt;Escaped &lt;i&gt;html&lt;/i&gt;&lt;/p&gt;</description>`) +
    item('t'.repeat(200), 'https://ex.test/c', `<description>${long}</description>`));
  const [a, b, c] = parseFeed(xml, { name: 'Ex', category: 'tech', now: NOW });
  assert.equal(a.title, 'Tom & Jerry win');
  assert.equal(a.summary, 'Hello there… & more');
  assert.equal(a.url, 'https://ex.test/a?x=1');
  assert.equal(a.source, 'Ex'); assert.equal(a.category, 'tech');
  assert.equal(a.publishedAt, new Date(NOW - 2 * 3600_000).toISOString());
  assert.match(a.id, /^[0-9a-f]{12}$/);
  assert.equal(b.title, 'Café & bold 😀 &unknown;');
  assert.equal(b.summary, 'Escaped html');
  assert.equal(c.title.length, 140); assert.ok(c.title.endsWith('…'));
  assert.equal(c.summary.length, 240);
  for (const i of [a, b, c]) assert.ok(!/[<>]/.test(i.title + i.summary));
});

test('Atom: link rel=alternate, published, summary in CDATA', () => {
  const xml = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>F</title>
    <entry><title type="html"><![CDATA[Atom story]]></title>
      <link rel="self" href="https://ex.test/self"/><link rel="alternate" type="text/html" href="https://ex.test/atom-1"/>
      <published>2026-11-18T05:00:00+00:00</published><summary type="html"><![CDATA[<p>Body &#8230;</p>]]></summary></entry></feed>`;
  const [e] = parseFeed(xml, { name: 'A', category: 'world', now: NOW });
  assert.equal(e.title, 'Atom story');
  assert.equal(e.url, 'https://ex.test/atom-1');
  assert.equal(e.publishedAt, '2026-11-18T05:00:00.000Z');
  assert.equal(e.summary, 'Body …');
});

test('malformed XML: skipped items, truncated tail, garbage; never throws', () => {
  const xml = rss(item('Good one', 'https://ex.test/good') + '<item><title>No link</title></item><item><title>Cut off</title><link>https://ex.test/cut</lin');
  const got = parseFeed(xml, { name: 'M', category: 'world', now: NOW });
  assert.deepEqual(got.map((i) => i.title), ['Good one']);
  assert.deepEqual(parseFeed('not xml at all <<<>>>', { now: NOW }), []);
  assert.deepEqual(parseFeed(undefined), []);
});

test('javascript:, data: and relative URLs are dropped; credentials and fragments stripped', () => {
  assert.equal(safeUrl('javascript:alert(1)'), '');
  assert.equal(safeUrl('  JaVaScRiPt:alert(1)'), '');
  assert.equal(safeUrl('data:text/html,<b>x</b>'), '');
  assert.equal(safeUrl('/relative/path'), '');
  assert.equal(safeUrl('https://user:pw@ex.test/p#h'), 'https://ex.test/p');
  const xml = rss(item('Bad scheme', 'javascript:alert(1)') + item('Data', 'data:text/html;base64,AAAA') + item('Fine', 'http://ex.test/ok'));
  assert.deepEqual(parseFeed(xml, { now: NOW }).map((i) => i.url), ['http://ex.test/ok']);
});

test('tragedy words set mood serious and lower the score; AI and Davao boost', () => {
  const mk = (title, category = 'world') => ({ title, summary: '', category, publishedAt: new Date(NOW - 3600_000).toISOString() });
  const grim = scoreItem(mk('Earthquake kills dozens in coastal town'), NOW);
  const calm = scoreItem(mk('New park opens in coastal town'), NOW);
  assert.equal(grim.mood, 'serious');
  assert.ok(grim.score < calm.score);
  assert.equal(calm.mood, 'general');
  assert.equal(scoreItem(mk('Anthropic ships a new model', 'tech'), NOW).mood, 'tech');
  assert.ok(scoreItem(mk('Davao City opens new bridge', 'local'), NOW).score > calm.score + 20);
  assert.equal(scoreItem(mk('Scientists announce breakthrough in solar cells', 'science'), NOW).mood, 'positive');
  assert.equal(scoreItem(mk('Markets rally on rate hopes', 'business'), NOW).mood, 'business');
  assert.ok(scoreItem({ ...mk('Old news'), publishedAt: new Date(NOW - 40 * 3600_000).toISOString() }, NOW).score < calm.score);
});

test('plainText never leaves a tag behind', () => {
  assert.equal(plainText('<![CDATA[<div><img src=x onerror=alert(1)>Hi<script>bad()</script></div>]]>'), 'Hi');
  assert.equal(plainText('&lt;script&gt;bad()&lt;/script&gt;ok'), 'ok');
});

test('the shipped sources file is valid, https only, and covers the required categories', () => {
  const list = loadSources(SOURCES);
  assert.equal(list.length, JSON.parse(readFileSync(SOURCES, 'utf8')).length, 'no entry was dropped as invalid');
  assert.ok(list.length >= 8);
  for (const s of list) assert.match(s.url, /^https:\/\//);
  assert.ok(list.some((s) => s.type === 'hn') && list.some((s) => s.type === 'atom') && list.some((s) => s.category === 'local'));
});

// ───────────── fetch rules and the keeper, against a local fake feed server ─────────────

/** A fake publisher on 127.0.0.1. `routes`: path -> (req, res) handler or { type, body, status }. */
async function fakeFeeds(t, routes) {
  const hits = [];
  const srv = createServer((req, res) => {
    hits.push({ url: req.url, ua: req.headers['user-agent'], cookie: req.headers.cookie });
    const r = routes[req.url.split('?')[0]];
    if (!r) { res.writeHead(404).end(); return; }
    if (typeof r === 'function') return r(req, res);
    res.writeHead(r.status ?? 200, { 'Content-Type': r.type ?? 'application/xml', ...(r.headers ?? {}) });
    res.end(r.body);
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  t.after(() => { srv.closeAllConnections?.(); srv.close(); });
  return { base: `http://127.0.0.1:${srv.address().port}`, hits };
}

const feedBody = (n, prefix = 'Story') => rss(Array.from({ length: n }, (_, i) => item(`${prefix} ${i}`, `https://ex.test/${prefix}-${i}`, `<pubDate>${new Date(Date.now() - i * 60_000).toUTCString()}</pubDate>`)).join(''));

test('fetchText: http is rejected outside test mode, allowed with allowHttp', async (t) => {
  const f = await fakeFeeds(t, { '/f': { body: 'ok' } });
  await assert.rejects(fetchText(`${f.base}/f`), /https only/);
  assert.equal(f.hits.length, 0, 'no request was made');
  assert.equal(await fetchText(`${f.base}/f`, { allowHttp: true, allowLocalFixtures: true }), 'ok');
  assert.equal(f.hits[0].ua, 'argent-safehouse-news');
  assert.equal(f.hits[0].cookie, undefined);
});

test('fetchText: redirects are followed up to 3, not to non-http schemes, not beyond', async (t) => {
  const f = await fakeFeeds(t, {
    '/r1': { status: 302, headers: { Location: '/r2' } }, '/r2': { status: 302, headers: { Location: '/r3' } },
    '/r3': { status: 302, headers: { Location: '/end' } }, '/end': { body: 'arrived' },
    '/r4': { status: 302, headers: { Location: '/r1' } },
    '/js': { status: 302, headers: { Location: 'file:///etc/passwd' } },
  });
  const o = { allowHttp: true, allowLocalFixtures: true };
  assert.equal(await fetchText(`${f.base}/r1`, o), 'arrived');
  await assert.rejects(fetchText(`${f.base}/r4`, o), /too many redirects/);
  await assert.rejects(fetchText(`${f.base}/js`, o), /https only/);
  // an http redirect target is refused when http is not allowed (the first hop is https in the real feed list)
  let calls = 0;
  const fake = async () => { calls++; return new Response(null, { status: 302, headers: { Location: 'http://ex.test/plain' } }); };
  await assert.rejects(fetchText('https://ex.test/a', { fetchImpl: fake }), /https only/);
  assert.equal(calls, 1);
});

test('fetchText: oversize body is cut at the cap, a hung server times out, a 500 fails', async (t) => {
  const f = await fakeFeeds(t, {
    '/big': { body: 'a'.repeat(5000) },
    '/hang': (req, res) => { res.writeHead(200, { 'Content-Type': 'application/xml' }); res.write('<rss>'); /* never ends */ },
    '/500': { status: 500, body: 'no' },
  });
  const o = { allowHttp: true, allowLocalFixtures: true };
  const cut = await fetchText(`${f.base}/big`, { ...o, maxBytes: 1000 });
  assert.equal(cut.length, 1000);
  const t0 = Date.now();
  await assert.rejects(fetchText(`${f.base}/hang`, { ...o, timeoutMs: 250 }));
  assert.ok(Date.now() - t0 < 3000);
  await assert.rejects(fetchText(`${f.base}/500`, o), /status 500/);
});

test('createNews: merges sources, skips failing ones, dedupes by url and title, keeps 60 and drops old', async (t) => {
  const old = rss(item('Ancient tale', 'https://ex.test/old', `<pubDate>${ago(72)}</pubDate>`));
  const f = await fakeFeeds(t, {
    '/a.xml': { body: feedBody(40, 'Alpha') },
    '/b.xml': { body: feedBody(40, 'Beta') + '' },
    '/dup.xml': { body: rss(item('alpha 0!', 'https://ex.test/other-url') + item('Same url', 'https://ex.test/Alpha-1') + item('Fresh one', 'https://ex.test/fresh')) },
    '/old.xml': { body: old },
    '/bad.xml': { status: 500, body: 'x' },
    '/hang.xml': () => { /* never answers */ },
  });
  const mk = (p, name) => ({ name, category: 'world', type: 'rss', url: `${f.base}${p}`, weight: 1 });
  const news = createNews({ allowHttp: true, allowLocalFixtures: true, timeoutMs: 400, sources: [mk('/a.xml', 'A'), mk('/b.xml', 'B'), mk('/dup.xml', 'D'), mk('/old.xml', 'O'), mk('/bad.xml', 'X'), mk('/hang.xml', 'H')] });
  await news.refresh();
  const snap = news.snapshot();
  assert.equal(snap.enabled, true);
  assert.ok(snap.updatedAt);
  assert.equal(snap.items.length, 7, 'A, B and D give 3 each (one is a duplicate); failing and old sources add none');
  for (const name of ['A', 'B']) assert.equal(snap.items.filter((i) => i.source === name).length, 3, 'at most 3 per publisher');
  assert.ok(snap.items.every((i) => i.title !== 'Ancient tale'));
  for (const i of snap.items) assert.ok(['positive', 'tech', 'business', 'serious', 'general'].includes(i.mood));
  // inspect the whole store through repeated reads is not possible; dedupe is checked through a second, narrow keeper:
  const n2 = createNews({ allowHttp: true, allowLocalFixtures: true, timeoutMs: 400, sources: [mk('/a.xml', 'A'), mk('/dup.xml', 'D')] });
  await n2.refresh();
  const titles = n2.snapshot().items.map((i) => i.title);
  assert.equal(new Set(titles.map((x) => x.toLowerCase())).size, titles.length);
  assert.ok(!titles.includes('alpha 0!'), 'same normalised title as Alpha 0');
  assert.ok(!titles.includes('Same url'), 'same url as Alpha 1');
});

test('createNews: newest 60 kept across sources', async (t) => {
  const f = await fakeFeeds(t, {});
  const feeds = { '/1': feedBody(30, 'One'), '/2': feedBody(30, 'Two'), '/3': feedBody(30, 'Three') };
  const fake = async (url) => new Response(feeds[new URL(url).pathname], { status: 200 });
  const news = createNews({ allowHttp: true, allowLocalFixtures: true, fetchImpl: fake, sources: ['/1', '/2', '/3'].map((p, i) => ({ name: `S${i}`, category: 'tech', type: 'rss', url: `${f.base}${p}`, weight: 1 })) });
  await news.refresh();
  // 90 parsed, 60 kept; the snapshot shows 3 per publisher (9)
  assert.equal(news.snapshot().items.length, 9);
});

test('createNews: ARGENT_NEWS=0 style kill switch makes no request and answers empty', async (t) => {
  const f = await fakeFeeds(t, { '/a.xml': { body: feedBody(3) } });
  const news = createNews({ enabled: false, allowHttp: true, allowLocalFixtures: true, sources: [{ name: 'A', category: 'world', type: 'rss', url: `${f.base}/a.xml`, weight: 1 }] });
  news.start(); await news.refresh();
  assert.equal(f.hits.length, 0);
  assert.deepEqual(news.snapshot(), { enabled: false, updatedAt: null, items: [] });
});

test('createNews: Hacker News top stories (Firebase shape), items derived from the sources-file URL only', async (t) => {
  const f = await fakeFeeds(t, {
    '/v0/topstories.json': { type: 'application/json', body: JSON.stringify([11, 12, 13, 'x', -4]) },
    '/v0/item/11.json': { type: 'application/json', body: JSON.stringify({ id: 11, type: 'story', title: 'Show HN: a thing', url: 'https://ex.test/thing', score: 300, time: Math.floor(Date.now() / 1000) - 600 }) },
    '/v0/item/12.json': { type: 'application/json', body: JSON.stringify({ id: 12, type: 'story', title: 'Ask HN: no url', score: 5, time: Math.floor(Date.now() / 1000) - 600 }) },
    '/v0/item/13.json': { type: 'application/json', body: JSON.stringify({ id: 13, type: 'story', title: 'Evil link', url: 'javascript:alert(1)', score: 1, time: Math.floor(Date.now() / 1000) }) },
  });
  const news = createNews({ allowHttp: true, allowLocalFixtures: true, sources: [{ name: 'Hacker News', category: 'tech', type: 'hn', url: `${f.base}/v0/topstories.json`, weight: 1 }] });
  await news.refresh();
  const items = news.snapshot().items;
  assert.equal(items.length, 3);
  assert.ok(items.find((i) => i.url === 'https://ex.test/thing'));
  assert.ok(items.find((i) => i.url === 'https://news.ycombinator.com/item?id=12'));
  assert.ok(items.find((i) => i.url === 'https://news.ycombinator.com/item?id=13'), 'unsafe url replaced by the HN thread');
  assert.deepEqual(f.hits.map((h) => h.url).sort(), ['/v0/item/11.json', '/v0/item/12.json', '/v0/item/13.json', '/v0/topstories.json']);
});

// ───────────── the route ─────────────

async function startWire(t, sourcesList, env = {}) {
  const port = nextPort++;
  const dir = mkdtempSync(join(tmpdir(), 'argent-news-'));
  const file = join(dir, 'sources.json');
  writeFileSync(file, JSON.stringify(sourcesList));
  const child = spawn(process.execPath, [SERVER], {
    env: { ...process.env, ARGENT_PORT: String(port), ARGENT_TOKEN: HOOK_TOKEN, ARGENT_BOSS_TOKEN: BOSS, ARGENT_LOGS: join(dir, 'logs') + '/', ARGENT_TEST: '1', ARGENT_NEWS_SOURCES: file, ARGENT_NEWS_TIMEOUT_MS: '1500', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(() => { child.kill(); rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  await new Promise((res, rej) => {
    child.stdout.on('data', (d) => { if (String(d).includes('live')) res(); });
    child.on('exit', () => rej(new Error('wire exited')));
    setTimeout(() => rej(new Error('wire did not start')), 15000).unref();
  });
  const base = `http://127.0.0.1:${port}`;
  return { base, port, get: (p, h = {}) => fetch(base + p, { headers: h }), post: (p, h = {}) => fetch(base + p, { method: 'POST', headers: { Origin: base, ...h } }) };
}
const until = async (fn, ms = 5000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await new Promise((r) => setTimeout(r, 40)); } return fn(); };

test('GET /news: polled at start, top items with mood, no CORS headers, no token needed, host guard', async (t) => {
  const f = await fakeFeeds(t, { '/a.xml': { body: rss(item('Earthquake kills dozens', 'https://ex.test/q', `<pubDate>${new Date().toUTCString()}</pubDate>`) + item('Anthropic ships a model', 'https://ex.test/ai', `<pubDate>${new Date().toUTCString()}</pubDate>`)) } });
  const w = await startWire(t, [{ name: 'A', category: 'world', type: 'rss', url: `${f.base}/a.xml`, weight: 1 }]);
  const j = await until(async () => { const x = await (await w.get('/news')).json(); return x.items.length ? x : null; });
  assert.equal(j.enabled, true);
  assert.equal(j.items.length, 2);
  assert.equal(j.items.find((i) => i.title.startsWith('Earthquake')).mood, 'serious');
  assert.equal(j.items[0].title, 'Anthropic ships a model', 'highest score first');
  const r = await w.get('/news', { Origin: 'http://evil.test' });
  assert.equal(r.headers.get('access-control-allow-origin'), null);
  assert.equal(r.headers.get('cache-control'), 'no-store');
  const status = await new Promise((res, rej) => httpRequest({ host: '127.0.0.1', port: w.port, path: '/news', headers: { Host: 'evil.test' } }, (r2) => { r2.resume(); res(r2.statusCode); }).on('error', rej).end());
  assert.equal(status, 421, 'DNS-rebinding guard');
});

test('GET /news with ARGENT_NEWS=0: enabled false, no outbound request', async (t) => {
  const f = await fakeFeeds(t, { '/a.xml': { body: feedBody(3) } });
  const w = await startWire(t, [{ name: 'A', category: 'world', type: 'rss', url: `${f.base}/a.xml`, weight: 1 }], { ARGENT_NEWS: '0' });
  await new Promise((r) => setTimeout(r, 300));
  assert.deepEqual(await (await w.get('/news')).json(), { enabled: false, updatedAt: null, items: [] });
  assert.equal(f.hits.length, 0);
});

test('POST /news/refresh: Origin and boss token required, one per 30 s', async (t) => {
  const f = await fakeFeeds(t, { '/a.xml': { body: feedBody(3) } });
  const w = await startWire(t, [{ name: 'A', category: 'world', type: 'rss', url: `${f.base}/a.xml`, weight: 1 }]);
  assert.equal((await w.post('/news/refresh')).status, 401);
  assert.equal((await fetch(w.base + '/news/refresh', { method: 'POST', headers: { Origin: 'http://evil.test', 'X-Argent-Boss': BOSS } })).status, 403);
  const ok = await w.post('/news/refresh', { 'X-Argent-Boss': BOSS });
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).items.length, 3);
  assert.equal((await w.post('/news/refresh', { 'X-Argent-Boss': BOSS })).status, 429);
});

test('an http source is skipped outside test mode: no request, no items', async (t) => {
  const f = await fakeFeeds(t, { '/a.xml': { body: feedBody(3) } });
  const news = createNews({ sources: [{ name: 'A', category: 'world', type: 'rss', url: `${f.base}/a.xml`, weight: 1 }] });   // allowHttp defaults to false
  await news.refresh();
  assert.equal(f.hits.length, 0);
  assert.deepEqual(news.snapshot().items, []);
});

// ───────────── fix round 1 (Counterintel) ─────────────

test('hostile 1 MB bodies with unclosed openers parse in linear time', () => {
  const MB = 1_000_000;
  const timed = (label, fn) => { const t0 = performance.now(); fn(); const ms = performance.now() - t0; assert.ok(ms < 200, `${label}: ${ms.toFixed(0)} ms`); };
  const closed = (inner) => rss(`<item><title>T</title><link>https://ex.test/a</link>${inner}</item>`);
  timed('<item x1MB', () => assert.deepEqual(parseFeed('<item '.repeat(MB / 6), { now: NOW }), []));
  timed('<item><title> x1MB', () => parseFeed('<item><title>'.repeat(MB / 13), { now: NOW }));
  timed('<entry x1MB', () => parseFeed('<entry '.repeat(MB / 7), { now: NOW }));
  timed('closed item, unclosed <title in body', () => parseFeed(closed('<title '.repeat(MB / 7)), { now: NOW }));
  timed('closed item, unclosed <link in body', () => parseFeed(closed('<link '.repeat(MB / 6)), { now: NOW }));
  timed('closed item, "<" x1MB in description', () => parseFeed(closed(`<description>${'<'.repeat(MB)}</description>`), { now: NOW }));
  timed('closed item, <script x1MB', () => parseFeed(closed(`<description>${'<script'.repeat(MB / 7)}</description>`), { now: NOW }));
  timed('closed item, <![CDATA[ x1MB', () => parseFeed(closed(`<description>${'<![CDATA['.repeat(MB / 9)}</description>`), { now: NOW }));
  timed('plainText <style> x1MB', () => plainText('<style>'.repeat(MB / 7)));
  timed('plainText <![CDATA[ x1MB', () => plainText('<![CDATA['.repeat(MB / 9)));
  timed('plainText &lt;b x1MB', () => plainText('&lt;b'.repeat(MB / 5)));
  assert.equal(parseFeed(closed('<description>ok</description>'), { now: NOW })[0].summary, 'ok', 'normal items still parse');
});

test('outbound host guard: localhost, loopback, private, link-local, CGNAT and ULA are refused on the first URL and on every redirect hop', async (t) => {
  const { blockedHost } = await import('../wire/news.mjs');
  for (const h of ['localhost', 'LOCALHOST.', 'api.localhost', '127.0.0.1', '127.9.9.9', '0.0.0.0', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.0.10', '169.254.169.254',
    '100.64.0.1', '100.127.255.255', '224.0.0.1', '[::1]', '[::]', '[fd00::1]', '[fc00::5]', '[fe80::1]', '[ff02::1]', '[::ffff:127.0.0.1]', '[::ffff:7f00:1]', '[::ffff:10.0.0.1]', '[64:ff9b::a00:1]', '0x7f.1', '2130706433']) {
    assert.equal(blockedHost(new URL(`https://${h}/`).hostname), true, h);
  }
  for (const h of ['example.com', 'feeds.bbci.co.uk', '8.8.8.8', '1.1.1.1', '172.15.0.1', '172.32.0.1', '100.63.0.1', '100.128.0.1', '169.253.0.1', '[2606:4700::1111]', '[2001:db8::1]', '[::ffff:8.8.8.8]']) {
    assert.equal(blockedHost(new URL(`https://${h}/`).hostname), false, h);
  }
  let calls = 0;
  const ok = async () => { calls++; return new Response('x', { status: 200 }); };
  for (const u of ['https://127.0.0.1/f', 'https://localhost/f', 'https://[::1]/f', 'https://192.168.1.1/f', 'https://169.254.169.254/latest/meta-data/']) {
    await assert.rejects(fetchText(u, { fetchImpl: ok }), /blocked host/, u);
  }
  assert.equal(calls, 0, 'nothing was requested');
  for (const target of ['https://169.254.169.254/x', 'https://10.0.0.5/x', 'https://svc.localhost/x', 'https://[fd12::1]/x']) {
    calls = 0;
    const redir = async () => { calls++; return new Response(null, { status: 302, headers: { Location: target } }); };
    await assert.rejects(fetchText('https://ex.test/a', { fetchImpl: redir }), /blocked host/, target);
    assert.equal(calls, 1, 'the second hop was never requested');
  }
  assert.equal(await fetchText('https://ex.test/a', { fetchImpl: ok }), 'x');
  const f = await fakeFeeds(t, { '/f': { body: 'local' } });          // test mode keeps working against the local fixtures
  assert.equal(await fetchText(`${f.base}/f`, { allowHttp: true, allowLocalFixtures: true }), 'local');
});

test('plainText decodes once: double-encoded tags stay inert text, in CDATA and outside', () => {
  const none = (s) => assert.ok(!/<[a-zA-Z/!?]/.test(s), s);
  for (const c of ['&amp;lt;script&amp;gt;alert(1)&amp;lt;/script&amp;gt;hi', '<![CDATA[&lt;script&gt;alert(1)&lt;/script&gt;hi]]>', '<![CDATA[&amp;lt;b&amp;gt;bold]]>', '&amp;lt;img src=x onerror=alert(1)&amp;gt;']) none(plainText(c));
  assert.equal(plainText('&amp;lt;b&amp;gt;x'), '&lt;b&gt;x', 'decoded exactly once');
  assert.equal(plainText('Tom &amp;amp; Jerry'), 'Tom &amp; Jerry');
  assert.equal(plainText('<![CDATA[<b>Tom</b> &amp; Jerry &#8230;]]>'), 'Tom & Jerry …');
  assert.equal(plainText('&lt;p&gt;Escaped&lt;/p&gt;'), 'Escaped');
  const [i] = parseFeed(rss(item('<![CDATA[&lt;b&gt;Hi&lt;/b&gt;]]>', 'https://ex.test/z', '<description>&amp;lt;script&amp;gt;x</description>')), { now: NOW });
  none(i.title + i.summary);
});

test('HN fallback link uses the integer that was validated and asked for, not the id in the reply', async (t) => {
  const f = await fakeFeeds(t, {
    '/v0/topstories.json': { type: 'application/json', body: JSON.stringify([21]) },
    '/v0/item/21.json': { type: 'application/json', body: JSON.stringify({ id: '21&x=<script>', type: 'story', title: 'Ask HN', score: 1, time: Math.floor(Date.now() / 1000) }) },
  });
  const news = createNews({ allowHttp: true, allowLocalFixtures: true, sources: [{ name: 'HN', category: 'tech', type: 'hn', url: `${f.base}/v0/topstories.json`, weight: 1 }] });
  await news.refresh();
  assert.deepEqual(news.snapshot().items.map((i) => i.url), ['https://news.ycombinator.com/item?id=21']);
});

test('ARGENT_DEBUG style logging: failed sources are named with the error class only, no URL or query', async () => {
  const lines = [];
  const src = [{ name: 'Bad Feed', category: 'world', type: 'rss', url: 'https://ex.test/bad.xml?token=SECRET123', weight: 1 }, { name: 'Gone', category: 'world', type: 'rss', url: 'https://127.0.0.1/x?k=SECRET123', weight: 1 }];
  const failing = async () => new Response('no', { status: 500 });
  await createNews({ fetchImpl: failing, sources: src, log: (m) => lines.push(m) }).refresh();
  assert.deepEqual(lines, [], 'silent unless debug');
  await createNews({ fetchImpl: failing, debug: true, sources: src, log: (m) => lines.push(m) }).refresh();
  assert.equal(lines.length, 2);
  assert.ok(lines.includes('news: skipped Bad Feed (Error)') && lines.includes('news: skipped Gone (NewsFetchError)'), lines.join('; '));
  assert.doesNotMatch(lines.join('\n'), /SECRET123|127\.0\.0\.1|token|http/);
});

// ───────────── lobby-news-lows ─────────────

test('L1: test mode skips the private-host guard for http://127.0.0.1 fixtures only', async (t) => {
  let calls = 0;
  const ok = async () => { calls++; return new Response('x', { status: 200 }); };
  const o = { allowHttp: true, allowLocalFixtures: true, fetchImpl: ok };
  assert.equal(await fetchText('http://127.0.0.1:9/f', o), 'x', 'the fixture host is reachable');
  for (const u of ['https://127.0.0.1/f', 'https://10.0.0.1/f', 'https://localhost/f', 'https://[::1]/f', 'http://10.0.0.1/f', 'http://192.168.1.1/f', 'http://localhost/f', 'http://169.254.169.254/f']) {
    calls = 0;
    await assert.rejects(fetchText(u, o), /blocked host/, u);
    assert.equal(calls, 0, `${u} was never requested`);
  }
  const redir = async () => { calls++; return new Response(null, { status: 302, headers: { Location: 'https://10.0.0.5/x' } }); };
  calls = 0;
  await assert.rejects(fetchText('http://127.0.0.1:9/f', { ...o, fetchImpl: redir }), /blocked host/, 'a redirect from a fixture to a private https host');
  assert.equal(calls, 1);
  await assert.rejects(fetchText('http://127.0.0.1:9/f', { allowHttp: true, fetchImpl: ok }), /blocked host/, 'allowHttp alone no longer opens the guard');
});

test('L2: any number of trailing dots is stripped before the host check', async () => {
  const { blockedHost } = await import('../wire/news.mjs');
  for (const h of ['localhost.', 'localhost..', 'localhost...', 'api.localhost..', '127.0.0.1.', '127.0.0.1..', '10.0.0.1...']) assert.equal(blockedHost(h), true, h);
  assert.equal(blockedHost('example.com..'), false);
  await assert.rejects(fetchText('https://localhost../f', { fetchImpl: async () => new Response('x') }), /blocked host/);
});

test('L3: more reserved ranges are blocked', async () => {
  const { blockedHost } = await import('../wire/news.mjs');
  const host = (h) => new URL(`https://${h}/`).hostname;
  for (const h of ['198.18.0.1', '198.19.255.255', '192.0.0.1', '192.0.0.255', '[fec0::1]', '[febf::1]', '[fef0::1]', '[::7f00:1]', '[::a00:1]', '[::c0a8:1]', '[::127.0.0.1]', '[::2]',
    '[64:ff9b:1::1]', '[64:ff9b:1:ffff::1]', '[64:ff9b::7f00:1]', '[::ffff:192.0.0.1]']) {
    assert.equal(blockedHost(host(h)), true, h);
  }
  for (const h of ['198.17.0.1', '198.20.0.1', '192.0.1.1', '192.0.2.1', '[::808:808]', '[::8.8.8.8]', '[64:ff9b::808:808]', '[2606:4700::1111]', '[fe7f::1]']) {
    assert.equal(blockedHost(host(h)), false, h);
  }
});

test('L4: a literal "<" that does not open a tag stays as text', () => {
  assert.equal(plainText('5 < 6 and 7 > 3'), '5 ‹ 6 and 7 > 3');
  assert.equal(plainText('a <3 b > c'), 'a ‹3 b > c');
  assert.equal(plainText('<b>bold</b> 5 < 6'), 'bold 5 ‹ 6');
  assert.equal(plainText('a<!-- note -->b'), 'ab', 'real tags and comments are still stripped');
  assert.equal(plainText('&lt;p&gt;5 &lt; 6 and 7 &gt; 3&lt;/p&gt;'), '5 ‹ 6 and 7 > 3', 'escaped markup: decoded once, tags stripped, literal kept');
  const [i] = parseFeed(rss(item('Stocks: 5 &lt; 6 and 7 &gt; 3', 'https://ex.test/lt')), { now: NOW });
  assert.equal(i.title, 'Stocks: 5 ‹ 6 and 7 > 3');
});
