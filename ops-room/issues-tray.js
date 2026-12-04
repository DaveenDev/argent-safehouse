// Issues tray in the Chat tab (below the Handler terminal): the issues operatives reported, quick actions
// (Fix / Skip / Defer / Ask, and Fix all / Skip all / Defer all), the "#" picker chips, and the status line
// (Sent / Working / Done, the queue, Stop). Rules live in issues-state.js and issues-flow.js (tested in node).
// Every message is composed here and sent through the prompt bar's own send path (console-bar.js) to the Handler terminal.
// Report text is untrusted: it only ever reaches the DOM through textContent.
import { IssueBook, STATUS_WORD, isDone, inScope as inScopeOf, composeOne, composeBatch, composeFromChips, activeIssueRef, pickerItems, paragraphs } from './issues-state.js';
import { createFlow, elapsedSeconds } from './issues-flow.js';
import { buildPrompt } from './tactical-compose.js';

const NARROW_MQ = '(max-width: 767px)';
const VERBS = [['fix', 'Fix'], ['skip', 'Skip'], ['defer', 'Defer']];   // Ask is its own button (below): it sends nothing
const BATCH = [['fix', 'Fix all'], ['skip', 'Skip all'], ['defer', 'Defer all']];
const LABEL = { idle: 'Idle', sent: 'Sent', working: 'Handler working…', done: 'Done' };

/**
 * @param send       async (text) -> { mode }  the prompt bar's raw send (the only way a message reaches the Handler)
 * @param interrupt  async () -> void          Esc into the Handler terminal
 * @param agents     () => agents at the table (for @mentions in typed text)
 * @param capture   async (text) => string | null  an order addressed to @handler becomes a to-do instead of going out now
 *                   (todo-sync.js); the string is the note to show. null: not captured, send as usual. Never used with chips attached.
 * @param onAction  ({ type: 'verb' | 'ask' | 'batch' | 'view' | 'text', verb?, issue?, open? }) => void  the boss used the tray or the bar:
 *                  the Tactical room clears its idle report; View (open) opens and explains the issue, Ask opens the room with the
 *                  question started in its composer (Ask sends nothing itself)
 * Only the issues of the selected project show (setState gets `selected` and `session`); the book keeps all of them for the switcher badges.
 * Returns { sync(cards), setState({running, waiting, session}), onWireEvent(ev), extras (for mountBar), book }.
 */
