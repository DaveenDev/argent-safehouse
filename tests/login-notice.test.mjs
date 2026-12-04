import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isLoginError, loginState, loginLabel, noticeVisible, LoginNotice } from '../ops-room/login-notice.js';
import { mountLoginNotice } from '../ops-room/login-notice-ui.js';

const ERR = 'Not logged in · Please run /login';

test('isLoginError: finds the exact Claude Code line, also inside colour codes; ignores other text', () => {
  assert.equal(isLoginError(ERR), true);
  assert.equal(isLoginError('\x1b[31mNot logged in\x1b[0m · \x1b[1mPlease run /login\x1b[0m'), true);
  assert.equal(isLoginError('Not logged in\r\nPlease run /login'), true);
  assert.equal(isLoginError('UserPromptSubmit hook timed out after 10s'), false);
  assert.equal(isLoginError(undefined), false);
});

test('isLoginError: false positives are not matched (a file or a doc that only mentions the words)', () => {
  assert.equal(isLoginError('Not logged in'), false);
  assert.equal(isLoginError('you can run /login to sign in'), false);
  assert.equal(isLoginError('if the user is not logged in, redirect them. Please run the tests'), false);
  assert.equal(isLoginError('const msg = "not logged in"; // later: please run /login'), false);
});

test('loginState: reads the /accounts answer for Claude Code', () => {
  assert.equal(loginState({ claude: { installed: true, loggedIn: true } }), 'in');
  assert.equal(loginState({ claude: { installed: true, loggedIn: false } }), 'out');
  assert.equal(loginState({ claude: { installed: false } }), 'unknown');
  assert.equal(loginState({ claude: { installed: true, error: 'status unreadable' } }), 'unknown');
  assert.equal(loginState(null), 'unknown');
  assert.equal(loginLabel('in'), 'Logged in');
  assert.equal(loginLabel('out'), 'Not logged in');
  assert.equal(loginLabel('unknown'), '');
});

test('noticeVisible: needs an error, not dismissed, not logged in', () => {
  assert.equal(noticeVisible({ detected: true, dismissed: false, login: 'out' }), true);
  assert.equal(noticeVisible({ detected: true, dismissed: false, login: 'unknown' }), true);
  assert.equal(noticeVisible({ detected: true, dismissed: true, login: 'out' }), false);
  assert.equal(noticeVisible({ detected: true, dismissed: false, login: 'in' }), false);
  assert.equal(noticeVisible({ detected: false, dismissed: false, login: 'out' }), false);
});

test('LoginNotice: shows on the error, dismiss hides it, repeated output does not bring it back', () => {
  const n = new LoginNotice();
  assert.equal(n.feed('hello'), false);
  assert.equal(n.visible, false);
  assert.equal(n.feed(ERR), true);
  assert.equal(n.visible, true);
  n.dismiss();
  assert.equal(n.visible, false);
  n.feed(ERR);
  assert.equal(n.visible, false);
});

test('LoginNotice: a phrase split across two chunks is found', () => {
  const n = new LoginNotice();
  n.feed('Not logged in · Please r');
  assert.equal(n.visible, false);
  n.feed('un /login');
  assert.equal(n.visible, true);
});

test('LoginNotice: an ANSI sequence split across two chunks does not hide the error', () => {
  const n = new LoginNotice();
  n.feed('Not logged in \x1b[3');
  n.feed('1m · Please run /login');
  assert.equal(n.visible, true);
  const m = new LoginNotice();
  m.feed('Not logged in · Please\x1b');
  m.feed('[0m run /login');
  assert.equal(m.visible, true);
});

test('LoginNotice: the kept tail is bounded', () => {
  const n = new LoginNotice();
  n.feed('x'.repeat(5000));
  assert.ok(n.tail.length <= 200);
});

test('LoginNotice: logging in clears the error at once; a later logout error shows again even after a dismiss', () => {
  const n = new LoginNotice();
  n.setLogin('out'); n.feed(ERR);
  assert.equal(n.visible, true);
  n.setLogin('in');
  assert.equal(n.visible, false);
  n.feed(ERR);                                   // old scrollback replayed while logged in: nothing to show
  n.setLogin('in');
  assert.equal(n.visible, false);
  n.setLogin('out'); n.feed(ERR);
  n.dismiss();
  n.setLogin('in');                              // dismiss is re-armed by the login
  n.setLogin('out'); n.feed(ERR);
  assert.equal(n.visible, true);
});

test('LoginNotice: reset forgets the error so a fresh snapshot is judged on its own', () => {
  const n = new LoginNotice();
  n.feed(ERR);
  n.reset();
  assert.equal(n.visible, false);
  n.feed('all good');
  assert.equal(n.visible, false);
});

// ── the DOM part, with a tiny fake document ──
function fakeDom() {
  const mk = (tag) => {
    const e = { tag, hidden: false, children: [], dataset: {}, attrs: {}, listeners: {}, focused: false, className: '', textContent: '' };
    e.setAttribute = (k, v) => { e.attrs[k] = v; };
    e.append = (...c) => { e.children.push(...c); };
    e.after = (n) => { e.next = n; };
    e.addEventListener = (t, f) => { e.listeners[t] = f; };
    e.focus = () => { e.focused = true; };
    e.querySelector = () => null;
    return e;
  };
  const doc = { hidden: false, createElement: mk, querySelector: () => ({ content: 'tok' }), addEventListener() {} };
  const head = mk('div'); head.ownerDocument = doc;
  return { head };
}

test('mountLoginNotice: polls only while active, dismiss hides the strip and refocuses the terminal', async () => {
  const realFetch = globalThis.fetch;
  let calls = 0, body = { claude: { installed: true, loggedIn: false } };
  globalThis.fetch = async () => { calls++; return { ok: true, json: async () => body }; };
  try {
    const { head } = fakeDom();
    let active = false;
    const term = { focused: false, focus() { this.focused = true; } };
    const ui = mountLoginNotice({ head, isActive: () => active, focus: () => term });
    await ui.poll();
    assert.equal(calls, 0, 'inactive chat: no request');
    active = true;
    ui.select('handler-1');
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(calls, 1);
    ui.feed('handler-1', ERR);
    const strip = head.next;
    assert.equal(strip.hidden, false);
    strip.children[1].listeners.click();
    assert.equal(strip.hidden, true);
    assert.equal(term.focused, true);
    ui.stop();
  } finally { globalThis.fetch = realFetch; }
});

test('mountLoginNotice: a logged-in answer clears a visible notice by itself; focus falls back to the header', async () => {
  const realFetch = globalThis.fetch;
  let body = { claude: { installed: true, loggedIn: false } };
  globalThis.fetch = async () => ({ ok: true, json: async () => body });
  try {
    const { head } = fakeDom();
    const ui = mountLoginNotice({ head });
    ui.select('handler-1');
    await new Promise((r) => setTimeout(r, 0));
    ui.feed('handler-1', ERR);
    const strip = head.next;
    assert.equal(strip.hidden, false);
    strip.children[1].listeners.click();
    assert.equal(head.focused, true);
    body = { claude: { installed: true, loggedIn: true } };
    await ui.poll();
    assert.equal(strip.hidden, true);
    ui.stop();
  } finally { globalThis.fetch = realFetch; }
});
