import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFlow, DONE_HOLD_MS, DONE_HOLD_QUEUED_MS, SENT_TIMEOUT_MS, STOP_WAIT_MS } from '../ops-room/issues-flow.js';
import { createBar } from '../ops-room/console-bar.js';

const rig = (sendMode = 'sent') => {
  let t = 0;
  const log = { sent: [], delivered: [], done: [], views: [], interrupts: 0 };
  const flow = createFlow({
    send: async (m) => { log.sent.push(m); return { mode: sendMode }; },
    interrupt: async () => { log.interrupts++; },
    onDelivered: (e) => log.delivered.push(e), onDone: (e) => log.done.push(e),
    onChange: (v) => log.views.push(v), now: () => t,
  });
  return { flow, log, at: (ms) => { t = ms; }, last: () => log.views.at(-1) };
};
const job = (msg, verb = 'fix', n = 1) => ({ msg, effects: [{ n, verb }] });

test('Sent -> Working -> Done -> idle, effects applied at delivery and at Done', async () => {
  const { flow, log, at, last } = rig();
  assert.equal((await flow.submit(job('a'))).mode, 'sent');
  assert.equal(last().s, 'sent');
  assert.deepEqual(log.delivered, [[{ n: 1, verb: 'fix' }]]);
  assert.equal(last().lastSent, 'a');
  at(500); flow.onEvent('prompt');
  assert.equal(last().s, 'working'); assert.equal(last().t0, 500);
  at(4000); flow.onEvent('stop');
  assert.equal(last().s, 'done');
  assert.deepEqual(log.done, [[{ n: 1, verb: 'fix' }]]);
  at(4000 + DONE_HOLD_MS - 1); flow.tick(); assert.equal(last().s, 'done');
  at(4000 + DONE_HOLD_MS); flow.tick(); assert.equal(last().s, 'idle');
});

test('a Stop with no turn running (or only Sent) is ignored', async () => {
  const { flow, log, last } = rig();
  flow.onEvent('stop'); flow.onEvent('prompt');
  assert.equal(log.views.length, 0);
  await flow.submit(job('a'));
  flow.onEvent('stop');
  assert.equal(last().s, 'sent'); assert.equal(log.done.length, 0);
});

test('a message sent while a turn runs is queued and goes out after Done', async () => {
  const { flow, log, at, last } = rig();
  await flow.submit(job('a'));
  assert.equal((await flow.submit(job('b', 'skip', 2))).mode, 'queued');
  assert.equal(last().queued, 1);
  assert.deepEqual(log.sent, ['a']);
  at(10); flow.onEvent('prompt'); at(20); flow.onEvent('stop');
  at(20 + DONE_HOLD_QUEUED_MS - 1); flow.tick(); assert.deepEqual(log.sent, ['a']);
  at(20 + DONE_HOLD_QUEUED_MS); flow.tick();
  await Promise.resolve(); await Promise.resolve();
  assert.deepEqual(log.sent, ['a', 'b']);
  assert.equal(last().queued, 0); assert.equal(last().s, 'sent');
});

test('approval: a message is held, never auto-sent after the dialog is answered; Send / Discard decide', async () => {
  const { flow, log, at, last } = rig();
  flow.setWaiting(true);
  assert.equal((await flow.submit(job('a'))).mode, 'queued');
  assert.equal(last().queued, 1); assert.equal(last().waiting, true);
  flow.setWaiting(false);
  at(99999); flow.tick(); flow.tick();
  assert.deepEqual(log.sent, []);                               // not sent on its own
  assert.equal(last().canSendQueued, true);
  await flow.sendQueued();
  assert.deepEqual(log.sent, ['a']); assert.equal(last().queued, 0);
  flow.setWaiting(true);
  await flow.submit(job('b'));
  flow.clearQueue();
  assert.equal(last().queued, 0);
  flow.setWaiting(false);
  assert.deepEqual(log.sent, ['a']);
});

test('opening a dialog holds what was already queued behind a running turn', async () => {
  const { flow, log, at } = rig();
  await flow.submit(job('a'));
  await flow.submit(job('b'));
  flow.setWaiting(true); flow.setWaiting(false);
  flow.onEvent('prompt'); flow.onEvent('stop');
  at(DONE_HOLD_MS + 1); flow.tick();
  assert.deepEqual(log.sent, ['a']);
});

test('Stop sends the interrupt, goes idle and holds the queue; Clear queue empties it', async () => {
  const { flow, log, at, last } = rig();
  await flow.submit(job('a'));
  await flow.submit(job('b'));
  assert.equal(last().canStop, true);
  await flow.stop();
  assert.equal(log.interrupts, 1); assert.equal(last().s, 'idle'); assert.equal(last().queued, 1);
  at(99999); flow.tick();
  assert.deepEqual(log.sent, ['a']);                            // the held message did not go out
  flow.clearQueue();
  assert.equal(last().queued, 0);
  await flow.stop();                                            // nothing running: no second interrupt
  assert.equal(log.interrupts, 1);
});

