// Accounts panel: login status, 5 h / weekly usage and local token sums for Claude Code and Codex.
//   GET  /accounts            header X-Argent-Boss (same-origin fetch)  ->  the two cards' data
//   POST /accounts/launch     { tool, action }                          ->  runs a fixed login/logout command in a tab of the Ops Room
//                                                                           terminal, never an external window (no terminal: the command to copy)
// While open it polls GET /accounts every 10 s (paused when the page is hidden). After a login/logout it keeps checking until the
// status matches, with the panel open or closed, and checks again when the page comes back into view.
// In the desktop app (window.argentDesktop, desktop/preload.cjs) it also: opens a terminal window of the user's own when the Ops Room
// terminal is off or full, raises a desktop notification when a login/logout finishes off screen, and checks every 5 min for
// a login that was lost (expired or logged out elsewhere). The tray's Accounts item opens this panel.
// The user pastes any OAuth code or API key into the terminal tab themselves: it never passes through this file.
// Read-only apart from that launch. Text is set with textContent only. The helpers up top are pure (tests import them).

import { trapTab } from './dialog.js';

export const STALE_MS = 30 * 60_000;

/** Epoch seconds or milliseconds -> ms. */
export const toMs = (t) => (typeof t === 'number' && Number.isFinite(t) ? (t < 1e12 ? t * 1000 : t) : null);

/** "2 h 10 m", "45 m", "now". */
export function formatIn(ms) {
  if (ms == null || !Number.isFinite(ms)) return '';
  if (ms <= 60_000) return 'now';
  const m = Math.round(ms / 60_000), d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60);
  if (d) return `${d} d ${h} h`;
  return h ? `${h} h ${m % 60} m` : `${m} m`;
}

/** "3 min ago". */
export function formatAgo(ms) {
  if (ms == null || !Number.isFinite(ms)) return '';
  const m = Math.floor(Math.max(0, ms) / 60_000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  return h < 48 ? `${h} h ago` : `${Math.floor(h / 24)} d ago`;
}

export const compact = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(n));

/** One usage bar: { pct, reset, tone } or null. `w` is { used_percentage | used_percent, resets_at }. */
export function barView(w, now) {
  const used = w?.used_percentage ?? w?.used_percent;
  if (typeof used !== 'number' || !Number.isFinite(used)) return null;
  const pct = Math.max(0, Math.min(100, used));
  const at = toMs(w.resets_at);
  const reset = at == null ? '' : at <= now ? 'reset due' : `resets in ${formatIn(at - now)}`;
  return { pct, reset, tone: pct >= 90 ? 'hot' : pct >= 70 ? 'warm' : 'ok' };
}

/** Headline for a card: dot state and the method line. */
export function cardView(tool, d) {
  if (!d || d.installed === false) return { dot: 'missing', state: tool === 'codex' ? 'CLI not found, showing logs only' : 'CLI not found' };
  if (d.error) return { dot: 'missing', state: d.error };
  if (d.loggedIn === true) return { dot: 'in', state: 'Logged in' };
  if (d.loggedIn === false) return { dot: 'out', state: 'Logged out' };
  return { dot: 'missing', state: 'Unknown' };
}

export function methodLine(tool, d) {
  if (tool === 'claude') {
    const how = d.authMethod === 'claude.ai' ? 'Claude subscription' : d.authMethod ?? d.apiProvider ?? '';
    const same = d.planTier && d.subscriptionType && d.planTier.toLowerCase() === d.subscriptionType.toLowerCase();
    return [how, d.subscriptionType && d.subscriptionType[0].toUpperCase() + d.subscriptionType.slice(1), same ? '' : d.planTier].filter(Boolean).join(' · ');
  }
  return [d.method, d.limits?.plan_type && d.limits.plan_type[0].toUpperCase() + d.limits.plan_type.slice(1)].filter(Boolean).join(' · ');
}

/** The entry choices on a card that is not connected (CLI installed, not logged in): subscription or API credits. [] otherwise. */
export function connectOptions(tool, d) {
  if (!d || d.installed === false || d.loggedIn === true) return [];
  if (tool === 'claude') return [
    { action: 'login', label: 'Use my subscription', hint: 'Pro or Max plan' },
    { action: 'loginApi', label: 'Use API credits', hint: 'Anthropic Console, pay per use' },
  ];
  if (tool === 'codex') return [
    { action: 'login', label: 'Use my subscription', hint: 'ChatGPT plan' },
    { action: 'loginApi', label: 'Use API credits', hint: 'OpenAI API key, paste it in the terminal' },
  ];
  return [];
}

