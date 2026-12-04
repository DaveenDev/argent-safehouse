// Mission Board panel logic: PURE helpers and the Wire client (no DOM; fetch and the token are injected). Everything the
// Wire sends is untrusted DATA: this file only sorts, labels and turns the boss's own form values into request bodies.
// The dossier files stay authoritative: nothing here stores board or mission content.

// The same words as bin/board-lib.mjs and bin/mission-lib.mjs (a test keeps them in step).
export const STATUSES = Object.freeze(['BACKLOG', 'READY', 'IN_PROGRESS', 'BLOCKED', 'DONE', 'CANCELLED']);
export const PRIORITIES = Object.freeze(['low', 'normal', 'high', 'urgent']);
export const MISSION_STATUSES = Object.freeze(['PLANNED', 'ACTIVE', 'INTERRUPTED', 'BLOCKED', 'VERIFYING', 'COMPLETED', 'ABANDONED']);
export const TASK_STATUSES = Object.freeze(['BACKLOG', 'READY', 'ASSIGNED', 'IN_PROGRESS', 'READY_FOR_REVIEW', 'VERIFIED', 'DONE', 'BLOCKED', 'INTERRUPTED']);
export const TEXT_MAX = 500;
export const POLL_MS = 5000;
export const ALL_PHASES = 'all';
export const MISSION_ID_RE = /^M-\d{3,}$/;

const arr = (v) => (Array.isArray(v) ? v : []);
export const words = (s) => String(s ?? '').replace(/_/g, ' ');

/** Status word -> a fixed tone name (the only thing from the data that ever reaches an attribute). */
export function tone(status) {
  if (status === 'BLOCKED' || status === 'INTERRUPTED') return 'bad';
  if (['IN_PROGRESS', 'ACTIVE', 'VERIFYING', 'READY_FOR_REVIEW', 'ASSIGNED'].includes(status)) return 'warm';
  if (status === 'DONE' || status === 'VERIFIED' || status === 'COMPLETED') return 'good';
  if (status === 'READY') return 'info';
  return 'quiet';
}

export const phasesOf = (board) => arr(board?.phases);

/** Every item with its phase number and name, in board order. */
export const itemsOf = (board) => phasesOf(board).flatMap((p) => arr(p.items).map((it) => ({ ...it, phase: p.number, phaseName: p.name })));
export const findItem = (board, id) => itemsOf(board).find((it) => it.id === id) ?? null;

/** The phase to show: the boss's choice when the board still has it, else the current phase, else all phases. */
export function pickPhase(board, wanted, current) {
  if (wanted === ALL_PHASES) return ALL_PHASES;
  const has = (n) => phasesOf(board).some((p) => p.number === n);
  if (Number.isInteger(wanted) && has(wanted)) return wanted;
  return has(current?.number) ? current.number : ALL_PHASES;
}

/** Columns by status for one phase (or all). A status outside the list gets its own column, so no item is ever hidden. */
export function columnsFor(board, phase) {
  const items = itemsOf(board).filter((it) => phase === ALL_PHASES || it.phase === phase);
  const known = STATUSES.map((status) => ({ status, items: items.filter((it) => it.status === status) }));
  const other = items.filter((it) => !STATUSES.includes(it.status));
  return other.length ? [...known, { status: 'OTHER', items: other }] : known;
}

export const phaseProgress = (phase) => ({ done: arr(phase?.items).filter((it) => it.status === 'DONE').length, total: arr(phase?.items).length });

/** Board warnings that name this item. */
export const warningsFor = (board, id) => arr(board?.warnings).filter((w) => String(w).split(/[^A-Za-z0-9-]+/).includes(id));

/** The lines of a mission section without their list dash. */
export const sectionLines = (mission, name) => arr(mission?.sections?.[name]).map((l) => String(l).replace(/^\s*[-*]\s+/, '').trim()).filter(Boolean);

/** Who works on a mission: its owner, its task owners and the required agents. */
export function agentsOf(mission) {
  const owners = new Map();
  for (const t of arr(mission?.tasks)) {
    if (!t.owner) continue;
    owners.set(t.owner, [...(owners.get(t.owner) ?? []), t.id]);
  }
  return { owner: mission?.owner ?? null, tasks: [...owners].map(([name, ids]) => ({ name, ids })), required: sectionLines(mission, 'Required agents') };
}

// ---- request bodies -----------------------------------------------------------------------------------------------

const clean = (v) => String(v ?? '').trim();
const fail = (error) => ({ error });

/** Optional text fields that were filled in; or an error for one that is too long. */
function filled(values, names) {
  const out = {};
  for (const n of names) {
    const v = clean(values[n]);
    if (v.length > TEXT_MAX) return fail(`${n} is longer than ${TEXT_MAX} characters`);
    if (v) out[n] = v;
  }
  return { out };
}

