// The Mission Board Wire routes (wire/board-routes.mjs) against a real throwaway Wire and a temp projects folder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { request } from 'node:http';
import { createServer } from 'node:net';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, symlinkSync, linkSync, rmdirSync, unlinkSync, lstatSync, realpathSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { projectsRoot, createBoardRoutes } from '../wire/board-routes.mjs';
import { newMission } from '../bin/mission-lib.mjs';
import { run as boardRun } from '../bin/board.mjs';

const SERVER = fileURLToPath(new URL('../wire/server.mjs', import.meta.url));
const APP = fileURLToPath(new URL('../', import.meta.url));
const HOOK_TOKEN = 'hook-token-test', BOSS = 'boss-token-test';
const EM = String.fromCharCode(0x2014);
const BIDI = String.fromCharCode(0x202e), ESC = String.fromCharCode(27), BELL = String.fromCharCode(7);

const freePort = () => new Promise((res, rej) => {
  const srv = createServer();
  srv.on('error', rej);
  srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => res(port)); });
});

const BOARD = [
  `# Demo: Mission Board`, '**Prefix:** DEM', '**Last ID:** DEM-004', '',
  `## Phase 1 ${EM} Start`,
  `- [x] DEM-001 ${EM} First thing`, '  status: DONE',
  '',
  `## Phase 2 ${EM} Upkeep`,
  `- [ ] DEM-002 ${EM} Second thing`, '  status: IN_PROGRESS', '  priority: high', '  mission: M-001',
  `- [ ] DEM-003 ${EM} Third thing`, '  status: BLOCKED', '  depends_on: DEM-001, DEM-002', '  notes: waits on the boss',
  `- [ ] DEM-004 ${EM} Fourth thing`, '  parent: DEM-001', '',
].join('\r\n');

const PROJECT_MD = `# Demo: Project\n**Status:** active\n**Updated:** 2026-11-26 by Handler\n\n## Purpose\nA demo project\nfor tests.\n\n## Current phase\nUpkeep\n\n## Current mission\nM-001\n`;

const mission = (id, title, extra = {}) => newMission({ id, title, project: 'demo', boardItems: ['DEM-002'], owner: 'forger', objective: 'Ship it', tasks: ['Write tests', 'Write code'], next: 'Write the tests', now: new Date('2026-11-26T08:00:00Z'), ...extra });
const logged = (text, ...lines) => `${text}${lines.map((l) => `- ${l}\n`).join('')}`;   // Checkpoint log is the last section

