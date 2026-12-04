// Kanban board DOM: New Missions, Deployed, Needs Clearance, Reported back, Completed.
// Cards come from tactical-kanban.js and move on their own. Every card is a real button (Tab, Enter to expand into the
// detail card). Columns scroll horizontally inside the board on narrow screens. Text is set with textContent only.
import { COLUMNS, STATUS_LABEL, formatElapsed, cardText } from './tactical-kanban.js';
import { shortId } from './a11y.js';

const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };

export function mountKanban($, { kanban, detail, onChange, onCopyId, onTodoRemove, getScope }) {
  const root = $('kanban'), cols = $('kanban-cols'), scopeEl = $('kanban-scope'), cueEl = $('kanban-elsewhere');
  let open = false, sig = '', nextFocus = null;
  const times = new Map();     // card id -> <time>
  const descs = new Map();     // card id -> { desc, main }: the text and the button label change while the card stays
  const label = (c, text) => `${c.name}, ${c.title}, ${STATUS_LABEL[c.status]}${text.kind === 'brief' ? `, ${text.text}` : ''}. Open details`;
  const paint = ({ desc, main }, c) => {
    const d = cardText(c);
    if (desc.textContent !== d.text) { desc.textContent = d.text; desc.className = d.kind === 'brief' ? 'kc-desc' : 'kc-desc faint'; }
    const l = label(c, d);
    if (main.getAttribute('aria-label') !== l) main.setAttribute('aria-label', l);   // a brief that arrives later is read out too
  };

  // A to-do item (handler-todo.json): plain text, a "To-do" badge and a remove button. Not a mission, so no detail card.
  function todoCard(c) {
    const li = el('li', `kcard todo ${c.status}`);
    const body = el('div', 'kc-main kc-todo');
    const top = el('span', 'kc-top');
    top.append(el('span', 'kc-badge', c.badge ?? 'To-do'));      // "To-do", "To-do · CLI" or "To-do · file": where it came from
    const desc = el('span', 'kc-desc', c.desc); desc.title = c.desc;
    body.append(top, desc, el('span', `chip ${c.status}`, STATUS_LABEL[c.status]));
    const rm = el('button', 'kc-remove', '×');
    rm.type = 'button'; rm.dataset.key = `${c.id}:rm`;
    rm.setAttribute('aria-label', `Remove to-do: ${c.desc.length > 60 ? `${c.desc.slice(0, 59)}…` : c.desc}`);
    rm.addEventListener('click', () => {
      const sib = li.nextElementSibling?.querySelector('.kc-remove') ?? li.previousElementSibling?.querySelector('.kc-remove');
      nextFocus = sib?.dataset.key ?? null;              // the card is about to vanish: keep the keyboard on a neighbour
      onTodoRemove?.(c.todoId);
    });
    li.append(body, rm);
    return li;
  }

  function build(by, now) {
    const focusKey = nextFocus ?? document.activeElement?.dataset?.key;
    nextFocus = null;
    times.clear(); descs.clear();
    cols.replaceChildren(...COLUMNS.map((col) => {
      const sec = el('section', `kb-col ${col.id}`);
      sec.setAttribute('aria-label', `${col.label}, ${by[col.id].length}`);
      const head = el('h3', null, col.label);
      head.append(el('span', 'count', String(by[col.id].length)));
      const ul = el('ul', 'kb-list');
      for (const c of by[col.id]) {
        if (c.kind === 'todo') { ul.append(todoCard(c)); continue; }
        const li = el('li', `kcard ${c.status}`);
        const main = el('button', 'kc-main');
        main.type = 'button'; main.dataset.key = `${c.id}:main`;
        const top = el('span', 'kc-top');
        top.append(el('b', null, c.name), el('span', 'kc-title', c.title));
        const time = el('time', 'kc-time', formatElapsed((c.reportedAt ?? c.deployedAt ?? now) - c.startedAt));
        times.set(c.id, time);
        const desc = el('span', 'kc-desc'); const parts = { desc, main }; paint(parts, c); descs.set(c.id, parts);
        main.append(top, desc, el('span', 'kc-proj', c.project ?? shortId(c.session)));
        const foot = el('span', 'kc-foot');
        foot.append(el('span', `chip ${c.status}`, STATUS_LABEL[c.status]), time);
        main.append(foot);
        main.addEventListener('click', () => detail.showCard(c.id, main));
        li.append(main);
        if (c.session) {
          const sid = el('button', 'kc-sid', shortId(c.session));   // a button of its own: the card is already a button
          sid.type = 'button'; sid.dataset.key = `${c.id}:sid`;
          sid.title = `Copy session id: ${c.session}`;
          sid.setAttribute('aria-label', `Copy session id ${shortId(c.session)}`);   // starts with the action, contains the visible text
          sid.addEventListener('click', () => onCopyId?.(c.session, sid));
          li.append(sid);
        }
        if (c.status === 'reported') {
          const dep = el('button', 'kc-deploy', 'Dismiss');
          dep.type = 'button'; dep.dataset.key = `${c.id}:deploy`;
          dep.setAttribute('aria-label', `Dismiss ${c.name}`);
          dep.addEventListener('click', () => { kanban.deploy(c.id); onChange?.(); });
          li.append(dep);
        }
        ul.append(li);
      }
      if (!by[col.id].length) ul.append(el('li', 'kb-empty', 'Nothing here'));
      sec.append(head, ul);
      return sec;
    }));
    if (focusKey) cols.querySelector(`[data-key="${CSS.escape(focusKey)}"]`)?.focus();
  }

  function render(now = Date.now()) {
    if (!open) return;
    const scope = getScope?.() ?? null;                          // in the room with a project selected: that project's cards only
    const by = kanban.byColumn(scope?.filter);
    const shown = scope ? `Project: ${scope.name || 'none'}` : '';
    if (scopeEl && scopeEl.textContent !== shown) { scopeEl.textContent = shown; scopeEl.hidden = !shown; }
    const elsewhere = kanban.hiddenCount(scope?.filter, 'clearance');   // a pending Clearance of another project stays visible in the room
    const cue = elsewhere ? `${elsewhere} ${elsewhere === 1 ? 'needs' : 'need'} Clearance elsewhere` : '';
    if (cueEl && cueEl.textContent !== cue) { cueEl.textContent = cue; cueEl.hidden = !cue; }
    const key = COLUMNS.map((c) => `${c.id}:${by[c.id].map((x) => x.sig ?? x.id).join(',')}`).join('|');
    if (key !== sig) { sig = key; build(by, now); return; }
    for (const [id, t] of times) {                              // same cards: only the clocks move
      const c = kanban.get(id);
      if (c) t.textContent = formatElapsed((c.reportedAt ?? c.deployedAt ?? now) - c.startedAt);
    }
    for (const [id, parts] of descs) { const c = kanban.get(id); if (c) paint(parts, c); }
  }

  return {
    isOpen: () => open,
    setOpen(on) { open = on; root.hidden = !on; sig = ''; if (on) render(); },
    render,
  };
}
