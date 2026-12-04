// Work Registry: an automatic Git-facts checkpoint (hooks) must not hide the deliberate checkpoint from the audit or the task page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { auditProject } from '../wire/work-audit.mjs';
import { git, mkRegistry } from './work-helpers.mjs';

const a9 = (r) => r.findings.filter((f) => f.id === 'A9');

function dirtyActiveTask(t) {
  const { reg, repo, project } = mkRegistry(t);
  git(repo, 'checkout', '-q', '-b', 'feat/dem-001-n');
  const task = reg.newTask(project.id, { title: 'A task', status: 'ACTIVE' });
  reg.linkBranch(project.id, task.id, 'feat/dem-001-n');
  writeFileSync(join(repo, 'wip.txt'), 'half done\n');
  return { reg, project, task };
}

test('A9: an auto checkpoint on a dirty tree does not silence the manual-checkpoint warning', (t) => {
  const { reg, project, task } = dirtyActiveTask(t);
  assert.equal(a9(auditProject(reg, project.id)).length, 1, 'dirty and no handoff');
  reg.checkpoint(project.id, { taskId: task.id, sessionId: 's1', source: 'auto' });
  assert.equal(a9(auditProject(reg, project.id)).length, 1, 'an auto checkpoint is not a saved narrative');
  reg.checkpoint(project.id, { taskId: task.id, sessionId: 's1', objective: 'o' });
  assert.equal(a9(auditProject(reg, project.id)).length, 0, 'a manual checkpoint clears it');
});

test('the manual checkpoint stays the latest manual one after auto checkpoints; the registry still returns the newest of any kind', (t) => {
  const { reg, project, task } = dirtyActiveTask(t);
  reg.checkpoint(project.id, { taskId: task.id, sessionId: 's1', objective: 'the real goal', nextAction: 'finish it' });
  reg.checkpoint(project.id, { taskId: task.id, sessionId: 's1', source: 'auto' });
  assert.equal(reg.latestHandoff(project.id, task.id).source, 'auto');
  assert.equal(reg.latestHandoff(project.id, task.id, { source: 'manual' }).objective, 'the real goal');
});
