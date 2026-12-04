// Tactical Operations Room reports: who speaks, what they say and how the bubble reveals it. Pure module (no DOM, no
// three.js, no clock of its own: every method takes `now`), so it is tested in Node. tactical.js only draws what
// ReportDirector.tick() returns.
//
// Rules (the boss's request):
//   A. A bubble appears only for a pending report: an open issue from a reported mission, spoken by the operative that
//      owns it (the Handler speaks when the owner is not at the table).
//   B. (OFF by default, boss 2026-11-18: "only when asked") With nothing pending, agents used to report their latest DONE
//      mission one by one, round-robin. Now silent: enable with new ReportDirector({ idleReports: true }).
//   C. A boss action (message, Fix/Skip/Defer/Ask why/View) clears the idle report at once and keeps the room quiet
//      for QUIET_AFTER_BOSS_MS; a pending or triggered report still takes the stage.
//   D/E. "Ask why" / "View" start an explanation built locally from the issue's own text (no model call), shown in
//      a 7-line bubble whose lines appear one at a time and fade as they scroll.
import { wrapLines } from './tactical-chat.js';
import { cardIssueTexts, parseSeverity, issueKey, paragraphs } from './issues-state.js';

// ───────────── tuning (all in one place) ─────────────
export const BUBBLE_LINES = 7;            // text lines high
export const LINE_MS_BASE = 600;          // a new line appears about every 0.9 to 1.4 s ...
export const LINE_MS_PER_CHAR = 12;       // ... a little slower for a longer line
export const LINE_MS_MIN = 900;
export const LINE_MS_MAX = 1400;
export const FADE_MS = 700;               // a line fades in, older lines dim, over this long
export const HOLD_MS = 4000;              // the bubble stays this long after its last line appeared
export const OUT_MS = 1500;               // then the whole bubble fades out
export const PENDING_GAP_MS = 1500;       // calm pause between two issue reports
export const IDLE_GAP_MS = 8000;          // calm pause between two idle reports
export const IDLE_ROUND_PAUSE_MS = 45000; // after every agent had its turn, rest this long before the next round
export const IDLE_START_MS = 2500;        // first idle report this long after the room opens
export const QUIET_AFTER_BOSS_MS = 20000; // after a boss action the idle round resumes after this
export const MAX_EXPLAIN_CHARS = 900;     // an explanation is not cut to MAX_MESSAGE_CHARS, but it has its own cap
export const MAX_SPEECH_LINES = 60;
export const IDLE_ALPHA = 0.8;            // idle reports are drawn a little dimmer
const RANK_ALPHA = [1, 0.82, 0.66, 0.52, 0.4, 0.3, 0.2];     // newest line at the bottom, the oldest fades at the top
const STEP_OUT = [1, 0.6, 0.3];           // reduced motion: dim in steps instead of a smooth fade

export const lineMs = (text) => Math.min(LINE_MS_MAX, Math.max(LINE_MS_MIN, LINE_MS_BASE + LINE_MS_PER_CHAR * String(text).length));

// ───────────── the voice seam ─────────────
// TODO(voice): plug a text-to-speech or voice engine in here. `speak(text, agentKey)` is called once per line the moment
// that line is revealed in the bubble (so speech and text stay in step), with the agent's mention key ('handler',
// 'forger'...). It does nothing by default. Set it with setSpeak(fn); setSpeak(null) puts the no-op back. A voice
// engine should queue the calls and cancel its queue on interrupt (ReportDirector.onCancel).
let speakFn = () => {};
export const speak = (text, agentKey) => { try { speakFn(text, agentKey); } catch { /* a broken voice must never stop the room */ } };
export const setSpeak = (fn) => { speakFn = typeof fn === 'function' ? fn : () => {}; };

// ───────────── text: from issues and reports to short speech ─────────────

