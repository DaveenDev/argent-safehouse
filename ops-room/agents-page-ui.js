// The agent cards on the Agents page. Every node is built with createElement and textContent: mission, report and Wire
// text is untrusted DATA. A card is short: portrait, persona name, "Codename · Role", status and "In N missions". That
// summary opens the agent's detail pop-up: each mission it is in (its current task and latest checkpoint lines), then
// what the card used to hold (live sessions, latest report, technical activity, closed until opened and kept as left
// across redraws). The pop-up follows the Accounts dialog pattern: aria-modal, Tab trapped (dialog.js), Esc closes,
// focus goes back to the summary that opened it. The Roster and the team controls under the cards are the Command
// page's own nodes (main.js moves them here).
import { missionHash } from './nav-state.js';
import { notices } from './report-state.js';
import { agentRows } from './mission-pages-state.js';
import { portrait } from './personas.js';
import { trapTab } from './dialog.js';

const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
const hhmm = (t) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });

/** onReport(cardId, opener) shows a full operative report. */
export function mountAgentsPage($, { onReport } = {}) {
  let sig = '';
  const openLogs = new Set();

  const missionLink = (project, id, key) => {
    const hash = missionHash(project, id);
    if (hash === '#missions') return el('span', null, id);
    const a = el('a', 'ag-link', id);
    a.href = hash; a.dataset.key = key;
    a.setAttribute('aria-label', `Open mission ${id} of ${project}`);
    return a;
  };
  const part = (title, ...kids) => { const s = el('section', 'ag-part'); s.append(el('h3', 'ns-h', title), ...kids); return s; };
  const items = (list, make, tag = 'ul', cls = 'ag-lines') => { const ul = el(tag, cls); ul.append(...list.map(make)); return ul; };
  const none = (text) => el('p', 'rp-empty', text);
  const keyed = (root) => (root.querySelectorAll ? [...root.querySelectorAll('[data-key]')] : []);
  const missionCount = (n) => (n ? `In ${n} ${n === 1 ? 'mission' : 'missions'}` : 'In no missions');

  let rows = [], read = false;
  let openKey = null;                           // the agent whose pop-up is open, or null
  let dlg = null;                               // the pop-up's nodes, built on first open

  /** The summary button of one card, found again after a redraw (the list is rebuilt). */
  const summaryOf = (key) => keyed($('ag-list')).find((n) => n.dataset.key === `ag:${key}:sum`) ?? null;

  function card(a) {
    const li = el('li', `ag-card ${a.status.id}`);
    li.setAttribute('aria-label', `${a.shownName}${a.line ? `, ${a.line}` : ''}, ${a.status.text}`);
    const who = el('div', 'ag-who');
    const top = el('div', 'ag-top');
    top.append(el('h3', 'ag-name', a.shownName), el('p', `ag-status ${a.status.id}`, a.status.text));
    who.append(top);
    if (a.line) who.append(el('p', 'ag-line', a.line));
    const sum = el('button', 'ag-sum', missionCount(a.inMissions.length));
    sum.type = 'button'; sum.dataset.key = `ag:${a.key}:sum`;
    sum.setAttribute('aria-haspopup', 'dialog');
    sum.setAttribute('aria-label', `${missionCount(a.inMissions.length)}: open the missions, tasks and reports of ${a.shownName}`);
    sum.addEventListener('click', () => openDetail(a.key));
    who.append(sum);
    li.append(portrait(a.key, { size: 56, cls: 'ag-portrait' }), who);
    return li;
  }

  // ---- the detail pop-up --------------------------------------------------------------------------------------------------

  function missionItem(a, m) {
    const li = el('li', 'ag-mission');
    const head = el('p', 'ag-mhead');
    const link = missionLink(m.project, m.id, `ag:${a.key}:m:${m.project}:${m.id}`);
    if (link.tagName === 'A') link.addEventListener('click', () => closeDetail(true));   // the link leaves this page
    head.append(link, el('span', 'ag-mtitle', ` ${m.title}`));
    li.append(head, el('p', 'ag-meta', `${m.project} · ${m.word}${m.owner ? ' · owner' : ''}`));
    if (!m.read) {
      li.append(none('The mission file has not been read yet: its task and reports are not known.'));
      return li;
    }
    const task = el('p', 'ag-task');
    if (m.task) {
      const label = m.task.mine ? 'Current task' : `Mission's next task${m.task.owner ? ` (${m.task.owner})` : ''}`;
      task.append(el('b', null, `${label}: `), el('span', null, `${m.task.id ? `${m.task.id} · ` : ''}${m.task.title || '(no title)'}`), el('span', 'ag-meta', ` (${m.task.word})`));
    } else task.append(el('b', null, 'Current task: '), el('span', null, 'no open task in the mission file.'));
    li.append(task);
    const lines = m.log.length ? m.log : m.last;
    li.append(el('h4', 'ag-sub', m.log.length ? 'Latest reports (Checkpoint log, newest first)' : 'Latest report (Last checkpoint)'),
      lines.length ? items(lines, (t) => el('li', null, t), 'ol') : none('No checkpoint is recorded.'));
    return li;
  }

  function sections(a) {
    const out = [];
    out.push(part(`Missions (${a.inMissions.length})`, a.inMissions.length
      ? items(a.inMissions, (m) => missionItem(a, m), 'ul', 'ag-missions')
      : none(read ? `No open mission file names ${a.shownName} as owner or task owner.` : 'The mission files have not been read yet.')));

    out.push(part('Live on the Wire', a.live.length ? items(a.live, (l) => {
      const row = el('li', null, `${l.demo ? 'DEMO · ' : ''}${l.text}`);
      if (l.brief) row.append(el('span', 'ag-brief', `Brief: ${l.brief}`));
      return row;
    }) : none(a.status.id === 'unknown' ? 'Unknown while the Wire is offline.' : 'No live session of this agent.')));

    if (a.report) {
      const text = el('p', 'ag-report', a.report.text);
      const more = el('button', 'rp-go', 'Show report');
      more.type = 'button'; more.dataset.key = `ag:${a.key}:report`;
      more.setAttribute('aria-label', `Show the full report of ${a.shownName}`);
      more.addEventListener('click', () => { const card = a.report.card; closeDetail(true); onReport?.(card, summaryOf(a.key)); });
      out.push(part(`Latest Wire report${a.report.demo ? ' (demo)' : ''}${a.report.project ? `, ${a.report.project}` : ''}`, text, more));
    } else out.push(part('Latest Wire report', none('No report on the Wire.')));

    const log = el('details', 'mb-log ag-log');
    log.open = openLogs.has(a.key);
    const summary = el('summary', null, `Technical activity (${a.activity.length} ${a.activity.length === 1 ? 'event' : 'events'})`);
    summary.dataset.key = `ag:${a.key}:log`;
    log.append(summary, a.activity.length ? items(a.activity, (l) => {
      const row = el('li');
      row.append(el('time', 'ag-time', hhmm(l.at)), el('span', null, l.text));
      return row;
    }) : none('Nothing among the latest Wire events.'));
    log.addEventListener('toggle', () => { if (log.open) openLogs.add(a.key); else openLogs.delete(a.key); });
    out.push(log);
    return out;
  }

  function ensureDialog() {
    if (dlg) return dlg;
    const overlay = el('div', 'ns-overlay ag-overlay');
    overlay.hidden = true;
    const box = el('div', 'ns-card ag-dialog');
    box.setAttribute('role', 'dialog'); box.setAttribute('aria-modal', 'true'); box.setAttribute('aria-labelledby', 'ag-detail-h');
    const head = el('header', 'acc-head ag-dhead');
    const pic = el('span', 'ag-dpic');
    const titles = el('div', 'ag-who');
    const h = el('h2', 'ag-name'); h.id = 'ag-detail-h';
    const line = el('p', 'ag-line');
    titles.append(h, line);
    const close = el('button', 'acc-close', 'Close');
    close.type = 'button'; close.dataset.key = 'ag:close';
    head.append(pic, titles, close);
    const body = el('div', 'ns-body ag-dbody');
    box.append(head, body);
    overlay.append(box);
    close.addEventListener('click', () => closeDetail());
    overlay.addEventListener('click', (ev) => { if (ev.target === overlay) closeDetail(); });
    // Capture phase: Esc closes this pop-up first and goes no further.
    document.addEventListener('keydown', (ev) => {
      if (ev.key !== 'Escape' || openKey === null || ev.isComposing) return;
      ev.preventDefault(); ev.stopPropagation(); closeDetail();
    }, true);
    trapTab(box, () => openKey !== null);
    document.body.append(overlay);
    dlg = { overlay, box, h, line, pic, body, close };
    return dlg;
  }

  function paintDetail(a) {
    const d = ensureDialog();
    const focused = d.body.contains(document.activeElement) ? document.activeElement.dataset?.key : null;
    d.h.textContent = a.shownName;
    d.line.textContent = a.line; d.line.hidden = !a.line;
    d.pic.replaceChildren(portrait(a.key, { size: 48, cls: 'ag-portrait' }));
    d.body.replaceChildren(...sections(a));
    if (focused) keyed(d.body).find((n) => n.dataset.key === focused)?.focus();
  }

  function openDetail(key) {
    const a = rows.find((r) => r.key === key);
    if (!a) return;
    openKey = key;
    paintDetail(a);
    dlg.overlay.hidden = false;
    dlg.close.focus();
  }

  /** skipFocus: the boss is going somewhere else (a mission link, a report), so focus is not pulled back to the card. */
  function closeDetail(skipFocus = false) {
    if (openKey === null) return;
    const key = openKey;
    openKey = null;
    dlg.overlay.hidden = true;
    if (!skipFocus) summaryOf(key)?.focus();
  }

  return {
    /** input: what agentRows takes. */
    render(input) {
      const next = agentRows(input);
      const state = notices({ wireLive: input.wireLive, feed: input.feed });
      const skipped = input.feed?.detailsSkipped ?? 0;
      if (skipped) state.push(`${skipped} open mission ${skipped === 1 ? 'file was' : 'files were'} not read for task owners.`);
      const isRead = !!input.feed?.details;
      const s = JSON.stringify([next, state, isRead]);
      if (s === sig) return;
      sig = s; rows = next; read = isRead;
      const stateBox = $('ag-state');
      stateBox.textContent = state.join(' ');
      stateBox.hidden = !state.length;
      const host = $('ag-list');
      const focused = host.contains(document.activeElement) ? document.activeElement.dataset?.key : null;
      host.replaceChildren(...rows.map((a) => card(a)));
      if (focused) keyed(host).find((n) => n.dataset.key === focused)?.focus();
      if (openKey !== null) {
        const a = rows.find((r) => r.key === openKey);
        if (a) paintDetail(a); else closeDetail(true);
      }
    },
    /** For tests and the page: the key of the open pop-up, or null. */
    openAgent: () => openKey,
  };
}
