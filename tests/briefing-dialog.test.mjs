// ARG-083 review: the Briefing pop-up never takes focus while the boss is typing, and the page behind it is inert while open.
import { test } from 'node:test';
import assert from 'node:assert/strict';

class El {
  constructor(tag, { type, inside = '' } = {}) { this.tagName = tag.toUpperCase(); this.type = type; this.inside = inside; this.hidden = true; this.attrs = {}; this.on = {}; }
  closest(sel) { return this.inside && sel.includes(this.inside) ? this : null; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  toggleAttribute(k, on) { if (on) this.attrs[k] = ''; else delete this.attrs[k]; }
  addEventListener(t, fn) { (this.on[t] ??= []).push(fn); }
  focus() { doc.activeElement = this; }
  get isConnected() { return true; }
}
const listeners = {};
const els = {
  'briefing-dlg': new El('div'), 'briefing-card': new El('div'), 'briefing-close': new El('button'), 'brief-open': new El('button'), main: new El('main'),
};
const bar = new El('header');
const doc = {
  activeElement: null, body: new El('body'),
  getElementById: (id) => els[id] ?? null,
  querySelector: (s) => (s === 'header.bar' ? bar : null),
  addEventListener: (t, fn) => { (listeners[t] ??= []).push(fn); },
  removeEventListener: (t, fn) => { listeners[t] = (listeners[t] ?? []).filter((f) => f !== fn); },
  defaultView: { addEventListener() {} },
};
globalThis.document = doc;
const { mountBriefingDialog, typing } = await import('../ops-room/briefing-dialog.js');
const wait = () => new Promise((r) => setTimeout(r, 5));

test('typing: text fields, textareas, selects and the terminal count; buttons and checkboxes do not', () => {
  assert.equal(typing(new El('textarea')), true);
  assert.equal(typing(new El('input', { type: 'text' })), true);
  assert.equal(typing(new El('select')), true);
  assert.equal(typing(new El('div', { inside: '.xterm' })), true);
  assert.equal(typing(new El('input', { type: 'checkbox' })), false);
  assert.equal(typing(new El('button')), false);
  assert.equal(typing(null), false);
});

test('auto-open waits while a field has focus, opens once focus leaves it, and makes the page behind inert until closed', async () => {
  const dlg = mountBriefingDialog(doc);
  const box = new El('textarea'); doc.activeElement = box;
  dlg.autoOpen();
  assert.equal(dlg.isOpen(), false, 'not while typing');
  dlg.autoOpen();                                   // a re-render asks again: still waiting, still closed
  const other = new El('textarea'); doc.activeElement = other;
  for (const fn of listeners.focusout ?? []) fn();
  await wait();
  assert.equal(dlg.isOpen(), false, 'moved to another field: still waiting');
  doc.activeElement = new El('button');
  for (const fn of listeners.focusout ?? []) fn();
  await wait();
  assert.equal(dlg.isOpen(), true, 'opens once focus left the fields');
  assert.equal('inert' in els.main.attrs, true);
  assert.equal('inert' in bar.attrs, true);
  dlg.close();
  assert.equal('inert' in els.main.attrs, false);
  assert.equal('inert' in bar.attrs, false);
  dlg.autoOpen();
  assert.equal(dlg.isOpen(), false, 'only once per load');
});
