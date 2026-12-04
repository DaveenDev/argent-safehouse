#!/usr/bin/env node
// The Work Registry from the command line. Uses the store directly, so it works with the Wire down.
//   project add <name> --path <abs> [--prefix ARG] [--id slug] [--default-branch main] | project list
//   task new <title> [--kind --priority --objective --description --accept <text>... --active]
//   task list [--status S] [--all] | task show <ID> | task update <ID> [--title --objective ... --completed <t>... ]
//   task status <ID> <STATUS> [--reason r] [--superseded-by ID] [--reopen]
//   branch link <ID> <branch> [--target b] [--reason r] | branch adopt [<branch>] [--task ID] | branch list
//   checkpoint [--task ID] [--branch b] [--session sid] [--objective t] [--completed t]... [--incomplete t]...
//              [--blocker t]... [--decision "text|why"]... [--test "command|result"]... [--next-action t] [--auto] [--stdin]
//   branch unlink <branch> | recover <tasks/ID.json|project.json|branches.json> [--force]
//   resume [--task ID] [--branch b] | verify <ID> | audit   (audit only reports: rules A1..A10, never changes anything)
// Every command takes --project <id> (default: the project that owns the current folder) and --json.
// Home: ARGENT_WORK_HOME or ~/.argent/projects.
import { readSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createWorkRegistry, WorkError, STATUSES } from '../wire/work-registry.mjs';
import { GitError } from '../wire/git-facts.mjs';
import { auditProject, formatAudit } from '../wire/work-audit.mjs';

const USAGE = 'usage: node bin/work.mjs project|task|branch|checkpoint|resume|verify|audit ... (see the header of bin/work.mjs)';
const BOOL = new Set(['force', 'json', 'reopen', 'auto', 'stdin', 'all', 'active', 'help']);
const LISTS = new Set(['accept', 'completed', 'incomplete', 'blocker', 'decision', 'test']);

/** --key value, --flag, repeated list flags (--completed a --completed b). Positionals come back in order. */
export function parseArgs(argv) {
  const pos = [], flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) { pos.push(a); continue; }
    const [k0, inline] = a.slice(2).split(/=(.*)/s);
    const k = k0.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    if (BOOL.has(k)) { flags[k] = true; continue; }
    const v = inline !== undefined ? inline : argv[++i];
    if (v === undefined) throw new WorkError('invalid', `--${k0} needs a value`);
    if (LISTS.has(k)) (flags[k] ??= []).push(v); else flags[k] = v;
  }
  return { pos, flags };
}

