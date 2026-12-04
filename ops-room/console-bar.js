// Prompt bar under the Console terminal: orders for the Handler typed here are written into its real TUI.
// The logic (encodeForTui, barDecision, createBar, routeSend) is pure and DOM-free so it is tested in Node;
// mountBar() is the thin DOM binding that console-panel.js calls. All text reaches the DOM through textContent.
import { buildPrompt, activeMention, filterSuggestions, applySuggestion } from './tactical-compose.js';

export const HINTS = {
  disabled: "Handler isn't running — Start it in the Comms Hub",
  hold: 'Handler is waiting for your approval in the terminal',
};

/** Text -> bytes for the Claude Code TUI. Control chars (incl. ESC) are dropped; several lines go in as one bracketed paste. */
export function encodeForTui(text) {
  const clean = String(text ?? '').replace(/\r\n/g, '\n')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '');   // keeps \t (09) and \n (0a)
  return clean.includes('\n') ? `\x1b[200~${clean}\x1b[201~\r` : `${clean}\r`;
}

/** What a submit should do right now. */
export function barDecision({ running, waiting } = {}) {
  if (!running) return 'disabled';
  return waiting ? 'hold' : 'send';
}

/** Height (px) of the prompt box: what the text needs, or the height the boss dragged it to if that is more, capped. */
export function growHeight({ natural = 0, floor = 0, cap = 240 } = {}) {
  return Math.round(Math.min(Math.max(natural, floor), cap));
}

/** Where the room's Send goes: the room-hosted Handler's terminal, or the Wire inbox. */
export const routeSend = (session, handlerSession) => (session && handlerSession && session === handlerSession ? 'console' : 'inbox');

/**
 * The bar's brain. `agents` is an array or a function returning one; `onChange({ mode, hint, pending, canSendAnyway })`
 * fires whenever what the boss should see changes. submit() resolves { mode: 'sent'|'held'|'disabled'|'empty'|'error' }.
 */
export function createBar({ api, agents, onChange, enterDelayMs = 120 } = {}) {
  // `tab`: the Handler tab the bar writes to, from setState's `selected` (ARG-083 review). A message is bound to the tab that
  // was selected when it was submitted: its text and its Enter, and a held one in the queue, never go to another tab.
  // Without `selected` in the state (old callers, tests) the tab is 'handler' (the api resolves it).
  let state = { running: false, waiting: false, tab: 'handler' };
  let queue = [];                               // [{ text, tab }]: a held message keeps its own tab
  let hint = '';
  const list = () => (typeof agents === 'function' ? agents() : agents) ?? [];
  const mine = () => queue.filter((q) => q.tab === state.tab);
  const view = () => {
    const d = barDecision(state), n = mine().length;
    return { mode: d, hint, pending: n, canSendAnyway: n > 0 && d === 'hold' };
  };
  const emit = () => onChange?.(view());

  async function write(texts, tab) {
    for (const t of texts) {
      // Claude Code reads text and Enter arriving in one chunk as a paste, so the Enter would not submit (found in the
      // browser check): the text goes first, the Enter as its own write after a short pause. Both go to the same `tab`.
      const enc = encodeForTui(t);
      try {
        await api.input(tab, enc.slice(0, -1));
        if (enterDelayMs) await new Promise((r) => setTimeout(r, enterDelayMs));
        await api.input(tab, enc.slice(-1));
      }
      catch { hint = 'Could not reach the Handler terminal'; emit(); return 'error'; }
    }
    return 'sent';
  }
  async function flush() {                      // this tab's queue is taken before the first await: nothing can send it twice
    const tab = state.tab, texts = mine().map((q) => q.text);
    queue = queue.filter((q) => q.tab !== tab); hint = ''; emit();
    return write(texts, tab);
  }

  return {
    /** `raw`: send the text exactly as given (lines and "@" kept). The Issues tray composes its own messages. */
    /** `noQueue`: on a permission dialog answer { mode: 'hold' } and keep nothing; the caller owns its own queue. */
    async submit(text, { raw = false, noQueue = false } = {}) {
      const built = raw ? (String(text ?? '').trim() ? { prompt: String(text).trim() } : null) : buildPrompt(text, list());
      if (!built) return { mode: 'empty' };
      const d = barDecision(state), tab = state.tab;
      if (d === 'disabled' || !tab) { hint = HINTS.disabled; emit(); return { mode: 'disabled' }; }
      if (d === 'hold' && noQueue) return { mode: 'hold' };
      if (d === 'hold') { queue.push({ text: built.prompt, tab }); hint = HINTS.hold; emit(); return { mode: 'held' }; }
      hint = '';
      const mode = await write([built.prompt], tab);
      emit();
      return { mode };
    },
    setState(next) {
      const tab = next && 'selected' in next ? next.selected ?? null : 'handler';
      state = { running: !!next?.running, waiting: !!next?.waiting, tab };
      const d = barDecision(state), n = mine().length;
      if (d === 'send' && n && tab) { flush(); return; }     // only this tab's own held messages; other tabs keep theirs
      if (d === 'hold' && n) hint = HINTS.hold;
      else if (d === 'send') hint = '';
      else if (d === 'disabled' && n) hint = HINTS.disabled;
      emit();
    },
    async sendAnyway() { return mine().length ? flush() : 'sent'; },
    /** The held messages of the selected tab (another tab's stay with that tab). */
    pending: () => mine().map((q) => q.text),
  };
}

