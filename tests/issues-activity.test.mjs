// Issues tray status line: the terminal-output fallback for when the Handler's hook events never reach the Wire.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFlow, ECHO_MS, QUIET_MS, SENT_TIMEOUT_MS, DONE_HOLD_MS, HOOK_SILENCE_MS } from '../ops-room/issues-flow.js';

const rig = () => {
  let t = 1000;
  const log = { done: [], abandoned: [], sent: [] };
  const flow = createFlow({
    send: async (m) => { log.sent.push(m); return { mode: 'sent' }; },
    interrupt: async () => {},
    onDone: (e) => log.done.push(e), onAbandon: (e) => log.abandoned.push(e), now: () => t,
  });
  return { flow, log, at: (ms) => { t = ms; }, adv: (ms) => { t += ms; }, now: () => t, s: () => flow.view().s };
};
const job = (msg, n = 1) => ({ msg, effects: [{ n, verb: 'fix' }] });

test('echo of our own text is ignored; later output is Working; quiet is Done (effects run once)', async () => {
  const r = rig();
  await r.flow.submit(job('a'));
  r.flow.onOutput();                                       // the echo, right after the write
  assert.equal(r.s(), 'sent');
  r.adv(ECHO_MS - 1); r.flow.onOutput(); assert.equal(r.s(), 'sent');
  r.adv(1); r.flow.onOutput(); assert.equal(r.s(), 'working');
  r.adv(QUIET_MS - 1); r.flow.tick(); assert.equal(r.s(), 'working');
  r.flow.onOutput();                                       // more output restarts the quiet timer
  r.adv(QUIET_MS - 1); r.flow.tick(); assert.equal(r.s(), 'working');
  r.adv(1); r.flow.tick();
  assert.equal(r.s(), 'done');
  assert.deepEqual(r.log.done, [[{ n: 1, verb: 'fix' }]]);
  r.adv(DONE_HOLD_MS); r.flow.tick(); assert.equal(r.s(), 'idle');
});

test('output while no turn is tracked does nothing', () => {
  const r = rig();
  r.flow.onOutput(); r.adv(99999); r.flow.onOutput(); r.flow.tick();
  assert.equal(r.s(), 'idle'); assert.equal(r.log.done.length, 0);
});

test('a hook Stop after the fallback already finished the turn is not counted twice', async () => {
  const r = rig();
  await r.flow.submit(job('a'));
  r.adv(ECHO_MS); r.flow.onOutput(); r.adv(QUIET_MS); r.flow.tick();
  assert.equal(r.s(), 'done');
  r.flow.onEvent('stop'); r.flow.onEvent('stop');
  assert.equal(r.log.done.length, 1);
});

test('hooks stay authoritative: once the prompt event arrived, quiet does not end the turn, Stop does', async () => {
  const r = rig();
  await r.flow.submit(job('a'));
  r.adv(ECHO_MS); r.flow.onOutput();                       // fallback says Working
  r.flow.onEvent('prompt');                                // then the hook shows up
  r.adv(QUIET_MS * 5); r.flow.tick();
  assert.equal(r.s(), 'working');
  r.flow.onEvent('stop');
  assert.equal(r.s(), 'done'); assert.equal(r.log.done.length, 1);
});

test('a hook Working is not undone by output, and hook Done works as before', async () => {
  const r = rig();
  await r.flow.submit(job('a'));
  r.flow.onEvent('prompt'); r.adv(QUIET_MS * 2); r.flow.tick();
  assert.equal(r.s(), 'working');                          // no fallback timer for a hook-driven turn
  r.flow.onEvent('stop'); assert.equal(r.s(), 'done');
});

test('an output-driven Done (maybe a dialog waiting) never auto-sends the queue; Send releases it', async () => {
  const r = rig();                                          // no setWaiting: the fallback cannot know about a dialog
  await r.flow.submit(job('a'));
  await r.flow.submit(job('b', 2));                         // queued behind the running turn
  r.adv(ECHO_MS); r.flow.onOutput(); r.adv(QUIET_MS); r.flow.tick();
  assert.equal(r.s(), 'done');
  assert.equal(r.flow.view().probable, true);               // shown as "Probably done"
  assert.deepEqual(r.log.done, [[{ n: 1, verb: 'fix' }]]);  // the Fix is still resolved for display
  for (let i = 0; i < 5; i++) { r.adv(1000); r.flow.tick(); await Promise.resolve(); }
  assert.deepEqual(r.log.sent, ['a']);                      // nothing was typed into the terminal
  assert.equal(r.flow.view().queued, 1); assert.equal(r.flow.view().canSendQueued, true);
  await r.flow.sendQueued();
  assert.deepEqual(r.log.sent, ['a', 'b']);
});

test('a hook Stop done is confident (not "probably") and does release the queue', async () => {
  const r = rig();
  await r.flow.submit(job('a'));
  await r.flow.submit(job('b', 2));
  r.flow.onEvent('prompt'); r.flow.onEvent('stop');
  assert.equal(r.flow.view().probable, false);
  r.adv(1000); r.flow.tick(); await Promise.resolve(); await Promise.resolve();
  assert.deepEqual(r.log.sent, ['a', 'b']);
});

