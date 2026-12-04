// Tactical Operations Room DOM: the transcript panel (left side; a bottom sheet on narrow screens), the composer with
// @mentions, the agent menu (click an agent: Details / Deploy), the "Deploy all reported" button and the Send path.
// Send posts to the Wire inbox (delivered to the Claude Code session on its next turn). When the inbox is offline the
// prompt is copied to the clipboard instead. The boss's message always shows from the "You" marker (local only).
// Agent and user text is untrusted: everything here is set with textContent, never innerHTML.
import { seniorTitle } from './tactical-state.js';
import { mountTeamControl } from './team-ui.js';
import { describe } from './team.js';
import { personaOf, personaName, labelName } from './personas.js';
import { agentsFrom, activeMention, filterSuggestions, applySuggestion, buildPrompt, aboutIssue } from './tactical-compose.js';
import { routeSend, HINTS } from './console-bar.js';
import { inboxRequest, sendOutcome, toastFor } from './tactical-inbox.js';
import { agentDetail } from './tactical-detail.js';
import { trapTab } from './dialog.js';

const hhmm = (t) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };

export function mountTacticalUI(tac, $, { detail, onDeploy, team = null }) {
  const logEl = $('tac-log'), list = $('tac-log-list'), toggle = $('tac-log-toggle');
  const form = $('tac-composer'), input = $('tac-input'), box = $('tac-suggest');
  const toast = $('tac-toast'), dlg = $('tac-copy'), dtxt = $('tac-copy-text');
  let active = false, open = true, shown = [], sel = 0, sig = '', toastTimer = 0;

  const agents = () => agentsFrom(tac.table(), seniorTitle, team?.keys ?? null);
  if (team && $('tac-team')) { mountTeamControl($('tac-team'), team); team.onChange(() => { if (!box.hidden) refresh(); }); }

  // ───────────── transcript ─────────────

  function showLog() {
    logEl.hidden = !(active && open);
    toggle.setAttribute('aria-expanded', String(open));
  }
  toggle.addEventListener('click', () => { open = !open; showLog(); tac.resize(); });
  const sheet = () => !!globalThis.matchMedia?.('(max-width: 900px)').matches;

  function renderLog() {
    const msgs = tac.focus ? tac.chat.forSession(tac.focus).slice(-120) : [];
    const key = `${tac.focus}:${msgs.length}:${msgs.at(-1)?.n ?? 0}`;
    if (key === sig) return;
    sig = key;
    const stick = list.scrollHeight - list.scrollTop - list.clientHeight < 48;
    list.replaceChildren(...(msgs.length ? msgs.map((m) => {
      const li = el('li', m.kind);
      const head = el('div', 'tac-who');
      head.append(el('time', null, hhmm(m.at)), el('b', null, labelName(m.who)), el('span', null, m.title ?? ''));
      li.append(head, el('p', null, `${m.icon ? m.icon + ' ' : ''}${m.text}`));
      return li;
    }) : [el('li', 'none', 'No messages yet.')]));
    if (stick) list.scrollTop = list.scrollHeight;
  }

  // ───────────── @mention suggestions ─────────────

  function closeList() {
    shown = []; box.hidden = true; box.replaceChildren();
    input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-activedescendant');
  }

  function paintSel() {
    [...box.children].forEach((li, i) => li.setAttribute('aria-selected', String(i === sel)));
    if (shown.length) { input.setAttribute('aria-activedescendant', `tac-opt-${sel}`); box.children[sel]?.scrollIntoView?.({ block: 'nearest' }); }
  }

  function refresh() {
    const am = activeMention(input.value, input.selectionStart ?? input.value.length);
    if (!am) return closeList();
    shown = filterSuggestions(agents(), am.query);
    if (!shown.length) return closeList();
    sel = Math.min(sel, shown.length - 1);
    box.replaceChildren(...shown.map((a, i) => {
      const li = el('li');
      li.id = `tac-opt-${i}`; li.title = describe(a.key) || a.title; li.setAttribute('role', 'option');
      li.append(el('b', null, `@${a.key}`), el('span', null, personaOf(a.key) ? `${personaName(a.key)} · ${a.title}` : a.title));
      if (a.standby) { li.classList.add('standby'); li.append(el('em', 'standby-tag', 'standby')); }
      li.addEventListener('mousedown', (ev) => ev.preventDefault());      // keep focus in the input
      li.addEventListener('click', () => pick(a));
      li.addEventListener('mousemove', () => { if (sel !== i) { sel = i; paintSel(); } });
      return li;
    }));
    box.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    paintSel();
  }

  function pick(a) {
    const r = applySuggestion(input.value, input.selectionStart ?? input.value.length, a);
    input.value = r.text; input.setSelectionRange(r.caret, r.caret);
    sel = 0; closeList(); input.focus();
  }

  input.addEventListener('input', () => { tac.onPin?.(); sel = 0; refresh(); });   // typing pins the session: no jumping while you write
  input.addEventListener('click', refresh);
  input.addEventListener('keyup', (ev) => { if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(ev.key)) refresh(); });
  input.addEventListener('blur', () => setTimeout(closeList, 120));
  input.addEventListener('keydown', (ev) => {
    if (ev.isComposing) return;
    if (ev.key === 'Escape') {                       // never leaves the room: close the list, then clear, then blur
      ev.preventDefault(); ev.stopPropagation();
      if (!box.hidden) closeList(); else if (input.value) input.value = ''; else input.blur();
      return;
    }
    if (box.hidden || !shown.length) return;
    if (ev.key === 'ArrowDown') { sel = (sel + 1) % shown.length; paintSel(); ev.preventDefault(); }
    else if (ev.key === 'ArrowUp') { sel = (sel - 1 + shown.length) % shown.length; paintSel(); ev.preventDefault(); }
    else if (ev.key === 'Enter' || ev.key === 'Tab') { pick(shown[sel]); ev.preventDefault(); }
  });

  // ───────────── send = deliver through the Wire inbox, or copy the prompt as a fallback ─────────────

  function say(text, ms = 3200) {
    toast.textContent = text; toast.hidden = false;
    clearTimeout(toastTimer); toastTimer = setTimeout(() => { toast.hidden = true; }, ms);
  }

  function showFallback(prompt) {
    dtxt.value = prompt; dlg.hidden = false; dtxt.focus(); dtxt.select();
  }
  const closeCopy = () => { dlg.hidden = true; input.focus(); };   // back to the composer it came from
  $('tac-copy-close').addEventListener('click', closeCopy);
  dlg.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') { closeCopy(); ev.stopPropagation(); ev.preventDefault(); } });
  trapTab(dlg, () => !dlg.hidden);   // modal: Tab stays between the box and Close

  async function copy(prompt, message = 'Copied, paste into the session') {
    try {
      if (!navigator.clipboard?.writeText) throw new Error('no clipboard');
      await navigator.clipboard.writeText(prompt);
      say(message);
    } catch {
      say('Could not copy automatically: copy it from the box', 5000);
      showFallback(prompt);
    }
  }

  /** POST to the Wire inbox. Returns { ok, status, id } or null when the request could not be made. */
  async function post(token, req) {
    try {
      const r = await fetch('/inbox', { method: 'POST', headers: { 'content-type': 'application/json', 'x-argent-boss': token }, body: JSON.stringify(req) });
      let id; try { id = (await r.json())?.id; } catch { /* no body */ }
      return { ok: r.ok, status: r.status, id };
    } catch { return null; }
  }

  let consoleRoute = null;   // main.js: { handlerSession(), send(text) } for the Handler hosted in the Console
  let sending = false;
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const text = input.value.trim();
    if (!text || sending) return;
    const built = buildPrompt(text, agents());
    if (!built) { say('Add a message after the @mention'); return; }
    tac.ensureFocus();                   // never send from an empty focus when a Handler is on duty
    if (!tac.focus) { say('No Handler on duty to send to'); return; }
    sending = true;
    tac.bossAction?.('composer');        // the boss spoke: the idle report is cleared and the room goes quiet
    const session = tac.focus;
    const label = tac.hud.title.textContent.split(' · ')[1] ?? 'the session';
    if (consoleRoute && routeSend(session, consoleRoute.handlerSession()) === 'console') {     // the Handler runs in the Console: type it there, no inbox
      const r = await consoleRoute.send(text);
      sending = false;
      if (r.mode === 'sent' || r.mode === 'held' || r.mode === 'todo') {      // todo: an @handler order, now on the Handler's to-do list
        const n = tac.addYou(text);
        tac.chat.setStatus(n, r.mode === 'sent' ? 'delivered' : 'pending');
        if (r.mode === 'sent') tac.armReply(session);      // typed into the Handler's terminal: its next Stop is the reply
        input.value = ''; closeList();
        say(r.mode === 'sent' ? 'Sent to the Handler terminal' : r.mode === 'todo' ? 'Added to the Handler to-do list' : HINTS.hold, 4200);
      } else say(r.mode === 'disabled' ? HINTS.disabled : r.mode === 'error' ? 'Could not reach the Handler terminal' : 'Add a message after the @mention', 5000);
      return;
    }
    const token = document.querySelector('meta[name="argent-boss"]')?.content ?? '';
    const out = sendOutcome(token, token ? await post(token, inboxRequest(session, built)) : null);
    const n = tac.addYou(text);          // shown from the "You" marker: local, never posted to the Wire by this page
    input.value = ''; closeList(); sending = false;
    if (out.mode === 'sent') {
      tac.chat.setStatus(n, 'pending');
      tac.inbox?.track(out.id, n);       // the Wire echoes inbox_queued / inbox_delivered: the tick follows
      say(toastFor(out, label));
    } else copy(built.prompt, toastFor(out, label));
  });

  // ───────────── click an agent or a chat card ─────────────

  const menu = $('tac-menu');
  let menuFor = null;
  function closeMenu() { menu.hidden = true; menuFor = null; }
  function infoOf(id) { return tac.table().find((m) => m.id === id) ?? null; }
  function showDetail(id, from) {
    if (id === 'you') return;
    if (tac.kanban?.get(id)) { detail.showCard(id, from); return; }
    const info = infoOf(id);
    if (info) detail.show(agentDetail(info, tac.chat.recent(tac.focus, id, 10, Date.now(), Infinity)), from);
  }
  tac.onPick = (hit, ev) => {
    closeMenu();
    if (hit.id === 'you') return;
    if (hit.type === 'card' || !tac.kanban?.get(hit.id)) { showDetail(hit.id, form.querySelector('input')); return; }
    menuFor = hit.id;
    const r = tac.stageEl.getBoundingClientRect();
    menu.style.left = `${Math.min(ev.clientX - r.left, r.width - 150)}px`;
    menu.style.top = `${Math.min(ev.clientY - r.top, r.height - 100)}px`;
    const card = tac.kanban.get(hit.id);
    menu.querySelector('[data-act="deploy"]').hidden = card.status === 'deployed';
    menu.hidden = false;
    menu.querySelector('button:not([hidden])')?.focus();
  };
  menu.addEventListener('click', (ev) => {
    const act = ev.target.closest('button')?.dataset.act;
    const id = menuFor;
    closeMenu();
    if (!act || !id) return;
    if (act === 'details') showDetail(id, input);   // the menu is gone by now: Close returns to the composer
    else if (act === 'deploy' && tac.kanban?.deploy(id)) onDeploy?.();
  });
  menu.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') { closeMenu(); ev.preventDefault(); ev.stopPropagation(); input.focus(); } });
  document.addEventListener('pointerdown', (ev) => { if (!menu.hidden && !menu.contains(ev.target)) closeMenu(); });

  const deployAll = $('tac-deploy-all');
  deployAll.addEventListener('click', () => { if (tac.kanban?.deployReported(tac.focus)) onDeploy?.(); });
  $('tac-reset').addEventListener('click', () => tac.resetView());

  return {
    /** Route Send to the Console's Handler when the focused session is the one it hosts. */
    setConsoleRoute(r) { consoleRoute = r; },
    /** One short toast (the live region): the reporting bubble itself is silent, so a screen reader hears this once. */
    say,
    /** "Ask" on an issue: the composer gets "Re: issue #N <title>: " and the keyboard. Nothing is sent. */
    composeAbout(issue) {
      input.value = aboutIssue(issue).slice(0, input.maxLength > 0 ? input.maxLength : 500);
      closeList();
      input.focus({ preventScroll: true });
      input.setSelectionRange?.(input.value.length, input.value.length);
    },
    setActive(on) {
      active = on;
      form.hidden = !on;
      if (on) { open = !sheet() && tac.stageEl.clientWidth >= 1000; sig = ''; }   // collapsed on narrow stages
      else { closeList(); closeMenu(); dlg.hidden = true; toast.hidden = true; }
      showLog();
    },
    update() {
      if (!active) return;
      renderLog();
      const n = tac.kanban && tac.focus ? tac.kanban.reportedCount(tac.focus) : 0;     // only those still seated can be deployed here
      deployAll.hidden = n === 0;
      deployAll.textContent = `Dismiss all reported (${n})`;
    },
    /** Something Esc should close first (menu or copy box), true if it did. */
    escape() {
      if (!dlg.hidden) { closeCopy(); return true; }
      if (!menu.hidden) { closeMenu(); return true; }
      return false;
    },
    /** Width taken from the 3D view by the transcript when it sits beside the table (0 for a bottom sheet). */
    inset() { return active && open && !sheet() ? logEl.offsetWidth + 20 : 0; },
    /** The boss is writing: do not switch the session under them. */
    busy() { return active && (document.activeElement === input || input.value !== ''); },
  };
}
