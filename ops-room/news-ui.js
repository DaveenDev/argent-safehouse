// Lobby news panel and the News on/off control. Story text comes from the Wire's feeds (untrusted): every node is built
// with createElement + textContent, links are http/https only and open in a new tab with rel="noopener noreferrer".
import { trapTab } from './dialog.js';
import { ageText, safeHref } from './news.js';

const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };

export function mountNews($, feed) {
  const btn = $('news');
  if (!btn) return { isOpen: () => false, setOpen() {} };
  const check = $('news-on');

  const root = el('aside', 'news-panel');
  root.id = 'news-panel'; root.hidden = true;
  root.setAttribute('role', 'dialog'); root.setAttribute('aria-modal', 'true'); root.setAttribute('aria-labelledby', 'news-h');
  const head = el('header', 'news-head');
  const h = el('h2', null, 'LOBBY NEWS'); h.id = 'news-h';
  const closeBtn = el('button', 'news-close', 'Close'); closeBtn.type = 'button';
  head.append(h, closeBtn);
  const bar = el('div', 'news-bar');
  const hint = el('small', 'news-hint', 'Off stops the chat and this panel only. The Wire keeps fetching unless it runs with ARGENT_NEWS=0.');
  const toggle = el('button', 'news-toggle'); toggle.type = 'button';
  const refresh = el('button', 'news-refresh', 'Refresh'); refresh.type = 'button';
  const stamp = el('small', 'news-stamp');
  bar.append(toggle, refresh, stamp, hint);
  const body = el('div', 'news-body');
  const live = el('div', 'news-live'); live.setAttribute('role', 'status'); live.setAttribute('aria-live', 'polite');
  root.append(head, bar, body, live);
  document.body.append(root);
  btn.setAttribute('aria-controls', root.id);

  let open = false, timer = null, opener = null, note = '';
  const token = () => document.querySelector('meta[name="argent-boss"]')?.content ?? '';

  function story(s) {
    const li = el('li', 'news-item');
    const chip = el('span', 'news-chip', s.mood === 'general' ? s.category : `${s.category} · ${s.mood}`);
    chip.dataset.mood = s.mood;
    const href = safeHref(s.url);
    let title;
    if (href) {
      title = el('a', 'news-link', s.title);
      title.href = href; title.target = '_blank'; title.rel = 'noopener noreferrer';
      title.setAttribute('aria-label', `${s.title} (opens in a new tab)`);
    } else title = el('span', 'news-link', s.title);
    const meta = el('div', 'news-meta');
    meta.append(chip, el('span', null, s.source), el('span', null, s.publishedAt ? ageText(Date.now() - s.publishedAt) : ''));
    li.append(title, meta);
    if (s.summary) li.append(el('p', 'news-summary', s.summary));
    return li;
  }

  function render() {
    toggle.textContent = feed.enabled ? 'News: on' : 'News: off';
    toggle.setAttribute('aria-pressed', String(feed.enabled));
    toggle.title = feed.enabled ? 'Stops the Lounge chat and hides the stories here. The Wire keeps fetching unless it was started with ARGENT_NEWS=0' : 'Let agents on a break chat about the headlines again';
    refresh.hidden = !feed.enabled || feed.canned;
    stamp.textContent = feed.canned ? 'Demo stories, not real news' : feed.enabled && feed.updatedAt ? `Updated ${ageText(Date.now() - feed.updatedAt)}` : '';
    if (check) check.checked = feed.enabled;
    btn.setAttribute('aria-pressed', String(feed.enabled));
    if (!open) return;
    const stories = feed.stories();
    const parts = [];
    if (note) parts.push(el('p', 'news-note', note));
    if (!stories.length) parts.push(el('p', 'news-empty', feed.emptyText() || 'No stories yet'));
    else { const ol = el('ol', 'news-list'); ol.setAttribute('aria-label', 'Top stories'); for (const s of stories) ol.append(story(s)); parts.push(ol); }
    const f = document.activeElement;
    const keep = f && body.contains(f) && f.tagName === 'A' ? [...body.querySelectorAll('a')].indexOf(f) : -1;
    body.replaceChildren(...parts);
    if (keep >= 0) body.querySelectorAll('a')[keep]?.focus();
  }

  async function refreshNow() {
    note = '';
    try {
      const r = await fetch('/news/refresh', { method: 'POST', headers: { 'x-argent-boss': token() } });
      if (r.status === 429) note = 'Refreshed a moment ago. Wait about 30 seconds.';
      else if (r.status === 401) note = 'The Wire restarted, reload this page.';
      else if (!r.ok) note = `The Wire refused (${r.status}).`;
    } catch { note = 'Cannot reach the Wire.'; }
    live.textContent = note;
    await feed.poll();
    render();
  }

  function setOpen(on) {
    if (on === open) return;
    open = on; root.hidden = !on;
    btn.setAttribute('aria-expanded', String(on));
    clearInterval(timer);
    if (on) {
      opener = document.activeElement; note = '';
      feed.poll();
      timer = setInterval(render, 30_000);          // keeps the ages moving
      render();
      closeBtn.focus();
    } else { (opener?.isConnected ? opener : btn).focus?.(); }
  }

  btn.addEventListener('click', () => setOpen(!open));
  closeBtn.addEventListener('click', () => setOpen(false));
  toggle.addEventListener('click', () => feed.setEnabled(!feed.enabled));
  refresh.addEventListener('click', refreshNow);
  check?.addEventListener('change', () => feed.setEnabled(check.checked));
  feed.onChange(render);
  window.addEventListener('keydown', (ev) => {       // registered before main.js's Esc handler: closes this first
    if (ev.key !== 'Escape' || !open || ev.isComposing) return;
    ev.preventDefault(); ev.stopPropagation(); setOpen(false);
  });
  trapTab(root, () => open);
  render();
  return { isOpen: () => open, setOpen };
}
