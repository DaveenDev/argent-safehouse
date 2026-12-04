import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodeForTui, barDecision, createBar, routeSend, HINTS } from '../ops-room/console-bar.js';

const agents = [{ key: 'forger', name: 'Forger', title: 'Forger' }, { key: 'handler', name: 'Handler', title: 'Handler' }];
const rig = (state) => {
  const sent = [], changes = [], writes = [];   // sent = one entry per message (text + its Enter); writes = the raw POSTs
  const api = { input: async (tab, data) => {
    writes.push(data);
    if (data === '\r' && sent.length && !sent[sent.length - 1].data.endsWith('\r')) sent[sent.length - 1].data += data;
    else sent.push({ tab, data });
    return {};
  } };
  const bar = createBar({ api, agents: () => agents, onChange: (c) => changes.push(c), enterDelayMs: 0 });
  if (state) bar.setState(state);
  return { bar, sent, changes, writes };
};

test('the Enter is its own write, never in the same chunk as the text (Claude Code reads that as a paste)', async () => {
  const { bar, writes } = rig({ running: true, waiting: false });
  await bar.submit('hello');
  assert.deepEqual(writes, ['hello', '\r']);
});
const tick = () => new Promise((r) => setImmediate(r));

test('encodeForTui: single line, multi-line bracketed paste, control chars stripped', () => {
  assert.equal(encodeForTui('fix it'), 'fix it\r');
  assert.equal(encodeForTui('a\r\nb'), '\x1b[200~a\nb\x1b[201~\r');
  assert.equal(encodeForTui('x\x1b[2Jy'), 'x[2Jy\r');
  assert.equal(encodeForTui('a\tb\x07'), 'a\tb\r');
  assert.equal(encodeForTui('a\x1b[201~b\nc'), '\x1b[200~a[201~b\nc\x1b[201~\r');   // cannot close the paste early
});

test('barDecision table', () => {
  assert.equal(barDecision({ running: false }), 'disabled');
  assert.equal(barDecision({ running: false, waiting: true }), 'disabled');
  assert.equal(barDecision({ running: true, waiting: true }), 'hold');
  assert.equal(barDecision({ running: true, waiting: false }), 'send');
  assert.equal(barDecision({ running: true }), 'send');
});

test('send: goes to the handler tab through buildPrompt and encodeForTui', async () => {
  const { bar, sent } = rig({ running: true, waiting: false });
  assert.equal((await bar.submit('@forger run the tests')).mode, 'sent');
  assert.deepEqual(sent, [{ tab: 'handler', data: 'Ask the forger operative to: run the tests\r' }]);
});

test('disabled: shows the hint, sends nothing', async () => {
  const { bar, sent, changes } = rig({ running: false, waiting: false });
  const r = await bar.submit('hello');
  assert.equal(r.mode, 'disabled');
  assert.equal(sent.length, 0);
  assert.equal(changes.at(-1).hint, HINTS.disabled);
  assert.equal(HINTS.disabled, "Handler isn't running \u2014 Start it in the Comms Hub");
});

test('hold: queues while waiting, sends exactly once when waiting clears, never twice', async () => {
  const { bar, sent, changes } = rig({ running: true, waiting: true });
  assert.equal((await bar.submit('hello')).mode, 'held');
  assert.deepEqual(bar.pending(), ['hello']);
  assert.equal(changes.at(-1).hint, HINTS.hold);
  assert.equal(changes.at(-1).canSendAnyway, true);
  bar.setState({ running: true, waiting: true });
  assert.equal(sent.length, 0);
  bar.setState({ running: true, waiting: false });
  bar.setState({ running: true, waiting: false });
  await tick();
  bar.setState({ running: true, waiting: true });
  bar.setState({ running: true, waiting: false });
  await tick();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].data, 'hello\r');
  assert.deepEqual(bar.pending(), []);
});

test('sendAnyway sends the queue once', async () => {
  const { bar, sent } = rig({ running: true, waiting: true });
  await bar.submit('one');
  await bar.sendAnyway();
  await bar.sendAnyway();
  bar.setState({ running: true, waiting: false });
  await tick();
  assert.deepEqual(sent.map((s) => s.data), ['one\r']);
  assert.deepEqual(bar.pending(), []);
});

test('ARG-083 review: a held message stays with its own Handler tab and never flushes into another one', async () => {
  const { bar, sent } = rig({ running: true, waiting: true, selected: 'handler-a' });
  assert.equal((await bar.submit('for A')).mode, 'held');
  bar.setState({ running: true, waiting: false, selected: 'handler-b' });   // the boss switched (or closed A's tab)
  await tick();
  assert.equal(sent.length, 0, 'nothing went to B');
  assert.deepEqual(bar.pending(), [], "B shows none of A's queue");
  assert.equal((await bar.sendAnyway()), 'sent');
  assert.equal(sent.length, 0, 'Send anyway on B does not send A\'s message');
  bar.setState({ running: true, waiting: false, selected: 'handler-a' });   // back on A, its dialog closed
  await tick();
  assert.deepEqual(sent, [{ tab: 'handler-a', data: 'for A\r' }]);
});

test('ARG-083 review: the text and its Enter go to the tab selected at submit time, even if the selection changes in between', async () => {
  const writes = [];
  let release;
  const api = { input: async (tab, data) => { writes.push([tab, data]); if (writes.length === 1) await new Promise((r) => { release = r; }); return {}; } };
  const bar = createBar({ api, agents, enterDelayMs: 0 });
  bar.setState({ running: true, waiting: false, selected: 'handler-a' });
  const p = bar.submit('hi');
  await tick();
  bar.setState({ running: true, waiting: false, selected: 'handler-b' });  // switched while the text was on its way
  release();
  await p;
  assert.deepEqual(writes, [['handler-a', 'hi'], ['handler-a', '\r']]);
});

test('ARG-083 review: no tab selected means nothing is sent', async () => {
  const { bar, sent } = rig({ running: true, waiting: false, selected: null });
  assert.equal((await bar.submit('hello')).mode, 'disabled');
  assert.equal(sent.length, 0);
});

test('a message that is only a mention is refused, not sent', async () => {
  const { bar, sent } = rig({ running: true, waiting: false });
  assert.equal((await bar.submit('@forger')).mode, 'empty');
  assert.equal(sent.length, 0);
});

test('an api failure is reported and does not throw', async () => {
  const api = { input: async () => { throw new Error('boom'); } };
  const changes = [];
  const bar = createBar({ api, agents, onChange: (c) => changes.push(c) });
  bar.setState({ running: true, waiting: false });
  assert.equal((await bar.submit('hi')).mode, 'error');
});

test('routeSend: the Handler session goes to the console, anything else to the inbox', () => {
  assert.equal(routeSend('s1', 's1'), 'console');
  assert.equal(routeSend('s2', 's1'), 'inbox');
  assert.equal(routeSend('s1', undefined), 'inbox');
  assert.equal(routeSend(undefined, undefined), 'inbox');
});
