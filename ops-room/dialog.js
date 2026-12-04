// Keeps Tab inside an open dialog (simple trap). All dialogs share one document-level listener and one stack:
// the most recently registered dialog that is open AND holds the focus traps Tab. Focus elsewhere (the Tactical composer,
// another dialog) is left alone, so two open dialogs never fight over focus.
import { nextFocusIndex } from './a11y.js';

const FOCUSABLE = 'button, input, select, textarea, a[href], [tabindex]';
const stack = [];          // { root, isOpen, contains }, in registration order
let installed = false;

/** Pure: the dialog that should trap Tab for the node holding focus, or null. `list` is ordered oldest to newest. */
export function pickTrap(list, active) {
  for (let i = list.length - 1; i >= 0; i--) if (list[i].isOpen() && list[i].contains(active)) return list[i];
  return null;
}

function focusables(root) {
  return [...root.querySelectorAll(FOCUSABLE)].filter((n) => !n.disabled && n.tabIndex >= 0 && n.getClientRects().length > 0);
}

function onKeydown(ev) {
  if (ev.key !== 'Tab' || ev.defaultPrevented || ev.ctrlKey || ev.altKey || ev.metaKey) return;
  const d = pickTrap(stack, document.activeElement);
  if (!d) return;
  const items = focusables(d.root);
  if (!items.length) { ev.preventDefault(); return; }
  const to = nextFocusIndex(items.length, items.indexOf(document.activeElement), ev.shiftKey);
  if (to != null) { ev.preventDefault(); items[to].focus(); }
}

export function trapTab(root, isOpen) {
  stack.push({ root, isOpen, contains: (n) => !!n && root.contains(n) });
  if (!installed) { installed = true; document.addEventListener('keydown', onKeydown); }
}
