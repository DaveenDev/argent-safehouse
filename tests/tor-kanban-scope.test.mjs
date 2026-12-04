// The Kanban board inside the Tactical room lists the selected project's cards only (tor-follow.js boardScope + Kanban.byColumn(keep)).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createTorFollow } from '../ops-room/tor-follow.js';
import { Kanban } from '../ops-room/tactical-kanban.js';

const src = (f) => readFileSync(new URL(`../ops-room/${f}`, import.meta.url), 'utf8');

const card = (id, session, status = 'progress', n = 1) => ({ id, session, project: session, status, n, startedAt: 0, name: id, title: 't' });
function board({ selected = 'tA', active = true } = {}) {
  const sessions = { tA: 'sA', tB: 'sB', tC: undefined };
  const panel = { selected: () => selected, selectedSession: () => sessions[selected], selectedName: () => ({ tA: 'alpha', tB: 'beta', tC: 'gamma' })[selected] };
  const follow = createTorFollow({ panel, tac: { active } });
  const kb = new Kanban({ get: () => ({}), set() {} });
  kb.cards.set('a1', card('a1', 'sA', 'progress', 1));
  kb.cards.set('b1', card('b1', 'sB', 'progress', 2));
  kb.cards.set('a2', card('a2', 'sA', 'reported', 3));
  kb.cards.set('x1', card('x1', null, 'progress', 4));      // no session
  kb.setTodoCards([{ id: 'todo:1', kind: 'todo', status: 'briefed', session: null, project: null }]);
  const ids = (by) => Object.values(by).flat().map((c) => c.id).sort();
  return { follow, kb, ids };
}

test('in the room with a project selected only that project cards (and to-dos) show', () => {
  const { follow, kb, ids } = board();
  const scope = follow.boardScope();
  assert.equal(scope.name, 'alpha');
  assert.deepEqual(ids(kb.byColumn(scope.filter)), ['a1', 'a2', 'todo:1']);
});

test('another project selected: its cards show instead', () => {
  const { follow, kb, ids } = board({ selected: 'tB' });
  assert.deepEqual(ids(kb.byColumn(follow.boardScope().filter)), ['b1', 'todo:1']);
});

test('a selected project without a session shows no mission cards', () => {
  const { follow, kb, ids } = board({ selected: 'tC' });
  assert.deepEqual(ids(kb.byColumn(follow.boardScope().filter)), ['todo:1']);
});

test('outside the room, or with no project selected: no scope, every card shows', () => {
  for (const opts of [{ active: false }, { selected: null }]) {
    const { follow, kb, ids } = board(opts);
    assert.equal(follow.boardScope(), null);
    assert.deepEqual(ids(kb.byColumn(follow.boardScope()?.filter)), ['a1', 'a2', 'b1', 'todo:1', 'x1']);
  }
});

test('the board is wired to the scope and shows the project label', () => {
  assert.match(src('main.js'), /getScope: \(\) => follow\.boardScope\(\)/);
  assert.match(src('kanban-ui.js'), /Project: \$\{scope\.name/);
  assert.match(src('index.html'), /id="kanban-scope"/);
  assert.match(src('index.html'), /aria-describedby="kanban-scope kanban-elsewhere"/);   // screen readers get the scope and the cue
});

test('the 20-card cap applies after the filter: 25 deployed of B, 3 of A, A selected shows 3', () => {
  const { follow, kb } = board();
  for (let i = 0; i < 25; i++) kb.cards.set(`bd${i}`, card(`bd${i}`, 'sB', 'deployed', 10 + i));
  for (let i = 0; i < 3; i++) kb.cards.set(`ad${i}`, card(`ad${i}`, 'sA', 'deployed', 100 + i));
  assert.equal(kb.byColumn(follow.boardScope().filter).deployed.length, 3);
  assert.equal(kb.byColumn().deployed.length, 20);          // unscoped keeps the cap
});

test('hiddenCount: Clearance cards of other projects are counted, own and unscoped are not', () => {
  const { follow, kb } = board();
  kb.cards.set('bc1', card('bc1', 'sB', 'clearance', 20));
  kb.cards.set('bc2', card('bc2', 'sB', 'clearance', 21));
  kb.cards.set('ac1', card('ac1', 'sA', 'clearance', 22));
  assert.equal(kb.hiddenCount(follow.boardScope().filter, 'clearance'), 2);
  assert.equal(kb.hiddenCount(null, 'clearance'), 0);
  assert.match(src('kanban-ui.js'), /elsewhere === 1 \? 'needs' : 'need'\} Clearance elsewhere/);   // "1 needs", "2 need"
});
