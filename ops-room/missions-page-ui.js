// The mission list on the Missions page: every project's missions in four groups. Every node is built with createElement
// and textContent: mission text is untrusted DATA. A link is only made for ids that pass the router's own check.
import { missionHash } from './nav-state.js';
import { notices } from './report-state.js';
import { listNotes } from './project-pages-state.js';
import { groupMissions } from './mission-pages-state.js';
import { tone } from './mission-board-state.js';

const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };

export function mountMissionsPage($) {
  let sig = '';

  function row(r) {
    const li = el('li', 'ms-row');
    const top = el('p', 'ms-top');
    const hash = missionHash(r.project, r.id);
    const name = el(hash === '#missions' ? 'span' : 'a', 'pj-link ms-link', `${r.id}${r.slug ? ` (${r.slug})` : ''} ${r.title}`);
    if (hash !== '#missions') { name.href = hash; name.dataset.key = `ms:${r.project}:${r.id}`; }
    const chip = el('span', 'mb-chip', r.word);
    chip.dataset.tone = tone(r.status);
    top.append(name, chip);
    li.append(top, el('p', 'rp-sub', [r.project, r.progress ? `${r.progress.done} of ${r.progress.total} tasks done (${r.progress.percent}%)` : 'no tasks listed'].join(' · ')));
    if (r.progress) {
      const bar = el('progress', 'rp-progress');
      bar.max = r.progress.total; bar.value = r.progress.done;
      bar.setAttribute('aria-label', `${r.id}: ${r.progress.done} of ${r.progress.total} tasks done`);
      li.append(bar);
    }
    if (r.blockers) li.append(el('p', 'ms-held', `${r.blockers} open ${r.blockers === 1 ? 'blocker' : 'blockers'}`));
    if (r.next) li.append(el('p', 'ms-next', `Next: ${r.next}`));
    return li;
  }

  function group(g) {
    const s = el('section', `ms-group ms-${g.id}`);
    const h = el('h3', 'rp-h', `${g.title} (${g.rows.length})`);
    s.append(h);
    if (g.statuses.length) s.append(el('p', 'rp-sub', `Status ${g.statuses.join(' or ')}`));
    if (g.rows.length) {
      const ul = el('ul', 'ms-list');
      ul.append(...g.rows.map(row));
      s.append(ul);
    } else s.append(el('p', 'rp-empty', 'None.'));
    return s;
  }

  return {
    render(feed) {
      const groups = groupMissions(feed);
      const state = notices({ wireLive: true, feed });
      const notes = listNotes(feed);
      const next = JSON.stringify([groups, state, notes]);
      if (next === sig) return;
      sig = next;
      const stateBox = $('ms-state');
      stateBox.textContent = state.join(' ');
      stateBox.hidden = !state.length;
      const notesBox = $('ms-notes');
      notesBox.hidden = !notes.length;
      const ul = el('ul', 'mb-lines mb-warnlist');
      for (const n of notes) ul.append(el('li', null, n));
      notesBox.replaceChildren(el('h3', 'mb-h', `Skipped or unreadable dossier files (${notes.length})`), ul);
      const host = $('ms-groups');
      const focused = host.contains(document.activeElement) ? document.activeElement.dataset?.key : null;
      const any = groups?.some((g) => g.rows.length);
      host.replaceChildren(...(!groups ? [] : any ? groups.map(group) : [el('p', 'rp-empty', 'No project has a mission file yet.')]));
      if (focused) [...host.querySelectorAll('[data-key]')].find((n) => n.dataset.key === focused)?.focus();
    },
  };
}