const pair = (s, a, b) => { const [x, ...y] = String(s).split('|'); return { [a]: x.trim(), ...(y.length ? { [b]: y.join('|').trim() } : {}) }; };
const ago = (iso) => { const m = Math.round((Date.now() - Date.parse(iso)) / 60000); return Number.isFinite(m) ? (m < 90 ? `${m} min ago` : m < 2880 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`) : 'unknown'; };

export const STDIN_MAX = 256 * 1024;

/** All of stdin as text, refusing more than STDIN_MAX bytes (a pasted transcript is not a checkpoint). */
export function readStdinCapped(fd = 0, max = STDIN_MAX) {
  const chunks = [];
  let total = 0;
  const buf = Buffer.alloc(16 * 1024);
  for (;;) {
    let n;
    try { n = readSync(fd, buf, 0, buf.length, null); }
    catch (err) { if (err.code === 'EOF') break; if (err.code === 'EAGAIN') continue; throw err; }
    if (n === 0) break;
    total += n;
    if (total > max) throw new WorkError('too long', `stdin is over ${max} bytes`);
    chunks.push(Buffer.from(buf.subarray(0, n)));
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** Runs one command. Returns { code, out, err } so tests need no process spawn. */
export function run(argv, { registry = createWorkRegistry(), cwd = process.cwd(), env = process.env, readStdin = () => readStdinCapped() } = {}) {
  const ok = (out) => ({ code: 0, out: out ? `${out}\n` : '', err: '' });
  const fail = (err, code = 1) => ({ code, out: '', err: `${err}\n` });
  try {
    const { pos, flags } = parseArgs(argv);
    const [cmd, sub, ...rest] = pos;
    if (!cmd || flags.help) return fail(USAGE, 2);
    const json = (v, text) => ok(flags.json ? JSON.stringify(v, null, 2) : text());

    const projectId = () => {
      if (flags.project) return flags.project;
      const p = registry.projectForPath(cwd);
      if (!p) throw new WorkError('not found', 'no registered project owns this folder. Use --project <id> or: work project add <name> --path <repo>');
      return p.id;
    };
    const by = flags.session ?? env.ARGENT_SESSION ?? 'cli';
    const taskLine = (t) => `${t.id}  ${t.status.padEnd(12)} ${t.kind.padEnd(8)} ${t.title}`;

    if (cmd === 'project' && sub === 'add') {
      if (!rest[0] || !flags.path) return fail('usage: project add <name> --path <absolute repo path> [--prefix XX] [--id slug] [--default-branch main]', 2);
      const p = registry.addProject({ name: rest.join(' '), repoPath: flags.path, id: flags.id, prefix: flags.prefix, defaultBranch: flags.defaultBranch });
      return json(p, () => `project ${p.id} added (prefix ${p.prefix}, repo ${p.repoPath})`);
    }
    if (cmd === 'project' && (sub === 'list' || sub === 'ls')) {
      const ps = registry.listProjects();
      return json(ps, () => (ps.length ? ps.map((p) => `${p.id}  ${p.prefix}  ${p.repoPath}`).join('\n') : 'no projects registered'));
    }

    if (cmd === 'task') {
      if (sub === 'new') {
        if (!rest[0]) return fail('usage: task new <title> [--kind feat|fix|refactor|chore|docs] [--priority p] [--objective t] [--accept t]...', 2);
        const t = registry.newTask(projectId(), { title: rest.join(' '), kind: flags.kind, priority: flags.priority, objective: flags.objective, description: flags.description, acceptance: flags.accept, nextAction: flags.nextAction, status: flags.active ? 'ACTIVE' : undefined }, { by });
        return json(t, () => `created ${t.id}  ${t.title}`);
      }
      if (sub === 'list' || sub === 'ls') {
        let { tasks, problems } = registry.listTasks(projectId(), { status: flags.status });
        if (!flags.all && !flags.status) tasks = tasks.filter((t) => !['MERGED', 'ABANDONED', 'SUPERSEDED'].includes(t.status));
        return json({ tasks, problems }, () => [tasks.length ? tasks.map(taskLine).join('\n') : 'no tasks', ...problems.map((p) => `PROBLEM ${p.file}: ${p.message}`)].join('\n'));
      }
      if (sub === 'show') {
        if (!rest[0]) return fail('usage: task show <ID>', 2);
        const pid = projectId();
        const t = registry.getTask(pid, rest[0]);
        const branches = registry.listBranches(pid).filter((b) => b.taskId === t.id);
        const h = registry.latestHandoff(pid, t.id);
        return json({ task: t, branches, latestHandoff: h }, () => {
          const l = (name, arr) => (arr.length ? [`${name}:`, ...arr.map((i) => `  - ${i.text ?? i.command ?? ''}`)] : []);
          return [taskLine(t), t.objective && `objective: ${t.objective}`, t.nextAction && `next action: ${t.nextAction}`,
            ...l('acceptance', t.acceptance), ...l('completed', t.completed), ...l('remaining', t.remaining), ...l('blockers', t.blockers),
            branches.length ? `branches: ${branches.map((b) => `${b.branch} (${b.role}, target ${b.target})`).join(', ')}` : 'branches: none',
            h ? `latest handoff: ${ago(h.at)} by ${h.sessionId} (${h.source})` : 'latest handoff: none'].filter(Boolean).join('\n');
        });
      }
      if (sub === 'update') {
        if (!rest[0]) return fail('usage: task update <ID> [--title t] [--objective t] [--description t] [--kind k] [--priority p] [--next-action t] [--accept t]... [--completed t]... [--blocker t]...', 2);
        const t = registry.updateTask(projectId(), rest[0], { title: flags.title, objective: flags.objective, description: flags.description, kind: flags.kind, priority: flags.priority, nextAction: flags.nextAction, acceptance: flags.accept, completed: flags.completed, remaining: flags.incomplete, blockers: flags.blocker }, { by });
        return json(t, () => `updated ${t.id}`);
      }
      if (sub === 'status' && flags.confirmMerged !== undefined) {
        // for a branch that was already merged when it was linked: Git agrees, the boss confirms with evidence
        if (!rest[0]) return fail('usage: task status <ID> --confirm-merged "<evidence>"', 2);
        const r = registry.verify(projectId(), rest[0], { by, confirmMerged: flags.confirmMerged });
        return json(r, () => `${r.task.id}: ${r.outcome}${r.changed ? ` (task is now ${r.task.status})` : ' (no change)'}`);
      }
      if (sub === 'status') {
        if (!rest[0] || !rest[1]) return fail(`usage: task status <ID> <${STATUSES.join('|')}> [--reason r] [--superseded-by ID] [--reopen]`, 2);
        const t = registry.setStatus(projectId(), rest[0], rest[1].toUpperCase(), { reason: flags.reason, supersededBy: flags.supersededBy, reopen: flags.reopen, by });
        return json(t, () => `${t.id} is now ${t.status}`);
      }
    }

    if (cmd === 'branch') {
      if (sub === 'link') {
        if (!rest[0] || !rest[1]) return fail('usage: branch link <ID> <branch> [--target b] [--reason r]', 2);
        const b = registry.linkBranch(projectId(), rest[0], rest[1], { target: flags.target, reason: flags.reason, by });
        return json(b, () => `linked ${b.branch} to ${b.taskId} (${b.role}, target ${b.target})`);
      }
      if (sub === 'unlink') {
        if (!rest[0]) return fail('usage: branch unlink <branch>  (removes the link only; the task and the Git branch stay)', 2);
        const b = registry.unlinkBranch(projectId(), rest[0]);
        return json(b, () => `unlinked ${b.branch} from ${b.taskId}`);
      }
      if (sub === 'adopt') {
        const pid = projectId();
        const branch = rest[0] ?? registry.git.currentBranch(cwd);
        if (!branch) return fail('usage: branch adopt [<branch>] [--task ID] (detached HEAD: name the branch)', 2);
        const r = registry.adoptBranch(pid, branch, { taskId: flags.task, title: flags.title, target: flags.target, reason: flags.reason, by });
        return json(r, () => `adopted ${r.branch.branch} as ${r.task.id}  ${r.task.title}`);
      }
      if (sub === 'list' || sub === 'ls') {
        const r = registry.branchReport(projectId());
        return json(r, () => [...r.registered.map((b) => `${b.branch.padEnd(32)} ${b.taskId}  ${b.role}${b.exists ? '' : '  (branch missing in Git)'}`),
          ...r.unregistered.map((b) => `${b.padEnd(32)} UNREGISTERED`), r.gitError && `git: ${r.gitError}`].filter(Boolean).join('\n') || 'no branches');
      }
    }

    if (cmd === 'checkpoint') {
      const raw = flags.stdin ? readStdin() : '{}';
      if (raw.length > STDIN_MAX) throw new WorkError('too long', `stdin is over ${STDIN_MAX} bytes`);
      const stdin = JSON.parse(raw || '{}');
      if (stdin === null || typeof stdin !== 'object' || Array.isArray(stdin)) throw new WorkError('invalid', 'stdin must be a JSON object');
      const f = flags;
      const o = {
        ...stdin, cwd, taskId: f.task ?? stdin.taskId, branch: f.branch ?? stdin.branch, sessionId: f.session ?? stdin.sessionId ?? env.ARGENT_SESSION ?? 'cli',
        accountHint: stdin.accountHint ?? env.ARGENT_ACCOUNT, source: f.auto ? 'auto' : stdin.source ?? 'manual',
        objective: f.objective ?? stdin.objective, nextAction: f.nextAction ?? stdin.nextAction,
        completed: f.completed ?? stdin.completed, incomplete: f.incomplete ?? stdin.incomplete, blockers: f.blocker ?? stdin.blockers,
        decisions: f.decision ? f.decision.map((d) => pair(d, 'text', 'why')) : stdin.decisions,
        tests: f.test ? f.test.map((d) => pair(d, 'command', 'result')) : stdin.tests,
      };
      const r = registry.checkpoint(projectId(), o);
      return json({ file: r.file, handoff: r.handoff }, () => `checkpoint saved: ${r.file}`);
    }

    if (cmd === 'recover') {
      if (!sub) return fail('usage: recover <file inside the project, e.g. tasks/ARG-001.json> [--force]  (restores the .bak of a corrupt file; the current file is kept)', 2);
      const r = registry.recover(projectId(), sub, { force: flags.force });
      return json(r, () => `restored ${r.restored}${r.kept ? ` (the previous file is kept as ${r.kept})` : ''}`);
    }

    if (cmd === 'resume') {
      const r = registry.resume(projectId(), { cwd, taskId: flags.task, branch: flags.branch });
      return json(r, () => formatResume(r));
    }

    if (cmd === 'audit') {
      const r = auditProject(registry, projectId());
      return json(r, () => formatAudit(r));
    }

    if (cmd === 'verify') {
      if (!sub) return fail('usage: verify <ID>', 2);
      const r = registry.verify(projectId(), sub, { by: 'verify' });
      return json(r, () => [`${r.task.id}: ${r.outcome}${r.changed ? ` (task is now ${r.task.status})` : ''}`,
        ...r.branches.map((b) => `  ${b.branch} -> ${b.target}: ${b.verdict}${b.reason ? ` (${b.reason})` : ''}`),
        r.outcome === 'probable' ? 'probably squash-merged: confirm in Git, then verify again once the history proves it' : '',
        r.outcome === 'merged-before-link' ? `merged (before link): Git agrees but cannot tell the work was this task's. If it was: node bin/work.mjs task status ${r.task.id} --confirm-merged "<evidence>"` : ''].filter(Boolean).join('\n'));
    }
    return fail(USAGE, 2);
  } catch (err) {
    if (err instanceof WorkError || err instanceof GitError) return fail(`${err.code ? `${err.code}: ` : ''}${err.message}`);
    if (err instanceof SyntaxError) return fail(`invalid: stdin is not valid JSON (${err.message})`);
    throw err;
  }
}

