// "Add agent" control shared by the Tactical room and the Office room: a small button, a window that explains every agent
// (what it does, whether it can change code), a free-text codename field with helper text, and a chip (with an x) for every
// agent added by hand. The same Team object drives both. All text via textContent.
import { DEFAULT_TEAM, KNOWN_CODENAMES, LATER_CODENAMES, infoOf, accessLabel, describe } from './team.js';
import { nameWithRole } from './personas.js';

const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
let uid = 0;

export function mountTeamControl(host, team) {
  const id = `team-pop-${++uid}`;
  host.classList.add('team-ctl');
  const btn = el('button', 'team-add', '+ Agent');
  btn.type = 'button'; btn.setAttribute('aria-haspopup', 'dialog'); btn.setAttribute('aria-expanded', 'false'); btn.setAttribute('aria-controls', id);
  btn.title = 'Add an agent to the team: see what each one does';
  const pop = el('div', 'team-pop'); pop.id = id; pop.hidden = true;
  pop.setAttribute('role', 'dialog'); pop.setAttribute('aria-label', 'Add an agent to the team');
  const chips = el('span', 'team-chips');
  host.replaceChildren(btn, pop, chips);

  const input = el('input'); input.type = 'text'; input.maxLength = 32; input.placeholder = 'custom-codename';
  input.id = `${id}-input`; input.setAttribute('aria-describedby', `${id}-help`);
  input.setAttribute('aria-label', 'Custom codename');
  const err = el('p', 'team-err'); err.setAttribute('role', 'status');
  const addBtn = el('button', null, 'Add'); addBtn.type = 'button';
  const custom = el('div', 'team-custom'); custom.append(input, addBtn);
  const help = el('p', 'team-help', 'A codename is the file name of an agent in ~/.claude/agents (for example tracker for tracker.md). Use 1 to 32 characters: a-z, 0-9 and -. It only works once that agent file exists.');
  help.id = `${id}-help`;

  const close = (refocus) => { pop.hidden = true; btn.setAttribute('aria-expanded', 'false'); err.textContent = ''; if (refocus) btn.focus(); };
  const tryAdd = (raw) => {
    const r = team.add(raw);
    if (r.ok) { input.value = ''; close(true); } else err.textContent = r.error;
  };

  const group = (title, note) => {
    const g = el('section', 'team-group');
    g.append(el('h4', null, title));
    if (note) g.append(el('p', 'team-note', note));
    return g;
  };
  /** One agent line: name, one-line description, access hint. `state` is null (selectable) or a word for a fixed row. */
  const row = (key, { selectable, state, spawned }) => {
    const info = infoOf(key);
    const node = el(selectable ? 'button' : 'div', 'team-opt' + (selectable ? '' : ' fixed'));
    if (selectable) { node.type = 'button'; node.addEventListener('click', () => tryAdd(key)); }
    else node.setAttribute('role', 'group');
    node.title = describe(key); node.dataset.key = key;
    const top = el('span', 'team-opt-top');
    const shown = nameWithRole(key, info.name);   // "Ethan (Sweeper)"; the role word alone for an agent with no persona
    top.append(el('b', null, shown), el('small', 'team-access' + (info.writesCode ? ' writes' : ''), accessLabel(info)));
    if (state) top.append(el('small', 'team-state', (spawned ? 'spawned · ' : '') + state));
    node.append(top, el('span', 'team-does', info.does));
    if (!selectable) node.setAttribute('aria-label', `${shown}, ${state ?? ''}. ${info.does} ${accessLabel(info)}.`);
    return node;
  };

  function paint() {
    // The dialog may be open (another room auto-joined or removed an agent): keep focus, typed text and caret where they were.
    const was = document.activeElement;
    const wasKey = pop.contains(was) ? was.dataset?.key : null;
    const wasInput = was === input ? [input.selectionStart, input.selectionEnd] : null;
    const wasAdd = was === addBtn;
    const onTeam = new Set(team.keys);
    const duty = group('Always on duty', 'The default team. Already part of every session.');
    duty.append(...DEFAULT_TEAM.map((k) => row(k, { selectable: false, state: 'on duty' })));
    const ready = group('Ready to add', 'Agent files are installed. Pick one to put it on your team.');
    ready.append(...KNOWN_CODENAMES.map((k) => onTeam.has(k)
      ? row(k, { selectable: false, state: '✓ added', spawned: team.sourceOf(k) === 'spawned' })
      : row(k, { selectable: true })));
    const later = group('Not installed yet', 'These roles are planned. They need an agent file in ~/.claude/agents before they can actually be spawned. Adding one only reserves a standby slot.');
    later.append(...LATER_CODENAMES.map((k) => onTeam.has(k)
      ? row(k, { selectable: false, state: '✓ added', spawned: team.sourceOf(k) === 'spawned' })
      : row(k, { selectable: true })));
    const own = group('Custom codename');
    own.append(help, custom, err);
    pop.replaceChildren(duty, ready, later, own);
    if (wasInput) { input.focus(); try { input.setSelectionRange(...wasInput); } catch { /* ignore */ } }
    else if (wasAdd) addBtn.focus();
    else if (wasKey) (pop.querySelector(`button.team-opt[data-key="${wasKey}"]`) ?? input).focus();

    chips.replaceChildren(...team.added.map((k) => {
      const c = el('span', 'team-chip', k);
      if (infoOf(k)) c.title = describe(k);
      if (team.sourceOf(k) === 'spawned') { const t = el('small', 'team-tag', 'spawned'); t.title = 'Added automatically when the Handler delegated to it'; c.append(t); }
      const x = el('button', 'team-x', '×'); x.type = 'button';
      x.setAttribute('aria-label', 'Remove ' + k + ' from the team'); x.title = 'Remove ' + k;
      x.addEventListener('click', () => { if (globalThis.confirm(`Remove ${k} from the team?`)) team.remove(k); });   // one click used to remove it: ask first
      c.append(x);
      return c;
    }));
  }

  const focusables = () => [...pop.querySelectorAll('button.team-opt, input, .team-custom button')];
  btn.addEventListener('click', () => {
    pop.hidden = !pop.hidden; btn.setAttribute('aria-expanded', String(!pop.hidden));
    if (!pop.hidden) (pop.querySelector('button.team-opt') ?? input).focus();
  });
  addBtn.addEventListener('click', () => tryAdd(input.value));
  pop.addEventListener('keydown', (ev) => {
    ev.stopPropagation();                                   // typing here must not trigger room shortcuts
    if (ev.key === 'Escape') { ev.preventDefault(); close(true); return; }
    if (ev.target === input) { if (ev.key === 'Enter') { ev.preventDefault(); tryAdd(input.value); return; } if (ev.key !== 'ArrowUp') return; }
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      const f = focusables(); const i = f.indexOf(document.activeElement);
      if (i < 0) return;
      ev.preventDefault();
      f[(i + (ev.key === 'ArrowDown' ? 1 : -1) + f.length) % f.length].focus();
    }
  });
  document.addEventListener('pointerdown', (ev) => { if (!pop.hidden && !host.contains(ev.target)) close(false); });
  team.onChange(paint);
  paint();
}
