// Send path of the Tactical room composer (pure). The boss's message goes to the Wire's inbox and is delivered to the
// Claude Code session on its next turn; when the inbox is not available the prompt is copied instead.
//   POST /inbox  header X-Argent-Boss: <token>  body { session, to, text }  ->  { id }
//   SSE: { event: 'inbox_queued', session, id, to } then { event: 'inbox_delivered', session, id }

export const MAX_INBOX_TEXT = 2000;

/**
 * The request body for a built prompt (see buildPrompt). One operative mentioned: send to it with the plain text.
 * Anything else (the Handler, nobody, or several operatives): send to the Handler with the full prompt, which already
 * says "Ask the a and b operatives to: ...".
 */
export function inboxRequest(session, built) {
  const one = built.operatives.length === 1 && !built.handler;
  const to = one ? built.operatives[0] : 'handler';
  const text = (one ? built.body : built.prompt).slice(0, MAX_INBOX_TEXT);
  return { session, to, text };
}

/** Whether to use the inbox or fall back to the clipboard. `res` is { ok, status, id } or null when the request threw. */
export function sendOutcome(token, res) {
  if (!token) return { mode: 'copy', why: 'no token' };
  if (!res) return { mode: 'copy', why: 'network' };
  if (res.status === 404 || res.status === 401 || res.status === 403 || !res.ok || !res.id) return { mode: 'copy', why: `status ${res.status}` };
  return { mode: 'sent', id: String(res.id) };
}

export const toastFor = (outcome, label) =>
  outcome.mode === 'sent' ? `Sent to ${label}, delivered on its next turn` : 'Inbox offline, copied instead';

/** Follows messages from "sent" to "queued" to "delivered" as the Wire echoes its events. */
export class InboxTracker {
  constructor() { this.byId = new Map(); }

  /** A message was accepted (2xx): `ref` is whatever the caller wants back (e.g. the chat message number). */
  track(id, ref) { this.byId.set(String(id), { ref, state: 'pending' }); }

  /** Feed Wire events; returns { ref, state } when a tracked message changed state, else null. */
  onEvent(ev) {
    if (ev?.event !== 'inbox_queued' && ev?.event !== 'inbox_delivered') return null;
    const t = this.byId.get(String(ev.id));
    if (!t) return null;
    const state = ev.event === 'inbox_delivered' ? 'delivered' : t.state === 'delivered' ? 'delivered' : 'queued';
    if (state === t.state) return null;
    t.state = state;
    if (state === 'delivered') this.byId.delete(String(ev.id));
    return { ref: t.ref, state };
  }
}

/** Small mark drawn on the boss's bubble. */
export const tickFor = (state) => (state === 'delivered' ? '✓✓' : state === 'queued' ? '✓' : state === 'pending' ? '…' : '');