const whole = (v, min) => (/^\d+$/.test(clean(v)) && Number(clean(v)) >= min ? Number(clean(v)) : null);

// verb -> [required text fields, optional text fields]; the numbers of add and move are handled on their own
const SHAPE = {
  'add-phase': [['name'], []],
  add: [['title'], ['priority', 'depends', 'note', 'status']],
  edit: [['title'], []],
  move: [[], []],
  status: [['status'], []],
  done: [[], ['evidence']],
  reopen: [[], ['reason']],
  priority: [['priority'], []],
  note: [['text'], []],
  'follow-up': [['title'], ['priority']],
};
export const BOARD_VERBS = Object.freeze(Object.keys(SHAPE));
const LABEL = { name: 'Phase name', title: 'Title', status: 'Status', priority: 'Priority', text: 'Note' };

/**
 * The body of POST /projects/<id>/board from form values: { verb, body } or { error }. `id` is the item the form is about,
 * `rev` the board the boss was looking at. Setting DONE goes through the "done" verb, which can carry evidence.
 */
export function boardRequest(kind, values, { rev, id } = {}) {
  if (!Object.hasOwn(SHAPE, kind)) return fail('unknown change');
  let verb = kind;
  if (kind === 'status' && values.status === 'DONE') verb = 'done';
  const [need, may] = SHAPE[verb];
  for (const n of need) if (!clean(values[n])) return fail(`${LABEL[n]} is required`);
  const got = filled(values, [...need, ...may]);
  if (got.error) return got;
  const body = { rev, verb, ...(id && verb !== 'add' && verb !== 'add-phase' ? { id } : {}), ...got.out };
  if (verb === 'add') {
    const phase = whole(values.phase, 0);
    if (phase === null) return fail('Choose a phase');
    body.phase = phase;
  }
  if (verb === 'move') {
    if (clean(values.phase)) {
      const phase = whole(values.phase, 0);
      if (phase === null) return fail('Choose a phase');
      body.phase = phase;
    }
    if (clean(values.index)) {
      const index = whole(values.index, 1);
      if (index === null) return fail('Position must be a whole number, 1 or more');
      body.index = index;
    }
    if (body.phase === undefined && body.index === undefined) return fail('Choose a new phase or a position');
  }
  return { verb, body };
}

/** The key of a task's status field in the checkpoint form. */
export const taskField = (id) => `task:${id}`;

/** The body of POST /missions/<id>/checkpoint: only what the boss filled in. { body } or { error }. */
export function checkpointRequest(values, { rev }) {
  const got = filled(values, ['status', 'owner', 'next', 'note', 'blocker', 'evidence']);
  if (got.error) return got;
  const body = { rev, ...got.out };
  if (values.clearBlockers === true) body.clearBlockers = true;
  const tasks = Object.entries(values).filter(([k, v]) => k.startsWith('task:') && clean(v)).map(([k, v]) => `${k.slice(5)}=${clean(v)}`);
  if (tasks.length) body.tasks = tasks;
  return Object.keys(body).length > 1 ? { body } : fail('Nothing to record: fill in at least one field');
}

// ---- confirmation -------------------------------------------------------------------------------------------------

const quoted = (s) => `"${s}"`;
const ENDED = ['DONE', 'CANCELLED'];

/** What to ask before this board change is sent, or null when it needs no confirmation. `item` is the item as shown. */
export function boardConfirm(body, { item, project }) {
  const where = `board.md of ${project}`;
  const ask = (q, what) => `${q}\n\nThis writes to ${where}: ${what}`;
  if (body.verb === 'done') return ask(`Set ${body.id} to DONE?`, `status: DONE and the item is ticked. ${body.evidence ? `Evidence added to its notes: ${quoted(body.evidence)}.` : 'No evidence is added.'}`);
  if (body.verb === 'reopen') return ask(`Reopen ${body.id}?`, `status: READY.${body.reason ? ` Added to its notes: ${quoted(`reopened: ${body.reason}`)}.` : ''}`);
  if (body.verb === 'status' && body.status === 'CANCELLED') return ask(`Set ${body.id} to CANCELLED?`, 'status: CANCELLED. The item stays on the board.');
  if (body.verb === 'status' && ENDED.includes(item?.status) && body.status !== item.status) return ask(`Reopen ${body.id}?`, `status: ${body.status} (it is ${item.status} now).`);
  if (body.verb === 'edit') return ask(`Change the title of ${body.id}?`, `the title becomes ${quoted(body.title)}.`);
  if (body.verb === 'priority') return ask(`Change the priority of ${body.id}?`, `priority: ${body.priority}.`);
  if (body.verb === 'move') return ask(`Move ${body.id}?`, [body.phase !== undefined ? `to Phase ${body.phase}` : '', body.index !== undefined ? `to position ${body.index}` : ''].filter(Boolean).join(', ') + '.');
  if (body.verb === 'add' && ENDED.includes(body.status)) return ask(`Add an item that is already ${body.status}?`, `a new item in Phase ${body.phase}, ${quoted(body.title)}, with status: ${body.status}.${body.note ? ` Notes: ${quoted(body.note)}.` : ''}`);
  return null;
}

