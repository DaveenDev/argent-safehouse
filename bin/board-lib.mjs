// Mission Board library: parse, check and write back a project's board.md (plain Markdown, no dependencies).
//   import { parseBoard, serializeBoard, addItem, setStatus } from './board-lib.mjs';
// Round-trip safe: every line keeps its raw text and line ending, so parse then serialize of an unchanged board
// returns the input byte for byte (blank lines, free text, unknown keys, CRLF or LF, trailing newline or not).
// Operations mutate the board in place and only rewrite the lines they change. An operation on an unknown or
// duplicated item ID, or with a bad value, throws and leaves the board unchanged.
// Warnings: board.warnings holds parse warnings ("line N: ..."); board.opWarnings holds warnings from operations
// (a new depends_on/parent pointing at an ID, at or below the highest ID, that is not on the board).
// Rules the code enforces: items are never removed (serializeBoard throws if a parsed item went missing),
// IDs are never reused (next ID = max of **Last ID:** and every <PFX>-NNN anywhere in the file, plus one; a new
// reference above that max throws), a follow-up is a new item with parent:, and the checkbox is [x] exactly when a
// status write sets DONE. Metadata is indented by one tab or 2+ spaces. Text fields are one line, max 500 chars.
// Regexes never put a lazy capture before \s*$ (quadratic on long whitespace runs): capture greedily, trim in JS.
// Non-ASCII characters are built with fromCharCode so this source stays plain ASCII.

export const STATUSES = ['BACKLOG', 'READY', 'IN_PROGRESS', 'BLOCKED', 'DONE', 'CANCELLED'];
export const PRIORITIES = ['low', 'normal', 'high', 'urgent'];
export const KNOWN_KEYS = ['status', 'priority', 'depends_on', 'mission', 'parent', 'notes'];
export const TEXT_MAX = 500;

const EM = String.fromCharCode(0x2014);   // the dash the writer uses; parsing also accepts an en dash or a hyphen
const EN = String.fromCharCode(0x2013);
const BOM = String.fromCharCode(0xfeff);
const DASHES = `[${EM}${EN}-]`;
const PHASE_RE = new RegExp(`^##\\s+Phase\\s+(\\d+)\\s*${DASHES}(.*)$`);
const PHASE_LIKE = /^##\s+Phase\b/i;
const OTHER_HEADING = /^##\s+\S/;
const ITEM_RE = new RegExp(`^( ?)-\\s+\\[([ xX])\\]\\s+([A-Z][A-Z0-9]*-\\d{3,})(?:\\s*${DASHES}(.*)|\\s*)$`);
const ITEM_LIKE = /^ ?[-*]\s+\[[ xX]?\]/;
const META_RE = /^([ \t]+)([A-Za-z_][\w-]*)[ \t]*:(.*)$/;
const INDENTED = /^(?:\t| {2})[ \t]*\S/;
const SHALLOW_META = /^ \t?[A-Za-z_][\w-]*[ \t]*:/;   // one space (or space+tab): looks like metadata but is not
const ID_RE = /^[A-Z][A-Z0-9]*-\d{3,}$/;
const TITLE_RE = /^#\s(.*)$/;
const PREFIX_RE = /^\*\*Prefix:\*\*(.*)$/;
const LAST_ID_RE = /^(\*\*Last ID:\*\*[ \t]*(?![ \t]))(.*)$/;   // (?![ \t]): or a long run is retried at every length (quadratic)
const LEADING_ID = /^([A-Z][A-Z0-9]*-\d{3,})(?!\w)/;   // an ID at the start of an annotated Last ID value
const PREFIX_MAX = 32;   // a longer **Prefix:** is no prefix: it would be searched for, and quoted, all over the file

const bare = (raw) => (raw.startsWith(BOM) ? raw.slice(1) : raw);
const isBlank = (raw) => bare(raw).trim() === '';
const idNumber = (id) => BigInt(id.slice(id.lastIndexOf('-') + 1));   // BigInt: a number past 2^53 must not lose digits

/** { indent, key, value } for a metadata line (one tab or 2+ spaces, then key: value), else null. */
function meta(raw) {
  const m = META_RE.exec(raw);
  return m && (m[1].startsWith('\t') || m[1].startsWith('  ')) ? { indent: m[1], key: m[2], value: m[3].trim() } : null;
}