/** The note once a login/logout tab ended: ev is { code } (exited) or { closed: true } (the user closed the tab). */
export function tabEndNote(action, ev) {
  const what = action === 'logout' ? 'Logout' : 'Login';
  if (ev?.closed) return `${what} tab closed, checking the status`;
  return ev?.code === 0 ? `${what} finished` : `${what} failed${ev?.code === undefined ? '' : ` (code ${ev.code})`}`;
}

/** Delays (ms) before each quick check after a login/logout; after the last one the panel gives up and says so. */
export const SETTLE_DELAYS = Object.freeze([1000, 2000, 4000, 6000, 8000, 10_000, 10_000, 10_000]);
export const POLL_MS = 10_000;
/** Longer waits when the login runs in a terminal window of the user's own: no tab-exit event says when it ended. About 4 min. */
export const EXTERNAL_DELAYS = Object.freeze([2000, 3000, 5000, 10_000, 10_000, ...Array(13).fill(15_000)]);
/** Desktop app only: how often the panel checks, while closed, that the logins still hold. */
export const WATCH_MS = 5 * 60_000;
/** Delay before try number `i` (0-based), or null when the tries ran out. */
export const settleDelay = (i, delays = SETTLE_DELAYS) => (Number.isInteger(i) && i >= 0 && i < delays.length ? delays[i] : null);

/** The desktop app's bridge (desktop/preload.cjs), or null in a browser. */
export function desktopBridge(w = globalThis) {
  const d = w?.argentDesktop;
  return d && typeof d.openTerminal === 'function' && typeof d.notify === 'function' ? d : null;
}

/** After the in-app terminal could not take the command: can the desktop app open a terminal window instead?
 *  501 = no Ops Room terminal (node-pty missing) or it failed, 409 = its tabs are full. Never in a browser. */
export const externalFallback = (status, hasDesktop) => !!hasDesktop && (status === 501 || status === 409);

/** Was logged in, is logged out now, and not because of a logout this panel is waiting for. */
export const lostLogin = (prev, next, expecting) => prev?.loggedIn === true && next?.loggedIn === false && expecting !== 'logout';
export const lostNote = (tool) => (tool === 'claude'
  ? 'Logged out on this machine. New agent sessions cannot start until you log in again.'
  : 'Logged out on this machine.');

/** Did the CLI's status reach what the action should produce? logout -> loggedIn false; login/loginApi -> loggedIn true. */
export function statusArrived(action, d) {
  if (!d || typeof d.loggedIn !== 'boolean') return false;
  return d.loggedIn === (action !== 'logout');
}

/** Plain note when the expected state never arrived. */
export const stillNote = (d) => `The CLI still reports ${d?.loggedIn === true ? 'Logged in' : d?.loggedIn === false ? 'Logged out' : 'an unknown state'}. Press Refresh to check again.`;

const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };

