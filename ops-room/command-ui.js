// The human-first part of Command: the Briefing pop-up's content (ARG-083), and on the map the counts chip strip and the report notice (both were
// in a report panel under the office until ARG-075). It also fills the Inbox page's action list. Everything shown comes from report-state.js; its text
// holds board, mission and agent report content, which is untrusted DATA: every node is built with createElement and
// textContent, and nothing in that text starts an action. A region is redrawn only when its content changed, and keyboard
// focus is kept by data-key.
import { WHY_TEXT } from './report-state.js';
import { needText } from './nav-state.js';

const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
const MARK = { done: '✓', current: '●', blocked: '!', todo: '○' };
const ANSWER = { yes: 'yes', no: 'no', unknown: 'unknown' };
export const ACTION_LABEL = { agent: 'Show agent', issues: 'Open in Comms Hub', board: 'Open Mission Board', mission: 'Open mission', report: 'Show report' };
const INBOX_GROUPS = [
  ['action', 'Action required', 'Nothing to act on'],
  ['decision', 'Decision', 'No recorded blocker names you'],
];   // what needs nothing from the boss (reports, completed and other blockers) is on the Missions page

const lines = (items, cls = 'rp-lines') => { const ul = el('ul', cls); for (const t of items) ul.append(el('li', null, t)); return ul; };
const section = (title, ...kids) => { const s = el('section', 'rp-section'); s.append(el('h3', 'rp-h', title), ...kids); return s; };

/**
 * `doc` ids used: briefing, brief-why, brief-project, counts, dock-notice, inbox-actions, need-link.
 * onAction(item) handles an Action required button; onPick(projectIdOrNull) the briefing's project choice.
 */