/** The prefix on a "**Prefix:** PFX" line: the prefix, null when empty, undefined when not such a line. */
function prefixOf(raw) {
  const m = PREFIX_RE.exec(bare(raw));
  if (!m) return undefined;
  const v = m[1].trim();
  if (v === '') return null;
  return v.length <= PREFIX_MAX && /^[A-Z][A-Z0-9]*$/.test(v) ? v : undefined;
}

/** { lead, value, trail, note } for a "**Last ID:** PFX-NNN" line, else undefined. note: a hand-written note follows the ID. */
function lastIdOf(raw) {
  const s = bare(raw);
  const m = LAST_ID_RE.exec(s);
  if (!m) return undefined;
  const value = m[2].trimEnd();
  const lead = raw.slice(0, raw.length - s.length) + m[1];
  // plain: empty or exactly an ID, so the library may rewrite it. Anything else is the boss's text and is never rewritten:
  // note 'note' = starts with an ID ("ARG-015 (bumped)", "ARG-015,x": the ID is read); 'unreadable' = no ID in front ("arg-015 (x)").
  if (value === '' || ID_RE.test(value)) return { lead, value, trail: m[2].slice(value.length), note: null };
  const id = LEADING_ID.exec(value);
  return id ? { lead, value: id[1], trail: '', note: 'note' } : { lead, value: '', trail: '', note: 'unreadable' };
}

/** Parses board text. Never throws: anything odd is kept as written and reported in board.warnings. */
export function parseBoard(text) {
  text = String(text ?? '');
  const parts = text.split(/(\r\n|\n)/);
  const lines = [];
  for (let i = 0; i < parts.length; i += 2) lines.push({ raw: parts[i], eol: parts[i + 1] ?? '', n: i / 2 + 1 });
  const last = lines[lines.length - 1];
  const finalNewline = last.raw === '' && last.eol === '';
  if (finalNewline) lines.pop();

  // New lines follow the file's endings: the commoner one (a mixed file), the first one on a tie, LF when there is none.
  const crlfCount = lines.filter((l) => l.eol === '\r\n').length;
  const lfCount = lines.filter((l) => l.eol === '\n').length;
  const first = lines.find((l) => l.eol)?.eol ?? '\n';
  const board = newBoard(crlfCount > lfCount ? '\r\n' : lfCount > crlfCount ? '\n' : first, finalNewline);
  const warn = (n, msg) => board.warnings.push(`line ${n}: ${msg}`);
  let phase = null, item = null, pending = [], stray = null;   // stray: the last ## heading that is not a phase heading
  const pushRaw = (l) => (phase ? phase.body.push({ line: l }) : board.head.push(l));
  const flush = (toItem) => { for (const l of pending) toItem ? item.lines.push(l) : pushRaw(l); pending = []; };
  const numbers = new Set();

  for (const l of lines) {
    const s = bare(l.raw);
    if (isBlank(l.raw)) { item ? pending.push(l) : pushRaw(l); continue; }
    if (item && INDENTED.test(s)) { flush(true); item.lines.push(l); continue; }
    if (item && SHALLOW_META.test(s)) warn(l.n, `"key: value" under ${item.id} is indented by one space, so it is free text, not metadata; indent it by two spaces or a tab`);
    flush(false);
    item = null;
    let m = PHASE_RE.exec(s);
    if (m) {
      const number = Number(m[1]);
      if (numbers.has(number)) warn(l.n, `duplicate phase number ${number}; kept, but it cannot be used by number`);
      numbers.add(number);
      phase = makePhase(number, l);
      board.phases.push(phase);
      stray = null;
      continue;
    }
    if (PHASE_LIKE.test(s)) { warn(l.n, `looks like a phase heading but is not "## Phase <n> ${EM} <name>"; kept as text`); stray = s.trim(); pushRaw(l); continue; }
    if (OTHER_HEADING.test(s)) { stray = s.trim(); pushRaw(l); continue; }
    m = ITEM_RE.exec(s);
    if (m && !phase) { warn(l.n, `item ${m[3]} comes before any phase heading; kept as text`); pushRaw(l); continue; }
    if (m && stray) {   // once per heading, quoted short: a huge heading over many items must not multiply
      warn(l.n, `item ${m[3]} is under "${stray.slice(0, 80)}", which is not a phase heading, so it counts as part of Phase ${phase.number}`);
      stray = null;
    }
    if (m) { item = { id: m[3], line: l, lines: [] }; phase.body.push({ item }); continue; }
    if (ITEM_LIKE.test(s)) { warn(l.n, 'looks like an item but has no valid ID (PFX-NNN, 3+ digits); kept as text'); pushRaw(l); continue; }
    pushRaw(l);
  }
  flush(false);

  const all = allItems(board);
  const refs = [];
  for (const it of all) derive(it, warn, refs);
  const firstLine = new Map();
  const prefix = board.prefix;   // once: the getter reads through every line above the first phase
  for (const it of all) {
    if (firstLine.has(it.id)) {
      warn(it.line.n, `duplicate ID ${it.id} (first on line ${firstLine.get(it.id)}); both kept, operations on it will fail until fixed by hand`);
    } else firstLine.set(it.id, it.line.n);
    board.originalIds.set(it.id, (board.originalIds.get(it.id) ?? 0) + 1);
    if (prefix && !it.id.startsWith(`${prefix}-`)) warn(it.line.n, `ID ${it.id} does not use the board prefix ${prefix}`);
  }
  for (const l of board.head) {
    const v = lastIdOf(l.raw);
    if (v?.note === 'note') warn(l.n, 'the **Last ID:** line has a hand-written note; it is left as written, and the ID before the note is read');
    else if (v?.note) warn(l.n, 'the **Last ID:** line does not start with an ID (PFX-NNN); it is left as written and no ID is read from it');
  }
  for (const r of refs) if (!firstLine.has(r.id)) warn(r.n, `${r.key} ${r.id} under ${r.owner} is not on this board`);
  return board;
}