function formatResume(r) {
  if (!r.registered) {
    return [`branch ${r.branch ?? '(detached HEAD)'} is not registered to a task.`, 'Adopt it: work branch adopt [<branch>] [--task ID]',
      r.unregistered?.length ? `unregistered branches: ${r.unregistered.join(', ')}` : ''].filter(Boolean).join('\n');
  }
  const { task: t, handoff: h, reconciliation: rc, nextAction: na } = r;
  const dirty = r.git.staged.length + r.git.modified.length + r.git.untracked.length;
  const lines = [`${t.id}  ${t.status}  ${t.title}`, t.objective && `objective: ${t.objective}`,
    `git: ${r.git.branch ?? '(detached)'} @ ${(r.git.head ?? '').slice(0, 8) || 'no commits'}, ${dirty ? `${dirty} uncommitted file(s)` : 'clean'}`,
    h ? `latest handoff: ${ago(h.at)} by ${h.sessionId} (${h.source})` : 'latest handoff: none'];
  if (h?.completed?.length) lines.push('completed:', ...h.completed.map((x) => `  - ${x}`));
  if (h?.incomplete?.length) lines.push('incomplete:', ...h.incomplete.map((x) => `  - ${x}`));
  if (h?.blockers?.length) lines.push('blockers:', ...h.blockers.map((x) => `  - ${x}`));
  lines.push('', 'RECONCILIATION', ...(rc.conflicts.length ? rc.conflicts.map((c) => `  ! ${c.message}`) : ['  handoff and Git agree']), ...rc.notes.map((n) => `  ${n}`));
  lines.push('', `${na.label}: ${na.text || '(nothing recorded)'}`);
  return lines.filter((l) => typeof l === 'string').join('\n');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const r = run(process.argv.slice(2));
  if (r.out) process.stdout.write(r.out);
  if (r.err) process.stderr.write(r.err);
  process.exitCode = r.code;
}
