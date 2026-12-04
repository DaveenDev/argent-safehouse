import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clampPanelWidth, normalizeTab, nextTab, flag, pickActiveShell, wantedViews, exitedTabs, removedTabs, isPasteKey } from '../ops-room/side-state.js';

test('isPasteKey: Ctrl+V, Ctrl+Shift+V and Shift+Insert are paste keys (also on a non-Latin layout); nothing else is', () => {
  // xterm sends ^V and cancels the native paste for these unless its key handler lets them through (a login code never arrived).
  assert.equal(isPasteKey({ ctrlKey: true, key: 'v', code: 'KeyV' }), true);
  assert.equal(isPasteKey({ ctrlKey: true, key: 'V', code: 'KeyV', shiftKey: true }), true);
  assert.equal(isPasteKey({ ctrlKey: true, key: 'м', code: 'KeyV' }), true, 'physical V key on a Cyrillic layout');
  assert.equal(isPasteKey({ shiftKey: true, key: 'Insert', code: 'Insert' }), true);
  assert.equal(isPasteKey({ ctrlKey: true, key: 'c', code: 'KeyC' }), false, 'Ctrl+C stays an interrupt');
  assert.equal(isPasteKey({ ctrlKey: true, key: 'v', code: 'KeyV', altKey: true }), false, 'Ctrl+Alt+V (AltGr) is a character');
  assert.equal(isPasteKey({ metaKey: true, key: 'v', code: 'KeyV' }), false, 'Cmd+V is the browser\'s own');
  assert.equal(isPasteKey({ key: 'v', code: 'KeyV' }), false, 'a plain v is typing');
  assert.equal(isPasteKey({ ctrlKey: true, shiftKey: true, key: 'Insert', code: 'Insert' }), false);
});

test('removedTabs: a shell tab that vanished from the list is reported; the first list and still-present tabs are not', () => {
  const sh = { id: 'shell-1', kind: 'shell', status: 'running', title: 'Claude login' };
  const handler = { id: 'handler', kind: 'handler', status: 'running' };
  assert.deepEqual(removedTabs([handler, sh], [handler], true), [{ id: 'shell-1', title: 'Claude login' }]);
  assert.deepEqual(removedTabs([handler, sh], [handler, sh], true), []);
  assert.deepEqual(removedTabs([handler, sh], [], false), [], 'first list');
  assert.deepEqual(removedTabs([handler], [], true), [], 'the Handler is not a shell');
});

test('exitedTabs: a shell that was running (or appeared already finished) is reported once; the first list and handler never are', () => {
  const run = { id: 'shell-1', kind: 'shell', status: 'running', title: 'Claude login' };
  const done = { ...run, status: 'exited', exitCode: 0 };
  assert.deepEqual(exitedTabs([run], [done], true), [{ id: 'shell-1', title: 'Claude login', code: 0 }]);
  assert.deepEqual(exitedTabs([done], [done], true), [], 'already exited before: not again');
  assert.deepEqual(exitedTabs([], [done], false), [], 'first list: old news');
  assert.deepEqual(exitedTabs([{ id: 'handler', kind: 'handler', status: 'idle' }], [done], true), [{ id: 'shell-1', title: 'Claude login', code: 0 }], 'finished before the page ever saw it running');
  assert.deepEqual(exitedTabs([{ id: 'handler', kind: 'handler', status: 'running' }], [{ id: 'handler', kind: 'handler', status: 'exited', exitCode: 1 }], true), [], 'the Handler is not a task');
  assert.deepEqual(exitedTabs([run], [], true), [], 'closed tab: no event');
  assert.deepEqual(exitedTabs([run], [{ ...run, status: 'exited', exitCode: 2 }], true)[0].code, 2);
});

test('panel width: default, clamp to 320 and 60% of the window, junk falls back', () => {
  assert.equal(clampPanelWidth(undefined, 1600), 420);
  assert.equal(clampPanelWidth(null, 1600), 420);
  assert.equal(clampPanelWidth('abc', 1600), 420);
  assert.equal(clampPanelWidth('500', 1600), 500);
  assert.equal(clampPanelWidth(100, 1600), 320);
  assert.equal(clampPanelWidth(5000, 1600), 960);
  assert.equal(clampPanelWidth(5000, 1000), 600);
  assert.equal(clampPanelWidth(450.6, 1600), 451);
  assert.equal(clampPanelWidth(400, 400), 320);     // a tiny window never goes below the minimum
  assert.equal(clampPanelWidth(700, NaN), 700);     // unknown window: only the minimum applies
});