/** Writes the board back to text. Throws if any item present when parsed is missing. */
export function serializeBoard(board) {
  const out = allLines(board);
  const counts = new Map();
  for (const it of allItems(board)) counts.set(it.id, (counts.get(it.id) ?? 0) + 1);
  for (const [id, n] of board.originalIds) {
    if ((counts.get(id) ?? 0) < n) throw new Error(`serializeBoard: item ${id} is missing; board items are never removed`);
  }
  const lastIdx = out.length - 1;
  return out.map((l, i) => l.raw + (i < lastIdx || board.finalNewline ? (l.eol || board.eol) : '')).join('');
}

/** The item with this ID, or null. Throws if the ID is duplicated on the board. */
export function findItem(board, id) {
  const hits = allItems(board).filter((it) => it.id === id);
  if (hits.length > 1) throw new Error(`${id} is a duplicate ID on this board (${hits.length} items); fix it by hand first`);
  return hits[0] ?? null;
}

/** Appends "## Phase <n> - <name>" (with the em dash) with n one past the highest phase. Returns n. */
export function addPhase(board, name) {
  name = oneLine(name, 'phase name');
  const number = board.phases.reduce((max, p) => Math.max(max, p.number), 0) + 1;
  const out = allLines(board);
  const last = out[out.length - 1];
  if (last && !isBlank(last.raw)) {
    const blank = { raw: '', eol: '' };
    board.phases.length ? board.phases[board.phases.length - 1].body.push({ line: blank }) : board.head.push(blank);
  }
  board.phases.push(makePhase(number, { raw: `## Phase ${number} ${EM} ${name}`, eol: '' }));
  return number;
}

/** Adds an item at the end of a phase. Fields: title (required), status, priority, depends_on, mission, parent, notes. Returns the new ID. */
export function addItem(board, phaseNumber, fields = {}) {
  return addTo(board, getPhase(board, phaseNumber), fields);
}

/** A follow-up is a new item with parent: <parentId> (the old item is never reopened). Returns the new ID. */
export function followUp(board, parentId, fields = {}) {
  const parent = getItem(board, parentId);
  const phase = fields.phase !== undefined ? getPhase(board, fields.phase) : board.phases.find((p) => p.body.some((e) => e.item === parent));
  return addTo(board, phase, { ...fields, parent: parentId });
}

