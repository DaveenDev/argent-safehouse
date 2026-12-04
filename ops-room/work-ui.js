// Work drawer: tasks, branches, handoffs and audit findings of the Work Registry (read through the Wire's /work/* routes).
// Everything the Wire sends (titles, objectives, branch names, handoff text, finding messages) is untrusted text: every node is
// built with createElement + textContent, never from an HTML string. The only writes are Verify (asks Git) and Adopt branch, each behind a
// confirmation. A finding's suggested command is shown as copy-able text and is never run from the page.
// Polling: only while the drawer is open and the page visible, never faster than every 10 s (work-client.js createPoller).
import { trapTab } from './dialog.js';
import { createWorkClient, createPoller, MIN_POLL_MS } from './work-client.js';
import {
  latestOnly, groupTasks, groupFindings, findingsForTask, branchesForTask, pickProject, keepTask, statusLabel, verdictLabel, ago, itemText,
  checkedOutText, canVerify, verifyMessage, summary, unregisteredLive, REGISTER_COMMAND, RECOVER_COMMAND,
} from './work-state.js';

const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
const REGISTER_NOTE_MS = 12_000;   // how long the "Registered X." / refusal note stays
const short = (sha) => (typeof sha === 'string' ? sha.slice(0, 7) : '');

/** `deps`: { live: () => [{ id, folder }] } (running Handler folders, from main.js); for tests also { client, poll: { setTimer, clearTimer } }. */
export function mountWork($, deps = {}) {
  const btn = $('work');
  if (!btn) return { isOpen: () => false, setOpen() {} };
  const token = () => document.querySelector('meta[name="argent-boss"]')?.content ?? '';
  const client = deps.client ?? createWorkClient({ token });
  const liveFolders = () => { try { const l = deps.live?.(); return Array.isArray(l) ? l : []; } catch { return []; } };
  const unregistered = () => (projects ? unregisteredLive(liveFolders(), projects, covered) : []);   // only once the registry has answered

  const root = el('aside', 'work-panel');
  root.id = 'work-panel'; root.hidden = true;
  root.setAttribute('role', 'dialog'); root.setAttribute('aria-modal', 'true'); root.setAttribute('aria-labelledby', 'work-h');
  const head = el('header', 'work-head');
  const h = el('h2', null, 'WORK'); h.id = 'work-h';
  const closeBtn = el('button', 'work-close', 'Close'); closeBtn.type = 'button';
  head.append(h, closeBtn);

  const bar = el('div', 'work-bar');
  const pickLabel = el('label', 'work-pick', 'Project ');
  const select = el('select'); select.id = 'work-project';
  pickLabel.append(select);
  const refreshBtn = el('button', null, 'Refresh'); refreshBtn.type = 'button';
  const stamp = el('small', 'work-stamp');
  bar.append(pickLabel, refreshBtn, stamp);

  const body = el('div', 'work-body');
  const listCol = el('div', 'work-list');
  const detailCol = el('div', 'work-detail');
  body.append(listCol, detailCol);
  // One visually hidden live region, outside the dialog, so a result is still announced if the drawer closes.
  const live = el('div', 'sr-only'); live.setAttribute('role', 'status'); live.setAttribute('aria-live', 'polite');
  root.append(head, bar, body);
  document.body.append(root, live);
  btn.setAttribute('aria-controls', root.id);

  let open = false, opener = null, epoch = 0, running = null, lastSig = '', lastAt = 0, said = '';
  let covered = [];       // the Wire's answer: live folders that belong to a registered project (junction, 8.3 name, worktree)
  let projects = null, perr = null, pid = null, view = null, verr = null, tid = null, detail = null, derr = null, loading = false;
  const notes = new Map();          // task id or 'adopt' -> plain result text of the last action
  const collapsed = new Map();      // section key -> true when the user (or the default) folded it
  let busyKey = '';                 // 'verify:ARG-001' | 'adopt:<branch>' while a write runs
  const say = (s) => { if (s && s !== said) { said = s; live.textContent = s; } };

  // ---- loading ------------------------------------------------------------------------------------------------------
  const detailGuard = latestOnly();
  async function loadDetail(ep) {
    const t = detailGuard.ticket();
    if (!tid) { detail = null; derr = null; return; }
    const want = tid;                                  // the task this answer is for; the pane must never show another one
    const d = await client.task(pid, want);
    if (ep !== epoch || !detailGuard.current(t) || tid !== want) return;
    detail = d.ok ? d.data : null; derr = d.ok ? null : d;
  }

  function load(quiet = false) {
    if (running) return running;
    const ep = epoch;
    const p = (async () => {
      if (!(quiet && projects)) { loading = true; render(); }
      const pr = await client.projects();
      if (ep !== epoch) return;
      if (!pr.ok) { perr = pr; projects = null; view = null; detail = null; }
      else {
        perr = null; projects = Array.isArray(pr.data.projects) ? pr.data.projects : [];
        covered = Array.isArray(pr.data.liveRegistered) ? pr.data.liveRegistered : [];
        const pick = pickProject(projects, pid);
        if (pick.selected !== pid) { pid = pick.selected; tid = null; view = null; detail = null; }
        if (pid) {
          const v = await client.project(pid);
          if (ep !== epoch) return;
          if (!v.ok) { verr = v; view = null; detail = null; }
          else { verr = null; view = v.data; tid = keepTask(view.tasks, tid); await loadDetail(ep); if (ep !== epoch) return; }
        } else { view = null; verr = null; }
      }
      loading = false; lastAt = Date.now();
      const err = perr ?? verr;
      if (err) say(err.message);
      else if (projects && !projects.length) say('No projects are registered yet.');
      render(!quiet);
    })().finally(() => { if (running === p) running = null; if (loading && ep === epoch) { loading = false; render(true); } });
    running = p;
    return p;
  }
  // A write just changed the registry: drop any read in flight (it may predate the write) and read again.
  const reload = () => { epoch++; running = null; return load(true); };

  const poller = createPoller({ run: () => load(true), visible: () => !document.hidden, ...(deps.poll ?? {}) });

  // ---- writes -------------------------------------------------------------------------------------------------------
  async function verify(task) {
    if (busyKey) return;
    const text = `Verify ${task.id} against Git?\n\nThis asks Git whether the task's branches are merged. If Git confirms it, the task is set to Merged (or Review ready when a squash merge is only probable). It changes the work registry only, never your branches or files.`;
    if (!window.confirm(text)) return;
    busyKey = `verify:${task.id}`; notes.delete(task.id); render();
    const r = await client.verify(pid, task.id);
    busyKey = '';
    notes.set(task.id, r.ok ? verifyMessage(r.data) : r.message);
    say(notes.get(task.id));
    if (!open) return;                                 // closed meanwhile: the next open loads anyway
    render(true);                                      // clear the busy state now, not after the re-read
    await reload(); render(true);
  }

  async function adopt(branch) {
    if (busyKey) return;
    const text = `Adopt branch "${branch}"?\n\nThis creates a new Active task in the work registry and links the branch to it. Git itself is not changed.`;
    if (!window.confirm(text)) return;
    busyKey = `adopt:${branch}`; notes.delete('adopt'); render();
    const r = await client.adopt(pid, branch);
    busyKey = '';
    if (r.ok) {
      const id = r.data?.task?.id;
      notes.set('adopt', `Adopted ${branch}${id ? ` as ${id}` : ''}.`);
      if (id) { tid = id; detail = null; }
    } else notes.set('adopt', r.message);
    say(notes.get('adopt'));
    if (!open) return;
    render(true);
    await reload(); render(true);
  }

  async function register(entry) {
    if (busyKey) return;
    const text = `Register "${entry.name}" in the work registry?\n\nThis adds the repository at ${entry.folder} to the work registry and starts tracking its tasks and branches. Git itself and your files are not changed.`;
    if (!window.confirm(text)) return;
    busyKey = `register:${entry.folder}`; notes.delete('register'); render();
    const r = await client.register(entry.name, entry.folder);
    busyKey = '';
    notes.set('register', r.ok ? `Registered ${entry.name}.` : r.message);
    say(notes.get('register'));
    const mine = notes.get('register');                // the note fades after a fixed time, unless a newer one replaced it
    const t = (deps.noteTimer ?? setTimeout)(() => { if (notes.get('register') === mine) { notes.delete('register'); render(); } }, REGISTER_NOTE_MS);
    t?.unref?.();
    if (!open) return;
    render(true);
    if (r.ok) { await reload(); render(true); }
  }

  async function copy(text, b, what) {
    try { await navigator.clipboard.writeText(text); b.textContent = 'Copied'; say(`${what} copied`); }
    catch { b.textContent = 'Select and copy it by hand'; }
    setTimeout(() => { b.textContent = 'Copy'; }, 1800);
  }

  // ---- pieces -------------------------------------------------------------------------------------------------------
  function cmdRow(what, text) {
    const row = el('div', 'work-cmd');
    const c = el('code', null, text); c.setAttribute('aria-label', `${what} command`);
    const cb = el('button', null, 'Copy'); cb.type = 'button'; cb.dataset.key = `copy:${what}:${text}`.slice(0, 120);
    cb.setAttribute('aria-label', `Copy ${what.toLowerCase()} command`);
    cb.addEventListener('click', () => copy(text, cb, what));
    row.append(c, cb);
    return row;
  }

  function chip(text, tone) { const c = el('span', 'work-chip', text); if (tone) c.dataset.tone = tone; return c; }
  const statusTone = (s) => (s === 'BLOCKED' ? 'bad' : s === 'ACTIVE' || s === 'REVIEW_READY' ? 'warm' : s === 'MERGED' ? 'good' : '');

  function box(cls, ...kids) { const b = el('section', cls); b.append(...kids); return b; }

  function errorBox(e, withRecover) {
    const b = el('div', 'work-error');
    b.append(el('p', null, e.message));
    if (e.kind === 'forbidden') b.append(el('p', 'work-hint', 'Reloading the page fetches a fresh token.'));
    if (e.kind === 'corrupt' || withRecover) b.append(cmdRow('Recover', RECOVER_COMMAND));
    return b;
  }

  function registerBlock() {
    const list = unregistered();
    if (!list.length && !notes.has('register')) return null;
    const wrap = el('section', 'work-section'); wrap.setAttribute('aria-labelledby', 'work-reg-h');
    const hd = el('h3', 'work-sechead', list.length ? `Running projects not registered (${list.length})` : 'Project registration'); hd.id = 'work-reg-h';
    wrap.append(hd, el('p', 'work-hint', 'These projects have a running session but are not in the work registry. Register adds one so its tasks and branches are tracked.'));
    const ul = el('ul', 'work-branches');
    for (const entry of list) {
      const li = el('li', 'work-branch');
      const info = el('span'); info.append(el('b', null, entry.name), document.createTextNode(' '), el('code', null, entry.folder));
      const key = `register:${entry.folder}`;
      const b = el('button', null, busyKey === key ? 'Registering…' : 'Register'); b.type = 'button'; b.dataset.key = key.slice(0, 120);
      b.setAttribute('aria-label', `Register project ${entry.name}`);
      if (busyKey) { b.setAttribute('aria-disabled', 'true'); if (busyKey === key) b.setAttribute('aria-busy', 'true'); }
      b.addEventListener('click', () => { if (!busyKey) register(entry); });
      li.append(info, b);
      ul.append(li);
    }
    if (list.length) wrap.append(ul);
    if (notes.has('register')) wrap.append(el('p', 'work-note', notes.get('register')));
    return wrap;
  }

  function emptyBox() {
    const b = el('section', 'work-empty');
    b.setAttribute('aria-label', 'No projects registered');
    b.append(el('h3', null, 'No projects registered yet'),
      el('p', null, 'The Roster (its tab on Command, and the Agents page) lists your running sessions. The Work Registry is separate: it tracks tasks, branches and handoffs only for Git repositories you have registered.'));
    const rb = registerBlock(); if (rb) b.append(rb);
    b.append(el('p', null, unregistered().length ? 'Register a running project above, or add one with the CLI, then press Refresh.' : 'Register a project with the CLI, then press Refresh.'),
      cmdRow('Register a project', REGISTER_COMMAND),
      el('p', 'work-hint', 'Run it from the Argent Safehouse folder. Replace the name and the absolute path of your repository.'));
    return b;
  }

  function taskRow(t) {
    const li = el('li');
    const b = el('button', 'work-task'); b.type = 'button'; b.dataset.key = `task:${t.id}`;
    if (t.id === tid) b.setAttribute('aria-current', 'true');
    const top = el('span', 'work-task-top');
    top.append(el('b', 'work-id', t.id), chip(statusLabel(t.status), statusTone(t.status)));
    const title = el('span', 'work-title', t.title || '(no title)');
    b.append(top, title);
    const meta = [ago(t.updatedAt, Date.now()), t.priority].filter(Boolean).join(' · ');
    if (meta) b.append(el('small', 'work-meta', meta));
    if (t.nextAction) b.append(el('small', 'work-meta', `Next: ${t.nextAction}`));
    b.addEventListener('click', () => selectTask(t.id));
    li.append(b);
    return li;
  }

  function section(g) {
    const wrap = el('section', 'work-section');
    const isCollapsed = collapsed.has(g.key) ? collapsed.get(g.key) : !g.open;
    const hd = el('h3'); const tg = el('button', 'work-toggle'); tg.type = 'button'; tg.dataset.key = `sec:${g.key}`;
    tg.textContent = `${g.label} (${g.tasks.length})`;
    tg.setAttribute('aria-expanded', String(!isCollapsed)); tg.setAttribute('aria-controls', `work-sec-${g.key}`);
    hd.append(tg);
    const ul = el('ul', 'work-tasks'); ul.id = `work-sec-${g.key}`; ul.hidden = isCollapsed;
    for (const t of g.tasks) ul.append(taskRow(t));
    tg.addEventListener('click', () => { collapsed.set(g.key, !isCollapsed); render(true); });
    wrap.append(hd, ul);
    return wrap;
  }

  function finding(f) {
    const li = el('li', 'work-finding'); li.dataset.severity = f.severity;
    const top = el('div', 'work-finding-top');
    top.append(chip(f.rule || 'Finding', f.severity === 'error' ? 'bad' : f.severity === 'warn' ? 'warm' : ''));
    if (f.taskId) top.append(el('b', null, f.taskId));
    if (f.branch) top.append(el('code', null, f.branch));
    li.append(top, el('p', null, f.message || ''));
    if (typeof f.suggest === 'string' && f.suggest) {
      if (f.unsafeName || f.unsafeId) li.append(el('p', 'work-hint', f.suggest));      // not a command: plain advice, nothing to copy
      else li.append(cmdRow(`Suggested for ${f.rule || 'finding'}`, f.suggest));
    }
    return li;
  }

  function findingsBlock(groups, heading, id) {
    if (!groups.length) return null;
    const wrap = el('section', 'work-section'); wrap.setAttribute('aria-labelledby', id);
    const hd = el('h3', 'work-sechead', heading); hd.id = id;
    wrap.append(hd, el('p', 'work-hint', 'Suggested commands are for you to run in a terminal. This page never runs them.'));
    for (const g of groups) {
      const sub = el('div', 'work-sub');
      sub.append(el('h4', null, `${g.label} (${g.findings.length})`));
      const ul = el('ul', 'work-findings'); for (const f of g.findings) ul.append(finding(f));
      sub.append(ul); wrap.append(sub);
    }
    return wrap;
  }

  function unregisteredBlock(list) {
    if (!Array.isArray(list) || !list.length) return null;
    const wrap = el('section', 'work-section'); wrap.setAttribute('aria-labelledby', 'work-unreg-h');
    const hd = el('h3', 'work-sechead', `Unregistered branches (${list.length})`); hd.id = 'work-unreg-h';
    wrap.append(hd, el('p', 'work-hint', 'Git branches that no task owns. Adopt links one to a new task.'));
    const ul = el('ul', 'work-branches');
    for (const name of list) {
      if (typeof name !== 'string') continue;
      const li = el('li', 'work-branch');
      const b = el('button', null, busyKey === `adopt:${name}` ? 'Adopting…' : 'Adopt'); b.type = 'button'; b.dataset.key = `adopt:${name}`;
      b.setAttribute('aria-label', `Adopt branch ${name}`);
      if (busyKey) { b.setAttribute('aria-disabled', 'true'); if (busyKey === `adopt:${name}`) b.setAttribute('aria-busy', 'true'); }
      b.addEventListener('click', () => { if (!busyKey) adopt(name); });
      li.append(el('code', null, name), b);
      ul.append(li);
    }
    wrap.append(ul);
    if (notes.has('adopt')) wrap.append(el('p', 'work-note', notes.get('adopt')));
    return wrap;
  }

  function listOf(label, items) {
    const list = (items ?? []).map(itemText).filter(Boolean);
    if (!list.length) return null;
    const d = el('div', 'work-field');
    d.append(el('h4', null, label));
    const ul = el('ul'); for (const t of list) ul.append(el('li', null, t));
    d.append(ul);
    return d;
  }
  const textField = (label, text) => { if (!text) return null; const d = el('div', 'work-field'); d.append(el('h4', null, label), el('p', null, text)); return d; };

  function branchItem(b) {
    const li = el('li', 'work-branch-item');
    const top = el('div', 'work-branch-top');
    top.append(el('code', null, b.branch), chip(b.exists === false ? 'missing in Git' : verdictLabel(b.verdict), b.verdict === 'merged' || b.verdict === 'merged-rebased' ? 'good' : ''));
    li.append(top);
    const facts = [b.role, b.target ? `target ${b.target}` : '', b.tip ? `tip ${short(b.tip)}` : '', checkedOutText(b.checkedOut)].filter(Boolean).join(' · ');
    if (facts) li.append(el('small', 'work-meta', facts));
    if (b.reason) li.append(el('small', 'work-meta', `Reason: ${b.reason}`));
    if (b.verdictReason) li.append(el('small', 'work-meta', b.verdictReason));
    return li;
  }

  function handoffBlock(hf, handoffs) {
    const wrap = el('section', 'work-section'); wrap.setAttribute('aria-labelledby', 'work-hand-h');
    const hd = el('h3', 'work-sechead', 'Latest handoff'); hd.id = 'work-hand-h';
    wrap.append(hd);
    if (!hf) { wrap.append(el('p', 'work-empty-line', 'No handoff saved for this task yet.')); return wrap; }
    const auto = hf.source === 'auto';
    wrap.append(el('p', 'work-meta', [ago(hf.at, Date.now()), auto ? 'automatic checkpoint (Git facts only)' : 'written by a session', hf.branch ? `branch ${hf.branch}` : '', hf.accountHint ? `account ${hf.accountHint}` : ''].filter(Boolean).join(' · ')));
    for (const f of [
      textField('Objective', hf.objective), listOf('Completed', hf.completed), listOf('Not finished', hf.incomplete), listOf('Blockers', hf.blockers),
      listOf('Decisions', hf.decisions), listOf('Tests', hf.tests), textField('Next action', hf.nextAction),
    ]) if (f) wrap.append(f);
    const g = hf.gitAtCheckpoint;
    if (g && typeof g === 'object') {
      const n = (a) => (Array.isArray(a) ? a.length : 0);
      wrap.append(el('p', 'work-meta', `Git then: head ${short(g.head)}, ${n(g.staged) + n(g.modified) + n(g.untracked)} uncommitted, ${Number.isFinite(g.ahead) ? g.ahead : 0} ahead, ${Number.isFinite(g.behind) ? g.behind : 0} behind`));
    }
    if (Array.isArray(handoffs) && handoffs.length > 1) wrap.append(el('p', 'work-meta', `${handoffs.length} recent handoffs on record`));
    return wrap;
  }

  function detailPane() {
    const parts = [];
    if (!tid) { parts.push(el('p', 'work-empty-line', 'Select a task to see its branches, latest handoff and audit findings.')); return parts; }
    if (derr) { parts.push(errorBox(derr)); return parts; }
    if (!detail) { parts.push(el('p', 'work-empty-line', 'Loading the task…')); return parts; }
    const t = detail.task ?? {};
    const hd = el('h3', 'work-detail-h'); hd.id = 'work-detail-h'; hd.tabIndex = -1;
    hd.append(el('span', 'work-id', t.id ?? tid), document.createTextNode(' '), el('span', null, t.title ?? ''));
    parts.push(hd);
    const meta = el('p', 'work-meta');
    meta.append(chip(statusLabel(t.status), statusTone(t.status)), document.createTextNode(` ${[t.kind, t.priority, t.updatedAt ? `updated ${ago(t.updatedAt, Date.now())}` : ''].filter(Boolean).join(' · ')}`));
    parts.push(meta);

    const branches = detail.branches ?? [];
    const live = branchesForTask(view?.branches, tid);       // the project view carries the live Git facts
    const shown = live.length ? live : branches;
    const act = el('div', 'work-actions');
    const vb = el('button', null, busyKey === `verify:${tid}` ? 'Verifying…' : 'Verify with Git'); vb.type = 'button'; vb.dataset.key = `verify:${tid}`;
    vb.setAttribute('aria-describedby', 'work-verify-hint');
    if (busyKey) vb.setAttribute('aria-disabled', 'true');
    if (busyKey === `verify:${tid}`) vb.setAttribute('aria-busy', 'true');
    if (!canVerify(t, shown)) { vb.setAttribute('aria-disabled', 'true'); vb.title = 'Link a branch to this task first'; }
    vb.addEventListener('click', () => { if (vb.getAttribute('aria-disabled') !== 'true') verify(t); });
    const vh = el('small', 'work-hint', 'Asks Git if the branches are merged. Only this can set Merged. It never changes your branches or files.'); vh.id = 'work-verify-hint';
    act.append(vb, vh);
    parts.push(act);
    if (notes.has(tid)) parts.push(el('p', 'work-note', notes.get(tid)));

    for (const f of [textField('Objective', t.objective), textField('Next action', t.nextAction), listOf('Blockers', t.blockers), listOf('Remaining', t.remaining)]) if (f) parts.push(f);

    const bw = el('section', 'work-section'); bw.setAttribute('aria-labelledby', 'work-br-h');
    const bh = el('h3', 'work-sechead', `Branches (${shown.length})`); bh.id = 'work-br-h';
    bw.append(bh);
    if (!shown.length) bw.append(el('p', 'work-empty-line', 'No branch is linked to this task.'));
    else { const ul = el('ul', 'work-branches'); for (const b of shown) ul.append(branchItem(b)); bw.append(ul); }
    parts.push(bw, handoffBlock(detail.latestHandoff, detail.handoffs));

    const fb = findingsBlock(groupFindings({ findings: findingsForTask(view?.audit, tid) }), 'Audit findings for this task', 'work-tf-h');
    if (fb) parts.push(fb);
    return parts;
  }

  function listPane() {
    const parts = [];
    if (loading && !view && !perr) { parts.push(el('p', 'work-empty-line', 'Loading the work registry…')); return parts; }
    if (perr) { parts.push(errorBox(perr)); return parts; }
    if (projects && !projects.length) { parts.push(emptyBox()); return parts; }
    const rb = registerBlock(); if (rb) parts.push(rb);
    if (verr) { parts.push(errorBox(verr)); return parts; }
    if (!view) return parts;
    const s = summary(view);
    parts.push(el('p', 'work-summary', `${s.tasks} task${s.tasks === 1 ? '' : 's'}: ${s.active} active, ${s.review} ready for review, ${s.blocked} blocked. ${s.findings} audit finding${s.findings === 1 ? '' : 's'}.`));
    if (view.gitError) parts.push(el('p', 'work-note', `Git could not be read for this project, so branch facts are missing: ${view.gitError}`));
    if (Array.isArray(view.problems) && view.problems.length) parts.push(el('p', 'work-note', `${view.problems.length} task file${view.problems.length === 1 ? ' is' : 's are'} unreadable and left out. Run the audit in the CLI.`));
    const groups = groupTasks(view.tasks);
    if (!groups.length) parts.push(el('p', 'work-empty-line', 'This project has no tasks yet. Create one with the CLI (task new) or adopt a branch below.'));
    for (const g of groups) parts.push(section(g));
    const ub = unregisteredBlock(view.unregistered); if (ub) parts.push(ub);
    const fb = findingsBlock(groupFindings(view.audit), 'Audit findings', 'work-af-h'); if (fb) parts.push(fb);
    return parts;
  }

  function renderBar() {
    const pick = pickProject(projects, pid);
    select.replaceChildren(...pick.options.map((o) => { const op = el('option', null, o.name); op.value = o.id; return op; }));
    if (pick.selected) select.value = pick.selected;
    pickLabel.hidden = pick.options.length < 2;
    stamp.textContent = loading ? 'Loading…' : lastAt ? `Updated ${ago(new Date(lastAt).toISOString(), Date.now())}` : '';
  }

  function render(force = false) {
    if (!open) return;
    let sig = '';
    try { sig = JSON.stringify([projects, view, detail, perr, verr, derr, loading, busyKey, tid, [...notes], [...collapsed], unregistered()]); } catch { /* render anyway */ }
    if (!force && sig && sig === lastSig) { renderBar(); return; }
    lastSig = sig;
    const f = document.activeElement;
    const focusKey = f && root.contains(f) ? f.dataset?.key ?? '' : '';
    const sy = [listCol.scrollTop, detailCol.scrollTop];
    renderBar();
    listCol.replaceChildren(...listPane());
    detailCol.replaceChildren(...(view ? detailPane() : []));
    detailCol.hidden = !view;
    [listCol.scrollTop, detailCol.scrollTop] = sy;
    if (focusKey) [...root.querySelectorAll('[data-key]')].find((n) => n.dataset.key === focusKey)?.focus();
  }

  function selectTask(id) {
    if (id === tid) { root.querySelector('#work-detail-h')?.focus(); return; }
    tid = id; detail = null; derr = null; const ep = epoch;
    render(true);
    loadDetail(ep).then(() => { if (ep === epoch && tid === id) { render(true); root.querySelector('#work-detail-h')?.focus(); } });
  }

  function setOpen(on) {
    if (on === open) return;
    open = on; root.hidden = !on;
    btn.setAttribute('aria-expanded', String(on)); btn.setAttribute('aria-pressed', String(on));
    epoch++; poller.stop(); lastSig = '';
    if (on) {
      opener = document.activeElement; running = null; loading = !view;
      poller.start(); poller.mark();
      load(false);
      closeBtn.focus();
    } else { (opener?.isConnected ? opener : btn).focus?.(); }
  }

  select.addEventListener('change', () => {
    if (!select.value || select.value === pid) return;
    pid = select.value; tid = null; view = null; detail = null; verr = null; epoch++; running = null; poller.mark();
    load(false);
  });
  refreshBtn.addEventListener('click', () => { poller.mark(); reload(); });
  // Back on the page: read now (still never sooner than the poll floor after the last read).
  const wake = () => { if (open) poller.kick(); };
  document.addEventListener('visibilitychange', wake);
  btn.addEventListener('click', () => setOpen(!open));
  closeBtn.addEventListener('click', () => setOpen(false));
  // Registered before main.js's own Esc handler: closes this drawer first, then the room.
  window.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Escape' || !open || ev.isComposing) return;
    ev.preventDefault(); ev.stopPropagation(); setOpen(false);
  });
  trapTab(root, () => open);
  return { isOpen: () => open, setOpen, MIN_POLL_MS };
}
