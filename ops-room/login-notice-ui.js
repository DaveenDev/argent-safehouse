// Draws the login status in the Handler chat header and the dismissible login notice under it (rules: login-notice.js).
// Login state comes from the Wire's existing GET /accounts (same call the Accounts panel makes; the Wire caches it for 8 s).
// Polled every POLL_MS while the page is visible and the chat is on screen. Strings go through textContent only.
import { LoginNotice, loginState, loginLabel } from './login-notice.js';

const POLL_MS = 20_000;

/**
 * @param head  the #chat-head element (the notice goes right under it, the status inside it after the title)
 * @param isActive  () => boolean: the Chat tab is on screen and enabled (no polling otherwise)
 * @param focus  () => object with focus(): where focus goes after Dismiss (the terminal); falls back to the header
 */
export function mountLoginNotice({ head, isActive = () => true, focus = null }) {
  const doc = head.ownerDocument;
  head.tabIndex = -1;                  // so the header can take focus after Dismiss when there is no terminal
  const status = doc.createElement('span');
  status.className = 'chat-login'; status.hidden = true;
  head.querySelector('#chat-title')?.after(status);
  const strip = doc.createElement('div');
  strip.className = 'chat-notice'; strip.setAttribute('role', 'alert'); strip.hidden = true;
  const msg = doc.createElement('span');
  msg.textContent = 'Claude Code says you are not logged in. This clears by itself once you log in (Accounts panel, or /login in the Comms Hub).';
  const btn = doc.createElement('button');
  btn.type = 'button'; btn.textContent = 'Dismiss'; btn.setAttribute('aria-label', 'Dismiss the login notice');
  strip.append(msg, btn);
  (head.closest?.('.proj-row') ?? head).after(strip);   // the header sits inside the project row (ARG-075): the notice goes under the whole row

  const notices = new Map();           // tab id -> LoginNotice
  let current = null, login = 'unknown', busy = false;
  const get = (id) => { let n = notices.get(id); if (!n) { n = new LoginNotice(); n.setLogin(login); notices.set(id, n); } return n; };

  function render() {
    const label = loginLabel(login);
    status.hidden = !label;
    status.textContent = label;
    status.dataset.s = login;
    status.title = 'Claude Code account status, checked every 20 seconds';
    strip.hidden = !(current && get(current).visible);
  }

  async function poll() {
    if (busy || doc.hidden || !isActive()) return;
    busy = true;
    try {
      const r = await fetch('/accounts', { headers: { 'x-argent-boss': doc.querySelector('meta[name="argent-boss"]')?.content ?? '' }, cache: 'no-store', signal: AbortSignal.timeout(10_000) });
      login = r.ok ? loginState(await r.json()) : 'unknown';
    } catch { login = 'unknown'; }
    busy = false;
    for (const n of notices.values()) n.setLogin(login);
    render();
  }

  btn.addEventListener('click', () => {
    if (!current) return;
    get(current).dismiss(); render();
    try { (focus?.() ?? head).focus?.(); } catch { /* focus is best effort */ }     // the button just hid: keep the keyboard in the chat, not on body
  });
  const timer = setInterval(poll, POLL_MS);
  doc.addEventListener('visibilitychange', () => { if (!doc.hidden) poll(); });
  poll();

  return {
    /** Terminal output of a Handler tab. */
    feed(id, chunk) { if (get(id).feed(chunk) && id === current) render(); },
    /** A snapshot replaces the scrollback: judge the tab again from it. */
    reset(id) { get(id).reset(); },
    /** The selected Handler tab changed (null: none). */
    select(id) { if (id === current) return; current = id; render(); if (id) poll(); },
    poll,
    stop() { clearInterval(timer); },
  };
}
