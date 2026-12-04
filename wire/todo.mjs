// The Handler's to-do list: one small JSON file (handler-todo.json at the app root, or ARGENT_TODO_FILE).
// Shape: { "version": 1, "items": [{ id, text, status: "todo"|"doing"|"done", source: "chat"|"cli"|"file", createdAt, updatedAt, sentAt? }] }
// sentAt: set once the text has really been written to the Handler's terminal; a "doing" item without it was never delivered.
// The Wire (GET/POST /todo) and the CLI (bin/todo.mjs) both use this module, so the Wire may be down and the list still works.
// Zero dependencies. The file is meant to be hand-edited: every read is tolerant, every write is atomic (temp file + rename),
// and a file that is not valid JSON is never overwritten: the first copy goes to <file>.bak and writes are refused until it is fixed.
import { readFileSync, writeFileSync, renameSync, copyFileSync, unlinkSync, statSync, existsSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const VERSION = 1;
export const TEXT_MAX = 2000;       // characters per item
export const ITEMS_MAX = 500;       // items in the file
export const DONE_KEEP = 50;        // finished items kept for reference; older ones are dropped on the next write
export const STATUSES = ['todo', 'doing', 'done'];
export const SOURCES = ['chat', 'cli', 'file'];
const ID_RE = /^[\w-]{1,40}$/;
const WRITE_TRIES = 3;              // a write that sees the file change underneath it reads again and retries this often

/** The list file: ARGENT_TODO_FILE, else handler-todo.json next to .argent-console.json (the app root). */
export function todoFile(env = process.env) {
  return env.ARGENT_TODO_FILE || fileURLToPath(new URL('../handler-todo.json', import.meta.url));
}

/** What to tell a person about a file that cannot be used. `where` is a file name (for the page) or a full path (for the CLI). */
export function describeCorrupt(reason, where) {
  return reason === 'bad json' ? `${where} is not valid JSON (the first copy is in ${where}.bak). Fix or delete it.` : `${where}: ${reason}`;
}

/**
 * Plain single-line text. Control characters (newlines and tabs included) become spaces, runs of spaces collapse, and every
 * invisible format character (zero-width, LRM/RLM, bidi overrides, BOM, the U+E0000 tag block: all of \p{Cf}, plus U+061C) is removed,
 * so nothing can hide in an item.
 */
export const cleanText = (s) => (typeof s === 'string' ? s : '')
  .replace(/[\x00-\x1f\x7f-\x9f\p{Zl}\p{Zp}]+/gu, ' ')
  .replace(/\p{Cf}+/gu, '')
  .replace(/\s+/g, ' ').trim();
const capText = (s) => (s.length > TEXT_MAX ? s.slice(0, TEXT_MAX).trim() : s);

const iso = (v, fallback) => {
  const t = typeof v === 'number' ? v : typeof v === 'string' ? Date.parse(v) : NaN;
  return Number.isFinite(t) && t > 0 && t < 8.64e15 ? new Date(t).toISOString() : fallback;
};

function newId(taken) {
  for (;;) { const id = randomBytes(3).toString('hex'); if (!taken.has(id)) return id; }
}

/**
 * Turn whatever a person (or an old version) wrote into a clean list. Never throws.
 * Returns { items, changed } (changed: something had to be repaired, so the file is worth rewriting) or { error }.
 * At most ITEMS_MAX items are kept (finished ones go first).
 */
export function normalize(raw, now = Date.now()) {
  const stamp = new Date(now).toISOString();
  const arr = Array.isArray(raw) ? raw : raw && typeof raw === 'object' ? (raw.items ?? []) : null;
  if (!Array.isArray(arr)) return { error: 'the file has no items list' };
  let changed = Array.isArray(raw) || raw.version !== VERSION;
  let items = [];
  const taken = new Set();
  for (const e of arr) {
    const o = typeof e === 'string' ? { text: e } : e && typeof e === 'object' && !Array.isArray(e) ? e : null;
    const text = o ? capText(cleanText(o.text)) : '';
    if (!text) { changed = true; continue; }                              // nothing to do: dropped
    if (text !== o.text) changed = true;
    let id = typeof o.id === 'string' && ID_RE.test(o.id) && !taken.has(o.id) ? o.id : null;
    if (!id) { id = newId(taken); changed = true; }
    taken.add(id);
    const status = STATUSES.includes(o.status) ? o.status : 'todo';
    const source = SOURCES.includes(o.source) ? o.source : 'file';
    const createdAt = iso(o.createdAt, stamp), updatedAt = iso(o.updatedAt, createdAt);
    const sentAt = status === 'todo' ? undefined : iso(o.sentAt, undefined);   // only an item that left the list can have been sent
    if (status !== o.status || source !== o.source || createdAt !== o.createdAt || updatedAt !== o.updatedAt || sentAt !== o.sentAt) changed = true;
    items.push({ id, text, status, source, createdAt, updatedAt, ...(sentAt ? { sentAt } : {}) });
  }
  if (items.length > ITEMS_MAX) {
    let over = items.length - ITEMS_MAX;
    const oldestDone = items.filter((i) => i.status === 'done').sort((a, b) => Date.parse(a.updatedAt) - Date.parse(b.updatedAt));
    const drop = new Set(oldestDone.slice(0, over));
    over -= drop.size;
    items = items.filter((i) => !drop.has(i));
    if (over > 0) items = items.slice(0, ITEMS_MAX);
    changed = true;
  }
  return { items, changed };
}

/** Write the file atomically. Throws on failure (the temp file is removed). */
export function atomicWrite(file, text, { before } = {}) {
  const tmp = `${file}.${process.pid}.${randomBytes(3).toString('hex')}.tmp`;
  try {
    writeFileSync(tmp, text, 'utf8');
    if (before && !before()) { const e = new Error('file changed'); e.code = 'ECHANGED'; throw e; }   // last look just before the rename
    for (let i = 0; ; i++) {
      try { renameSync(tmp, file); return; }
      catch (err) {                                                      // Windows: the target may be open in a reader for a moment
        if (i >= 5 || !['EPERM', 'EBUSY', 'EACCES'].includes(err.code)) throw err;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20 * (i + 1));
      }
    }
  } catch (err) { try { unlinkSync(tmp); } catch { /* not there */ } throw err; }
}

