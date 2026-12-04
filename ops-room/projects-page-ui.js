// The project list on the Projects page. Every node is built with createElement and textContent: the Dossier's text is
// untrusted DATA. A link is only made for a project id that passes the router's own check. Redrawn only when it changes.
import { projectHash, isProjectId } from './nav-state.js';
import { notices } from './report-state.js';
import { projectRows, listNotes, progressText } from './project-pages-state.js';

const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };

export function mountProjectsPage($) {
  let sig = '';
  function card(row) {
    const li = el('li', `pj-card${row.isBlocked ? ' blocked' : ''}`);
    const name = el('h3', 'pj-name');
    if (isProjectId(row.id)) {
      const a = el('a', 'pj-link', row.id);
      a.href = projectHash(row.id);
      a.dataset.key = `pj:${row.id}`;
      name.append(a);
    } else name.textContent = row.id;
    const facts = el('dl', 'mb-facts');
    for (const [k, v] of [['Current phase', row.phase], ['Active mission', row.mission], ['Blocked', row.blocked]]) {
      facts.append(el('dt', null, k), el('dd', k === 'Blocked' && row.isBlocked ? 'pj-hot' : null, v));
    }
    li.append(name);
    if (row.progress) {
      const bar = el('progress', 'rp-progress');
      bar.max = row.progress.total; bar.value = row.progress.done;
      bar.setAttribute('aria-label', `${row.id}: ${progressText(row.progress)}`);
      li.append(bar);
    }
    li.append(el('p', 'rp-sub', progressText(row.progress)), facts);
    return li;
  }

  return {
    render(feed) {
      const rows = projectRows(feed);
      const state = notices({ wireLive: true, feed });
      const notes = listNotes(feed);
      const next = JSON.stringify([rows, state, notes]);
      if (next === sig) return;
      sig = next;
      const stateBox = $('pj-state');
      stateBox.textContent = state.join(' ');
      stateBox.hidden = !state.length;
      const notesBox = $('pj-notes');
      notesBox.hidden = !notes.length;
      const ul = el('ul', 'mb-lines mb-warnlist');
      for (const n of notes) ul.append(el('li', null, n));
      notesBox.replaceChildren(el('h3', 'mb-h', `Skipped or unreadable dossier files (${notes.length})`), ul);
      const list = $('pj-list');
      const focused = list.contains(document.activeElement) ? document.activeElement.dataset?.key : null;
      list.replaceChildren(...(rows ?? []).map(card));
      if (focused) [...list.querySelectorAll('[data-key]')].find((n) => n.dataset.key === focused)?.focus();
    },
  };
}
