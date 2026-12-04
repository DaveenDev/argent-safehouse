// ARG-083: the Comms Hub's stacked session tabs. Which tabs are open, which is active, and where the pane sits.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stackTabs, pickActive, afterClose, stackOrder, parseClosed, closedKey } from '../ops-room/session-stack.js';

const tabs = [
  { id: 'handler-a', status: 'running', project: 'E:\\Work\\Alpha' },
  { id: 'handler-b', status: 'stopped', project: 'E:/work/beta' },
  { id: 'handler-c', status: 'running', project: 'E:/work/gamma' },
  { id: 'handler-d', status: 'exited', project: 'E:/work/delta' },
];

test('by default only running Handlers are open tabs', () => {
  assert.deepEqual(stackTabs({ tabs }).open, ['handler-a', 'handler-c']);
});

test('a closed tab stays closed even while its Handler runs; closing never needs the Handler to stop', () => {
  assert.deepEqual(stackTabs({ tabs, closed: [closedKey('E:\\Work\\Alpha')] }).open, ['handler-c']);
});

test('closed tabs are keyed by project folder, so a Wire restart that renumbers the ids keeps the right tab closed', () => {
  assert.equal(closedKey('E:\\Work\\Alpha\\'), 'e:/work/alpha');
  assert.equal(closedKey(undefined), '');
  const renumbered = [{ id: 'handler-c', status: 'running', project: 'E:/work/alpha' }, { id: 'handler-a', status: 'running', project: 'E:/work/gamma' }];
  assert.deepEqual(stackTabs({ tabs: renumbered, closed: ['e:/work/alpha'] }).open, ['handler-a']);
  assert.deepEqual(stackTabs({ tabs, closed: ['handler-a'] }).open, ['handler-a', 'handler-c'], 'an old id-style entry closes nothing');
});

test('a tab opened in this page load shows even when its Handler is not running, in Wire order', () => {
  assert.deepEqual(stackTabs({ tabs, opened: ['handler-d', 'handler-b'] }).open, ['handler-a', 'handler-b', 'handler-c', 'handler-d']);
});

test('a tab that was open stays open when its Handler stops; a removed project leaves the stack', () => {
  const first = stackTabs({ tabs });
  const later = [{ id: 'handler-a', status: 'exited' }, { id: 'handler-b', status: 'stopped' }];
  assert.deepEqual(stackTabs({ tabs: later, opened: first.opened }).open, ['handler-a']);
});

test('junk input gives an empty stack', () => {
  assert.deepEqual(stackTabs({ tabs: null }).open, []);
  assert.deepEqual(stackTabs().open, []);
  assert.deepEqual(stackTabs({ tabs: [null, { id: 5 }, { status: 'running' }] }).open, []);
});

test('the active tab is the selected one while open, else the first open, else none', () => {
  assert.equal(pickActive(['a', 'b'], 'b'), 'b');
  assert.equal(pickActive(['a', 'b'], 'z'), 'a');
  assert.equal(pickActive([], 'a'), null);
});

test('closing the active tab hands over to the next tab, else the previous one', () => {
  assert.equal(afterClose(['a', 'b', 'c'], 'b'), 'c');
  assert.equal(afterClose(['a', 'b', 'c'], 'c'), 'b');
  assert.equal(afterClose(['a'], 'a'), null);
});

test('the expanded pane sits right after the active spine', () => {
  const o = stackOrder(['a', 'b', 'c'], 'b');
  assert.deepEqual([...o.spines.values()], [0, 2, 4]);
  assert.equal(o.main, 3);
  assert.equal(stackOrder(['a', 'b'], 'zz').main, 1);
});

test('the remembered closed list keeps only folder keys (normalised, no old handler ids, no junk)', () => {
  assert.deepEqual(parseClosed('["handler-a", 4, "", "E:\\\\Work\\\\Alpha", "e:/work/alpha/", "a\\u0007b", "E:/work/beta"]'), ['e:/work/alpha', 'e:/work/beta']);
  assert.deepEqual(parseClosed(JSON.stringify(['x'.repeat(401)])), []);
  assert.equal(parseClosed(JSON.stringify(Array.from({ length: 80 }, (_, i) => `c:/p${i}`))).length, 50);
  assert.deepEqual(parseClosed('not json'), []);
  assert.deepEqual(parseClosed(null), []);
  assert.deepEqual(parseClosed('{"a":1}'), []);
});
