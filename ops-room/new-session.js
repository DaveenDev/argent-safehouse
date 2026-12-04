// The New session pop-up (Chat tab, + Add > New session). A page cannot open Windows folders, so it offers
// what it can: recent folders (one click adds the folder and starts its Handler) and the `argent` command to copy.
// Folder paths from the Wire only ever go through textContent. The pop-up follows the Accounts dialog pattern:
// aria-modal, Tab trapped (dialog.js), Esc closes, focus goes back to where it came from.
import { trapTab } from './dialog.js';
import { folderEntries, fallbackCommand } from './projects-state.js';

const NOTE = 'Why a command? This page runs in your browser, and browsers keep web pages away from your files: it cannot list or pick Windows folders, or learn a folder\'s real path. The folder has to come from something running on your machine, which is the argent command typed in that folder.';

/**
 * @param api      { recentFolders() -> { folders, appRoot } }
 * @param tabs     () => the Handler tabs ({ id, project, status }), to mark folders that are already added
 * @param add      (path) => Promise<{ ok } | { error }>: adds the folder and starts its Handler (console-panel's addFolder)
 * @param onError  (err) => void, for a failed list load (a restarted Wire is handled there)
 * @param onAdded  () => void, after a folder was added and the pop-up closed: moves focus to the selected project
 * @param returnFocus () => the element to focus on close
 */
export function mountNewSession(doc, { api, tabs, add, toast = () => {}, onError = () => {}, returnFocus = () => null, onAdded = () => {} } = {}) {
  const $ = (id) => doc.getElementById(id);
  const overlay = $('new-session'), card = $('new-session-card');
  if (!overlay || !card) return { isOpen: () => false, open() {}, close() {} };
  const els = { close: $('ns-close'), recent: $('ns-recent'), note: $('ns-recent-note'), fallback: $('ns-fallback'), why: $('ns-why'),
    typedBtn: $('ns-typed-btn'), form: $('ns-typed'), input: $('ns-typed-input'), error: $('ns-typed-error'), go: $('ns-typed-go') };
  const el = (tag, cls, text) => { const n = doc.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
  els.why.textContent = NOTE;
  let open = false, epoch = 0;

  const resets = new WeakMap();   // button -> its pending label reset, so a second click restarts the timer
  async function copy(text, b) {
    clearTimeout(resets.get(b));
    try { await navigator.clipboard.writeText(text); b.textContent = 'Copied'; }
    catch {
      b.textContent = 'Select and copy it by hand';
      const code = b.parentElement?.querySelector('code');       // select the text so Ctrl+C works
      if (code) { const range = doc.createRange(); range.selectNodeContents(code); const sel = globalThis.getSelection?.(); sel?.removeAllRanges(); sel?.addRange(range); }
    }
    resets.set(b, setTimeout(() => { b.textContent = 'Copy'; }, 1800));
  }
  for (const b of card.querySelectorAll('[data-copy]')) b.addEventListener('click', () => copy(b.dataset.copy, b));

  function setFallback(appRoot) {
    const cmd = fallbackCommand(appRoot);
    els.fallback.textContent = '';
    if (!cmd) { els.fallback.hidden = true; return; }
    els.fallback.hidden = false;
    const row = el('div', 'acc-cmd');
    const c = el('code', null, cmd); c.setAttribute('aria-label', 'Command when argent is not installed');
    const cb = el('button', null, 'Copy'); cb.type = 'button'; cb.setAttribute('aria-label', 'Copy the command for when argent is not installed');
    cb.addEventListener('click', () => copy(cmd, cb));
    row.append(el('span', null, 'Not installed'), c, cb);
    els.fallback.append(el('p', 'ns-sub', 'If the argent command is not installed, run this instead:'), row);
  }

  function showFolders(list) {
    els.recent.textContent = '';
    if (!list.length) { els.note.textContent = 'No recent folders found. Use the command below.'; return; }
    els.note.textContent = 'Recent folders. Pick one to add it and start its Handler:';
    for (const e of list) {
      const li = el('li'), b = el('button'); b.type = 'button';
      b.append(el('span', 'rs-name', e.name), el('span', 'rs-meta', [e.folder, e.ago, e.live ? 'running' : e.open ? 'already added' : ''].filter(Boolean).join(' · ')));
      b.title = e.folder;
      b.setAttribute('aria-label', `${e.name}, ${e.folder}${e.ago ? `, ${e.ago}` : ''}${e.live ? ', running' : e.open ? ', already added' : ''}`);
      b.addEventListener('click', () => pick(e.folder));
      li.append(b); els.recent.append(li);
    }
  }

  async function pick(folder) {
    close(true);
    const r = await add(folder);
    if (r?.error) toast(r.error === 'not a directory' ? 'That folder is gone.' : r.error);
    else onAdded();
  }

  async function load() {
    const my = ++epoch;
    els.note.textContent = 'Loading recent folders…';
    els.recent.textContent = '';
    let r;
    try { r = await api.recentFolders(); }
    catch (err) { if (my !== epoch) return; els.note.textContent = 'Could not load recent folders. Use the command below.'; onError(err); return; }
    if (my !== epoch || !open) return;
    setFallback(r.appRoot);
    showFolders(folderEntries({ folders: r.folders, tabs: tabs(), now: Date.now() }));
    if (doc.activeElement === els.close) els.recent.querySelector('button')?.focus();   // never pull focus away from where the user already went
  }

  function setOpen(on) {
    if (on === open) return;
    open = on;
    overlay.hidden = !on;
    if (on) {
      els.form.hidden = true; els.typedBtn.hidden = false; els.error.textContent = ''; els.input.value = '';
      els.close.focus();
      load();
    } else epoch++;
  }
  function close(skipFocus) {
    if (!open) return;
    setOpen(false);
    if (!skipFocus) returnFocus()?.focus?.();
  }

  els.close.addEventListener('click', () => close());
  overlay.addEventListener('click', (ev) => { if (ev.target === overlay) close(); });
  // Capture phase: Esc closes this pop-up first and goes no further (the room's own Esc handler never sees it).
  addEventListener('keydown', (ev) => {
    if (ev.key !== 'Escape' || !open || ev.isComposing) return;
    ev.preventDefault(); ev.stopPropagation(); close();
  }, true);
  trapTab(card, () => open);

  els.typedBtn.addEventListener('click', () => { els.typedBtn.hidden = true; els.form.hidden = false; els.input.focus(); });
  els.form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const path = els.input.value.trim();
    if (!path) return;
    els.go.disabled = true; els.error.textContent = '';
    const r = await add(path);
    els.go.disabled = false;
    if (r?.ok) { close(true); onAdded(); return; }
    els.error.textContent = r?.error === 'not a directory' ? 'That path is not a folder on this machine.' : String(r?.error ?? 'Could not add that folder.');
    els.input.focus();
  });

  return { isOpen: () => open, open: () => setOpen(true), close };
}