export function editItem(board, id, { title } = {}) {
  const it = getItem(board, id);
  title = oneLine(title, 'title');
  const m = ITEM_RE.exec(bare(it.line.raw));
  it.line.raw = `${it.line.raw.startsWith(BOM) ? BOM : ''}${m[1]}- [${m[2]}] ${it.id} ${EM} ${title}`;
  return derive(it);
}

/** Sets the status line and syncs the checkbox: [x] exactly when DONE. */
export function setStatus(board, id, status) {
  const it = getItem(board, id);
  if (!STATUSES.includes(status)) throw new Error(`status must be one of ${STATUSES.join(', ')}, not "${status}"`);
  setMeta(it, 'status', status);
  setChecked(it, status === 'DONE');
  return derive(it);
}

export function setPriority(board, id, priority) {
  const it = getItem(board, id);
  if (!PRIORITIES.includes(priority)) throw new Error(`priority must be one of ${PRIORITIES.join(', ')}, not "${priority}"`);
  setMeta(it, 'priority', priority);
  return derive(it);
}

/** Appends to the item's notes line ("old; new"), or adds one. */
export function addNote(board, id, text) {
  const it = getItem(board, id);
  text = oneLine(text, 'note');
  const joined = it.notes ? `${it.notes}; ${text}` : text;
  if (joined.length > TEXT_MAX) {
    throw new Error(`notes on ${id} would be ${joined.length} characters, over the ${TEXT_MAX} limit (${it.notes ? it.notes.length : 0} already there); shorten the note, or keep the long text in the mission file and point to it`);
  }
  setMeta(it, 'notes', oneLine(joined, 'notes'));
  return derive(it);
}

/** Moves an item to position `index` among the items of `phase` (defaults: its own phase, the end). */
export function moveItem(board, id, { phase, index } = {}) {
  const it = getItem(board, id);
  const from = board.phases.find((p) => p.body.some((e) => e.item === it));
  const to = phase === undefined ? from : getPhase(board, phase);
  const entry = from.body.find((e) => e.item === it);
  from.body.splice(from.body.indexOf(entry), 1);
  insert(to, entry, index);
  return it;
}

// ---- internals ----

function newBoard(eol, finalNewline) {
  return {
    eol, finalNewline, head: [], phases: [], warnings: [], opWarnings: [], originalIds: new Map(),
    get title() { const l = this.head.find((x) => TITLE_RE.test(bare(x.raw))); return l ? TITLE_RE.exec(bare(l.raw))[1].trim() : null; },
    get prefix() { for (const x of this.head) { const p = prefixOf(x.raw); if (p !== undefined) return p; } return null; },
    // Only tests read this. On an annotated line it is the ID the boss wrote, which goes out of date after adds (the line is never rewritten).
    get lastId() { for (const x of this.head) { const v = lastIdOf(x.raw); if (v) return v.value || null; } return null; },
  };
}

function makePhase(number, line) {
  const m = PHASE_RE.exec(bare(line.raw));
  return { number, name: m ? m[2].trim() : '', line, body: [], get items() { return this.body.filter((e) => e.item).map((e) => e.item); } };
}

const allItems = (board) => board.phases.flatMap((p) => p.items);

function allLines(board) {
  const out = [...board.head];
  for (const p of board.phases) {
    out.push(p.line);
    for (const e of p.body) {
      if (!e.item) { out.push(e.line); continue; }
      out.push(e.item.line);
      for (const l of e.item.lines) out.push(l);   // one by one: a very long list as call arguments overflows the stack
    }
  }
  return out;
}

function getItem(board, id) {
  const it = findItem(board, id);
  if (!it) throw new Error(`no item ${id} on this board`);
  return it;
}

function getPhase(board, number) {
  const hits = board.phases.filter((p) => p.number === Number(number));
  if (!hits.length) throw new Error(`no Phase ${number} on this board`);
  if (hits.length > 1) throw new Error(`Phase ${number} appears ${hits.length} times on this board; fix it by hand first`);
  return hits[0];
}