/**
 * DOM binding. `form` is the #console-bar. Returns { bar, setState, submitText, focus }.
 * `extras` (optional, the Issues tray): { hash: { match(text, caret), items(query) -> [{ key, hint, pick() }] },
 * submit(text) -> { mode }, onBackspaceEmpty() -> bool }. Without it the bar behaves as before.
 */
export function mountBar(form, { api, agents, extras }) {
  const doc = form.ownerDocument;
  const mk = (tag, props = {}, text) => { const e = doc.createElement(tag); Object.assign(e, props); if (text) e.textContent = text; return e; };
  const agentList = () => (typeof agents === 'function' ? agents() : agents) ?? [];
  const label = mk('label', { htmlFor: 'console-bar-input', className: 'sr-only' },
    'Message for the Handler. Enter sends, Shift+Enter adds a line, type @ to mention an agent.');
  const field = mk('div', { className: 'console-bar-field' });
  const box = mk('ul', { id: 'console-bar-suggest', className: 'console-bar-suggest', hidden: true });
  box.setAttribute('role', 'listbox'); box.setAttribute('aria-label', 'Agents at the table');
  const input = mk('textarea', { id: 'console-bar-input', rows: 1, maxLength: 4000, placeholder: 'Message the Handler (@ to mention)' });
  input.setAttribute('role', 'combobox'); input.setAttribute('aria-autocomplete', 'list');
  input.setAttribute('aria-expanded', 'false'); input.setAttribute('aria-controls', 'console-bar-suggest');
  field.append(box, input);
  const send = mk('button', { type: 'submit' }, 'Send');
  const row = mk('div', { className: 'console-bar-row' });
  row.append(field, send);
  const note = mk('div', { className: 'console-bar-note', hidden: true });
  note.setAttribute('role', 'status'); note.setAttribute('aria-live', 'polite');
  const noteText = mk('span');
  const anyway = mk('button', { type: 'button', hidden: true }, 'Send anyway');
  note.append(noteText, anyway);
  form.append(label, row, note);
  form.hidden = false;

  const bar = createBar({
    api, agents,
    onChange: (v) => {
      noteText.textContent = v.hint; note.hidden = !v.hint; anyway.hidden = !v.canSendAnyway;
      // ARG-083: the box is the Comms Hub's visible message input; while the Handler is not running it is disabled and says why.
      const off = v.mode === 'disabled';
      send.disabled = off;
      if (input.disabled !== off) {
        input.disabled = off;
        input.placeholder = off ? 'Start the Handler to send' : 'Message the Handler (@ to mention)';
      }
    },
  });

  let shown = [], sel = 0;
  const closeList = () => { shown = []; box.hidden = true; box.replaceChildren(); input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-activedescendant'); };
  const paintSel = () => {
    [...box.children].forEach((li, i) => li.setAttribute('aria-selected', String(i === sel)));
    if (shown.length) input.setAttribute('aria-activedescendant', `console-bar-opt-${sel}`);
  };
  // shown: [{ key, hint, run }]. "@" lists agents; "#" lists what extras.hash offers (the Issues tray's open issues).
  const pick = (a) => {
    const r = applySuggestion(input.value, input.selectionStart ?? input.value.length, a);
    input.value = r.text; input.setSelectionRange(r.caret, r.caret); sel = 0; closeList(); input.focus();
  };
  const pickHash = (m, item) => {
    const v = input.value, caret = input.selectionStart ?? v.length;
    input.value = v.slice(0, m.start) + v.slice(caret);          // the "#query" is replaced by a chip, not by text
    input.setSelectionRange(m.start, m.start); sel = 0; closeList(); grow();
    item.pick(); input.focus();
  };
  const refreshList = () => {
    const caret = input.selectionStart ?? input.value.length;
    const hm = extras?.hash?.match(input.value, caret);
    const am = hm ? null : activeMention(input.value, caret);
    if (hm) shown = extras.hash.items(hm.query).map((it) => ({ key: it.key, hint: it.hint, run: () => pickHash(hm, it) }));
    else if (am) shown = filterSuggestions(agentList(), am.query).map((a) => ({ key: `@${a.key}`, hint: a.title, run: () => pick(a) }));
    else return closeList();
    if (!shown.length) return closeList();
    sel = Math.min(sel, shown.length - 1);
    box.replaceChildren(...shown.map((a, i) => {
      const li = mk('li', { id: `console-bar-opt-${i}` });
      li.setAttribute('role', 'option');
      li.append(mk('b', {}, a.key), mk('span', {}, a.hint));
      li.addEventListener('mousedown', (ev) => ev.preventDefault());
      li.addEventListener('click', () => a.run());
      return li;
    }));
    box.hidden = false; input.setAttribute('aria-expanded', 'true'); paintSel();
  };
  // Auto-grow with the text, never below the height the boss dragged the box to (floorH), never above the CSS max-height.
  let floorH = 0, lastH = 0;
  const grow = () => {
    input.style.height = 'auto';
    const cap = parseFloat(doc.defaultView?.getComputedStyle(input).maxHeight) || 240;
    lastH = growHeight({ natural: input.scrollHeight + (input.offsetHeight - input.clientHeight), floor: floorH, cap });
    input.style.height = `${lastH}px`;
  };
  if (typeof doc.defaultView?.ResizeObserver === 'function') {     // a height we did not set = the boss used the resize grip
    new doc.defaultView.ResizeObserver(() => {
      const h = input.offsetHeight;
      if (!h) return;                                       // hidden (the Chat tab is not showing)
      if (!lastH) { lastH = h; return; }                    // first callback: the one-line baseline
      if (Math.abs(h - lastH) > 1) { floorH = h; lastH = h; }
    }).observe(input);
  }

  input.addEventListener('input', () => { sel = 0; refreshList(); grow(); });
  input.addEventListener('click', refreshList);
  input.addEventListener('blur', () => setTimeout(closeList, 120));
  input.addEventListener('keydown', (ev) => {
    if (ev.isComposing) return;
    if (!box.hidden && shown.length) {
      if (ev.key === 'ArrowDown') { sel = (sel + 1) % shown.length; paintSel(); ev.preventDefault(); return; }
      if (ev.key === 'ArrowUp') { sel = (sel - 1 + shown.length) % shown.length; paintSel(); ev.preventDefault(); return; }
      if (ev.key === 'Enter' || ev.key === 'Tab') { shown[sel].run(); ev.preventDefault(); return; }
      if (ev.key === 'Escape') { closeList(); ev.preventDefault(); ev.stopPropagation(); return; }
    }
    if (ev.key === 'Enter' && !ev.shiftKey) { ev.preventDefault(); form.requestSubmit(); }
    else if (ev.key === 'Backspace' && !input.value && extras?.onBackspaceEmpty?.()) ev.preventDefault();
  });
  anyway.addEventListener('click', () => { bar.sendAnyway(); input.focus(); });

  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const text = input.value;
    if (!text.trim()) return;
    const r = await (extras?.submit ? extras.submit(text) : bar.submit(text));
    if (r.mode === 'sent' || r.mode === 'held' || r.mode === 'queued') { input.value = ''; grow(); closeList(); }
  });
  return { bar, setState: (s) => bar.setState(s), submitText: (t, o) => bar.submit(t, o), focus: () => input.focus() };
}