test('side tab: unknown or missing names open Comms Hub; Briefing is a pop-up now (ARG-083)', () => {
  assert.equal(normalizeTab('roster'), 'roster');
  assert.equal(normalizeTab('chat'), 'chat');
  assert.equal(normalizeTab('activity'), 'activity');   // ARG-075: the Technical activity list is a tab now
  assert.equal(normalizeTab('nope'), 'chat');
  assert.equal(normalizeTab(null), 'chat');
  assert.equal(normalizeTab('briefing'), 'chat');        // a remembered old default lands on Comms Hub
});

test('tab strip arrows wrap, Home and End jump, other keys are ignored', () => {
  assert.equal(nextTab('chat', 'ArrowRight'), 'roster');
  assert.equal(nextTab('roster', 'ArrowRight'), 'activity');
  assert.equal(nextTab('activity', 'ArrowRight'), 'chat');
  assert.equal(nextTab('chat', 'ArrowLeft'), 'activity');
  assert.equal(nextTab('roster', 'Home'), 'chat');
  assert.equal(nextTab('chat', 'End'), 'activity');
  assert.equal(nextTab('chat', 'a'), null);
  assert.equal(nextTab('chat', 'Enter'), null);
});

test('flag reads 1 and 0 and otherwise keeps the default', () => {
  assert.equal(flag('1', false), true);
  assert.equal(flag('0', true), false);
  assert.equal(flag(null, true), true);
  assert.equal(flag('x', false), false);
});

test('active shell survives while it exists, else the first, else none', () => {
  assert.equal(pickActiveShell(['a', 'b'], 'b'), 'b');
  assert.equal(pickActiveShell(['a', 'b'], 'zz'), 'a');
  assert.equal(pickActiveShell([], 'a'), null);
  assert.equal(pickActiveShell(['a'], null), 'a');
});

test('only terminals on screen stream', () => {
  const base = { enabled: true, dead: false, sideTab: 'chat', termOpen: false, activeShell: null, selectedHandler: 'handler-1', panelAway: false };
  assert.deepEqual(wantedViews(base), ['handler-1']);
  assert.deepEqual(wantedViews({ ...base, sideTab: 'roster' }), []);                       // Roster tab: the Handler detaches
  assert.deepEqual(wantedViews({ ...base, sideTab: 'roster', panelAway: true }), ['handler-1']);   // panel away: still streams
  assert.deepEqual(wantedViews({ ...base, selectedHandler: null }), []);                   // no Handler selected
  assert.deepEqual(wantedViews({ ...base, termOpen: true, activeShell: 's1' }), ['handler-1', 's1']);
  assert.deepEqual(wantedViews({ ...base, sideTab: 'roster', termOpen: true, activeShell: 's1' }), ['s1']);
  assert.deepEqual(wantedViews({ ...base, termOpen: false, activeShell: 's1' }), ['handler-1']);   // panel closed: shell detaches
  assert.deepEqual(wantedViews({ ...base, termOpen: true, activeShell: null }), ['handler-1']);    // no shells yet
  assert.deepEqual(wantedViews({ ...base, enabled: false }), []);
  assert.deepEqual(wantedViews({ ...base, dead: true }), []);
});

test('toRgba: 3, 6 and 8 digit hex, rgb() and rgba() all work; junk is returned unchanged, never NaN', async () => {
  const { toRgba, wireStopped } = await import('../ops-room/side-state.js');
  assert.equal(toRgba('#ffb000', 0.3), 'rgba(255, 176, 0, 0.3)');
  assert.equal(toRgba('#fb0', 0.3), 'rgba(255, 187, 0, 0.3)');
  assert.equal(toRgba('#ffb00080', 0.3), 'rgba(255, 176, 0, 0.3)');
  assert.equal(toRgba('rgb(10, 20, 30)', 0.5), 'rgba(10, 20, 30, 0.5)');
  assert.equal(toRgba('rgba(10 20 30 / 0.9)', 0.5), 'rgba(10, 20, 30, 0.5)');
  assert.equal(toRgba('amber', 0.3), 'amber');
  assert.equal(toRgba('', 0.3), '');
  assert.equal(wireStopped(new TypeError('Failed to fetch')), true);
  assert.equal(wireStopped(Object.assign(new Error('boom'), { status: 500 })), false);
});