/** terminal = { showTab(id), onTabExit(cb) } (console-panel.js): the login runs in a tab there and the card refreshes when it exits. */
export function mountAccounts($, { onChange, terminal } = {}) {
  const btn = $('accounts');
  if (!btn) return { isOpen: () => false, setOpen() {} };
  const root = el('aside', 'acc-panel');
  root.id = 'accounts-panel'; root.hidden = true;
  root.setAttribute('role', 'dialog'); root.setAttribute('aria-modal', 'true'); root.setAttribute('aria-labelledby', 'accounts-h');
  const head = el('header', 'acc-head');
  const h = el('h2', null, 'ACCOUNTS'); h.id = 'accounts-h';
  const closeBtn = el('button', 'acc-close', 'Close'); closeBtn.type = 'button';
  head.append(h, closeBtn);
  const body = el('div', 'acc-body');
  // One visually hidden live region on the page, outside the dialog: it stays announced when the panel closes or is closed.
  const live = el('div', 'sr-only'); live.setAttribute('role', 'status'); live.setAttribute('aria-live', 'polite');
  closeBtn.dataset.key = 'close';
  root.append(head, body);
  document.body.append(root, live);
  btn.setAttribute('aria-controls', root.id);

  let open = false, data = null, err = '', busy = false, timer = null, pollTimer = null, opener = null, refreshing = false;
  const notes = { claude: '', codex: '' };
  const pending = new Map();           // terminal tab id -> { tool, action } for the commands this panel started
  const launching = new Map();         // tool -> action, while its POST /accounts/launch is out (a logout seen then is ours)
  const offers = { claude: null, codex: null };   // tool -> { label, run }: a button under the note
  const desk = desktopBridge();
  const named = (tool) => (tool === 'codex' ? 'Codex' : 'Claude Code');
  const tell = (kind, tool) => { if (desk) Promise.resolve().then(() => desk.notify(kind, tool)).catch(() => {}); };
  const expect = new Map();            // tool -> { action, tries, timer }: a login/logout whose result the card is waiting for
  const token = () => document.querySelector('meta[name="argent-boss"]')?.content ?? '';
  const say = (s) => { live.textContent = s; };

  // One load at a time. A call made while one runs joins it; a forced one makes the running load go round once more (forced),
  // so a forced request always reads after the moment it was asked for. Resolves when the data is in.
  let again = false, running = null, errSaid = '';
  function load(force, quiet = false) {
    if (running) { again = again || !!force; return running; }
    running = (async () => {
      let first = true;
      for (;;) {
        const f = force || again; again = false; force = false;
        busy = true; if (!(quiet && first && data)) { err = ''; render(); }
        first = false;
        try {
          const r = await fetch(`/accounts${f ? '?refresh=1' : ''}`, { headers: { 'x-argent-boss': token() }, cache: 'no-store' });
          if (r.status === 401) err = 'The Wire restarted, reload this page.';
          else if (!r.ok) err = `The Wire refused (${r.status}).`;
          else { const prev = data; data = await r.json(); err = ''; observe(prev, data); }
        } catch { err = 'Cannot reach the Wire.'; }
        busy = false;
        if (err && err !== errSaid) { errSaid = err; say(err); } else if (!err) errSaid = '';   // an error is announced once, not on every render
        if (!again) { running = null; break; }          // cleared in the same tick as the check: a forced call can never be lost
      }
      render();
    })();
    return running;
  }

  // A login that was there is gone (expired, or logged out from another terminal): say so on the card, and on the desktop.
  function observe(prev, next) {
    if (!prev || !next) return;
    for (const tool of ['claude', 'codex']) {
      if (!lostLogin(prev[tool], next[tool], expect.get(tool)?.action ?? launching.get(tool))) continue;
      notes[tool] = lostNote(tool); offers[tool] = null;
      say(`${named(tool)}: ${notes[tool]}`);
      if (tool === 'claude') tell('logged-out', tool);
    }
  }

  const stopSettle = (tool) => { const e = expect.get(tool); if (e) clearTimeout(e.timer); expect.delete(tool); };
  // Wait for the CLI's status to match the action: quick checks on `delays`, the card shows "Checking…" meanwhile.
  // The checks run with the panel closed too (it closes itself so a login in the terminal gets the keyboard).
  function settle(tool, action, delays = SETTLE_DELAYS) {
    stopSettle(tool);
    const e = { action, tries: 0, timer: null, delays };
    expect.set(tool, e);
    schedule(tool, e);
    render();
  }
  function schedule(tool, e, delay = settleDelay(e.tries, e.delays)) {
    clearTimeout(e.timer);
    e.timer = setTimeout(async () => {
      e.timer = null; e.busy = true;
      await load(true, true);
      e.busy = false;
      if (expect.get(tool) !== e) return;                    // a newer login/logout replaced this one meanwhile
      const d = data?.[tool];
      if (statusArrived(e.action, d)) {
        expect.delete(tool);
        if (notes[tool].startsWith('Finish in')) notes[tool] = '';
        const v = cardView(tool, d); say(`${named(tool)}: ${v.state}`); render();
        tell(e.action === 'logout' ? 'logout-done' : 'login-done', tool);
      } else if (settleDelay(++e.tries, e.delays) === null) {
        expect.delete(tool);
        notes[tool] = stillNote(d); say(notes[tool]); render();
      } else schedule(tool, e);
    }, delay ?? 0);
  }

  // The desktop app opens a terminal window of the user's own and runs the same fixed command there.
  async function openExternal(tool, action) {
    offers[tool] = null;
    let r = null;
    try { r = await desk.openTerminal(tool, action); } catch { r = null; }
    if (r?.ok) {
      notes[tool] = 'Finish in the terminal window that opened. This card updates by itself.';
      settle(tool, action, EXTERNAL_DELAYS);
    } else {
      notes[tool] = r?.error === 'no terminal' ? 'No terminal program was found. Run the command below yourself.' : 'Could not open a terminal window. Run the command below yourself.';
    }
    say(notes[tool]); render();
  }

  async function launch(tool, action) {
    notes[tool] = ''; offers[tool] = null;
    let tab = null;
    launching.set(tool, action);
    try {
      const r = await fetch('/accounts/launch', {
        method: 'POST', headers: { 'content-type': 'application/json', 'x-argent-boss': token() }, body: JSON.stringify({ tool, action }),
      });
      if (r.status === 401) notes[tool] = 'The Wire restarted, reload this page.';
      else if (r.status === 429) notes[tool] = 'Wait a few seconds, then try again.';
      else if (r.status === 409) {
        notes[tool] = 'Four terminal tabs are open. Close one first.';
        if (externalFallback(409, desk)) offers[tool] = { label: 'Open in a terminal window instead', run: () => openExternal(tool, action) };
      }
      else if (r.status === 403) notes[tool] = 'Launching is switched off on this Wire. Run the command below yourself.';
      else if (externalFallback(r.status, desk)) { await openExternal(tool, action); return; }   // no Ops Room terminal: use the computer's own
      else if (r.status === 501) {
        const j = await r.json().catch(() => ({}));
        notes[tool] = j?.error === 'no console' ? 'The Ops Room terminal is off on this Wire. Run the command below yourself.'
          : 'The terminal could not start it, run the command below yourself.';
      } else if (!r.ok) notes[tool] = `Could not start it (${r.status}). Run the command below yourself.`;
      else {
        const j = await r.json().catch(() => ({}));
        if (j?.via === 'console' && typeof j.tab === 'string' && terminal) {
          tab = j.tab;
          pending.set(tab, { tool, action });
          notes[tool] = 'Finish in the terminal below, then it refreshes by itself.';
        } else notes[tool] = 'Started in the Ops Room terminal. Finish there, then press Refresh.';
      }
    } catch { notes[tool] = 'Cannot reach the Wire.'; } finally { launching.delete(tool); }   // settle (below) takes over synchronously
    say(notes[tool]); render();
    if (tab) {
      // The panel is modal and Esc closes it: close it before the terminal takes the keyboard, at every width, so Esc in a login TUI never reaches it.
      setOpen(false);
      settle(tool, action);              // the card says "Checking…" until the status matches; checks run while the panel is open
      let t = null;
      try { t = await terminal.showTab(tab); } catch { /* the tab still runs; the note says where to look */ }
      // The tab may have finished (or been closed, or never listed) before the page looked: handle it now, not on an event that already passed.
      if (!t) tabEnded({ id: tab, closed: true }); else if (t.status === 'exited') tabEnded({ id: tab, code: t.exitCode });
    }
  }

  // The login tab finished or was closed: read the result from the CLI's own status command (never from a credential file).
  function tabEnded(ev) {
    const p = pending.get(ev?.id);
    if (!p) return;
    pending.delete(ev.id);
    notes[p.tool] = tabEndNote(p.action, ev);
    settle(p.tool, p.action);            // a fresh quick-check run; the live region speaks once, with the result
  }
  terminal?.onTabExit?.(tabEnded);

  async function copy(text, b) {
    try { await navigator.clipboard.writeText(text); b.textContent = 'Copied'; }
    catch { b.textContent = 'Select and copy it by hand'; }
    setTimeout(() => { b.textContent = 'Copy'; }, 1800);
  }

  function bar(label, w, now, stale) {
    const v = barView(w, now);
    const row = el('div', 'acc-bar');
    const top = el('div', 'acc-bar-top');
    top.append(el('span', null, label), el('b', null, v ? `${Math.round(v.pct)}%` : '--'));
    const track = el('div', `acc-track ${v ? v.tone : ''}${stale ? ' stale' : ''}`);
    track.setAttribute('role', 'progressbar'); track.setAttribute('aria-label', `${label} use`);
    track.setAttribute('aria-valuemin', '0'); track.setAttribute('aria-valuemax', '100');
    if (v) { track.setAttribute('aria-valuenow', String(Math.round(v.pct))); const f = el('i'); f.style.width = `${v.pct}%`; track.append(f); }
    row.append(top, track);
    if (v?.reset) row.append(el('small', null, v.reset));
    return row;
  }

  function limitsBlock(l, now, emptyText) {
    const box = el('div', 'acc-limits');
    if (!l) { box.append(el('p', 'acc-empty', emptyText)); return box; }
    const age = now - l.seenAt, stale = age > STALE_MS;
    const a = l.five_hour ?? l.primary, b = l.seven_day ?? l.secondary;
    box.append(bar('5-hour', a, now, stale), bar('Weekly', b, now, stale));
    box.append(el('small', stale ? 'acc-seen stale' : 'acc-seen', `seen ${formatAgo(age)}${stale ? ', may be out of date' : ''}`));
    return box;
  }

  function tokensTable(t) {
    const rows = [['Last 5 h', t?.h5], ['Today', t?.today], ['7 days', t?.d7]];
    const tbl = el('table', 'acc-tokens');
    const cap = el('caption', null, 'Local tokens, from Claude Code transcripts');
    const thead = el('thead'); const hr = el('tr');
    for (const c of ['Window', 'Model', 'In', 'Out', 'Cache']) hr.append(el('th', null, c));
    thead.append(hr);
    const tb = el('tbody');
    for (const [label, all] of rows) {
      const list = all?.filter((m) => m.input + m.output + m.cacheRead + m.cacheCreate > 0);   // e.g. <synthetic>: all zeros
      if (!list?.length) { const tr = el('tr'); tr.append(el('th', null, label), el('td', 'acc-none', 'none'), el('td'), el('td'), el('td')); tb.append(tr); continue; }
      list.forEach((m, i) => {
        const tr = el('tr');
        tr.append(el('th', null, i ? '' : label), el('td', null, m.model), el('td', null, compact(m.input)), el('td', null, compact(m.output)), el('td', null, compact(m.cacheRead + m.cacheCreate)));
        tb.append(tr);
      });
    }
    tbl.append(cap, thead, tb, el('caption', 'acc-foot', 'Approximate: very large lines are skipped'));
    return tbl;
  }

  function card(tool, title, d, now) {
    const sec = el('section', 'acc-card'); sec.setAttribute('aria-label', title);
    const v = expect.has(tool) ? { dot: 'checking', state: 'Checking…' } : cardView(tool, d);
    const top = el('div', 'acc-top');
    const dot = el('i', `acc-dot ${v.dot}`); dot.setAttribute('aria-hidden', 'true');
    top.append(dot, el('h3', null, title), el('span', 'acc-state', v.state));
    sec.append(top);
    const meta = d && d.installed !== false ? methodLine(tool, d) : '';
    if (meta) sec.append(el('p', 'acc-meta', meta));
    if (d?.email) sec.append(el('p', 'acc-meta', d.email));
    if (d?.loginExpiresAt != null) {
      const at = typeof d.loginExpiresAt === 'number' ? toMs(d.loginExpiresAt) : Date.parse(d.loginExpiresAt);
      if (Number.isFinite(at)) sec.append(el('p', 'acc-meta', at > now ? `Login expires in ${formatIn(at - now)}` : 'Login expired'));
    }
    sec.append(limitsBlock(d?.limits, now, tool === 'claude' ? 'No data yet: open any Claude Code session' : 'No Codex session logs found'));
    if (tool === 'claude') sec.append(tokensTable(d?.tokens));

    const cmds = data?.commands?.[tool] ?? {};
    const acts = el('div', 'acc-actions');
    const connect = connectOptions(tool, d);          // not connected: two clear entry choices instead of the plain Log in / Log out
    if (connect.length) {
      const box = el('div', 'acc-connect'); box.setAttribute('role', 'group');
      const hd = el('p', 'acc-connect-h', 'Connect'); hd.id = `acc-connect-${tool}`;
      box.setAttribute('aria-labelledby', hd.id);
      box.append(hd);
      for (const o of connect) {
        const item = el('div', 'acc-choice');
        const cb = el('button', null, o.label); cb.type = 'button'; cb.dataset.key = `${tool}:${o.action}`;
        const hint = el('small', null, o.hint); hint.id = `acc-hint-${tool}-${o.action}`;
        cb.setAttribute('aria-describedby', hint.id);
        cb.addEventListener('click', () => launch(tool, o.action));
        item.append(cb, hint);
        box.append(item);
      }
      sec.append(box);
    }
    const login = el('button', null, 'Log in…'); login.type = 'button';
    const logout = el('button', null, 'Log out…'); logout.type = 'button';
    const refresh = el('button', null, refreshing ? 'Refreshing…' : 'Refresh'); refresh.type = 'button';
    login.dataset.key = `${tool}:login-btn`; logout.dataset.key = `${tool}:logout-btn`; refresh.dataset.key = `${tool}:refresh`;
    if (refreshing) refresh.setAttribute('aria-busy', 'true');
    login.addEventListener('click', () => launch(tool, 'login'));
    logout.addEventListener('click', () => {
      if (window.confirm(`Log out of ${title} on this machine? Running sessions keep their login until restart.`)) launch(tool, 'logout');
    });
    refresh.addEventListener('click', () => {
      if (refreshing) return;
      refreshing = true;
      load(true).finally(() => { refreshing = false; render(); });
    });
    if (d?.installed === false) {                      // no CLI on the Wire's machine: nothing to launch, keep the Copy commands
      for (const b of [login, logout]) { b.disabled = true; b.title = 'CLI not found on this machine'; }
    }
    if (connect.length) acts.append(refresh); else acts.append(login, logout, refresh);
    sec.append(acts);
    if (notes[tool]) sec.append(el('p', 'acc-note', notes[tool]));
    if (offers[tool]) {
      const ob = el('button', null, offers[tool].label); ob.type = 'button'; ob.dataset.key = `${tool}:offer`;
      const run = offers[tool].run;
      ob.addEventListener('click', () => run());
      sec.append(ob);
    }
    for (const [what, text] of [['Log in', cmds.login], ['Log in (API)', cmds.loginApi], ['Log out', cmds.logout]]) {
      if (!text) continue;
      const row = el('div', 'acc-cmd');
      const c = el('code', null, text); c.setAttribute('aria-label', `${what} command`);
      const cb = el('button', null, 'Copy'); cb.type = 'button'; cb.dataset.key = `${tool}:copy:${what}`; cb.setAttribute('aria-label', `Copy ${what.toLowerCase()} command`);
      cb.addEventListener('click', () => copy(text, cb));
      row.append(el('span', null, what), c, cb);
      sec.append(row);
    }
    return sec;
  }

  function render() {
    if (!open) return;
    const focusKey = document.activeElement && root.contains(document.activeElement) ? document.activeElement.dataset?.key ?? '' : '';
    const now = Date.now();
    const parts = [];
    if (err) parts.push(el('p', 'acc-error', err));      // announced once through the live region (see load), not role=alert
    if (busy && !data) parts.push(el('p', 'acc-empty', 'Loading…'));
    if (data) parts.push(card('claude', 'Claude Code', data.claude, now), card('codex', 'Codex', data.codex, now));
    body.replaceChildren(...parts);
    if (focusKey) [...root.querySelectorAll('button')].find((b) => b.dataset.key === focusKey)?.focus();
  }

  function setOpen(on) {
    if (on === open) return;
    open = on; root.hidden = !on;
    btn.setAttribute('aria-expanded', String(on)); btn.setAttribute('aria-pressed', String(on));
    clearInterval(timer); clearInterval(pollTimer);       // a login/logout being waited for keeps checking either way (settle)
    if (on) {
      opener = document.activeElement;
      load(expect.size > 0);
      timer = setInterval(render, 30_000);                // keeps "resets in" and "seen ago" moving
      pollTimer = setInterval(() => { if (!document.hidden) load(false, true); }, POLL_MS);
      closeBtn.focus();
    } else { (opener?.isConnected ? opener : btn).focus?.(); }
    onChange?.(on);
  }

  // Back on the page (e.g. from the browser that took the login): read the status now instead of waiting for the next check.
  const wake = () => {
    if (document.hidden) return;
    if (open) load(true, true);
    for (const [tool, e] of expect) if (!e.busy) schedule(tool, e, 0);   // a check already under way is not doubled
  };
  document.addEventListener('visibilitychange', wake);
  window.addEventListener('focus', wake);
  btn.addEventListener('click', () => setOpen(!open));
  // Desktop app: the tray and notifications open this panel; while it is closed, check now and then that the logins still hold.
  desk?.onOpenAccounts?.(() => setOpen(true));
  if (desk) setInterval(() => { if (!open) load(false, true); }, WATCH_MS);
  closeBtn.addEventListener('click', () => setOpen(false));
  // Registered before main.js's own Esc handler: closes this panel first, then the room.
  window.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Escape' || !open || ev.isComposing) return;
    ev.preventDefault(); ev.stopPropagation(); setOpen(false);
  });
  // Tab stays inside the panel while it is open (focus that wandered out comes back in on the next Tab)
  trapTab(root, () => open);

  return { isOpen: () => open, setOpen };
}