function oneLine(value, what) {
  const raw = String(value ?? '');
  if (raw.length > TEXT_MAX) throw new Error(`${what} is longer than ${TEXT_MAX} characters (${raw.length}); shorten it`);
  const s = raw.trim();
  if (!s) throw new Error(`${what} must not be empty`);
  if (/[\r\n]/.test(s)) throw new Error(`${what} must not contain a line break`);
  return s;
}

function idList(value, what) {
  const list = Array.isArray(value) ? value : String(value).split(/[,\s]+/);
  const ids = list.map((x) => String(x).trim()).filter(Boolean);
  for (const id of ids) if (!ID_RE.test(id)) throw new Error(`${what} "${id}" is not an ID (PFX-NNN)`);
  return ids;
}

/** Highest number of any <prefix>-NNN anywhere in the file (items, text, references, **Last ID:**). */
function maxNumber(board, prefix) {
  const re = new RegExp(`\\b${prefix}-(\\d{3,})\\b`, 'g');
  let max = 0n;
  for (const l of allLines(board)) for (const m of l.raw.matchAll(re)) { const n = BigInt(m[1]); if (n > max) max = n; }
  return max;
}

function requirePrefix(board) {
  const prefix = board.prefix;
  if (!prefix) throw new Error('this board has no **Prefix:** line, so no new ID can be made');
  return prefix;
}

function nextId(board) {
  const prefix = requirePrefix(board);
  const id = `${prefix}-${String(maxNumber(board, prefix) + 1n).padStart(3, '0')}`;
  const at = board.head.findIndex((x) => lastIdOf(x.raw));
  if (at >= 0) {
    const v = lastIdOf(board.head[at].raw);
    if (v.note) board.opWarnings.push(`the **Last ID:** line has hand-written text, so it was left as written and no second line was added (the new ID is ${id})`);
    else board.head[at].raw = `${v.lead}${id}${v.trail}`;
  } else {
    const p = board.head.findIndex((x) => prefixOf(x.raw) !== undefined);
    board.head.splice(p + 1, 0, { raw: `**Last ID:** ${id}`, eol: '' });
  }
  return id;
}

function addTo(board, phase, fields) {
  const title = oneLine(fields.title, 'title');
  const meta = [];
  if (fields.status !== undefined) {
    if (!STATUSES.includes(fields.status)) throw new Error(`status must be one of ${STATUSES.join(', ')}, not "${fields.status}"`);
    meta.push(['status', fields.status]);
  }
  if (fields.priority !== undefined) {
    if (!PRIORITIES.includes(fields.priority)) throw new Error(`priority must be one of ${PRIORITIES.join(', ')}, not "${fields.priority}"`);
    meta.push(['priority', fields.priority]);
  }
  const deps = fields.depends_on !== undefined ? idList(fields.depends_on, 'depends_on') : [];
  if (deps.length) meta.push(['depends_on', deps.join(', ')]);
  if (fields.mission !== undefined) meta.push(['mission', oneLine(fields.mission, 'mission')]);
  const parent = fields.parent !== undefined ? idList(fields.parent, 'parent') : [];
  if (parent.length > 1) throw new Error('parent must be a single ID');
  if (parent.length) meta.push(['parent', parent[0]]);
  if (fields.notes !== undefined) meta.push(['notes', oneLine(fields.notes, 'notes')]);
  for (const [k, v] of meta) if (`  ${k}: ${v}`.length > TEXT_MAX + 20) throw new Error(`${k} is longer than ${TEXT_MAX} characters`);

  const prefix = requirePrefix(board);
  const max = maxNumber(board, prefix);
  const known = new Set(allItems(board).map((it) => it.id));
  const missing = [];
  for (const ref of [...deps, ...parent]) {
    if (ref.startsWith(`${prefix}-`) && idNumber(ref) > max) throw new Error(`${ref} is above the highest ID on this board (${prefix}-${String(max).padStart(3, '0')}); it would point at a future item`);
    if (!known.has(ref)) missing.push(ref);
  }
  const id = nextId(board);
  for (const ref of missing) board.opWarnings.push(`${id} refers to ${ref}, which is not on this board`);
  const status = fields.status ?? 'BACKLOG';
  const item = {
    id,
    line: { raw: `- [${status === 'DONE' ? 'x' : ' '}] ${id} ${EM} ${title}`, eol: '' },
    lines: meta.map(([k, v]) => ({ raw: `  ${k}: ${v}`, eol: '' })),
  };
  derive(item);
  insert(phase, { item }, Infinity);
  return id;
}