/** What to ask before this checkpoint is sent, or null. */
export function checkpointConfirm(body, { mission, project }) {
  const lines = [];
  if (body.status === 'COMPLETED' || body.status === 'ABANDONED') lines.push(`Status: ${body.status}. A ${body.status} mission takes no more checkpoints.`);
  const done = arr(body.tasks).filter((t) => t.endsWith('=DONE'));
  if (done.length) lines.push(`Tasks set to DONE: ${done.map((t) => t.split('=')[0]).join(', ')}.`);
  if (body.clearBlockers) lines.push(`All listed blockers are removed from the Blockers section (they stay in the checkpoint log)${body.blocker ? `, then this one is added: ${quoted(body.blocker)}` : ''}.`);
  if (!lines.length) return null;
  const rest = [
    body.status && !lines[0].startsWith('Status:') ? `Status: ${body.status}.` : '',
    arr(body.tasks).length > done.length ? `Other task changes: ${body.tasks.filter((t) => !done.includes(t)).join(', ')}.` : '',
    ...['owner', 'next', 'note', 'evidence'].map((k) => (body[k] ? `${k}: ${quoted(body[k])}` : '')),
    !body.clearBlockers && body.blocker ? `New blocker: ${quoted(body.blocker)}` : '',
  ].filter(Boolean);
  return `Record this checkpoint on ${mission}?\n\nThis writes to mission ${mission} of ${project}:\n${[...lines, ...rest].join('\n')}`;
}

// ---- Wire client --------------------------------------------------------------------------------------------------

export const STALE_TEXT = 'The file changed since you opened this form, so nothing was written. Your text is kept. Check the new content, then submit again.';
export const UNKNOWN_WRITE_TEXT = 'The Wire did not answer, so it is not known whether the change was written. Check the board before you send it again.';
export const UNREACHABLE_TEXT = 'The Wire cannot be reached. What you see may be out of date. Trying again every 5 seconds.';

/** Error answer -> { kind, error, message }. The Wire's own message is shown (it never holds a disk path). */
export function mapError(status, data) {
  const error = typeof data?.error === 'string' ? data.error : '';
  const said = typeof data?.message === 'string' ? data.message : '';
  if (status === 401) return { kind: 'forbidden', error, message: 'The Wire restarted or this page lost its token. Reload the page.' };
  if (status === 403) return { kind: 'forbidden', error, message: 'The Wire refused this page (origin check). Reload the page from the Wire\'s own address.' };
  if (status === 409 && error === 'stale') return { kind: 'stale', error, message: STALE_TEXT };
  if (status === 404) return { kind: 'notfound', error, message: said || 'Not found. If this is every request, the running Wire may be too old to have the Mission Board routes.' };
  return { kind: 'refused', error, message: said || `The request failed (${status}).` };
}

/** Every method resolves to { ok: true, data } or { ok: false, status, kind, error, message }; it never throws. */
export function createBoardClient({ fetchImpl = (...a) => fetch(...a), token = () => '' } = {}) {
  async function call(path, body) {
    const init = { headers: { 'X-Argent-Boss': token() }, cache: 'no-store' };
    if (body !== undefined) {
      init.method = 'POST';
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    let res;
    try { res = await fetchImpl(path, init); } catch { return { ok: false, status: 0, kind: 'unreachable', error: '', message: UNREACHABLE_TEXT }; }
    let data = null;
    try { data = await res.json(); } catch { /* no body */ }
    if (res.ok && data) return { ok: true, status: res.status, data };
    return { ok: false, status: res.status, ...mapError(res.status, data) };
  }
  const e = encodeURIComponent;
  return {
    projects: () => call('/projects'),
    overview: (p) => call(`/projects/${e(p)}`),
    board: (p) => call(`/projects/${e(p)}/board`),
    missions: (p) => call(`/projects/${e(p)}/missions`),
    mission: (p, m) => call(`/missions/${e(m)}?project=${e(p)}`),
    postBoard: (p, body) => call(`/projects/${e(p)}/board`, body),
    postCheckpoint: (p, m, body) => call(`/missions/${e(m)}/checkpoint?project=${e(p)}`, body),
  };
}
