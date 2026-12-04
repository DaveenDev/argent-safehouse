// Primary navigation: the pure rules, and index.html / main.js as text checks (main.js needs a browser to run).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { VIEWS, DEFAULT_VIEW, viewFromHash, hashFor, badgeText, inboxLabel, needText } from '../ops-room/nav-state.js';

const src = (f) => readFileSync(new URL(`../ops-room/${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const html = src('index.html');
const header = html.slice(html.indexOf('<header class="bar">'), html.indexOf('<main'));

test('the narrow Command link says what needs the boss, stands before the office and is for narrow screens only', () => {
  assert.equal(needText(0), '');
  assert.equal(needText(1), '1 item needs you: open the Inbox');
  assert.equal(needText(3), '3 items need you: open the Inbox');
  assert.ok(html.indexOf('id="need-link"') > html.indexOf('<main') && html.indexOf('id="need-link"') < html.indexOf('class="office-head"'));
  assert.match(src('style.css'), /\.need-link \{ display: none; \}/);
});

test('views come from the hash; no hash is Command; the skip link and junk keep the page', () => {
  assert.equal(DEFAULT_VIEW, 'command');
  assert.equal(viewFromHash(''), 'command');
  assert.equal(viewFromHash('#', 'inbox'), 'command');
  for (const v of VIEWS) assert.equal(viewFromHash(hashFor(v), 'command'), v);
  assert.equal(viewFromHash('#/Missions'), 'missions');
  assert.equal(viewFromHash('#main', 'agents'), 'agents', 'Skip to Ops Room does not change the page');
  assert.equal(viewFromHash('#nonsense', 'nonsense'), 'command');
  assert.equal(hashFor('nope'), '#command');
});

test('the Inbox counter and its accessible name', () => {
  assert.equal(badgeText(0), '');
  assert.equal(badgeText(NaN), '');
  assert.equal(badgeText(3), '3');
  assert.equal(badgeText(250), '99+');
  assert.equal(inboxLabel(0), 'Inbox');
  assert.equal(inboxLabel(1), 'Inbox, 1 item needs you');
  assert.equal(inboxLabel(4), 'Inbox, 4 items need you');
});

test('index.html: six links in order, each with its view hash; every page but Command has a section', () => {
  const nav = header.slice(header.indexOf('<nav id="primary-nav"'), header.indexOf('</nav>'));
  assert.match(nav, /aria-label="Primary"/);
  assert.deepEqual([...nav.matchAll(/<a data-nav="(\w+)" href="#(\w+)"/g)].map((m) => [m[1], m[2]]), VIEWS.map((v) => [v, v]));
  assert.match(nav, /data-nav="command"[^>]*aria-current="page"/);
  for (const v of VIEWS.filter((x) => x !== 'command')) assert.match(html, new RegExp(`<section id="view-${v}" class="page[^"]*" aria-labelledby="page-${v}-h" hidden>`));
  for (const v of VIEWS) assert.ok(!html.includes(`id="${v}"`), `no element id "${v}": a hash must not scroll to it`);
});

test('the header keeps brand, Wire, Clearance, clock and sound; Kanban, News, Demo, Accounts, Work, Missions and views left it', () => {
  for (const id of ['conn', 'clearance', 'clock', 'sound']) assert.ok(header.includes(`id="${id}"`), id);
  assert.ok(header.includes('ARGENT SAFEHOUSE'));
  for (const id of ['kb', 'news', 'demo', 'accounts', 'work', 'mboard', 'view', 'settings']) assert.ok(!header.includes(`id="${id}"`), `${id} is not in the header`);
});

test('nothing is lost: every old control still has one place', () => {
  const page = (v, next) => html.slice(html.indexOf(`id="view-${v}"`), html.indexOf(`id="view-${next}"`));
  for (const id of ['pj-list', 'pj-board', 'work']) assert.ok(page('projects', 'missions').includes(`id="${id}"`), id);
  assert.ok(page('missions', 'agents').includes('id="kanban"'));
  assert.ok(page('agents', 'inbox').includes('id="agents-host"'));
  assert.ok(page('inbox', 'settings').includes('id="inbox-actions"'));
  const settings = html.slice(html.indexOf('id="view-settings"'), html.indexOf('id="detail"'));
  for (const id of ['range-on', 'range-idle', 'life-on', 'news-on', 'tac-auto', 'accounts', 'console-stop', 'console-reason', 'demo', 'news']) assert.ok(settings.includes(`id="${id}"`), id);
  for (const id of ['pj-board', 'work', 'accounts', 'news', 'demo', 'kanban', 'detail', 'ticker', 'view']) assert.equal(html.split(`id="${id}"`).length, 2, `one #${id}`);
});

test('side panel: Comms Hub is the first and default tab, Briefing is a pop-up; the quiet office names where Demo is', () => {
  assert.deepEqual([...html.matchAll(/data-tab="(\w+)"/g)].map((m) => m[1]), ['chat', 'roster', 'activity']);   // Activity: ARG-075; Briefing left the tabs: ARG-083
  assert.match(html, /id="side-tab-chat"[^>]*aria-selected="true"[^>]*>.*Comms Hub/);
  assert.doesNotMatch(html, /id="(side-tab-briefing|pane-briefing)"/);
  assert.match(html, /id="brief-open"[^>]*aria-haspopup="dialog"[^>]*aria-controls="briefing-dlg"/);
  assert.match(html, /id="briefing-card"[^>]*role="dialog"[^>]*aria-modal="true"/);
  const empty = html.slice(html.indexOf('id="empty"'), html.indexOf('id="stage-toggles"'));
  assert.match(empty, /id="empty-demo"[^>]*>▶ Play demo<\/button>/);
  assert.match(empty, /href="#settings"/);
  assert.match(src('main.js'), /\$\('empty-demo'\)\.addEventListener\('click', toggleDemo\)/);
});

test('main.js: the office is drawn only on Command, and the Tactical room brings Command forward', () => {
  const main = src('main.js');
  assert.match(main, /function officeVisible\(\) \{ return nav\.current\(\) === 'command'; \}/);
  assert.match(main, /if \(!officeVisible\(\)\) \{ officeShown = false;[^\n]*\}\n {2}else if \(tac\.active\)/);
  assert.match(main, /if \(tac\.active \|\| tacBusy\) return;\n {2}nav\.show\('command'\);/, 'auto-enter, T and table enter through here');
  assert.match(main, /if \(tac\.active\) \{ nav\.show\('command'\); tac\.bossAction\(a\.type\); openIssue/, 'View and Ask with the room open');
  assert.match(main, /if \(!officeVisible\(\)\) return;\n {2}if \(tac\.ui\?\.escape\(\)\) return;/, 'Esc never leaves a room that is not on screen');
  assert.match(main, /if \(!stageEl\.clientWidth\) return; renderer\.resize\(\)/);
  assert.match(main, /const live = here && route\.sub === 'live';/, 'the live board is a view inside Missions');
  assert.match(main, /board\.setOpen\(live\);/);
  assert.match(main, /showTab: \(id\) => \{ nav\.show\('command'\)/, 'an Accounts login terminal is shown, not opened out of sight');
});