/** Puts an entry before the index-th item of the phase, or after its last item (or its leading text if none). */
function insert(phase, entry, index = Infinity) {
  const items = phase.body.filter((e) => e.item);
  const i = Math.max(0, Math.min(Number.isFinite(Number(index)) ? Number(index) : items.length, items.length));
  let at;
  if (i < items.length) at = phase.body.indexOf(items[i]);
  else if (items.length) at = phase.body.indexOf(items[items.length - 1]) + 1;
  else {
    at = 0;
    phase.body.forEach((e, k) => { if (!isBlank(e.line.raw)) at = k + 1; });
  }
  phase.body.splice(at, 0, entry);
}

function setMeta(item, key, value) {
  let found = null, indent = null;
  for (const l of item.lines) {
    const mm = meta(l.raw);
    if (!mm) continue;
    indent ??= mm.indent;
    if (mm.key === key) found = { l, indent: mm.indent };
  }
  if (found) found.l.raw = `${found.indent}${key}: ${value}`;
  else item.lines.push({ raw: `${indent ?? '  '}${key}: ${value}`, eol: '' });
}

function setChecked(item, on) {
  const m = ITEM_RE.exec(bare(item.line.raw));
  if ((m[2] !== ' ') === on) return;
  item.line.raw = item.line.raw.replace(/\[[ xX]\]/, on ? '[x]' : '[ ]');
}

/** Recomputes an item's fields from its raw lines. With `warn`, reports problems (parse time only). */
function derive(item, warn = () => {}, refs = []) {
  const m = ITEM_RE.exec(bare(item.line.raw));
  const n = item.line.n;
  Object.assign(item, { title: (m[4] ?? '').trim(), checked: m[2] !== ' ', status: null, priority: null, depends_on: [], mission: null, parent: null, notes: null, extra: Object.create(null) });
  const seen = new Set();
  let statusRaw = null;
  for (const l of item.lines) {
    if (isBlank(l.raw)) continue;
    const mm = meta(l.raw);
    if (!mm) { warn(l.n, `indented text under ${item.id} is not "key: value"; kept as is`); continue; }
    const { key, value } = mm;
    if (!KNOWN_KEYS.includes(key)) {
      item.extra[key] = value;
      warn(l.n, `unknown key "${key}" under ${item.id}; kept`);
      continue;
    }
    if (seen.has(key)) warn(l.n, `second "${key}" line under ${item.id}; the last one counts`);
    seen.add(key);
    if (key === 'status') {
      statusRaw = value;
      if (!STATUSES.includes(value)) warn(l.n, `status "${value}" under ${item.id} is not one of ${STATUSES.join(', ')}; kept, the checkbox counts`);
    } else if (key === 'priority') {
      item.priority = value;
      if (!PRIORITIES.includes(value)) warn(l.n, `priority "${value}" under ${item.id} is not one of ${PRIORITIES.join(', ')}; kept`);
    } else if (key === 'depends_on' || key === 'parent') {
      const ids = value.split(/[,\s]+/).filter(Boolean);
      for (const id of ids) {
        if (ID_RE.test(id)) refs.push({ id, n: l.n, key, owner: item.id });
        else warn(l.n, `${key} "${id}" under ${item.id} is not an ID; kept`);
      }
      if (key === 'depends_on') item.depends_on = ids;
      else item.parent = value || null;
    } else item[key] = value;
  }
  if (statusRaw !== null && STATUSES.includes(statusRaw)) {
    item.status = statusRaw;
    if ((statusRaw === 'DONE') !== item.checked) warn(n, `checkbox [${item.checked ? 'x' : ' '}] disagrees with status ${statusRaw} on ${item.id}; the status line counts`);
  } else item.status = item.checked ? 'DONE' : 'BACKLOG';
  return item;
}
