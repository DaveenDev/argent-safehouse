// The Briefing pop-up (ARG-083; was the Briefing side tab). command-ui.js fills #briefing as before; this file only opens and
// closes the dialog: it opens once per app load (main.js calls autoOpen() when the first briefing is in), and the header's
// Briefing button opens it again. Modal: focus moves in, Tab stays inside (dialog.js), Esc or Close closes, focus returns.
import { trapTab } from './dialog.js';

/** The boss is typing in this element: a text field, a select, an editable region or a terminal (xterm's textarea). */
export function typing(el) {
  if (!el || typeof el.closest !== 'function') return false;
  if (el.closest('.xterm, [contenteditable=""], [contenteditable="true"]')) return true;
  const tag = String(el.tagName ?? '').toLowerCase();
  if (tag === 'textarea' || tag === 'select') return true;
  if (tag !== 'input') return false;
  return !['button', 'checkbox', 'radio', 'submit', 'reset', 'range', 'color', 'file', 'image'].includes(String(el.type ?? 'text').toLowerCase());
}

export function mountBriefingDialog(doc = document) {
  const $ = (id) => doc.getElementById(id);
  const overlay = $('briefing-dlg'), card = $('briefing-card'), closeBtn = $('briefing-close'), btn = $('brief-open');
  if (!overlay || !card) return { open() {}, close() {}, isOpen: () => false, autoOpen() {} };
  let open = false, opener = null, autoDone = false, waitingForField = false;
  // The page behind the dialog (ARG-083 review): inert while it is open, so neither the pointer nor assistive tech reaches it.
  const behind = [doc.getElementById('main'), doc.querySelector('header.bar')].filter(Boolean);
  const setBehind = (on) => { for (const n of behind) n.toggleAttribute('inert', on); };

  function show(from) {
    if (open) return;
    open = true; overlay.hidden = false; autoDone = true;   // any opening counts as this load's once
    opener = from ?? doc.activeElement;
    setBehind(true);
    btn?.setAttribute('aria-expanded', 'true');
    closeBtn.focus();
  }
  function hide() {
    if (!open) return;
    open = false; overlay.hidden = true;
    setBehind(false);                         // before focus goes back: an inert opener cannot take focus
    btn?.setAttribute('aria-expanded', 'false');
    const back = opener?.isConnected && opener !== doc.body ? opener : null;
    opener = null;
    if (back) back.focus?.();
    else doc.getElementById('main')?.focus?.({ preventScroll: true });
  }

  btn?.addEventListener('click', () => (open ? hide() : show(btn)));
  closeBtn.addEventListener('click', hide);
  overlay.addEventListener('mousedown', (ev) => { if (ev.target === overlay) hide(); });   // a click on the backdrop closes
  // Capture phase, so Esc closes this pop-up before main.js's own Esc handler (which leaves the Tactical room) sees it.
  doc.defaultView?.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Escape' || !open || ev.isComposing) return;
    ev.preventDefault(); ev.stopPropagation(); hide();
  }, true);
  trapTab(card, () => open);

  return {
    open: (from) => show(from),
    close: hide,
    isOpen: () => open,
    /** Once per app load (page load or app start), never again on tab switches or re-renders. While the boss is typing (a text
     *  field or a terminal has focus) it waits, and opens once focus leaves the field for something that is not a field. */
    autoOpen() {
      if (autoDone || waitingForField) return;
      if (!typing(doc.activeElement)) { autoDone = true; show(null); return; }
      waitingForField = true;
      const later = () => setTimeout(() => {          // after focusout, activeElement settles on the next element
        if (!autoDone && typing(doc.activeElement)) return;    // moved to another field: keep waiting
        doc.removeEventListener('focusout', later, true);
        if (autoDone) { waitingForField = false; return; }   // the boss opened it by hand meanwhile: that was the once
        autoDone = true; waitingForField = false;
        if (!open) show(null);
      }, 0);
      doc.addEventListener('focusout', later, true);
    },
  };
}
