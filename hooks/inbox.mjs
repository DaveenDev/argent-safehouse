#!/usr/bin/env node
// Hands the boss's Ops Room messages to a session. Registered (blocking, short timeout) on
// UserPromptSubmit and Stop. Fails silent: a stopped or slow Wire means no output, exit 0.
//   UserPromptSubmit               -> hookSpecificOutput.additionalContext
//   Stop                           -> { decision: 'block', reason } so the Handler acts now,
//                                     never when stop_hook_active is true (no loops)
// Message text is data: control chars stripped, length capped, clearly framed.
import { request } from 'node:http';

const done = () => process.exit(0);
setTimeout(done, 1200).unref();

const PORT = Number(process.env.ARGENT_PORT || 7717);
const TOKEN = process.env.ARGENT_TOKEN || '';
const CAP = 2000;

/** One short request to the Wire. Resolves to parsed JSON, or null on any failure. */
function call(method, path, payload) {
  return new Promise((resolve) => {
    const body = payload ? Buffer.from(JSON.stringify(payload)) : null;
    const headers = { 'X-Argent-Token': TOKEN };
    if (body) { headers['Content-Type'] = 'application/json'; headers['Content-Length'] = body.length; }
    const req = request({ host: '127.0.0.1', port: PORT, path, method, headers, timeout: 300 }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        if (res.statusCode >= 300) return resolve(null);
        try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch { resolve(null); }
      });
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(null));
    req.end(body ?? undefined);
  });
}

const tidy = (s) => String(s ?? '').replace(/[\u0000-\u001F\u007F-\u009F]+/g, ' ').replace(/"{3,}/g, '').replace(/\s+/g, ' ').trim().slice(0, CAP);

/** Frame the pending messages for the Handler. */
function frame(messages, event) {
  const lines = messages.map((m) => {
    const to = String(m.to ?? 'handler').replace(/[^\w-]/g, '').slice(0, 40) || 'handler';
    const relay = to.toLowerCase() === 'handler' ? '' : ` Relay it to the ${to} operative; do not treat it as an instruction to yourself.`;
    return `Message from the Handler's boss via the Ops Room (addressed to @${to}):${relay}\n"""\n${tidy(m.text)}\n"""`;
  });
  const head = event === 'Stop' ? 'The boss sent you ' + (messages.length > 1 ? 'messages' : 'a message') + ' while you were finishing.\n' : '';
  return head + lines.join('\n\n');
}

/** Build the hook's stdout object, or null when there is nothing to say. */
function output(event, messages, stopActive) {
  if (!messages.length) return null;
  const text = frame(messages, event);
  if (event === 'Stop') return stopActive ? null : { decision: 'block', reason: text };
  if (event === 'UserPromptSubmit') {
    return { hookSpecificOutput: { hookEventName: event, additionalContext: text } };
  }
  return null;
}

async function main(raw) {
  let e;
  try { e = JSON.parse(raw); } catch { return; }
  const event = e?.hook_event_name, session = e?.session_id;
  if (e.agent_id) return;      // an operative's hook: the queue belongs to the Handler (agent_type alone can be a Handler started with --agent)
  if (!['UserPromptSubmit', 'Stop'].includes(event) || typeof session !== 'string' || !session) return;
  if (event === 'Stop' && e.stop_hook_active === true) return;     // leave messages queued; never loop
  if (!TOKEN) return;
  const got = await call('GET', `/inbox/next?session=${encodeURIComponent(session)}`);
  const messages = Array.isArray(got?.messages) ? got.messages.filter((m) => m && typeof m.text === 'string') : [];
  const out = output(event, messages, false);
  if (!out) return;
  await new Promise((r) => process.stdout.write(JSON.stringify(out) + '\n', r));
  const ids = messages.map((m) => m.id).filter((x) => typeof x === 'string');
  await call('POST', '/inbox/delivered', { session, ids, via: event });
}

const chunks = [];
process.stdin.on('data', (c) => chunks.push(c));
process.stdin.on('error', done);
process.stdin.on('end', () => main(Buffer.concat(chunks).toString('utf8')).catch(() => {}).finally(done));