test('a send that fails (Handler off) leaves nothing in flight and no status change', async () => {
  const { flow, log, last } = rig('disabled');
  assert.equal((await flow.submit(job('a'))).mode, 'disabled');
  assert.equal(last().s, 'idle'); assert.deepEqual(log.delivered, []);
});

test('BLOCKER: Send on a held message while the dialog is open is not offered, and a bar answering "hold" leaves one copy', async () => {
  const { flow, log, last } = rig('hold');
  flow.setWaiting(true);
  await flow.submit(job('a'));
  assert.equal(last().canSendQueued, false);                   // Send is hidden while the dialog is open
  await flow.sendQueued();                                     // even if forced: nothing is lost or doubled
  assert.equal(last().queued, 1); assert.equal(last().s, 'idle');
  assert.deepEqual(log.delivered, []);
  flow.setWaiting(false);
  assert.equal(last().canSendQueued, true);
  assert.equal(log.sent.length, 1);                            // nothing went out on its own
});

test('a dialog that opens just before the send: the "hold" answer queues the message', async () => {
  const { flow, last } = rig('hold');
  assert.equal((await flow.submit(job('a'))).mode, 'queued');
  assert.equal(last().queued, 1); assert.equal(last().s, 'idle');
});

test('Stop, the Sent timeout and reset put an in-progress fix back (onAbandon)', async () => {
  let t = 0; const abandoned = [];
  const mk = () => createFlow({ send: async () => ({ mode: 'sent' }), interrupt: async () => {}, onAbandon: (e) => abandoned.push(e), now: () => t });
  let flow = mk();
  await flow.submit(job('a')); await flow.stop();
  assert.deepEqual(abandoned, [[{ n: 1, verb: 'fix' }]]);
  flow = mk(); await flow.submit(job('b')); t = SENT_TIMEOUT_MS; flow.tick();
  assert.equal(abandoned.length, 2);
  flow = mk(); await flow.submit(job('c')); flow.reset();
  assert.equal(abandoned.length, 3);
});

test('a double click does not queue a second identical message', async () => {
  const { flow, last } = rig();
  await flow.submit(job('a'));
  assert.equal((await flow.submit(job('a'))).mode, 'duplicate');
  await flow.submit(job('b'));
  assert.equal((await flow.submit(job('b'))).mode, 'duplicate');
  assert.equal(last().queued, 1);
});

test('Stop waits for the in-flight write: Esc never lands between the text and its Enter', async () => {
  const order = []; let release;
  const flow = createFlow({
    send: () => new Promise((r) => { order.push('text'); release = () => { order.push('enter'); r({ mode: 'sent' }); }; }),
    interrupt: async () => { order.push('esc'); },
  });
  const sending = flow.submit(job('a'));
  const stopping = flow.stop();
  await Promise.resolve(); await Promise.resolve();
  assert.deepEqual(order, ['text']);
  release();
  await Promise.all([sending, stopping]);
  assert.deepEqual(order, ['text', 'enter', 'esc']);
});

test('Send of a held message while a turn is still "working" abandons the old turn instead of orphaning it', async () => {
  const abandoned = [];
  const flow = createFlow({ send: async () => ({ mode: 'sent' }), interrupt: async () => {}, onAbandon: (e) => abandoned.push(e) });
  await flow.submit(job('a', 'fix', 1)); flow.onEvent('prompt');
  flow.setWaiting(true);
  await flow.submit(job('b', 'fix', 2));
  flow.setWaiting(false);                                       // boss approved; still working
  assert.equal(flow.view().canSendQueued, true);
  await flow.sendQueued();
  assert.deepEqual(abandoned, [[{ n: 1, verb: 'fix' }]]);
  flow.onEvent('stop');                                         // the Stop now belongs to #2
});

test('while Stop is in flight nothing goes out; it is queued held, and Esc comes first', async () => {
  const order = []; let release;
  const flow = createFlow({
    send: async (m) => { order.push(`send ${m}`); return { mode: 'sent' }; },
    interrupt: () => new Promise((r) => { order.push('esc'); release = r; }),
  });
  await flow.submit(job('a'));
  const stopping = flow.stop();
  const r = await flow.submit(job('b', 'fix', 2));
  assert.equal(r.mode, 'queued'); assert.equal(flow.view().canSendQueued, false);
  assert.deepEqual(order, ['send a', 'esc']);                   // b was not sent behind Esc
  release(); await stopping;
  assert.equal(flow.view().canSendQueued, true);
  assert.deepEqual(flow.queued(), ['b']);
});

