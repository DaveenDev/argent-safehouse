// Readable mission slugs beside the stable M-NNN ID (ARG-026), and the provider trim in `new` (Counterintel Low on M-012).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newMission, parseMission, checkpoint, slugFromTitle, uniqueSlug, assignSlugs, SLUG_MAX } from '../bin/mission-lib.mjs';
import { run } from '../bin/mission.mjs';
import { run as argentRun } from '../bin/argent.mjs';
import { groupMissions } from '../ops-room/mission-pages-state.js';

const NOW = new Date('2026-11-29T08:30:00Z');

function project(t) {
  const dir = mkdtempSync(join(tmpdir(), 'argent-slug-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'missions'));
  return dir;
}
function cli(argv, extra = {}) {
  const o = { out: [], err: [] };
  const code = run(argv, { out: (s) => o.out.push(s), err: (s) => o.err.push(s), now: () => NOW, ...extra });
  return { code, out: o.out.join('\n'), err: o.err.join('\n') };
}
const file = (dir, id) => join(dir, 'missions', `${id}.md`);
const read = (f) => readFileSync(f, 'utf8');
/** A mission file as written before ARG-026: no Slug line. */
const oldFile = (dir, id, title) => {
  const text = newMission({ id, title, next: 'go', now: NOW }).replace(/^\*\*Slug:\*\*.*\n/m, '');
  assert.ok(!text.includes('**Slug:**'));
  writeFileSync(file(dir, id), text);
  return text;
};

test('a slug is the title in lowercase words joined by single dashes', () => {
  assert.equal(slugFromTitle('Exec fields + resume'), 'exec-fields-resume');
  assert.equal(slugFromTitle('  Readable   mission_slugs!! '), 'readable-mission-slugs');
  assert.equal(slugFromTitle('Café déjà vu'), 'cafe-deja-vu');
  assert.equal(slugFromTitle('v2.0 release'), 'v2-0-release');
});

test('a title with no letters or digits gives "mission", and a slug never looks like an ID', () => {
  assert.equal(slugFromTitle('!!! ???'), 'mission');
  assert.equal(slugFromTitle(''), 'mission');
  assert.equal(slugFromTitle('M-016'), 'mission-m-016');
  assert.equal(slugFromTitle('m 7'), 'mission-m-7');
});

test('a long title is cut at a whole word, within the limit', () => {
  const s = slugFromTitle('Make the readable mission slugs work everywhere in the command line tool today');
  assert.equal(s, 'make-the-readable-mission-slugs-work');
  assert.ok(s.length <= SLUG_MAX);
  assert.equal(slugFromTitle('x'.repeat(100)).length, SLUG_MAX);
});

test('a taken slug gets -2, -3 and the result stays within the limit', () => {
  assert.equal(uniqueSlug('work', new Set()), 'work');
  assert.equal(uniqueSlug('work', new Set(['work'])), 'work-2');
  assert.equal(uniqueSlug('work', new Set(['work', 'work-2'])), 'work-3');
  const long = 'x'.repeat(SLUG_MAX);
  assert.equal(uniqueSlug(long, new Set([long])).length, SLUG_MAX);
});

test('new stores the slug in the file, prints it, and the file still parses clean', (t) => {
  const dir = project(t);
  const r = cli(['new', 'Exec fields + resume', '--next', 'go', '--dir', dir]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /created M-001 \(exec-fields-resume\)/);
  const text = read(file(dir, 'M-001'));
  assert.match(text, /^\*\*Slug:\*\* exec-fields-resume\r?$/m);
  assert.deepEqual(readdirSync(join(dir, 'missions')), ['M-001.md']);
  assert.deepEqual(parseMission(text).warnings, []);
});

test('a duplicate slug cannot be created: the second gets -2', (t) => {
  const dir = project(t);
  cli(['new', 'Same title', '--next', 'go', '--dir', dir]);
  const r = cli(['new', 'Same title!', '--next', 'go', '--dir', dir]);
  assert.match(r.out, /created M-002 \(same-title-2\)/);
  assert.match(read(file(dir, 'M-002')), /^\*\*Slug:\*\* same-title-2\r?$/m);
});

test('a new mission cannot take a slug an old mission derives', (t) => {
  const dir = project(t);
  oldFile(dir, 'M-001', 'Old work');
  assert.match(cli(['new', 'Old work', '--next', 'go', '--dir', dir]).out, /created M-002 \(old-work-2\)/);
});

test('status, resume and handoff show the slug beside the ID, and the list does too', (t) => {
  const dir = project(t);
  cli(['new', 'Exec fields', '--next', 'go', '--task', 'one', '--dir', dir]);
  cli(['checkpoint', 'M-001', '--status', 'INTERRUPTED', '--next', 'go on', '--dir', dir]);
  assert.match(cli(['status', '--dir', dir]).out, /^M-001 \(exec-fields\) {2}INTERRUPTED {2}Exec fields/m);
  assert.match(cli(['status', 'M-001', '--dir', dir]).out, /^M-001 \(exec-fields\) .* Exec fields {2}\(INTERRUPTED\)/m);
  assert.match(cli(['resume', 'M-001', '--dir', dir]).out, /^Slug: exec-fields$/m);
  assert.match(cli(['handoff', 'M-001', '--dir', dir]).out, /^# Handoff packet: M-001 \(exec-fields\)$/m);
  assert.match(cli(['handoff', 'M-001', '--dir', dir]).out, /^Slug: exec-fields$/m);
});

test('every verb that takes an ID takes the slug and acts on the same mission', (t) => {
  const dir = project(t);
  cli(['new', 'First job', '--next', 'go', '--dir', dir]);
  cli(['new', 'Exec fields', '--next', 'go', '--task', 'one', '--dir', dir]);
  for (const verb of ['status', 'resume', 'handoff']) {
    const byId = cli([verb, 'M-002', '--dir', dir]);
    const bySlug = cli([verb, 'exec-fields', '--dir', dir]);
    assert.equal(bySlug.code, byId.code, verb);
    assert.equal(bySlug.out, byId.out, verb);
  }
  assert.equal(cli(['status', 'EXEC-Fields', '--dir', dir]).code, 0, 'case does not matter, like IDs');
  const c = cli(['checkpoint', 'exec-fields', '--task', 'T-1=DONE', '--dir', dir]);
  assert.equal(c.code, 0, c.err);
  assert.equal(parseMission(read(file(dir, 'M-002'))).tasks[0].status, 'DONE');
  assert.equal(parseMission(read(file(dir, 'M-001'))).tasks.length, 0, 'the other mission is untouched');
  const r = cli(['resume', 'exec-fields', '--owner', 'forger, session B', '--dir', dir]);
  assert.equal(r.code, 0, r.err);
  assert.equal(parseMission(read(file(dir, 'M-002'))).header('Owner'), 'forger, session B');
});

test('an unknown slug fails like an unknown ID (exit 2); an ID-shaped or odd name is a usage error (exit 1)', (t) => {
  const dir = project(t);
  cli(['new', 'Work', '--next', 'go', '--dir', dir]);
  assert.equal(cli(['status', 'M-042', '--dir', dir]).code, 2);
  const r = cli(['status', 'no-such-slug', '--dir', dir]);
  assert.equal(r.code, 2);
  assert.match(r.err, /no mission with the slug "no-such-slug"/);
  assert.equal(cli(['resume', 'no-such-slug', '--dir', dir]).code, 2);
  assert.equal(cli(['handoff', 'no-such-slug', '--dir', dir]).code, 2);
  assert.equal(cli(['checkpoint', 'no-such-slug', '--next', 'x', '--dir', dir]).code, 2);
  for (const bad of ['M-1', 'Work Item', '../board', 'work.md', 'a/b']) assert.equal(cli(['status', bad, '--dir', dir]).code, 1, bad);
});

test('an old file without a slug gets one derived on read, and no read changes the file', (t) => {
  const dir = project(t);
  const a = oldFile(dir, 'M-001', 'Old mission one');
  const b = oldFile(dir, 'M-002', 'Old mission one');   // the same title: the later one gets -2
  const list = cli(['status', '--dir', dir]).out;
  assert.match(list, /^M-001 \(old-mission-one\) /m);
  assert.match(list, /^M-002 \(old-mission-one-2\) /m);
  assert.match(cli(['status', 'old-mission-one-2', '--dir', dir]).out, /^M-002 \(old-mission-one-2\) /m);
  assert.match(cli(['resume', 'old-mission-one', '--dir', dir]).out, /^Slug: old-mission-one$/m);
  assert.match(cli(['handoff', 'old-mission-one-2', '--dir', dir]).out, /^# Handoff packet: M-002 \(old-mission-one-2\)$/m);
  assert.equal(read(file(dir, 'M-001')), a);
  assert.equal(read(file(dir, 'M-002')), b);
  assert.ok(!read(file(dir, 'M-001')).includes('Slug'));
});

test('a written slug beats a derived one, and a derived slug never changes when missions are added', (t) => {
  const dir = project(t);
  oldFile(dir, 'M-001', 'Alpha');
  const before = assignSlugs([{ id: 'M-001', mission: parseMission(read(file(dir, 'M-001'))) }]).get('M-001');
  cli(['new', 'Beta', '--dir', dir, '--next', 'go']);
  cli(['new', 'Alpha', '--dir', dir, '--next', 'go']);
  const all = readdirSync(join(dir, 'missions')).map((f) => ({ id: f.slice(0, -3), mission: parseMission(read(join(dir, 'missions', f))) }));
  assert.equal(assignSlugs(all).get('M-001'), before);
  assert.equal(assignSlugs(all).get('M-003'), 'alpha-2');
});

test('no verb changes a slug once written', (t) => {
  const dir = project(t);
  cli(['new', 'Stable name', '--next', 'go', '--task', 'one', '--dir', dir]);
  const line = (text) => /^\*\*Slug:\*\*.*$/m.exec(text)[0];
  const first = line(read(file(dir, 'M-001')));
  cli(['resume', 'M-001', '--owner', 'me', '--dir', dir]);
  cli(['checkpoint', 'M-001', '--task', 'T-1=DONE', '--phase', 'Phase 9', '--status', 'BLOCKED', '--blocker', 'x', '--dir', dir]);
  assert.equal(line(read(file(dir, 'M-001'))), first);
  assert.equal(cli(['checkpoint', 'M-001', '--slug', 'other', '--dir', dir]).code, 1, 'there is no way to set or rename it');
  assert.equal(checkpoint(parseMission(read(file(dir, 'M-001'))), { next: 'n' }, { now: NOW }).header('Slug'), 'stable-name');
});

test('argent resume prints the slug, and lists several candidates with their slugs', async (t) => {
  const dir = project(t);
  cli(['new', 'One', '--next', 'go', '--dir', dir]);
  const one = { out: [], err: [] };
  assert.equal(await argentRun(['resume', '--dir', dir], { out: (s) => one.out.push(s), err: (s) => one.err.push(s) }), 2, 'PLANNED is not a candidate');
  cli(['checkpoint', 'M-001', '--status', 'ACTIVE', '--dir', dir]);
  const solo = { out: [], err: [] };
  assert.equal(await argentRun(['resume', '--dir', dir], { out: (s) => solo.out.push(s), err: (s) => solo.err.push(s) }), 0);
  assert.match(solo.out.join('\n'), /^Slug: one$/m);
  cli(['new', 'Two', '--next', 'go', '--dir', dir]);
  cli(['checkpoint', 'M-002', '--status', 'ACTIVE', '--dir', dir]);
  const many = { out: [], err: [] };
  assert.equal(await argentRun(['resume', '--dir', dir], { out: (s) => many.out.push(s), err: (s) => many.err.push(s) }), 1);
  assert.match(many.err.join('\n'), /M-001 \(one\) {2}ACTIVE.*\n.*M-002 \(two\) {2}ACTIVE/);
});

test('new trims the provider and environment before comparing them with none, like checkpoint', () => {
  const base = { id: 'M-001', title: 'T', now: NOW };
  for (const pad of [' none ', 'none ', '\tnone']) {
    const text = newMission({ ...base, provider: pad, environment: pad });
    assert.ok(!text.includes('**Provider:**'), JSON.stringify(pad));
    assert.ok(!text.includes('**Environment:**'), JSON.stringify(pad));
  }
  assert.match(newMission({ ...base, provider: ' claude ', environment: ' local ' }), /\*\*Provider:\*\* claude\n\*\*Environment:\*\* local\n/);
  assert.throws(() => newMission({ ...base, provider: '   ' }), /provider must not be empty/, 'the same refusal checkpoint gives');
});

test('a hand-written Slug line on a newer file never changes an older mission slug', (t) => {
  const dir = project(t);
  oldFile(dir, 'M-001', 'Alpha work');
  oldFile(dir, 'M-002', 'Beta work');
  const planted = newMission({ id: 'M-003', title: 'Other', next: 'go', slug: 'alpha-work', now: NOW });
  writeFileSync(file(dir, 'M-003'), planted);
  const list = cli(['status', '--dir', dir]).out;
  assert.match(list, /^M-001 \(alpha-work\) /m);
  assert.match(list, /^M-002 \(beta-work\) /m);
  assert.match(list, /^M-003 \(other\) /m, 'the later file falls back to a derived slug');
  const r = cli(['checkpoint', 'alpha-work', '--next', 'x', '--dir', dir]);
  assert.equal(r.code, 0, r.err);
  assert.equal(parseMission(read(file(dir, 'M-001'))).entries('Next action')[0], 'x');
  assert.equal(read(file(dir, 'M-003')), planted, 'the planted file was not written to');
});

test('a title of "m-" and 38 digits still gives a valid slug within the limit', () => {
  const s = slugFromTitle(`m-${'1'.repeat(38)}`);
  assert.ok(s.length <= SLUG_MAX, s);
  assert.ok(s.startsWith('mission-'), s);
  assert.doesNotThrow(() => newMission({ id: 'M-001', title: 'x', slug: s, now: NOW }));
  assert.equal(slugFromTitle(`m-${'1'.repeat(60)}`).length <= SLUG_MAX, true);
});

test('the slug in the handoff heading is masked like the rest of the packet', (t) => {
  const dir = project(t);
  const token = 'f3'.repeat(20);   // the shape of a hex token, a valid slug
  writeFileSync(file(dir, 'M-001'), newMission({ id: 'M-001', title: 'Plain', next: 'go', slug: token, now: NOW }));
  const r = cli(['handoff', 'M-001', '--dir', dir]);
  assert.equal(r.code, 0, r.err);
  assert.ok(!r.out.includes(token), 'the token is nowhere in the packet');
  assert.match(r.out, /^# Handoff packet: M-001 \(\*+\)$/m);
});

test('the Ops Room mission list carries a valid slug and drops anything else', () => {
  const feed = { projects: [{ id: 'p' }], missions: { p: [
    { id: 'M-001', title: 'A', status: 'ACTIVE', slug: 'exec-fields', progress: { done: 0, total: 0 }, blockers: [], nextAction: [] },
    { id: 'M-002', title: 'B', status: 'ACTIVE', slug: '<b>x</b>', progress: { done: 0, total: 0 }, blockers: [], nextAction: [] },
    { id: 'M-003', title: 'C', status: 'ACTIVE', progress: { done: 0, total: 0 }, blockers: [], nextAction: [] },
  ] } };
  const rows = groupMissions(feed)[0].rows;
  assert.deepEqual(rows.map((r) => [r.id, r.slug]).sort(), [['M-001', 'exec-fields'], ['M-002', ''], ['M-003', '']]);
});
