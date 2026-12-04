// Detail card for one agent or mission: full report text, Issues, Concerns, timeline, Deploy and Close.
// Shared by the Tactical room (click a chat bubble) and the Kanban board (expand a card).
// All text is untrusted and is set with textContent only.
import { describeCard } from './tactical-kanban.js';
import { trapTab } from './dialog.js';

const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
const hhmm = (t) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });

/** Detail for a seat that has no mission card (the Handler): its latest messages. `msgs` are ChatLog messages. */
export function agentDetail(info, msgs) {
  const last = msgs.at(-1);
  return {
    id: info.id, heading: info.name, subtitle: info.title, status: 'handler', statusLabel: '', meta: [],
    elapsed: '', hasReport: !!last, report: last ? last.text : 'No report text on the Wire', issues: [], concerns: [],
    timeline: msgs.map((m) => ({ at: m.at, text: m.text })), canDeploy: false,
  };
}

export function mountDetail($, { kanban, ops, onChange }) {
  const root = $('detail');
  const parts = {
    h: $('detail-h'), chip: $('detail-status'), meta: $('detail-meta'), report: $('detail-report'),
    issues: $('detail-issues'), concerns: $('detail-concerns'), timeline: $('detail-timeline'),
    deploy: $('detail-deploy'), close: $('detail-close'),
  };
  let current = null, opener = null;

  const fill = (ul, items, empty) => ul.replaceChildren(...(items.length ? items.map((t) => el('li', null, t)) : [el('li', 'none', empty)]));

  function show(vm, from = document.activeElement) {
    current = vm; opener = from;
    parts.h.textContent = `${vm.heading}${vm.subtitle ? ` · ${vm.subtitle}` : ''}`;
    parts.chip.textContent = vm.statusLabel ?? '';
    parts.chip.className = `chip ${vm.status}`;
    parts.chip.hidden = !vm.statusLabel;
    parts.meta.textContent = [...vm.meta, vm.elapsed && `elapsed ${vm.elapsed}`].filter(Boolean).join(' · ');
    parts.report.textContent = vm.report;
    parts.report.classList.toggle('none', !vm.hasReport);
    fill(parts.issues, vm.issues, 'None reported');
    fill(parts.concerns, vm.concerns, 'None reported');
    parts.timeline.replaceChildren(...(vm.timeline.length
      ? vm.timeline.map((t) => { const li = el('li'); li.append(el('time', null, hhmm(t.at)), document.createTextNode(` ${t.text}`)); return li; })
      : [el('li', 'none', 'No activity recorded')]));
    parts.deploy.hidden = !vm.canDeploy;
    root.hidden = false;
    parts.close.focus();
  }

  function hide() {
    if (root.hidden) return;
    root.hidden = true; current = null;
    // The Kanban board rebuilds its cards: if the opener was replaced, find its twin by data-key
    let back = opener;
    if (back && !back.isConnected && back.dataset?.key) back = document.querySelector(`[data-key="${CSS.escape(back.dataset.key)}"]`);
    if (back && document.contains(back) && !back.closest?.('[hidden]')) back.focus?.();
    opener = null;
  }

  parts.close.addEventListener('click', hide);
  parts.deploy.addEventListener('click', () => {
    if (current && kanban.deploy(current.id)) { hide(); onChange?.(); }
  });
  root.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); hide(); } });
  trapTab(root, () => !root.hidden);   // modal: Tab stays on the card

  return {
    show, hide,
    isOpen: () => !root.hidden,
    showCard(id, from) { const c = kanban.get(id); if (c) show(describeCard(c, ops.log), from); },
    /** Re-read the open card (the report may have arrived since). */
    refresh() { if (current && kanban.get(current.id)) show(describeCard(kanban.get(current.id), ops.log), opener); },
  };
}
