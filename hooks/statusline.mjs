#!/usr/bin/env node
// Claude Code status line command. Reads the status line JSON on stdin, prints one short line
// ("Opus 5.5 · 5h 42% · wk 18%") and hands only the rate-limit numbers to the Wire for the Accounts panel.
// Fire-and-forget with a 300 ms cap: a stopped or slow Wire never breaks the status line. Always exits 0.
import { request } from 'node:http';

const PORT = Number(process.env.ARGENT_PORT || 7717);
const TOKEN = process.env.ARGENT_TOKEN || '';
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

/** The numbers worth keeping from one rate-limit window, or undefined. */
const win = (w) => {
  const used = num(w?.used_percentage);
  if (used === undefined) return undefined;
  const out = { used_percentage: used };
  const r = num(w?.resets_at); if (r !== undefined) out.resets_at = r;
  return out;
};

/** { line, limits } for a status line payload; limits is null when there is nothing numeric to send. */
function summarize(input) {
  const name = typeof input?.model?.display_name === 'string' ? input.model.display_name.replace(/[\u0000-\u001F\u007F-\u009F]+/g, ' ').trim().slice(0, 40) : '';
  const five_hour = win(input?.rate_limits?.five_hour), seven_day = win(input?.rate_limits?.seven_day);
  const parts = [];
  if (name) parts.push(name);
  if (five_hour) parts.push(`5h ${Math.round(five_hour.used_percentage)}%`);
  if (seven_day) parts.push(`wk ${Math.round(seven_day.used_percentage)}%`);
  const limits = five_hour || seven_day ? { ...(five_hour && { five_hour }), ...(seven_day && { seven_day }) } : null;
  return { line: parts.join(' · '), limits };
}

function post(limits) {
  return new Promise((resolve) => {
    if (!TOKEN) return resolve();
    const body = Buffer.from(JSON.stringify(limits));
    const req = request({
      host: '127.0.0.1', port: PORT, path: '/accounts/ratelimits', method: 'POST', timeout: 300,
      headers: { 'X-Argent-Token': TOKEN, 'Content-Type': 'application/json', 'Content-Length': body.length },
    }, (res) => { res.resume(); res.on('end', resolve); res.on('error', resolve); });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve());
    req.end(body);
  });
}

async function main(raw) {
  let input = null;
  try { input = JSON.parse(raw); } catch { /* print nothing useful, still exit 0 */ }
  const { line, limits } = summarize(input);
  await new Promise((r) => process.stdout.write(line + '\n', r));
  if (limits) await Promise.race([post(limits), new Promise((r) => setTimeout(r, 300))]);
}

setTimeout(() => process.exit(0), 1500).unref();
const chunks = [];
process.stdin.on('data', (c) => chunks.push(c));
process.stdin.on('error', () => process.exit(0));
process.stdin.on('end', () => main(Buffer.concat(chunks).toString('utf8')).catch(() => {}).finally(() => process.exit(0)));
