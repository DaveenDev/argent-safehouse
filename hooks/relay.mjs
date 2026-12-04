#!/usr/bin/env node
// Forwards a Claude Code hook event to The Wire (Windows-friendly twin of relay.sh).
// Never blocks the agent for long and never fails it: the Wire answers 204 before doing any work,
// a stopped Wire refuses instantly, and a hung one is cut off after 500 ms. Always exits 0.
// Uses node:http rather than fetch: loading fetch costs ~150 ms of startup on Windows.
import { request } from 'node:http';

if (process.env.ARGENT_RELAY === '0') process.exit(0);   // opt-out: the Wire's own Claude CLI calls must not show up as sessions

const done = () => process.exit(0);
setTimeout(done, 900).unref();

const chunks = [];
process.stdin.on('data', (c) => chunks.push(c));
process.stdin.on('error', done);
process.stdin.on('end', () => {
  const body = Buffer.concat(chunks);
  const headers = { 'Content-Type': 'application/json', 'Content-Length': body.length, 'X-Argent-Token': process.env.ARGENT_TOKEN || '' };
  if (process.env.ARGENT_CONSOLE_ID) headers['X-Argent-Console'] = process.env.ARGENT_CONSOLE_ID;   // set only inside a Command Center console
  const req = request({
    host: '127.0.0.1', port: Number(process.env.ARGENT_PORT || 7717), path: '/events', method: 'POST',
    headers,
    timeout: 500,
  }, (res) => { res.resume(); res.on('end', done); });
  req.on('timeout', () => req.destroy());
  req.on('error', done);
  req.end(body);
});