export function mountIssuesTray(doc, { send, interrupt, clearInput, agents = () => [], capture, onAction } = {}) {
  const $ = (id) => doc.getElementById(id);
  const el = (tag, cls, text) => { const n = doc.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
  const btn = (text, props = {}) => { const b = el('button', props.cls, text); b.type = 'button'; delete props.cls; Object.assign(b, props); return b; };
  const root = $('chat-lower');
  const X = {
    status: $('it-status'), label: $('it-label'), elapsed: $('it-elapsed'), queued: $('it-queued'), qSend: $('it-qsend'), qClear: $('it-qclear'),
    stop: $('it-stop'), hint: $('it-hint'), sentToggle: $('it-sent-toggle'), sent: $('it-sent'),
    head: $('it-head'), headText: $('it-head-text'), body: $('it-body'), batch: $('it-batch'), batchN: $('it-batch-n'), cards: $('it-cards'), done: $('it-done'),
    chips: $('it-chips'), section: $('it-section'), tabCount: $('chat-tab-issues'),
  };
  const narrowMq = doc.defaultView.matchMedia(NARROW_MQ);
  const book = new IssueBook();
  const checked = new Set(), expanded = new Set();
  let chips = [];                                 // issues attached to the next typed message
  let trayOpen = !narrowMq.matches;               // phone width: starts collapsed, only the count shows
  let doneOpen = false, state = { running: false, waiting: false, session: undefined }, fv = null;
  const inputEl = () => $('console-bar-input');
  let queueTab;                                    // the Handler tab the flow's queue belongs to (undefined until the first state)
  let scope = null;                              // { session } while a project is selected: only that session's issues show (none while it has no session yet)
  const inScope = (i) => inScopeOf(i, scope);
  const shown = () => book.list().filter(inScope);

  const flow = createFlow({
    send, interrupt, clearInput,
    onDelivered: (fx) => { book.afterSend(fx); for (const { n } of fx) checked.delete(n); renderCards(); },
    onDone: (fx) => { book.afterDone(fx); renderCards(); },
    onAbandon: (fx) => { book.afterAbandon(fx); renderCards(); },
    onChange: (v) => { fv = v; renderStatus(); },
  });
  fv = flow.view();

  // ───────────── status line ─────────────
  function renderStatus() {
    const v = fv, hold = v.waiting && v.s === 'idle';
    X.status.dataset.s = hold ? 'waiting' : v.s;
    X.label.textContent = hold ? 'Waiting for your approval in the terminal' : v.probable ? 'Probably done' : LABEL[v.s];     // "probably": guessed from a quiet terminal, not from the Handler's Stop
    X.queued.hidden = !v.queued;
    X.queued.textContent = `${v.queued} queued`;
    X.qSend.hidden = !v.canSendQueued;
    X.qClear.hidden = !v.canClear;
    X.qClear.textContent = v.canStop ? 'Clear queue' : 'Discard';
    X.stop.hidden = !v.canStop;
    X.sentToggle.hidden = !v.lastSent;
    if (!v.lastSent) X.sent.hidden = true;
    paintSent();
    paintElapsed();
  }
  const paintElapsed = () => { X.elapsed.textContent = fv.s === 'working' ? `${elapsedSeconds(fv.t0, Date.now())}s` : ''; };
  function paintSent() {
    X.sentToggle.textContent = X.sent.hidden ? 'Show what was sent' : 'Hide what was sent';
    X.sentToggle.setAttribute('aria-expanded', String(!X.sent.hidden));
    X.sent.replaceChildren(el('b', '', 'Handler receives:'), doc.createTextNode(`\n${fv.lastSent ?? ''}`));
  }
  X.sentToggle.addEventListener('click', () => { X.sent.hidden = !X.sent.hidden; paintSent(); });
  X.stop.addEventListener('click', () => flow.stop());
  X.qSend.addEventListener('click', () => flow.sendQueued());
  X.qClear.addEventListener('click', () => flow.clearQueue());
  setInterval(() => { flow.tick(); paintElapsed(); }, 250);

  // ───────────── sending ─────────────
  /** effects = [{ n, verb }]: statuses change when the message is actually delivered, never while it waits in the queue. */
  let hintTimer = null;
  function hint(text) {                            // a short note in the status line, gone after 3 s
    X.hint.textContent = text; X.hint.hidden = !text;
    clearTimeout(hintTimer);
    if (text) hintTimer = setTimeout(() => hint(''), 3000);
  }
  const submit = async (msg, effects) => {
    const r = await flow.submit({ msg, effects });
    if (r.mode === 'duplicate') hint('Already sent or queued');
    return r;
  };

  const notify = (a) => { try { onAction?.(a); } catch (err) { console.warn('issues tray: onAction failed', err); } };   // a broken listener must not stop a quick action

  // ───────────── cards ─────────────
  function cardEl(i) {
    const c = el('div', `it-card${isDone(i.status) ? ` done ${i.status}` : ''}${expanded.has(i.n) ? ' open' : ''}`);
    c.dataset.n = i.n;
    const cb = el('input'); cb.type = 'checkbox'; cb.checked = checked.has(i.n); cb.dataset.key = `${i.n}:chk`;
    cb.setAttribute('aria-label', `Select issue #${i.n}`);
    cb.addEventListener('change', () => { if (cb.checked) checked.add(i.n); else checked.delete(i.n); renderBatch(); });
    const body = btn('', { cls: 'it-main' });
    body.dataset.key = `${i.n}:main`;
    body.setAttribute('aria-label', `Reference issue #${i.n} in the message: ${i.title}`);
    body.append(el('span', 'num', `#${i.n}`), doc.createTextNode(i.title));
    body.addEventListener('click', () => addChip(i));
    const meta = el('div', 'it-meta');
    meta.append(el('span', '', `${i.from}${i.sev ? ` · ${i.sev}` : ''}`));
    const st = el('span'); st.append(el('span', `sdot ${i.status}`), doc.createTextNode(STATUS_WORD[i.status]));
    st.firstChild.setAttribute('aria-hidden', 'true');
    meta.append(st);
    const acts = el('div', 'it-acts');
    for (const [verb, text] of VERBS) {
      const b = btn(text); b.dataset.key = `${i.n}:${verb}`;
      b.setAttribute('aria-label', `${text} issue #${i.n}`);
      b.addEventListener('click', () => { notify({ type: 'verb', verb, issue: i }); submit(composeOne(i, verb), [{ n: i.n, verb }]); });
      acts.append(b);
    }
    const ask = btn('Ask'); ask.dataset.key = `${i.n}:ask`;     // opens the Tactical room with the question started: nothing goes to the Handler from here
    ask.setAttribute('aria-label', `Ask about issue #${i.n}`);
    ask.addEventListener('click', () => notify({ type: 'ask', issue: i }));
    acts.append(ask);
    const open = expanded.has(i.n);
    const view = btn(open ? 'Hide' : 'View', { cls: 'view' });
    view.dataset.key = `${i.n}:view`;
    view.setAttribute('aria-expanded', String(open)); view.setAttribute('aria-controls', `it-desc-${i.n}`);
    view.setAttribute('aria-label', `${open ? 'Hide' : 'View'} description of issue #${i.n}`);
    view.addEventListener('click', () => { if (expanded.has(i.n)) expanded.delete(i.n); else expanded.add(i.n); renderCards(); focusKey(`${i.n}:view`); notify({ type: 'view', issue: i, open: expanded.has(i.n) }); });
    acts.append(view);
    const desc = el('div', 'it-desc'); desc.id = `it-desc-${i.n}`; desc.hidden = !open; desc.tabIndex = 0;
    desc.setAttribute('role', 'region'); desc.setAttribute('aria-label', `Description of issue #${i.n}`); desc.dataset.key = `${i.n}:desc`;
    if (open) for (const p of paragraphs(i.description)) {
      const para = el('p');
      if (p.label) para.append(el('span', 'lbl', p.label), doc.createTextNode(` ${p.text}`)); else para.textContent = p.text;
      desc.append(para);
    }
    c.append(cb, body, meta, acts, desc);
    return c;
  }
  function focusKey(k) {
    const t = k && root.querySelector(`[data-key="${CSS.escape(k)}"]`);
    if (t && t.offsetParent !== null) t.focus({ preventScroll: true });
  }
  function renderCards() {
    const fk = root.contains(doc.activeElement) ? doc.activeElement.dataset?.key : null;     // the list is rebuilt: keep keyboard focus
    const openDesc = X.cards.querySelector('.it-desc:not([hidden])');
    const keep = openDesc ? { id: openDesc.id, top: openDesc.scrollTop } : null;
    const active = book.active().filter(inScope), finished = book.done().filter(inScope);
    for (const n of [...checked]) if (!book.get(n) || !inScope(book.get(n))) checked.delete(n);
    X.cards.replaceChildren(...active.map(cardEl));
    if (!active.length) X.cards.append(el('p', 'it-empty', shown().length ?'Nothing open. Everything is done or skipped.' : 'No issues reported yet. Issues from operative reports show up here.'));
    X.done.replaceChildren();
    if (finished.length) {
      const h = btn('', { cls: 'it-donehead' });
      h.id = 'it-donehead'; h.dataset.key = 'done';
      h.setAttribute('aria-expanded', String(doneOpen)); h.setAttribute('aria-controls', 'it-donelist');
      h.append(el('span', 'chev', '▸'), doc.createTextNode(` Done (${finished.length})`));
      h.addEventListener('click', () => { doneOpen = !doneOpen; renderCards(); focusKey('done'); });
      const list = el('div', 'it-donelist'); list.id = 'it-donelist'; list.hidden = !doneOpen;
      if (doneOpen) list.append(...finished.map(cardEl));
      X.done.append(h, list);
    }
    X.body.classList.toggle('has-open', [...expanded].some((n) => book.get(n)));
    X.headText.textContent = narrowMq.matches && !trayOpen ? `Issues (${active.length})` : `Open issues (${active.length})`;
    X.headText.dataset.n = String(active.length);
    // ARG-075: nothing open, no section (the Chat tab gets its room back); something open, a count on the Chat tab as well
    if (X.section) {
      const lost = !active.length && !X.section.hidden && X.section.contains?.(doc.activeElement);
      X.section.hidden = !active.length;
      if (lost) inputEl()?.focus();                   // the last open issue was handled from the keyboard: focus goes to the prompt box
    }
    if (X.tabCount && X.tabCount.dataset.n !== String(active.length)) {
      X.tabCount.dataset.n = String(active.length);
      X.tabCount.hidden = !active.length;
      X.tabCount.replaceChildren(doc.createTextNode(String(active.length)), el('span', 'sr-only', ` open ${active.length === 1 ? 'issue' : 'issues'}`));
    }
    if (keep) { const d = doc.getElementById(keep.id); if (d) d.scrollTop = keep.top; }
    if (fk) focusKey(fk);
    renderBatch();
  }
  function renderBatch() {
    X.batch.hidden = checked.size < 2;
    X.batchN.textContent = `${checked.size} selected:`;
  }
  X.cards.addEventListener('keydown', (ev) => {       // Esc inside an expanded card closes it and returns to its View button
    if (ev.key !== 'Escape') return;
    const c = ev.target.closest?.('.it-card'); const n = c && Number(c.dataset.n);
    if (c && expanded.has(n)) { ev.preventDefault(); ev.stopPropagation(); expanded.delete(n); renderCards(); focusKey(`${n}:view`); }
  });
  X.batch.addEventListener('click', (ev) => {
    const verb = ev.target.dataset?.batch;
    if (!verb) return;
    const sel = shown().filter((i) => checked.has(i.n));
    if (sel.length < 2) return;
    notify({ type: 'batch', verb });
    submit(composeBatch(sel, verb), sel.map((i) => ({ n: i.n, verb })));
  });
  X.batch.replaceChildren(X.batchN, ...BATCH.map(([verb, text]) => { const b = btn(text); b.dataset.batch = verb; return b; }));

  // ───────────── tray open/close ─────────────
  function paintTray() {
    X.head.setAttribute('aria-expanded', String(trayOpen));
    X.body.hidden = !trayOpen;
    root.classList.toggle('collapsed', !trayOpen);
    renderCards();
  }
  X.head.addEventListener('click', () => { trayOpen = !trayOpen; paintTray(); });
  narrowMq.addEventListener('change', (e) => { trayOpen = !e.matches; paintTray(); });     // crossing the phone breakpoint resets it

  // ───────────── chips and the "#" picker (the bar calls extras) ─────────────
  function renderChips() {
    X.chips.replaceChildren(...chips.map((i) => {
      const chip = el('span', 'it-chip');
      const t = el('span', '', `#${i.n} ${i.title.length > 28 ? `${i.title.slice(0, 27)}…` : i.title}`);
      t.title = `#${i.n} (${i.title}, from ${i.from})`;
      const x = btn('×'); x.setAttribute('aria-label', `Remove issue #${i.n} reference`);
      x.addEventListener('click', () => { chips = chips.filter((c) => c !== i); renderChips(); inputEl()?.focus(); });
      chip.append(t, x);
      return chip;
    }));
  }
  function addChip(i) {
    if (!chips.includes(i)) chips.push(i);
    renderChips(); inputEl()?.focus();
  }
  const extras = {
    hash: {
      match: activeIssueRef,
      items: (q) => pickerItems(shown(), q).map((i) => ({ key: `#${i.n}`, hint: i.title, pick: () => addChip(i) })),
    },
    async submit(text) {
      const built = buildPrompt(text, agents());
      if (!built) return { mode: 'empty' };
      notify({ type: 'text' });                                           // a message typed in the Handler bar
      const note = chips.length ? null : await capture?.(text);
      if (note) { hint(note); return { mode: 'queued' }; }                // on the to-do list: the bar clears its input
      const r = await submit(composeFromChips(chips, built.prompt), []);
      if (r.mode === 'sent' || r.mode === 'queued') { chips = []; renderChips(); }      // a duplicate keeps the input and the chips
      return r;
    },
    onBackspaceEmpty() { if (!chips.length) return false; chips.pop(); renderChips(); return true; },
  };

  paintTray();
  renderStatus();
  return {
    book, extras, flow,
    /** The kanban cards changed (a report arrived or the Wire snapshot was rebuilt). */
    sync(cards) { if (book.sync(cards)) renderCards(); },
    setState(s) {
      state = { running: !!s?.running, waiting: !!s?.waiting, session: s?.session };
      const next = s?.selected ? { session: s.session } : null;       // a project is selected: show its issues only
      if ((next?.session ?? null) !== (scope?.session ?? null) || !next !== !scope) {
        scope = next;
        if (chips.length) { chips = []; renderChips(); }              // a chip of another project must not ride along to this Handler
        renderCards();
      }
      // ARG-083 review: the queue belongs to the Handler tab it was typed for. Another tab selected: drop it, so it can never
      // flush into another Handler (the bar's own held messages stay bound to their tab in console-bar.js).
      const sel = s?.selected ?? null;
      if (sel !== queueTab) { if (queueTab !== undefined && flow.queued().length) flow.clearQueue(); queueTab = sel; }
      if (!state.running) flow.reset();
      flow.setWaiting(state.running && state.waiting);
    },
    /** The Handler terminal printed something (fallback for missing hook events). */
    onOutput() { flow.onOutput(); },
    /** The Tactical composer's message: same queue, same serialized write path and Ctrl+U as the tray's own. Resolves { mode }. */
    async submitToHandler(text, { todo = true, raw = false } = {}) {
      // raw: the to-do dispatcher's text goes out exactly as given (@words and the "[Note from ...]" framing are not re-parsed)
      const built = raw ? (String(text ?? '').trim() ? { prompt: String(text).trim() } : null) : buildPrompt(text, agents());
      if (!built) return { mode: 'empty' };
      const note = todo ? await capture?.(text) : null;                   // todo: false is the to-do dispatcher itself
      if (note) { hint(note); return { mode: 'todo' }; }
      const r = await submit(built.prompt, []);
      return r.mode === 'queued' ? { mode: 'held' } : r;
    },
    /** A live event from the main /stream. Only the console Handler's own session moves the status line. */
    onWireEvent(ev) {
      if (!state.session || ev?.session !== state.session) return;
      if (ev.event === 'UserPromptSubmit') flow.onEvent('prompt');
      else if (ev.event === 'Stop') flow.onEvent('stop');
      else flow.onEvent('activity');
    },
  };
}