const ends = /[.!?…]["')\]]?$/;
const stop = (s) => (ends.test(s) ? s : `${s}.`);
const cut = (s, n) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

/** Plain text -> sentences (a newline also ends one). */
export function splitSentences(text, max = 300) {
  return String(text ?? '').split(/\n+/).flatMap((p) => p.split(/(?<=[.!?…])\s+(?=[\p{Lu}\p{N}"'([])/u))
    .map((s) => s.replace(/\s+/g, ' ').trim()).filter(Boolean).map((s) => cut(s, max));
}

/** One-line summary of a finished mission's report: its first real sentence, without markdown. */
export function summarizeReport(report, max = 150) {
  const lines = String(report ?? '').split('\n').map((l) => l.replace(/^[\s#>*•\-\d.)]+/, '').replace(/[`*_]/g, '').trim()).filter(Boolean);
  const body = lines.find((l) => !/^(issues?|concerns?|summary|report|result|done)\s*:?\s*$/i.test(l));
  if (!body) return '';
  const first = splitSentences(body.replace(/^(summary|result|done|report)\s*:\s*/i, ''))[0] ?? '';
  return cut(first, max);
}

/** The "done" line one mission card gives the idle round, or '' when it has nothing to say. */
export function idleText(card) {
  const sum = summarizeReport(card?.report);
  if (sum) return `Done: ${stop(sum)}`;
  const desc = String(card?.desc ?? '').replace(/\s+/g, ' ').trim();
  return desc ? `Finished: ${stop(cut(desc, 150))}` : '';
}

/** What a pending report says: a few short sentences. `viaHandler`: the Handler speaks for an operative that is not at the table. */
export function pendingSentences(p, viaHandler) {
  const tag = `#${p.n}${p.sev ? ` (${p.sev})` : ''}: ${stop(p.title)}`;
  return viaHandler
    ? [`I am speaking for ${p.from}.`, `Open issue ${tag}`, 'Tell me to fix it, skip it or defer it.']
    : ['Boss, I have an open issue to report.', `Issue ${tag}`, 'Tell me to fix it, skip it or defer it.'];
}

/**
 * The explanation of one issue, built from its own text and nothing else: who reported it, what was found, the project,
 * the start of the full report, and the owner mission's concerns. `card` (the owner's mission card) is optional.
 */
export function explainSentences(issue, card) {
  const out = [`${issue.from} reported issue #${issue.n}${issue.sev ? `, rated ${issue.sev}` : ''}.`];
  let found = false;
  for (const p of paragraphs(issue.description)) {
    if (p.label === 'Found:') { found = true; out.push(...splitSentences(p.text).map(stop)); }
    else if (p.label === 'Reported:') out.push(`Reported by ${stop(p.text)}`);
    else if (p.label === 'Full report:') out.push('From the full report:', ...splitSentences(p.text).slice(0, 4).map(stop));
  }
  if (!found) out.splice(1, 0, stop(issue.title));
  for (const c of (card?.concerns ?? []).slice(0, 3)) out.push(`Concern: ${stop(String(c).replace(/\s+/g, ' ').trim())}`);
  out.push('Say fix, skip or defer when you are ready to decide.');
  const keep = []; let n = 0;
  for (const s of out) { n += s.length + 1; if (n > MAX_EXPLAIN_CHARS && keep.length) break; keep.push(s); }
  return keep;
}

/** Sentences -> bubble lines (each sentence starts on a new line). */
export const toLines = (sentences, cols) => sentences.flatMap((s) => wrapLines(s, Math.max(8, cols), 40)).slice(0, MAX_SPEECH_LINES);

// ───────────── from the issue book and the mission cards to the director's input ─────────────

/** The mission card (the owner) an issue came from, or null. Issue identity is the IssueBook's own key. */
export function ownerCard(issue, cards) {
  for (const c of cards) {
    if (c.session !== issue.session) continue;
    for (const raw of cardIssueTexts(c)) if (issueKey(c, parseSeverity(raw).text) === issue.key) return c;
  }
  return null;
}

/** Open issues of a session, each with the entity id of its owner (null: nobody known, the Handler speaks). */
export function pendingIssues(items, cards, session) {
  return items.filter((i) => i.session === session && i.status === 'open')
    .map((i) => ({ key: i.key, n: i.n, title: i.title, from: i.from, sev: i.sev, ownerId: ownerCard(i, cards)?.id ?? null }))
    .sort((a, b) => a.n - b.n);
}

/** Missions that are DONE and have something to say, in table order: [{ id, text }]. */
export function idleReports(cards) {
  return cards.filter((c) => c.status === 'reported').sort((a, b) => a.n - b.n)
    .map((c) => ({ id: c.id, text: idleText(c) })).filter((r) => r.text);
}

// ───────────── the director ─────────────

/**
 * One speaker at a time. Feed it with sync() every frame, ask it with tick(now) -> a view to draw:
 *   { speakerId, kind: 'pending' | 'idle' | 'explain' | null, rows, chars, alpha, lines: [{ text, alpha, slot }], done }
 * (chars: the longest line of the whole speech, so the bubble keeps one width while it is revealed)
 * `lines` are the lines revealed so far (at most BUBBLE_LINES), slot 0 is the top row;
 * the bubble is `rows` rows high; its drawn alpha is alpha * line.alpha. done: nobody is speaking.
 */
export class ReportDirector {
  constructor({ cols = 30, reduced = false, idleReports = false } = {}) {
    this.cols = cols; this.reduced = reduced;
    this.idleOn = idleReports;   // off: the boss wants bubbles only for pending issues and asked explanations, never idle summaries
    this.onStart = null;       // (speech) => void: a pending or explained report starts (the Transcript gets its full text)
    this.onCancel = null;      // () => void: the bubble on stage was cleared before its end (a voice engine stops here)
    this.reset();
  }

  reset() {
    this.session = null; this.members = []; this.pending = []; this.idle = [];
    this.cur = null; this.req = null; this.told = new Set(); this.round = new Set();
    this.pendingReadyAt = 0; this.idleReadyAt = null;
  }

  setLayout({ cols, reduced } = {}) {
    if (Number.isFinite(cols)) this.cols = cols;
    if (typeof reduced === 'boolean') this.reduced = reduced;
  }

  /**
   * data: { session, members: [{ id, key, name, title, kind }] (the table, Handler included), pending: pendingIssues(),
   * idle: idleReports() }. A new session starts from a clean stage.
   */
  sync(data, now) {
    if (data.session !== this.session) { this.#clear(); this.session = data.session; this.round.clear(); this.idleReadyAt = now + IDLE_START_MS; }
    this.members = data.members ?? [];
    const here = new Set(this.members.map((m) => m.id));
    // Boss spec, kept on purpose: an issue is told once (this.told), so idle talk resumes once every open issue has been told; told is
    // reset with the director when the room is entered.
    this.pending = (data.pending ?? []).filter((p) => !this.told.has(p.key));
    this.idle = this.idleOn ? (data.idle ?? []).filter((r) => here.has(r.id)) : [];
    for (const id of [...this.round]) if (!here.has(id)) this.round.delete(id);       // an agent that left must not keep the round "full"
    if (this.cur && !here.has(this.cur.speakerId)) {                                  // the speaker left the table mid-bubble
      if (this.cur.kind === 'idle') { this.round.delete(this.cur.key); this.idleReadyAt = Math.max(this.idleReadyAt ?? 0, now + IDLE_GAP_MS); }
      this.#clear();
    }
    // an explanation belongs to one session: if the first sync after the request shows another one (that session is gone or has
    // no live Handler, so the room moved on), drop it rather than let another project's Handler explain it
    if (this.req && !this.req.checked) { this.req.checked = true; if (this.req.session !== data.session) this.req = null; }
  }

  /** The boss did something (a message, a quick action): idle talk stops now and resumes after QUIET_AFTER_BOSS_MS. */
  interrupt(reason, now) {
    this.idleReadyAt = Math.max(this.idleReadyAt ?? 0, now + QUIET_AFTER_BOSS_MS);
    if (this.cur?.kind === 'idle') { this.round.delete(this.cur.key); this.#clear(); return true; }
    return false;
  }

  /**
   * Explain one issue right now (Ask why / View): { key, n, session, ownerId, sentences }. Whatever is on stage is replaced. The owner
   * speaks when it is at the table, else the Handler of that same session. It starts on the next tick(), once sync() knows the table
   * (also right after the room opened or the session changed); it is dropped when the room shows another session instead.
   */
  explain(req, now) {
    this.req = { ...req, session: req.session ?? this.session, at: now, checked: false };
    this.idleReadyAt = Math.max(this.idleReadyAt ?? 0, now + QUIET_AFTER_BOSS_MS);
    if (this.cur?.kind === 'idle') this.#clear();       // the idle report goes at once; the request starts on the next tick, after sync() knows the table
  }

  #clear() { if (this.cur) { this.cur = null; this.onCancel?.(); } }

  #speaker(ownerId) {
    const mine = this.members.find((m) => m.id === ownerId);
    return mine ?? this.members.find((m) => m.kind === 'handler') ?? null;
  }

  #start(kind, key, speaker, sentences, now, n = null) {
    const lines = toLines(sentences, this.cols);
    if (!lines.length) return false;
    const appearAt = [now];
    for (let i = 1; i < lines.length; i++) appearAt.push(appearAt[i - 1] + lineMs(lines[i - 1]));
    const lastAt = appearAt.at(-1), holdEnd = lastAt + HOLD_MS;
    this.cur = { kind, key, speakerId: speaker.id, agentKey: speaker.key ?? '', lines, chars: Math.max(...lines.map((l) => l.length)), appearAt, holdEnd, doneAt: holdEnd + OUT_MS, spoken: 0, startedAt: now };
    if (kind !== 'idle') this.onStart?.({ kind, key, n, session: this.session, speakerId: speaker.id, name: speaker.name, title: speaker.title, text: sentences.join(' '), at: now });
    return true;
  }

  #startRequested(now) {
    const r = this.req;
    if (!r || r.session !== this.session || !this.members.length) return;      // wait for the table of the request's own session
    const sp = this.#speaker(r.ownerId);
    this.req = null;
    if (!sp) return;                                                          // no live Handler there: nobody can explain
    this.#clear();
    this.told.add(r.key);
    this.#start('explain', r.key, sp, r.sentences, now, r.n);
  }

  #end(now) {
    const c = this.cur; this.cur = null;
    if (c.kind === 'idle') {
      this.round.add(c.key);
      const all = this.idle.length > 0 && this.idle.every((r) => this.round.has(r.id));
      if (all) { this.round.clear(); this.idleReadyAt = now + IDLE_ROUND_PAUSE_MS; }
      else this.idleReadyAt = now + IDLE_GAP_MS;
    } else {
      this.pendingReadyAt = now + PENDING_GAP_MS;
      this.idleReadyAt = Math.max(this.idleReadyAt ?? 0, now + IDLE_GAP_MS);
    }
  }

  #advance(now) {
    this.#startRequested(now);
    if (this.cur && now >= this.cur.doneAt) this.#end(this.cur.doneAt);
    if (this.cur?.kind === 'idle' && this.pending.length) { this.round.delete(this.cur.key); this.#clear(); }       // pending beats idle
    if (this.cur || !this.members.length) return;
    if (this.pending.length && now >= this.pendingReadyAt) {
      const p = this.pending[0], sp = this.#speaker(p.ownerId);
      if (sp) { this.told.add(p.key); this.pending = this.pending.slice(1); this.#start('pending', p.key, sp, pendingSentences(p, sp.id !== p.ownerId), now, p.n); return; }
    }
    if (!this.pending.length && now >= (this.idleReadyAt ?? Infinity)) {
      if (this.idle.length && this.idle.every((r) => this.round.has(r.id))) {     // everyone had a turn (or the round is stale): rest, then start over
        this.round.clear(); this.idleReadyAt = now + IDLE_ROUND_PAUSE_MS; return;
      }
      const next = this.idle.find((r) => !this.round.has(r.id));
      const sp = next && this.#speaker(next.id);
      if (sp && sp.id === next.id) this.#start('idle', next.id, sp, [next.text], now);
    }
  }

  /** Advance the stage to `now` and return what to draw. Each newly revealed line goes to speak() once. */
  tick(now) {
    this.#advance(now);
    const c = this.cur;
    if (!c) return { speakerId: null, kind: null, rows: 0, chars: 0, alpha: 0, lines: [], done: true };
    let revealed = 0;
    while (revealed < c.lines.length && c.appearAt[revealed] <= now) revealed++;
    revealed = Math.max(1, revealed);
    for (; c.spoken < revealed; c.spoken++) speak(c.lines[c.spoken], c.agentKey);
    const rows = Math.min(BUBBLE_LINES, c.lines.length), shift = Math.max(0, revealed - rows);
    const age = now - c.appearAt[revealed - 1], k = this.reduced ? 1 : Math.min(1, age / FADE_MS);
    const lines = [];
    for (let i = shift; i < revealed; i++) {
      const rank = revealed - 1 - i;
      let a;
      if (this.reduced) a = RANK_ALPHA[rank];                                  // dim in steps, no animation
      else { const before = rank === 0 ? 0 : RANK_ALPHA[rank - 1]; a = before + (RANK_ALPHA[rank] - before) * k; }   // newest fades in, older lines dim
      lines.push({ text: c.lines[i], alpha: a, slot: i - shift });
    }
    let alpha = c.kind === 'idle' ? IDLE_ALPHA : 1;
    if (now >= c.holdEnd) {
      const f = (now - c.holdEnd) / OUT_MS;
      alpha *= this.reduced ? STEP_OUT[Math.min(STEP_OUT.length - 1, Math.floor(f * STEP_OUT.length))] : Math.max(0, 1 - f);
    }
    return { speakerId: c.speakerId, kind: c.kind, rows, chars: c.chars, alpha, lines, done: false };
  }
}