/** A cheap fingerprint of the file as it is on disk ('none' when missing), to notice a change made by someone else. */
function sigOf(file) {
  try { const st = statSync(file); return `${st.mtimeMs}:${st.size}`; } catch { return 'none'; }
}

/** The store over one file. Every call reads the file again, so edits made outside show up at once. */
export function createTodoStore({ file = todoFile(), now = Date.now } = {}) {
  /** { items, sig, error? }. error: 'bad json' (a first copy is in <file>.bak) | 'unreadable' | a shape message. Repairs are written back. */
  function load() {
    const sig = sigOf(file);
    let text;
    try { text = readFileSync(file, 'utf8'); }
    catch (err) { return err.code === 'ENOENT' ? { items: [], sig } : { items: [], sig, error: 'unreadable' }; }
    if (!text.trim()) return { items: [], sig };
    let raw;
    try { raw = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text); }
    catch {
      const bak = `${file}.bak`;
      if (!existsSync(bak)) { try { copyFileSync(file, bak); } catch { /* best effort */ } }   // the FIRST copy stays: a later corrupt state never replaces it
      return { items: [], sig, error: 'bad json' };
    }
    const r = normalize(raw, now());
    if (r.error) return { items: [], sig, error: r.error };
    if (r.changed) { try { save(r.items, sig); } catch { /* read-only file, or it changed meanwhile: still usable, repaired next time */ } }
    return { items: r.items, sig };
  }

  /** Write the list; throws (code ECHANGED) when the file is no longer the one that was read (`sig`). */
  function save(items, sig) {
    const done = items.filter((i) => i.status === 'done').sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
    const drop = new Set(done.slice(DONE_KEEP));
    const keep = drop.size ? items.filter((i) => !drop.has(i)) : items;
    if (sig !== undefined && sigOf(file) !== sig) { const e = new Error('file changed'); e.code = 'ECHANGED'; throw e; }
    atomicWrite(file, `${JSON.stringify({ version: VERSION, items: keep }, null, 2)}\n`, sig === undefined ? {} : { before: () => sigOf(file) === sig });
    return keep;
  }

  /** Read-modify-write; refused (with the reason) while the file cannot be read as JSON; retried when the file changes underneath. */
  function mutate(fn) {
    for (let attempt = 1; ; attempt++) {
      const cur = load();
      if (cur.error) return { error: 'corrupt', reason: cur.error };
      const r = fn(cur.items);
      if (r.error) return r;
      try { save(cur.items, cur.sig); return r; }
      catch (err) {
        if (err.code === 'ECHANGED' && attempt < WRITE_TRIES) continue;
        return err.code === 'ECHANGED' ? { error: 'busy', message: 'The to-do file kept changing while it was written. Try again.' } : { error: 'write failed', message: String(err.code ?? err.message) };
      }
    }
  }

  const find = (items, id) => items.find((i) => i.id === id);

  // Provenance. The file cannot vouch for "chat" (anything that can write it can write that word), so this process remembers
  // the ids it created itself for the boss's chat messages; every other item that claims "chat" is reported as "file".
  // After a Wire restart the memory is gone, so older chat items are reported as "file" (they get the note framing).
  const minted = new Set();
  const view = (i) => (i.source === 'chat' && !minted.has(i.id) ? { ...i, source: 'file' } : i);
  const out = (r) => (r.item ? { ...r, item: view(r.item) } : r);

  return {
    file,
    /** { version, items, error? } for GET /todo and the CLI. Items are reported with their provenance (see `minted`). */
    list() { const r = load(); return { version: VERSION, items: r.items.map(view), ...(r.error ? { error: r.error } : {}) }; },
    /** strict: refuse text over TEXT_MAX instead of cutting it (the Wire and the CLI are strict). */
    add(text, source = 'cli', { strict = true } = {}) {
      const clean = cleanText(text);
      if (!clean) return { error: 'empty' };
      if (strict && clean.length > TEXT_MAX) return { error: 'too long' };
      return out(mutate((items) => {
        if (items.length >= ITEMS_MAX) return { error: 'full' };
        const at = new Date(now()).toISOString();
        const item = { id: newId(new Set(items.map((i) => i.id))), text: capText(clean), status: 'todo', source: SOURCES.includes(source) ? source : 'file', createdAt: at, updatedAt: at };
        items.push(item);
        if (item.source === 'chat') minted.add(item.id);
        return { item };
      }));
    },
    /**
     * `expect`: only change the item when it has this status now (a claim that two Ops Room tabs cannot both win).
     * `sent`: the text has now really reached the Handler: stamp sentAt (only for doing or done). Going back to todo clears it.
     */
    setStatus(id, status, { expect, sent = false } = {}) {
      if (!STATUSES.includes(status)) return { error: 'bad status' };
      return out(mutate((items) => {
        const item = find(items, id);
        if (!item) return { error: 'not found' };
        if (expect !== undefined && item.status !== expect) return { error: 'conflict', item };
        const at = new Date(now()).toISOString();
        if (item.status !== status) { item.status = status; item.updatedAt = at; }
        if (status === 'todo') delete item.sentAt;
        else if (sent) { item.sentAt = at; item.updatedAt = at; }
        return { item };
      }));
    },
    remove(id) {
      return out(mutate((items) => {
        const i = items.findIndex((x) => x.id === id);
        if (i < 0) return { error: 'not found' };
        return { item: items.splice(i, 1)[0] };
      }));
    },
    /** An id from a short prefix (CLI). { id } | { error: 'not found' | 'ambiguous' | 'corrupt', reason? }. */
    resolve(prefix) {
      const r = load();
      if (r.error) return { error: 'corrupt', reason: r.error };
      const p = String(prefix ?? '').trim().toLowerCase();
      if (!p) return { error: 'not found' };
      const exact = r.items.find((i) => i.id.toLowerCase() === p);
      if (exact) return { id: exact.id };
      const hits = r.items.filter((i) => i.id.toLowerCase().startsWith(p));
      return hits.length === 1 ? { id: hits[0].id } : { error: hits.length ? 'ambiguous' : 'not found' };
    },
    exists: () => existsSync(file),
  };
}