export function mountCommand($, { onAction, onPick, getPick = () => null } = {}) {
  const sigs = new Map();
  const changed = (id, value) => { const s = JSON.stringify(value); if (sigs.get(id) === s) return false; sigs.set(id, s); return true; };
  /** Replace a region's content, keeping focus on the same data-key. */
  const swap = (host, kids) => {
    const focused = host.contains(document.activeElement) ? document.activeElement.dataset?.key : null;
    host.replaceChildren(...kids);
    if (focused) [...host.querySelectorAll('[data-key]')].find((n) => n.dataset.key === focused)?.focus();
  };

  const picker = $('brief-project');
  picker.addEventListener('change', () => onPick?.(picker.value || null));

  function paintPicker(projects, why) {
    const pick = getPick() ?? '';
    if (!changed('picker', [projects?.map((p) => p.id), pick, why])) return;
    const auto = el('option', null, 'Follow automatically');
    auto.value = '';
    picker.replaceChildren(auto, ...(projects ?? []).map((p) => { const o = el('option', null, p.id); o.value = p.id; return o; }));
    picker.value = (projects ?? []).some((p) => p.id === pick) ? pick : '';
    $('brief-why').textContent = why ? `Shown because: ${WHY_TEXT[why]}.` : '';
  }

  function briefing(b, notes) {
    if (!changed('briefing', [b, notes])) return;
    const kids = [];
    if (notes.length) kids.push(lines(notes, 'rp-notice'));
    const head = el('div', 'rp-head');
    if (b.project) head.append(el('p', 'rp-project', `${b.project.id}${b.mission ? ` · ${b.mission.id}` : ''}`));
    if (b.mission) {
      head.append(el('h2', 'rp-title', b.mission.title));
      if (b.progress) {
        const bar = el('progress', 'rp-progress');
        bar.max = b.progress.total; bar.value = b.progress.done;
        const said = `${b.progress.done} of ${b.progress.total} tasks marked done (${b.progress.percent}%)`;
        bar.setAttribute('aria-label', said);
        head.append(bar, el('p', 'rp-sub', said));
      } else head.append(el('p', 'rp-sub', 'No tasks in the mission file, so no progress figure.'));
    } else head.append(el('p', 'rp-sub', b.missionNote));
    kids.push(head);
    if (b.steps.length) {
      const ol = el('ol', 'rp-steps');
      ol.setAttribute('aria-label', 'Mission tasks');
      for (const s of b.steps) {
        const li = el('li', `rp-step ${s.mark}`);
        if (s.current) li.setAttribute('aria-current', 'step');
        const mark = el('span', 'rp-mark', MARK[s.mark]);
        mark.setAttribute('aria-hidden', 'true');
        const text = el('span', 'rp-step-text', s.title);
        text.title = `${s.id}: ${s.title}`;
        li.append(mark, text, el('span', 'rp-step-state', s.word.toLowerCase()));
        ol.append(li);
      }
      kids.push(ol);
    }
    const asked = (title, a) => {
      const verdict = el('p', 'rp-answer', a.text);
      verdict.dataset.answer = ANSWER[a.answer] ?? 'unknown';
      return section(title, verdict, ...(a.items.length ? [lines(a.items)] : []));
    };
    kids.push(
      section('What happened', lines(b.happened)),
      section('Current state', lines(b.now)),
      asked('Blocked?', b.blocked),
      asked('Do you need to decide?', b.decision),
      section('Next', lines(b.next)),
    );
    swap($('briefing'), kids);
  }

  function counts(c, working) {
    if (!changed('counts', [c, working])) return;
    const rows = [
      [c?.active, 'active'], [c?.waiting, 'waiting'], [c?.blocked, 'blocked'], [c?.completed, 'completed'], [working, 'agents working'],
    ];
    // chips on the map (ARG-075): the short word shows, "missions" is there for screen readers and in the tooltip
    $('counts').replaceChildren(...rows.map(([n, label], i) => {
      const li = el('li', `count-${label.split(' ')[0]}${i === 2 && n > 0 ? ' hot' : ''}`);
      const num = n == null ? '–' : String(n);
      li.title = `${num} ${i < 4 ? `${label} missions` : label}`;
      li.append(el('b', null, num), el('span', null, label));
      if (i < 4) li.append(el('span', 'sr-only', ' missions'));
      return li;
    }));
    if (c?.incomplete) $('counts').append(el('li', 'count-partial', 'Partial counts: some missions could not be read'));
  }

  function actionList(items, prefix) {
    const ul = el('ul', 'rp-cards');
    for (const a of items) {
      const li = el('li', `rp-card ${a.kind}`);
      const text = el('p', 'rp-card-text', a.text);
      text.title = a.text;
      const go = el('button', 'rp-go', ACTION_LABEL[a.go]);
      go.type = 'button'; go.dataset.key = `${prefix}:${a.key}`;
      go.setAttribute('aria-label', `${ACTION_LABEL[a.go]}: ${a.text.slice(0, 80)}`);
      go.addEventListener('click', () => onAction?.(a));
      li.append(el('span', 'rp-kind', `${a.demo ? 'Demo, ' : ''}${a.label}`), text, go);
      ul.append(li);
    }
    return ul;
  }

  function actions(items) {
    if (!changed('actions', items.length)) return;
    const need = needText(items.length);   // the list itself is the Inbox page; only the narrow-screen link to it stays here
    $('need-link').textContent = need;
    $('need-link').hidden = !need;
  }

  /** The Inbox page: the same Action required items, split in two, then what needs nothing from the boss. */
  function inbox(groups, known, notes) {
    if (!changed('inbox', [groups, known, notes])) return;
    const kids = notes.length ? [lines(notes, 'rp-notice')] : [];
    if (!known) kids.push(el('p', 'rp-notice rp-unknown', 'Not everything could be read, so something that needs you may be missing.'));
    for (const [id, title, none] of INBOX_GROUPS) {
      const items = groups[id];
      const s = el('section', `ib-group ib-${id}`);
      s.append(el('h3', 'rp-h', `${title} (${!items.length && !known ? 'not read' : items.length})`), items.length ? actionList(items, `inbox:${id}`) : el('p', 'rp-empty', `${none}${known ? '' : ', as far as could be read'}.`));
      kids.push(s);
    }
    swap($('inbox-actions'), kids);
  }

  return {
    render(report, { projects = null, why = null } = {}) {
      paintPicker(projects, why);
      briefing(report.briefing, report.notices);
      counts(report.counts, report.working);
      actions(report.actions, report.actionsKnown);
      inbox(report.inbox, report.actionsKnown, report.notices);
      const note = report.notices.join(' ');
      if ($('dock-notice').textContent !== note) $('dock-notice').textContent = note;   // a live region: write only on change
      $('dock-notice').hidden = !note;
    },
  };
}