test('a late hook Stop of the previous turn cannot end a turn that is tracked by output', async () => {
  const r = rig();
  await r.flow.submit(job('a'));
  r.adv(ECHO_MS); r.flow.onOutput(); r.adv(QUIET_MS); r.flow.tick();     // turn A ended by quiet
  r.adv(DONE_HOLD_MS); r.flow.tick();
  await r.flow.submit(job('b', 2));
  r.adv(ECHO_MS); r.flow.onOutput();                                     // B working via output
  r.flow.onEvent('stop');                                                // A's Stop arrives late
  assert.equal(r.s(), 'working'); assert.equal(r.log.done.length, 1);
});

test('while the Handler is known to wait on a dialog (hook state), quiet does not end the turn', async () => {
  const r = rig();
  await r.flow.submit(job('a'));
  r.adv(ECHO_MS); r.flow.onOutput();
  r.flow.setWaiting(true);
  r.adv(QUIET_MS * 3); r.flow.tick();
  assert.equal(r.s(), 'working'); assert.equal(r.log.done.length, 0);
});

test('after a Stop, the first send wipes the Handler input (Ctrl+U) after Esc and before the text, once', async () => {
  const order = [];
  const flow = createFlow({
    send: async (m) => { order.push(`text ${m}`); return { mode: 'sent' }; },
    interrupt: async () => { order.push('esc'); },
    clearInput: async () => { order.push('ctrl+u'); },
  });
  await flow.submit(job('a'));
  await flow.stop();
  await flow.submit(job('b', 2));
  assert.deepEqual(order, ['text a', 'esc', 'ctrl+u', 'text b']);
  flow.onEvent('prompt'); flow.onEvent('stop');
  await flow.submit(job('c', 3));
  assert.deepEqual(order.slice(4), ['text c']);             // not on every send
});

test('a new turn resets the activity: its echo is ignored again and the old quiet timer is gone', async () => {
  const r = rig();
  await r.flow.submit(job('a'));
  r.adv(ECHO_MS); r.flow.onOutput(); r.adv(QUIET_MS); r.flow.tick();       // turn 1 done
  r.adv(DONE_HOLD_MS); r.flow.tick();
  await r.flow.submit(job('b', 2));
  assert.equal(r.s(), 'sent');
  r.flow.onOutput(); assert.equal(r.s(), 'sent');                          // echo of b
  r.adv(ECHO_MS); r.flow.onOutput(); assert.equal(r.s(), 'working');
  r.adv(QUIET_MS - 1); r.flow.tick(); assert.equal(r.s(), 'working');
});

test('Stop clears the activity: later output does not revive the turn', async () => {
  const r = rig();
  await r.flow.submit(job('a'));
  r.adv(ECHO_MS); r.flow.onOutput();
  await r.flow.stop();
  assert.equal(r.s(), 'idle');
  r.adv(ECHO_MS); r.flow.onOutput(); r.adv(QUIET_MS); r.flow.tick();
  assert.equal(r.s(), 'idle'); assert.equal(r.log.done.length, 0);
  assert.deepEqual(r.log.abandoned, [[{ n: 1, verb: 'fix' }]]);
});

test('no output at all: the 20 s Sent timeout is still the last resort', async () => {
  const r = rig();
  await r.flow.submit(job('a'));
  r.adv(SENT_TIMEOUT_MS); r.flow.tick();
  assert.equal(r.s(), 'idle');
  assert.equal(r.log.abandoned.length, 1);
});

test('hooks drove the turn but no Stop ever arrives: after the silence guard it is Probably done and the queue stays held', async () => {
  const r = rig();
  await r.flow.submit(job('a'));
  r.flow.onEvent('prompt');
  await r.flow.submit(job('b', 2));                        // queued behind the running turn
  r.adv(HOOK_SILENCE_MS - 1); r.flow.tick();
  assert.equal(r.s(), 'working');
  r.flow.onEvent('activity');                              // a tool event of the Handler: the turn is alive, the clock restarts
  r.adv(HOOK_SILENCE_MS - 1); r.flow.tick();
  assert.equal(r.s(), 'working');
  r.adv(1); r.flow.tick();
  assert.equal(r.s(), 'done');
  assert.equal(r.flow.view().probable, true);
  r.adv(DONE_HOLD_MS * 4); r.flow.tick();
  assert.deepEqual(r.log.sent, ['a']);                     // the queue was never sent on a guess
  assert.equal(r.flow.view().queued, 1);
});

test('while Probably done shows, a one-click send is held in the queue, not written', async () => {
  const r = rig();
  await r.flow.submit(job('a'));
  r.adv(ECHO_MS); r.flow.onOutput(); r.adv(QUIET_MS); r.flow.tick();
  assert.equal(r.flow.view().probable, true);
  const res = await r.flow.submit(job('fix it', 3));
  assert.equal(res.mode, 'queued');
  assert.deepEqual(r.log.sent, ['a']);
});