/** A temp folder with projects/demo (board, project.md, M-001, M-002), removed after the test. Links must be removed first. */
function fixture(t) {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'argent board wire ')));
  const links = [];
  t.after(() => {
    for (const link of links) removeLink(link);
    for (const link of links) assert.ok(!linkExists(link), `link still there: ${link}`);   // never let a recursive delete follow one
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const root = join(dir, 'projects');
  const demo = join(root, 'demo');
  mkdirSync(join(demo, 'missions'), { recursive: true });
  writeFileSync(join(demo, 'board.md'), BOARD);
  writeFileSync(join(demo, 'project.md'), PROJECT_MD);
  writeFileSync(join(demo, 'missions', 'M-001.md'), logged(mission('M-001', 'First mission'), `2026-11-26T09:00:00Z ${EM} forger ${EM} older note`, `2026-11-26T11:00:00Z ${EM} forger ${EM} newest note`));
  writeFileSync(join(demo, 'missions', 'M-002.md'), logged(mission('M-002', 'Second mission').replace('## Blockers\n', '## Blockers\n- needs a key\n'), `2026-11-26T10:00:00Z ${EM} forger ${EM} middle note`));
  return { dir, root, demo, links, board: join(demo, 'board.md'), m1: join(demo, 'missions', 'M-001.md') };
}
const linkExists = (p) => { try { lstatSync(p); return true; } catch { return false; } };
function removeLink(p) {
  if (!linkExists(p)) return;
  try { rmdirSync(p); } catch { try { unlinkSync(p); } catch { execFileSync('cmd', ['/c', 'rmdir', p]); } }
}
/** A directory junction (Windows needs no right for one) or symlink; false when it cannot be made. */
function linkDir(f, target, path) {
  try { symlinkSync(target, path, process.platform === 'win32' ? 'junction' : 'dir'); f.links.push(path); return true; } catch { return false; }
}
function linkFile(f, target, path) {
  try { symlinkSync(target, path, 'file'); f.links.push(path); return true; } catch { return false; }
}

async function startWire(t, extraEnv = {}) {
  const f = fixture(t);
  const port = await freePort();
  const child = spawn(process.execPath, [SERVER], {
    env: { ...process.env, ARGENT_TEST: '1', ARGENT_PORT: String(port), ARGENT_TOKEN: HOOK_TOKEN, ARGENT_BOSS_TOKEN: BOSS, ARGENT_NEWS: '0', ARGENT_CONSOLE: '0',
      ARGENT_LOGS: join(f.dir, 'logs') + '/', ARGENT_TODO_FILE: join(f.dir, 'todo.json'), ARGENT_WORK_HOME: join(f.dir, 'work'),
      ARGENT_ACCOUNTS_HOME: join(f.dir, 'home'), ARGENT_PROJECTS_DIR: f.root, ...extraEnv },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const exited = new Promise((r) => child.once('exit', r));
  t.after(async () => { child.kill(); await exited; });
  let stderr = '';
  child.stderr.on('data', (d) => { stderr += String(d); });
  await new Promise((res, rej) => {
    child.stdout.on('data', (d) => { if (String(d).includes('live')) res(); });
    child.on('exit', (code) => rej(new Error(`wire exited (code ${code}); stderr: ${stderr.slice(-1500)}`)));
    setTimeout(() => rej(new Error(`wire did not start; stderr: ${stderr.slice(-1500)}`)), 15000).unref();
  });
  const base = `http://127.0.0.1:${port}`;
  const good = { Origin: base, 'X-Argent-Boss': BOSS, 'Content-Type': 'application/json' };
  /** http.request, so the path reaches the Wire exactly as written. */
  const raw = (method, path, body, headers = good) => new Promise((res, rej) => {
    const data = body === undefined ? null : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
    const r = request({ host: '127.0.0.1', port, method, path, agent: false, headers: { ...headers, ...(data ? { 'Content-Length': data.length } : {}) } }, (x) => {
      let text = '';
      x.setEncoding('utf8');
      x.on('data', (d) => { text += d; });
      x.on('end', () => { let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ } res({ status: x.statusCode, body: json, text, headers: x.headers }); });
    });
    r.on('error', rej);
    r.end(data ?? undefined);
  });
  const get = (path) => raw('GET', path);
  const post = (path, body) => raw('POST', path, body);
  const revOf = async (path) => (await get(path)).body.rev;
  /** One board verb with the current rev. */
  const verb = async (v, fields = {}) => post('/projects/demo/board', { rev: await revOf('/projects/demo/board'), verb: v, ...fields });
  const check = async (fields, id = 'M-001') => post(`/missions/${id}/checkpoint?project=demo`, { rev: await revOf(`/missions/${id}?project=demo`), ...fields });
  return { ...f, port, base, good, raw, get, post, verb, check, revOf };
}

const read = (file) => readFileSync(file, 'utf8');
/** No spelling of the temp folder or the app folder in the answer. */
function noPaths(w, answer, label = '') {
  for (const folder of [w.dir, APP.replace(/[\\/]+$/, ''), w.dir.split(/[\\/]/).pop()]) {
    for (const form of [folder, folder.replace(/\\/g, '/'), folder.replace(/\//g, '\\'), folder.replace(/[\\/]/g, '\\\\')]) {
      assert.ok(!answer.text.toLowerCase().includes(form.toLowerCase()), `${label} leaks ${form}: ${answer.text}`);
    }
  }
}

test('the projects folder moves only for tests', () => {
  assert.equal(projectsRoot({}, APP), join(APP, 'dossier', 'projects'));
  assert.equal(projectsRoot({ ARGENT_PROJECTS_DIR: tmpdir() }, APP), join(APP, 'dossier', 'projects'));
  assert.equal(projectsRoot({ ARGENT_TEST: '1', ARGENT_PROJECTS_DIR: tmpdir() }, APP), join(tmpdir()).replace(/[\\/]$/, ''));
});

test('GET /projects and /projects/:id', async (t) => {
  const w = await startWire(t);
  mkdirSync(join(w.root, 'empty'));
  mkdirSync(join(w.root, 'connect'));
  mkdirSync(join(w.root, 'has space'));
  writeFileSync(join(w.root, 'a-file.md'), 'x');
  const list = await w.get('/projects');
  assert.equal(list.status, 200, list.text);
  assert.equal(list.headers['cache-control'], 'no-store');
  assert.deepEqual(list.body, { projects: [
    { id: 'demo', hasBoard: true, hasProject: true, missionCount: 2, counts: { DONE: 1, IN_PROGRESS: 1, BLOCKED: 1, BACKLOG: 1 }, currentPhase: { number: 2, name: 'Upkeep' } },
    { id: 'empty', hasBoard: false, hasProject: false, missionCount: 0, counts: {}, currentPhase: null },
  ] });
  const one = await w.get('/projects/demo');
  assert.deepEqual(one.body.project, { status: 'active', updated: '2026-11-26 by Handler', purpose: 'A demo project for tests.', currentPhase: 'Upkeep', currentMission: 'M-001' });
  assert.deepEqual(one.body.currentPhase, { number: 2, name: 'Upkeep' });
  assert.equal(one.body.id, 'demo');
  assert.deepEqual(one.body.blockers, [
    { source: 'board', id: 'DEM-003', title: 'Third thing', text: 'waits on the boss' },
    { source: 'mission', id: 'M-002', title: 'Second mission', text: 'needs a key' },
  ]);
  assert.deepEqual(one.body.activity.map((a) => [a.at, a.mission, a.text]), [
    ['2026-11-26T11:00:00Z', 'M-001', `forger ${EM} newest note`],
    ['2026-11-26T10:00:00Z', 'M-002', `forger ${EM} middle note`],
    ['2026-11-26T09:00:00Z', 'M-001', `forger ${EM} older note`],
  ]);
  const empty = await w.get('/projects/empty');
  assert.deepEqual(empty.body.project, { status: null, updated: null, purpose: null, currentPhase: null, currentMission: null });
});

test('activity is capped at 30', async (t) => {
  const w = await startWire(t);
  writeFileSync(w.m1, logged(mission('M-001', 'Busy'), ...Array.from({ length: 50 }, (_, i) => `2026-11-26T12:${String(i).padStart(2, '0')}:00Z ${EM} note ${i}`)));
  const { body } = await w.get('/projects/demo');
  assert.equal(body.activity.length, 30);
  assert.equal(body.activity[0].text, 'note 49');
});

test('GET the board, and a hand edit shows on the next read', async (t) => {
  const w = await startWire(t);
  const a = await w.get('/projects/demo/board');
  assert.equal(a.status, 200);
  assert.match(a.body.rev, /^[0-9a-f]{64}$/);
  assert.equal(a.body.title, 'Demo: Mission Board');
  assert.deepEqual(a.body.warnings, []);
  assert.deepEqual(a.body.phases.map((p) => [p.number, p.name, p.items.length]), [[1, 'Start', 1], [2, 'Upkeep', 3]]);
  assert.deepEqual(a.body.phases[1].items[1], { id: 'DEM-003', title: 'Third thing', status: 'BLOCKED', priority: null, checked: false, depends_on: ['DEM-001', 'DEM-002'], mission: null, parent: null, notes: 'waits on the boss' });
  writeFileSync(w.board, BOARD.replace('Second thing', 'Renamed by hand'));
  const b = await w.get('/projects/demo/board');
  assert.equal(b.body.phases[1].items[0].title, 'Renamed by hand');
  assert.notEqual(b.body.rev, a.body.rev);
  mkdirSync(join(w.root, 'empty'));
  assert.equal((await w.get('/projects/empty/board')).status, 404);
});

test('GET missions, one mission, its tasks and its checkpoint', async (t) => {
  const w = await startWire(t);
  writeFileSync(join(w.demo, 'missions', 'M-003.md'), Buffer.from([0xff, 0xfe, 0x41, 0x00]));
  writeFileSync(join(w.demo, 'missions', 'M-004.md'), 'x'.repeat(1024 * 1024 + 1));
  mkdirSync(join(w.demo, 'missions', 'M-005.md'));
  writeFileSync(w.m1, read(w.m1).replace('- [ ] T-2 — Write code\n  status: BACKLOG', '- [ ] T-2 — Write code\n  status: BACKLOG\n  owner: forger\n  depends_on: T-1'));
  const list = await w.get('/projects/demo/missions');
  assert.equal(list.status, 200, list.text);
  assert.deepEqual(list.body.unreadable, ['M-003', 'M-004', 'M-005']);
  assert.deepEqual(list.body.missions[1], {
    id: 'M-002', slug: 'second-mission', title: 'Second mission', status: 'PLANNED', owner: 'forger', currentTask: null, boardItems: ['DEM-002'], updated: '2026-11-26T08:00:00Z',
    progress: { done: 0, total: 2 }, blockers: ['needs a key'], nextAction: ['Write the tests'],
  });
  const one = await w.get('/missions/M-001?project=demo');
  assert.equal(one.status, 200, one.text);
  assert.equal(one.body.project, 'demo');
  assert.equal(one.body.currentPhase, null);
  assert.deepEqual(one.body.tasks, [
    { id: 'T-1', title: 'Write tests', status: 'BACKLOG', owner: null, depends_on: [] },
    { id: 'T-2', title: 'Write code', status: 'BACKLOG', owner: 'forger', depends_on: ['T-1'] },
  ]);
  assert.deepEqual(one.body.sections.Objective, ['- Ship it']);
  assert.ok(Array.isArray(one.body.warnings));
  assert.equal((await w.get('/missions/M-001')).status, 200, 'only one project has it');
  assert.deepEqual((await w.get('/missions/M-001/tasks?project=demo')).body, { rev: one.body.rev, tasks: one.body.tasks });
  const cp = await w.get('/missions/M-001/checkpoint?project=demo');
  assert.deepEqual(Object.keys(cp.body).sort(), ['blockers', 'lastCheckpoint', 'log', 'nextAction', 'rev']);
  assert.deepEqual(cp.body.nextAction, ['Write the tests']);
  assert.equal(cp.body.log.length, 2);
  for (const id of ['M-003', 'M-004', 'M-005']) {
    const bad = await w.get(`/missions/${id}?project=demo`);
    assert.equal(bad.status, 409, id);
    noPaths(w, bad, id);
  }
  assert.equal((await w.get('/missions/M-099?project=demo')).status, 404);
  assert.equal((await w.get('/missions/M-099')).status, 404);
});

test('missions carry their slug: stored, derived (nothing written back), colliding, and an invalid stored one', async (t) => {
  const w = await startWire(t);
  const noSlug = (text) => text.replace(/^\*\*Slug:\*\*.*\r?\n/m, '');
  const m2 = join(w.demo, 'missions', 'M-002.md');
  writeFileSync(w.m1, mission('M-001', 'First mission', { slug: 'chosen-name' }));                       // stored, differs from the title
  writeFileSync(m2, noSlug(mission('M-002', 'Old Mission: No Slug!')));                                  // an old file without one
  writeFileSync(join(w.demo, 'missions', 'M-003.md'), noSlug(mission('M-003', 'Old mission no slug')));   // derives the same words as M-002: -2
  writeFileSync(join(w.demo, 'missions', 'M-004.md'), mission('M-004', 'Fourth').replace(/^\*\*Slug:\*\*.*$/m, '**Slug:** Bad Slug!'));   // invalid stored: derived
  const before = [m2, join(w.demo, 'missions', 'M-003.md')].map(read);
  const list = await w.get('/projects/demo/missions');
  assert.equal(list.status, 200, list.text);
  assert.deepEqual(list.body.missions.map((m) => [m.id, m.slug]), [['M-001', 'chosen-name'], ['M-002', 'old-mission-no-slug'], ['M-003', 'old-mission-no-slug-2'], ['M-004', 'fourth']]);
  for (const [id, slug] of [['M-001', 'chosen-name'], ['M-002', 'old-mission-no-slug'], ['M-003', 'old-mission-no-slug-2'], ['M-004', 'fourth']]) {
    assert.equal((await w.get(`/missions/${id}?project=demo`)).body.slug, slug, `one mission ${id} shows what the list shows`);
  }
  assert.deepEqual([m2, join(w.demo, 'missions', 'M-003.md')].map(read), before, 'a derived slug is never written back');
  assert.equal(read(m2).includes('**Slug:**'), false);
  const cp = await w.check({ note: 'noted' }, 'M-003');                                                   // a checkpoint answer carries it too
  assert.equal(cp.status, 200, cp.text);
  assert.equal(cp.body.slug, 'old-mission-no-slug-2');
});

test('the list with slugs stays bounded: at most the newest 200 missions are read and each slug is a plain valid one', async (t) => {
  const f = fixture(t);
  for (let n = 3; n < 230; n++) writeFileSync(join(f.demo, 'missions', `${numberedId(n)}.md`), mission(numberedId(n), 'Same title'));
  const list = await inProcess(f)('/projects/demo/missions');
  assert.equal(list.status, 200);
  assert.ok(list.body.missions.length <= 200, `${list.body.missions.length} missions`);
  for (const m of list.body.missions) assert.match(m.slug, /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
  assert.ok(list.body.missions.every((m) => m.slug.length <= 40));
  assert.equal(new Set(list.body.missions.map((m) => m.slug)).size, list.body.missions.length, 'no two missions share a slug');
});

test('a mission id in two projects needs ?project=', async (t) => {
  const w = await startWire(t);
  mkdirSync(join(w.root, 'other', 'missions'), { recursive: true });
  writeFileSync(join(w.root, 'other', 'missions', 'M-001.md'), mission('M-001', 'Other one'));
  for (const p of ['/missions/M-001', '/missions/M-001/tasks', '/missions/M-001/checkpoint']) {
    const r = await w.get(p);
    assert.equal(r.status, 409, p);
    assert.equal(r.body.error, 'ambiguous');
  }
  const before = read(w.m1);
  const r = await w.post('/missions/M-001/checkpoint', { rev: 'x', note: 'which' });
  assert.equal(r.body.error, 'ambiguous');
  assert.equal(read(w.m1), before);
  assert.equal((await w.get('/missions/M-001?project=other')).body.title, 'Other one');
  assert.equal((await w.get('/missions/M-001?project=demo&project=other')).status, 400);
  assert.equal((await w.get('/missions/M-002')).status, 200);
});

test('every board verb changes the file on disk, keeps CRLF and answers the new view', async (t) => {
  const w = await startWire(t);
  const ok = async (verb, fields, wants) => {
    const r = await w.verb(verb, fields);
    assert.equal(r.status, 200, `${verb}: ${r.text}`);
    const text = read(w.board);
    for (const s of wants) assert.ok(text.includes(s), `${verb}: no ${JSON.stringify(s)} in ${text}`);
    assert.ok(!/(^|[^\r])\n/.test(text), `${verb} kept CRLF`);
    assert.equal(r.body.rev, await w.revOf('/projects/demo/board'), `${verb} rev`);
    assert.equal(typeof r.body.message, 'string');
    assert.ok(Array.isArray(r.body.phases));
    return r;
  };
  await ok('add-phase', { name: 'Later' }, [`## Phase 3 ${EM} Later`]);
  const added = await ok('add', { phase: 3, title: 'Brand new', priority: 'urgent', depends: 'DEM-001', note: 'from the page', status: 'READY' }, [`- [ ] DEM-005 ${EM} Brand new\r\n  status: READY\r\n  priority: urgent\r\n  depends_on: DEM-001\r\n  notes: from the page`]);
  assert.match(added.body.message, /added DEM-005/);
  await ok('edit', { id: 'DEM-005', title: 'Renamed' }, [`DEM-005 ${EM} Renamed`]);
  const moved = await ok('move', { id: 'DEM-005', phase: 2, index: 1 }, []);
  assert.equal(moved.body.phases[1].items[0].id, 'DEM-005');
  await ok('move', { id: 'DEM-005', index: 2 }, []);
  await ok('status', { id: 'DEM-005', status: 'IN_PROGRESS' }, ['status: IN_PROGRESS\r\n  priority: urgent']);
  await ok('done', { id: 'DEM-005', evidence: 'tests green' }, [`- [x] DEM-005 ${EM} Renamed\r\n  status: DONE`, 'tests green']);
  const reopened = await ok('reopen', { id: 'DEM-005', reason: 'came back' }, [`- [ ] DEM-005 ${EM} Renamed\r\n  status: READY`, 'reopened: came back']);
  assert.doesNotMatch(reopened.body.message, /argent board/);
  await ok('priority', { id: 'DEM-005', priority: 'low' }, ['priority: low']);
  await ok('note', { id: 'DEM-004', text: 'a note' }, ['  notes: a note']);
  await ok('follow-up', { id: 'DEM-001', title: 'More work', priority: 'high' }, [`DEM-006 ${EM} More work`, 'parent: DEM-001']);
  assert.deepEqual(readdirSync(w.demo).sort(), ['board.md', 'missions', 'project.md'], 'no lock or temp file left');
});

test('bad board writes are refused with a readable message and write nothing', async (t) => {
  const w = await startWire(t);
  const rev = await w.revOf('/projects/demo/board');
  const cases = [
    [400, {}], [400, { verb: 'nope' }], [400, { verb: '__proto__' }], [400, { verb: 'status', id: 'DEM-002' }],
    [400, { verb: 'status', id: 'DEM-002', status: 'FINISHED' }], [400, { verb: 'status', id: 'DEM-002', status: 'DONE', file: 'x' }],
    [400, { verb: 'edit', id: 'DEM-002', title: 'x', dir: 'x' }], [400, { verb: 'edit', id: 'DEM-002', title: 'two\nlines' }],
    [400, { verb: 'edit', id: 'DEM-002', title: 'cr\rx' }], [400, { verb: 'edit', id: 'DEM-002', title: `bell${BELL}` }],
    [400, { verb: 'edit', id: 'DEM-002', title: `bidi${BIDI}` }], [400, { verb: 'edit', id: 'DEM-002', title: 'tab\there' }],
    [400, { verb: 'edit', id: 'DEM-002', title: 'x'.repeat(501) }], [400, { verb: 'edit', id: 'DEM-002', title: 5 }],
    [400, { verb: 'edit', id: 'DEM-002', title: '   ' }], [400, { verb: 'edit', id: '../x', title: 'x' }],
    [400, { verb: 'move', id: 'DEM-002' }], [400, { verb: 'move', id: 'DEM-002', index: 0 }], [400, { verb: 'move', id: 'DEM-002', phase: '2' }],
    [400, { verb: 'add', phase: 1.5, title: 'x' }], [400, { verb: 'add', phase: 1, title: 'x', priority: 'huge' }],
    [400, { verb: 'add', phase: 1, title: 'x', parent: 'DEM-001' }],
    [404, { verb: 'status', id: 'DEM-099', status: 'DONE' }], [404, { verb: 'add', phase: 9, title: 'x' }],
    [409, { verb: 'add', phase: 1, title: 'x', depends: 'DEM-999' }],
  ];
  for (const [status, fields] of cases) {
    const r = await w.post('/projects/demo/board', { rev, ...fields });
    assert.equal(r.status, status, `${JSON.stringify(fields)} -> ${r.text}`);
    assert.ok(r.body.error && r.body.message, r.text);
    noPaths(w, r, JSON.stringify(fields));
  }
  assert.equal((await w.post('/projects/demo/board', { verb: 'add-phase', name: 'x' })).status, 400, 'no rev');
  assert.equal((await w.post('/projects/demo/board', '[1]')).status, 400);
  assert.equal((await w.post('/projects/demo/board', '{nope')).status, 400);
  assert.equal((await w.post('/projects/demo/board', { rev, verb: 'add-phase', name: 'x'.repeat(9000) })).status, 413);
  assert.equal(read(w.board), BOARD);
});

test('a stale rev is 409 and nothing is written', async (t) => {
  const w = await startWire(t);
  const rev = await w.revOf('/projects/demo/board');
  const hand = BOARD.replace('Second thing', 'Hand edit');
  writeFileSync(w.board, hand);
  const r = await w.post('/projects/demo/board', { rev, verb: 'status', id: 'DEM-002', status: 'DONE' });
  assert.equal(r.status, 409);
  assert.equal(r.body.error, 'stale');
  assert.equal(read(w.board), hand);
  const mrev = await w.revOf('/missions/M-001?project=demo');
  const edited = `${read(w.m1)}- hand line\n`;
  writeFileSync(w.m1, edited);
  const m = await w.post('/missions/M-001/checkpoint?project=demo', { rev: mrev, note: 'late' });
  assert.equal(m.body.error, 'stale');
  assert.equal(read(w.m1), edited);
});

test('two writes with the same rev: one wins, one is stale', async (t) => {
  const w = await startWire(t);
  const rev = await w.revOf('/projects/demo/board');
  const both = await Promise.all(['one', 'two'].map((name) => w.post('/projects/demo/board', { rev, verb: 'add-phase', name })));
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
});

test('a held lock answers busy without stopping the Wire', async (t) => {
  const w = await startWire(t);
  const lock = join(w.demo, '.board.md.lock');
  writeFileSync(lock, '1\n');
  const rev = await w.revOf('/projects/demo/board');
  let done = false;
  const started = Date.now();
  const slow = w.post('/projects/demo/board', { rev, verb: 'add-phase', name: 'x' }).then((r) => { done = true; return r; });
  await new Promise((r) => setTimeout(r, 200));
  assert.equal((await w.get('/projects/demo/board')).status, 200);
  assert.equal(done, false, 'the read was answered while the write was still waiting');
  const r = await slow;
  assert.equal(r.status, 409);
  assert.equal(r.body.error, 'busy');
  assert.ok(Date.now() - started < 4000, 'gave up quickly');
  noPaths(w, r, 'busy');
  assert.equal(read(w.board), BOARD);
  assert.ok(existsSync(lock), 'another writer\'s lock stays');
});

test('the board CLI takes the same lock', async (t) => {
  const f = fixture(t);
  writeFileSync(join(f.demo, '.board.md.lock'), '1\n');
  const err = [];
  assert.equal(boardRun(['add-phase', 'x', '--file', f.board], { lockWaitMs: 0, out: () => {}, err: (s) => err.push(s) }), 1);
  assert.match(err.join('\n'), /another change is writing board\.md.*\.board\.md\.lock/);
  assert.equal(read(f.board), BOARD);
});

test('mission checkpoint: every field is recorded, CRLF is kept, library rules apply', async (t) => {
  const w = await startWire(t);
  writeFileSync(w.m1, read(w.m1).replace(/\n/g, '\r\n'));
  const r = await w.check({ status: 'ACTIVE', owner: 'boss', next: 'Review it', note: 'from the page', blocker: 'waiting', tasks: ['T-1=DONE'], evidence: 'seen working' });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.status, 'ACTIVE');
  assert.equal(r.body.owner, 'boss');
  assert.deepEqual(r.body.progress, { done: 1, total: 2 });
  assert.equal(r.body.rev, await w.revOf('/missions/M-001?project=demo'));
  const text = read(w.m1);
  for (const s of ['**Status:** ACTIVE', '**Owner:** boss', '- Review it', 'from the page', '- waiting', '- seen working', 'status: DONE']) assert.ok(text.includes(s), s);
  assert.ok(!/(^|[^\r])\n/.test(text), 'CRLF kept');
  assert.equal((await w.check({ clearBlockers: true })).status, 200);
  assert.deepEqual((await w.get('/missions/M-001/checkpoint?project=demo')).body.blockers, []);
  const kept = read(w.m1);
  const refused = async (status, fields) => {
    const x = await w.check(fields);
    assert.equal(x.status, status, `${JSON.stringify(fields)} -> ${x.text}`);
    assert.ok(x.body.message);
    noPaths(w, x);
    assert.equal(read(w.m1), kept);
    return x;
  };
  assert.match((await refused(409, { status: 'COMPLETED' })).body.message, /cannot be COMPLETED.*T-2/);
  await refused(409, { status: 'BLOCKED' });
  await refused(400, {});
  await refused(400, { status: 'FINISHED' });
  await refused(400, { tasks: ['T-1'] });
  await refused(400, { tasks: 'T-1=DONE' });
  await refused(404, { tasks: ['T-9=DONE'] });
  await refused(400, { clearBlockers: 'yes' });
  await refused(400, { evidence: ['x'] });
  await refused(400, { note: 'a\nb' });
  await refused(400, { done: 'x' });
  await refused(400, { files: ['x'] });
  assert.equal((await w.check({ status: 'ABANDONED' })).status, 200);
  const closed = await w.check({ note: 'more' });
  assert.equal(closed.status, 409);
  assert.match(closed.body.message, /ABANDONED/);
});

test('a mission whose heading is not the file name takes no checkpoint', async (t) => {
  const w = await startWire(t);
  writeFileSync(w.m1, mission('M-007', 'Wrong'));
  const r = await w.check({ note: 'x' });
  assert.equal(r.status, 409);
  assert.match(r.body.message, /heading says M-007/);
});

test('auth: boss token and same origin on GET, Origin and JSON on POST; the hook token opens nothing', async (t) => {
  const w = await startWire(t);
  const gets = ['/projects', '/projects/demo', '/projects/demo/board', '/projects/demo/missions', '/missions/M-001?project=demo', '/missions/M-001/tasks?project=demo', '/missions/M-001/checkpoint?project=demo'];
  const hook = { 'x-argent-token': HOOK_TOKEN };
  for (const p of gets) {
    assert.equal((await w.raw('GET', p, undefined, { Origin: w.base })).status, 401, `${p} no boss`);
    assert.equal((await w.raw('GET', p, undefined, { Origin: w.base, 'X-Argent-Boss': 'wrong' })).status, 401, `${p} wrong`);
    assert.equal((await w.raw('GET', p, undefined, { Origin: w.base, ...hook })).status, 401, `${p} hook`);
    assert.equal((await w.raw('GET', p, undefined, { Origin: w.base, 'X-Argent-Boss': HOOK_TOKEN })).status, 401, `${p} hook as boss`);
    assert.equal((await w.raw('GET', p, undefined, { 'X-Argent-Boss': BOSS })).status, 403, `${p} no origin`);
    assert.equal((await w.raw('GET', p, undefined, { Origin: 'http://evil.example', 'X-Argent-Boss': BOSS })).status, 403, `${p} evil`);
    assert.equal((await w.raw('GET', p, undefined, { 'Sec-Fetch-Site': 'same-origin', 'X-Argent-Boss': BOSS })).status, 200, `${p} sec-fetch`);
    assert.equal((await w.raw('GET', p, undefined, { ...w.good, Host: 'evil.example' })).status, 421, `${p} host`);
    for (const m of ['PUT', 'DELETE', 'PATCH', 'OPTIONS', 'HEAD']) assert.equal((await w.raw(m, p, undefined)).status, 405, `${m} ${p}`);
  }
  const posts = [['/projects/demo/board', { rev: await w.revOf('/projects/demo/board'), verb: 'add-phase', name: 'x' }],
    ['/missions/M-001/checkpoint?project=demo', { rev: await w.revOf('/missions/M-001?project=demo'), note: 'x' }]];
  const m1 = read(w.m1);
  const json = { 'Content-Type': 'application/json' };
  for (const [p, b] of posts) {
    const as = async (headers) => (await w.raw('POST', p, b, { ...json, ...headers })).status;
    assert.equal(await as({ Origin: w.base }), 401, `${p} no boss`);
    assert.equal(await as({ Origin: w.base, 'X-Argent-Boss': 'wrong' }), 401);
    assert.equal(await as({ Origin: w.base, ...hook }), 401, `${p} hook`);
    assert.equal(await as({ 'X-Argent-Boss': BOSS }), 403, `${p} no origin`);
    assert.equal(await as({ 'Sec-Fetch-Site': 'same-origin', 'X-Argent-Boss': BOSS }), 403, `${p} sec-fetch is not enough`);
    assert.equal(await as({ Origin: 'http://evil.example', 'X-Argent-Boss': BOSS }), 403);
    assert.equal((await w.raw('POST', p, b, { ...w.good, 'Content-Type': 'text/plain' })).status, 415);
    assert.equal((await w.raw('POST', p, b, { ...w.good, Host: 'evil.example' })).status, 421);
  }
  for (const p of ['/projects', '/projects/demo', '/projects/demo/missions', '/missions/M-001', '/missions/M-001/tasks']) {
    assert.equal((await w.post(p, {})).status, 405, `POST ${p}`);
  }
  assert.equal(read(w.board), BOARD);
  assert.equal(read(w.m1), m1);
});

test('POSTs are rate limited', async (t) => {
  const w = await startWire(t, { ARGENT_BOARD_RATE: '2' });
  const codes = [];
  for (let i = 0; i < 3; i++) codes.push((await w.post('/projects/demo/board', { rev: 'x', verb: 'add-phase', name: 'x' })).status);
  assert.deepEqual(codes, [409, 409, 429]);
  assert.equal((await w.get('/projects')).status, 200, 'reads are not limited');
});

test('a rate override that is not a number leaves the default limit of 60, and it counts only under ARGENT_TEST', async (t) => {
  const w = await startWire(t, { ARGENT_BOARD_RATE: 'lots' });
  const codes = [];
  for (let i = 0; i < 61; i++) codes.push((await w.post('/projects/demo/board', { rev: 'x', verb: 'add-phase', name: 'x' })).status);
  assert.deepEqual(codes, [...Array(60).fill(409), 429]);
  // a Wire without ARGENT_TEST would read the real dossier, so the gate is checked in the source
  assert.match(readFileSync(SERVER, 'utf8'), /rate: Number\(TESTING && process\.env\.ARGENT_BOARD_RATE\) \|\| 60,/);
});

test('POST /projects/connect is still the hook-token route, and connect is not a project', async (t) => {
  const w = await startWire(t);
  mkdirSync(join(w.root, 'connect'));
  const boss = await w.post('/projects/connect', { path: w.dir });
  assert.equal(boss.status, 503, 'the console is off in this Wire: the old answer');
  assert.equal(boss.body.error, 'console disabled');
  const get = await w.get('/projects/connect');
  assert.equal(get.status, 400);
  assert.match(get.body.message, /reserved/);
  assert.equal((await w.get('/projects/Connect/board')).status, 400);
});

test('bad ids and traversal attempts are refused', async (t) => {
  const w = await startWire(t);
  writeFileSync(join(w.dir, 'board.md'), BOARD.replace('Demo', 'OUTSIDE'));
  mkdirSync(join(w.dir, 'missions'));
  writeFileSync(join(w.dir, 'missions', 'M-001.md'), mission('M-001', 'OUTSIDE'));
  const bad = ['..', '%2e%2e', '%2E%2E', '.%2e', '%252e%252e', '..%2f..', 'demo%2f..', 'demo%5c..', '..\\..', '%00', 'demo%00', 'C%3A', 'C:', 'demo.', 'demo%20', '.demo',
    'CON', 'nul', 'com1.txt', 'a..b', '-x', 'a%0ab', 'a%E2%80%AEb', '%ff', '%', 'x'.repeat(200), '~1', 'demo::$DATA'];
  for (const id of bad) {
    for (const path of [`/projects/${id}`, `/projects/${id}/board`, `/projects/${id}/missions`, `/missions/M-001?project=${id}`]) {
      const r = await w.get(path);
      assert.ok([400, 404].includes(r.status), `${path} -> ${r.status} ${r.text}`);
      assert.ok(!r.text.includes('OUTSIDE'), path);
      noPaths(w, r, path);
    }
    const p = await w.post(`/projects/${id}/board`, { rev: 'x', verb: 'add-phase', name: 'x' });
    assert.ok([400, 404].includes(p.status), `POST ${id} -> ${p.status}`);
  }
  for (const id of ['Demo', 'DEMO', 'dem', 'ghost']) assert.equal((await w.get(`/projects/${id}`)).status, 404, `${id}: only the exact folder name`);
  for (const mid of ['m-001', 'M-1', 'M-001.md', 'M-001%2f..', '..', 'M-' + '1'.repeat(40), 'M-001x', '%2e%2e']) {
    for (const path of [`/missions/${mid}?project=demo`, `/missions/${mid}`, `/missions/${mid}/checkpoint?project=demo`]) {
      const r = await w.get(path);
      assert.ok([400, 404].includes(r.status), `${path} -> ${r.status} ${r.text}`);
    }
  }
  for (const path of ['/projects/../board.md', '/projects/demo/../../board.md', '/projects/', '/projects//board', '/projects/demo/board/', '/projects/demo/board/x', '/projects/demo/nope', '/missions/', '/missions/M-001/nope']) {
    const r = await w.get(path);
    assert.ok([400, 404].includes(r.status), `${path} -> ${r.status} ${r.text}`);
    assert.ok(!r.text.includes('OUTSIDE'), path);
  }
  assert.equal(read(join(w.dir, 'board.md')), BOARD.replace('Demo', 'OUTSIDE'));
});

test('junctions never lead outside a project', async (t) => {
  const w = await startWire(t);
  const outside = join(w.dir, 'outside');
  mkdirSync(join(outside, 'missions'), { recursive: true });
  writeFileSync(join(outside, 'board.md'), BOARD.replace('Demo', 'OUTSIDE'));
  writeFileSync(join(outside, 'project.md'), PROJECT_MD.replace('A demo', 'OUTSIDE'));
  writeFileSync(join(outside, 'missions', 'M-001.md'), mission('M-001', 'OUTSIDE'));
  mkdirSync(join(w.root, 'hasmissions'));
  if (!linkDir(w, outside, join(w.root, 'linked'))) return t.skip('no junctions here');
  assert.ok(linkDir(w, join(outside, 'missions'), join(w.root, 'hasmissions', 'missions')));
  const list = await w.get('/projects');
  assert.deepEqual(list.body.projects.map((p) => p.id), ['demo', 'hasmissions']);
  assert.equal(list.body.projects[1].missionCount, 0);
  for (const p of ['/projects/linked', '/projects/linked/board', '/projects/linked/missions', '/missions/M-001?project=linked', '/missions/M-001?project=hasmissions']) {
    const r = await w.get(p);
    assert.equal(r.status, p.includes('hasmissions') ? 409 : 404, `${p} -> ${r.text}`);   // a linked project is no project
    assert.ok(!r.text.includes('OUTSIDE'), p);
    noPaths(w, r, p);
  }
  assert.equal((await w.get('/missions/M-001')).body.project, 'demo', 'linked folders do not make it ambiguous');
  assert.equal((await w.post('/projects/linked/board', { rev: 'x', verb: 'add-phase', name: 'x' })).status, 404);
  assert.equal((await w.post('/missions/M-001/checkpoint?project=hasmissions', { rev: 'x', note: 'x' })).status, 409);
  assert.deepEqual(readdirSync(outside).sort(), ['board.md', 'missions', 'project.md']);
  assert.deepEqual(readdirSync(join(outside, 'missions')), ['M-001.md']);
  // a junction where a file is expected, and one at the lock's name
  mkdirSync(join(w.root, 'odd'));
  assert.ok(linkDir(w, outside, join(w.root, 'odd', 'board.md')));
  const odd = await w.get('/projects/odd/board');
  assert.equal(odd.status, 409, odd.text);
  noPaths(w, odd);
  assert.ok(linkDir(w, join(w.dir, 'nowhere-yet'), join(w.demo, '.board.md.lock')));
  const locked = await w.verb('add-phase', { name: 'x' });
  assert.equal(locked.status, 409, locked.text);
  noPaths(w, locked);
  assert.equal(read(w.board), BOARD);
});

test('a symlinked file is neither read nor written', async (t) => {
  const w = await startWire(t);
  const secret = join(w.dir, 'secret.md');
  writeFileSync(secret, mission('M-009', 'OUTSIDE'));
  if (!linkFile(w, secret, join(w.demo, 'missions', 'M-009.md'))) return t.skip('this account cannot make file symlinks');
  const list = await w.get('/projects/demo/missions');
  assert.deepEqual(list.body.unreadable, ['M-009']);
  const one = await w.get('/missions/M-009?project=demo');
  assert.ok(one.status >= 400 && !one.text.includes('OUTSIDE'), one.text);
  assert.equal((await w.post('/missions/M-009/checkpoint?project=demo', { rev: 'x', note: 'x' })).status, 409);
  assert.equal(read(secret), mission('M-009', 'OUTSIDE'));
});

test('a hard-linked file is neither read nor written', async (t) => {
  const w = await startWire(t);
  const secretMission = join(w.dir, 'secret-mission.md'), secretBoard = join(w.dir, 'secret-board.md');
  writeFileSync(secretMission, mission('M-009', 'OUTSIDE'));
  writeFileSync(secretBoard, BOARD.replace('Demo', 'OUTSIDE'));
  mkdirSync(join(w.root, 'hard'));
  linkSync(secretMission, join(w.demo, 'missions', 'M-009.md'));
  linkSync(secretBoard, join(w.root, 'hard', 'board.md'));
  const list = await w.get('/projects/demo/missions');
  assert.deepEqual(list.body.unreadable, ['M-009']);
  assert.ok(!list.text.includes('OUTSIDE'), list.text);
  for (const p of ['/missions/M-009?project=demo', '/projects/hard/board']) {
    const r = await w.get(p);
    assert.equal(r.status, 409, `${p} ${r.text}`);
    assert.match(r.body.message, /it is a link/);
    assert.ok(!r.text.includes('OUTSIDE'), p);
    noPaths(w, r, p);
  }
  for (const p of ['/projects', '/projects/hard', '/projects/demo']) assert.ok(!(await w.get(p)).text.includes('OUTSIDE'), p);
  assert.equal((await w.post('/missions/M-009/checkpoint?project=demo', { rev: 'x', note: 'x' })).status, 409);
  const rev = createHash('sha256').update(readFileSync(secretBoard)).digest('hex');   // the true rev: only the link check stands in the way
  const write = await w.post('/projects/hard/board', { rev, verb: 'add-phase', name: 'x' });
  assert.equal(write.status, 409, write.text);
  assert.match(write.body.message, /it is a link/);
  assert.equal(read(secretMission), mission('M-009', 'OUTSIDE'));
  assert.equal(read(secretBoard), BOARD.replace('Demo', 'OUTSIDE'));
});

test('a hard-linked file whose every name is inside the dossier reads and writes; one more name outside refuses it', async (t) => {
  const w = await startWire(t);
  // ARG-044: two names of the real dossier board, both inside the projects root
  mkdirSync(join(w.root, 'twin'));
  linkSync(w.board, join(w.root, 'twin', 'board.md'));
  for (const p of ['/projects/demo/board', '/projects/twin/board']) {
    const r = await w.get(p);
    assert.equal(r.status, 200, `${p} ${r.text}`);
  }
  assert.equal((await w.get('/projects/demo')).status, 200);
  // a third name outside the root: the file is no longer only a dossier file, so it is refused again, on both names
  const outside = join(w.dir, 'outside-name.md');
  linkSync(w.board, outside);
  for (const p of ['/projects/demo/board', '/projects/twin/board']) {
    const r = await w.get(p);
    assert.equal(r.status, 409, `${p} ${r.text}`);
    assert.match(r.body.message, /it is a link/);
  }
  unlinkSync(outside);
  assert.equal((await w.get('/projects/demo/board')).status, 200);
  const ok = await w.post('/projects/demo/board', { rev: await w.revOf('/projects/demo/board'), verb: 'add-phase', name: 'Linked' });
  assert.equal(ok.status, 200, ok.text);
});

/** The routes in this process (no Wire), so the walks of the projects root can be counted. */
function inProcess(f, opts = {}) {
  const ok = () => true;
  const routes = createBoardRoutes({ root: f.root, appDir: APP, checks: { sameOrigin: ok, originOk: ok, bossOk: ok }, readJson: async () => ({}), send: (res, status, body) => { res.out = { status, body }; }, ...opts });
  return async (path) => { const res = {}; await routes.handle({ method: 'GET', url: path, headers: {} }, res, path.split('?')[0]); return res.out; };
}

test('one request walks the projects root at most once for many hard-linked files, and an over-budget walk refuses them', async (t) => {
  const f = fixture(t);
  // six mission files, each with a second name inside the root: every one is a hard link the check must look at
  mkdirSync(join(f.root, 'archive'));
  for (let n = 10; n < 16; n++) {
    const id = `M-0${n}`;
    writeFileSync(join(f.demo, 'missions', `${id}.md`), mission(id, `Linked ${n}`));
    linkSync(join(f.demo, 'missions', `${id}.md`), join(f.root, 'archive', `${id}.md`));
  }
  let walks = 0;
  const get = inProcess(f, { onWalk: () => { walks++; } });
  const list = await get('/projects/demo/missions');
  assert.equal(list.status, 200);
  assert.equal(list.body.missions.length, 8, 'M-001, M-002 and the six linked ones');
  assert.deepEqual(list.body.unreadable ?? [], []);
  assert.equal(walks, 1, 'six hard-linked files, one walk');
  walks = 0;
  assert.equal((await get('/projects')).status, 200);
  assert.ok(walks <= 1, `GET /projects walked ${walks} times`);
  walks = 0;
  await get('/projects/demo/missions');
  assert.equal(walks, 1, 'a new request walks again: nothing is kept between requests');
  // a budget too small for the tree: the linked files are refused (named unreadable), never skipped as if they were fine
  const tight = inProcess(f, { linkScanMax: 3 });
  const refused = await tight('/projects/demo/missions');
  assert.equal(refused.status, 200);
  assert.deepEqual(refused.body.unreadable, ['M-010', 'M-011', 'M-012', 'M-013', 'M-014', 'M-015']);
  assert.equal(refused.body.missions.length, 2);
  const one = await tight('/missions/M-010?project=demo');
  assert.equal(one.status, 409);
  assert.match(one.body.message, /it is a link/);
});

test('control and direction characters never go out, and warnings carry no disk path', async (t) => {
  const w = await startWire(t);
  const bad = `${ESC}[31m${BELL}${BIDI}`;
  writeFileSync(w.board, BOARD.replace('Second thing', `Second${bad} thing`).replace('waits on the boss', `waits${bad}`)
    .replace(`## Phase 2 ${EM} Upkeep`, `## Phase 2 ${EM} Upkeep\r\n- [ ] broken ${w.root} ${w.root.replace(/\\/g, '/').toUpperCase()} ${APP}dossier${bad}`));
  writeFileSync(join(w.demo, 'project.md'), PROJECT_MD.replace('A demo', `A${bad} demo`));
  writeFileSync(w.m1, mission('M-001', `Title${bad}`.trim()).replace('## Tasks\n', `## Tasks\n  - [ ] T-9 ${w.demo}${bad}\n`).replace('## Objective\n', `## __proto__\n- ${bad}x\n\n## Objective\n`));
  for (const p of ['/projects', '/projects/demo', '/projects/demo/board', '/projects/demo/missions', '/missions/M-001?project=demo']) {
    const r = await w.get(p);
    assert.equal(r.status, 200, `${p} ${r.text}`);
    const walk = (v) => {
      if (typeof v === 'string') assert.ok(![ESC, BELL, BIDI, '\n', '\t'].some((c) => v.includes(c)), `${p}: ${JSON.stringify(v)}`);
      else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { walk(k); walk(x); }
    };
    walk(r.body);
  }
  for (const p of ['/projects/demo/board', '/missions/M-001?project=demo']) {
    const { body } = await w.get(p);
    assert.ok(body.warnings.length, p);
    noPaths(w, { text: body.warnings.join(' | ').replace(/\\/g, '\\') }, `${p} warnings`);
  }
  const done = await w.check({ status: 'COMPLETED' });
  assert.equal(done.status, 409, done.text);
  noPaths(w, done, 'completion failure quoting a line');
});

// ---- the work one request may cost ----

/** A GET that must answer 200 well within the limit (generous: the code it guards against took 20 s to minutes). */
async function quick(w, path, limit = 8000) {
  const start = performance.now();
  const r = await w.get(path);
  const took = performance.now() - start;
  assert.equal(r.status, 200, `${path}: ${r.text.slice(0, 300)}`);
  assert.ok(took < limit, `${path} took ${Math.round(took)} ms`);
  return r;
}
const ofSize = (unit, bytes) => unit.repeat(Math.floor(bytes / Buffer.byteLength(unit)));
/** The unit repeated up to a number of lines and bytes. */
const upTo = (unit, lines, bytes) => unit.repeat(Math.floor(Math.min(lines / (unit.split('\n').length - 1), bytes / Buffer.byteLength(unit))));
const numberedId = (n) => `M-${String(n).padStart(3, '0')}`;

test('thousands of unclosed code fences in a mission do not stall the Wire', async (t) => {
  const w = await startWire(t);
  const fences = (n) => `# M-001 ${EM} Fences\n**Status:** ACTIVE\n## Tasks\n${'```a\n'.repeat(n)}`;
  writeFileSync(w.m1, fences(20_000));                    // the size that blocked every request for 20 s
  assert.deepEqual((await quick(w, '/projects/demo')).body.unreadable, ['M-001']);
  writeFileSync(w.m1, fences(9_900));                     // the most that is still read
  const slow = quick(w, '/projects/demo');
  await new Promise((r) => setTimeout(r, 20));
  await quick(w, '/projects');
  await slow;
  await quick(w, '/projects/demo/missions');
  await quick(w, '/missions/M-001?project=demo');
  const start = performance.now();
  assert.equal((await w.check({ note: 'x' })).status, 200);
  assert.ok(performance.now() - start < 8000, 'checkpoint');
});

test('the largest files that are read, full of the worst lines, answer quickly', async (t) => {
  const w = await startWire(t);
  let slowest = 0;
  const posted = async (send, unit) => {
    const start = performance.now();
    const r = await send();
    const took = performance.now() - start;
    assert.ok([200, 409].includes(r.status), `${unit}: ${r.status} ${r.text.slice(0, 200)}`);
    assert.ok(took < 12_000, `post ${unit} took ${Math.round(took)} ms`);   // a read, then a write
    slowest = Math.max(slowest, took);
  };
  for (const unit of ['## a\n', ' [ ]\n', '```a\n', 'x\n', '## Blockers\n- b\n', '- [ ] T-1 a\n']) {
    writeFileSync(w.m1, `# M-001 ${EM} Big\n**Status:** ACTIVE\n## Tasks\n${upTo(unit, 9_900, 250 * 1024)}`);
    await quick(w, '/projects/demo');
    const one = await quick(w, '/missions/M-001?project=demo');
    assert.equal(one.body.title, 'Big', unit);
    assert.ok(one.body.warnings.length <= 210, unit);
    await posted(() => w.check({ note: 'x', clearBlockers: true }), unit);
  }
  for (const unit of [`## Phase 1 ${EM} x\n`, `- [ ] DEM-001 ${EM} t\n`, '  a\n', '- [x]\n']) {
    writeFileSync(w.board, `**Prefix:** DEM\n## Phase 1 ${EM} a\n- [ ] DEM-001 ${EM} t\n${upTo(unit, 19_900, 500 * 1024)}`);
    await quick(w, '/projects/demo');
    const view = await quick(w, '/projects/demo/board');
    assert.ok(view.body.warnings.length <= 221, unit);
    await posted(() => w.verb('add-phase', { name: 'z' }), unit);
  }
  t.diagnostic(`slowest write (with its read): ${Math.round(slowest)} ms`);
});

test('one request reads a bounded amount of mission files, and says what it left out', async (t) => {
  const w = await startWire(t);
  const big = `${mission('M-001', 'Big')}- ${ofSize('word ', 200 * 1024)}\n`;
  const writeAll = (count, text) => { for (let n = 1; n <= count; n++) writeFileSync(join(w.demo, 'missions', `${numberedId(n)}.md`), text.replace('M-001', numberedId(n))); };
  /** The list answer, checked: every mission is shown or named, and the newest are the ones read. */
  const listed = async (count) => {
    const { body } = await quick(w, '/projects/demo/missions');
    assert.equal(body.missions.length + body.unreadable.length, count, 'every mission is either shown or named');
    assert.equal(body.missions.at(-1).id, numberedId(count));
    assert.equal(body.unreadable[0], 'M-001');
    const one = await quick(w, '/projects/demo');
    assert.deepEqual(one.body.unreadable, body.unreadable);
    assert.deepEqual(one.body.warnings, body.warnings);
    return body;
  };
  writeAll(215, mission('M-001', 'Small'));
  const byCount = await listed(215);
  assert.equal(byCount.missions.length, 200);
  assert.deepEqual(byCount.warnings, ['15 older mission files were not read: one request reads at most 200']);
  const limits = /^\d+ mission files were not read: one request reads at most 2048 KB and 40000 lines of missions$/;
  writeAll(30, big);                                       // 200 KB each: the bytes run out
  for (let n = 31; n <= 215; n++) unlinkSync(join(w.demo, 'missions', `${numberedId(n)}.md`));
  const byBytes = await listed(30);
  assert.equal(byBytes.missions.length, 10);
  assert.match(byBytes.warnings.join(' '), limits);
  writeAll(30, `${mission('M-001', 'Long')}${'- x\n'.repeat(9_000)}`);   // small files with many lines: the lines run out
  const byLines = await listed(30);
  assert.equal(byLines.missions.length, 4);
  assert.match(byLines.warnings.join(' '), limits);
  assert.equal((await quick(w, '/missions/M-001?project=demo')).body.id, 'M-001', 'a single mission is still readable');
});

test('a file with too many lines is reported, not read', async (t) => {
  const w = await startWire(t);
  writeFileSync(w.m1, `${mission('M-001', 'Long')}${'- x\n'.repeat(10_000)}`);
  writeFileSync(w.board, `${BOARD}${'x\r\n'.repeat(20_000)}`);
  assert.deepEqual((await w.get('/projects')).body.warnings, ['demo: board.md cannot be read: it has over 20000 lines']);
  assert.deepEqual((await w.get('/projects/demo/missions')).body.unreadable, ['M-001']);
  assert.match((await w.get('/projects/demo/board')).body.message, /board\.md cannot be read: it has over 20000 lines/);
  assert.match((await w.get('/missions/M-001?project=demo')).body.message, /M-001\.md cannot be read: it has over 10000 lines/);
});

test('files over the read limits are reported and the pages still answer', async (t) => {
  const w = await startWire(t);
  writeFileSync(w.m1, `${mission('M-001', 'Too big')}${ofSize('- x\n', 257 * 1024)}`);
  writeFileSync(w.board, `${BOARD}${ofSize('x\r\n', 513 * 1024)}`);
  writeFileSync(join(w.demo, 'project.md'), `${PROJECT_MD}${ofSize('x\n', 257 * 1024)}`);
  const list = await w.get('/projects');
  assert.equal(list.status, 200);
  assert.deepEqual(list.body.projects[0].counts, {});
  assert.deepEqual(list.body.warnings, ['demo: board.md cannot be read: it is over 512 KB']);
  const one = await w.get('/projects/demo');
  assert.deepEqual(one.body.unreadable, ['M-001']);
  assert.deepEqual(one.body.warnings, ['board.md cannot be read: it is over 512 KB', 'project.md cannot be read: it is over 256 KB']);
  assert.equal(one.body.project.purpose, null);
  assert.deepEqual((await w.get('/projects/demo/missions')).body.unreadable, ['M-001']);
  for (const p of ['/projects/demo/board', '/missions/M-001?project=demo']) {
    const r = await w.get(p);
    assert.equal(r.status, 409, p);
    assert.match(r.body.message, /it is over (512|256) KB/);
  }
});

test('GET /projects counts a bounded amount of boards and says which it left out', async (t) => {
  const w = await startWire(t);
  for (let n = 10; n < 22; n++) {
    mkdirSync(join(w.root, `p${n}`));
    writeFileSync(join(w.root, `p${n}`, 'board.md'), `${BOARD}${ofSize(`${'x'.repeat(998)}\r\n`, 500 * 1024)}`);
  }
  const r = await quick(w, '/projects');
  assert.equal(r.body.projects.length, 13);
  assert.equal(r.body.warnings.length, 4, JSON.stringify(r.body.warnings));
  assert.match(r.body.warnings[0], /^p\d+: board not counted: one request reads at most 4096 KB and 60000 lines of boards$/);
  assert.deepEqual(r.body.projects.at(-1).counts, {});
});

test('a write that would grow a file past its limit is refused', async (t) => {
  const w = await startWire(t);
  const full = `${BOARD}${'x'.repeat(512 * 1024 - Buffer.byteLength(BOARD) - 2)}\r\n`;
  writeFileSync(w.board, full);
  const r = await w.verb('add-phase', { name: 'one more' });
  assert.equal(r.status, 409, r.text);
  assert.match(r.body.message, /would become too large \(over 512 KB or 20000 lines\)/);
  assert.equal(read(w.board), full);
  const long = `${BOARD}${'x\r\n'.repeat(20_000 - BOARD.split('\r\n').length + 1)}`;
  writeFileSync(w.board, long);
  const l = await w.verb('add-phase', { name: 'one more' });
  assert.match(l.body.message, /would become too large/, l.text.slice(0, 300));
  assert.equal(read(w.board), long);
});

test('a read or parse failure of one file does not break the lists, and a bad board is a clean error', async (t) => {
  const w = await startWire(t);
  writeFileSync(w.board, Buffer.from([0xc3, 0x28]));
  const list = await w.get('/projects');
  assert.equal(list.status, 200);
  assert.deepEqual(list.body.projects[0].counts, {});
  assert.equal((await w.get('/projects/demo')).status, 200);
  const r = await w.get('/projects/demo/board');
  assert.equal(r.status, 409);
  assert.match(r.body.message, /board\.md cannot be read: it is not UTF-8/);
  noPaths(w, r);
  const p = await w.post('/projects/demo/board', { rev: 'x', verb: 'add-phase', name: 'x' });
  assert.equal(p.status, 409);
  noPaths(w, p);
});