test('Stop does not wait forever for a hung write: Esc goes after STOP_WAIT_MS', async () => {
  const order = [];
  const flow = createFlow({ send: () => new Promise(() => {}), interrupt: async () => { order.push('esc'); } });
  flow.submit(job('a'));
  const t0 = Date.now();
  await flow.stop();
  assert.deepEqual(order, ['esc']);
  assert.ok(Date.now() - t0 >= STOP_WAIT_MS - 50 && Date.now() - t0 < STOP_WAIT_MS + 1500);
});

test('a hung Esc does not wedge the tray: after the cap, later sends and Send work again', async () => {
  const sent = [];
  const flow = createFlow({ send: async (m) => { sent.push(m); return { mode: 'sent' }; }, interrupt: () => new Promise(() => {}) });
  await flow.submit(job('a'));
  const t0 = Date.now();
  await flow.stop();
  assert.ok(Date.now() - t0 >= STOP_WAIT_MS - 50);
  assert.equal(flow.view().canSendQueued, false);              // nothing queued yet
  assert.equal((await flow.submit(job('b', 'fix', 2))).mode, 'sent');
  assert.deepEqual(sent, ['a', 'b']);
});

test('Send during an in-flight write sends nothing concurrently; a second click is ignored', async () => {
  let active = 0, maxActive = 0; const rel = [];
  const flow = createFlow({
    send: (m) => new Promise((r) => { active++; maxActive = Math.max(maxActive, active); rel.push(() => { active--; r({ mode: 'sent' }); }); }),
    interrupt: async () => {},
  });
  const first = flow.submit(job('a'));
  flow.setWaiting(true); await flow.submit(job('b', 'fix', 2)); flow.setWaiting(false);   // b is held
  assert.equal(flow.view().canSendQueued, false);              // Send is hidden while the write is on its way
  assert.equal((await flow.sendQueued()).mode, 'busy');        // and a forced click does nothing
  rel[0](); await first;
  assert.equal(maxActive, 1);
  assert.deepEqual(flow.queued(), ['b']);
});

test('after Stop gave up on a hung write, the next write waits for it (serialized), then goes', async () => {
  const order = []; let release;
  const flow = createFlow({
    send: (m) => new Promise((r) => { order.push(`start ${m}`); if (m === 'a') release = () => { order.push('end a'); r({ mode: 'sent' }); }; else { order.push(`end ${m}`); r({ mode: 'sent' }); } }),
    interrupt: async () => { order.push('esc'); },
  });
  flow.submit(job('a'));
  await flow.stop();                                           // cap passes, Esc goes
  const second = flow.submit(job('b', 'fix', 2));
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(order, ['start a', 'esc']);                 // b has not started: a's Enter is still pending
  release(); await second;
  assert.deepEqual(order, ['start a', 'esc', 'end a', 'start b', 'end b']);
});

test('bar.submit noQueue: on a dialog it answers hold and keeps nothing (no copy flushed after approval)', async () => {
  const writes = [];
  const bar = createBar({ api: { input: async (_t, d) => { writes.push(d); return {}; } }, agents: () => [], enterDelayMs: 0 });
  bar.setState({ running: true, waiting: true });
  assert.equal((await bar.submit('x', { raw: true, noQueue: true })).mode, 'hold');
  assert.deepEqual(bar.pending(), []);
  bar.setState({ running: true, waiting: false });
  assert.deepEqual(writes, []);
});

test('sendQueued that fails keeps the message', async () => {
  const { flow, last } = rig('disabled');
  flow.setWaiting(true);
  await flow.submit(job('a'));
  await flow.sendQueued();
  assert.equal(last().queued, 1);
});

test('a Sent that never gets a hook event expires', async () => {
  const { flow, at, last } = rig();
  await flow.submit(job('a'));
  at(SENT_TIMEOUT_MS - 1); flow.tick(); assert.equal(last().s, 'sent');
  at(SENT_TIMEOUT_MS); flow.tick(); assert.equal(last().s, 'idle');
});

test('two submits at once: the second queues, the first is sent once', async () => {
  const { flow, log } = rig();
  const [r1, r2] = await Promise.all([flow.submit(job('a')), flow.submit(job('b'))]);
  assert.equal(r1.mode, 'sent'); assert.equal(r2.mode, 'queued');
  assert.deepEqual(log.sent, ['a']);
});

test('bar.submit raw: lines and "@" are kept exactly; Enter is still its own write', async () => {
  const writes = [];
  const bar = createBar({ api: { input: async (_t, d) => { writes.push(d); return {}; } }, agents: () => [{ key: 'forger', name: 'F', title: 'F' }], enterDelayMs: 0 });
  bar.setState({ running: true, waiting: false });
  const msg = 'Re 2 issues:\n1. #1 (fix @forger, from X): fix';
  assert.equal((await bar.submit(msg, { raw: true })).mode, 'sent');
  assert.deepEqual(writes, ['\x1b[200~' + msg + '\x1b[201~', '\r']);
  assert.equal((await bar.submit('  ', { raw: true })).mode, 'empty');
});
