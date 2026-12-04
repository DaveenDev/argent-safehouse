import { test } from 'node:test';
import assert from 'node:assert/strict';
import { redact, maskSecrets, summarizeReply, REPLY_SUMMARY_MAX } from '../wire/redact.mjs';

const FAKE_KEY = 'sk-ant-api03-FAKEKEY1234567890abcdefXYZ';
const REPORT = [
  'Done. Added the parser.',
  '## Not verified',
  '- the e2e run on Windows',
  `- key ${FAKE_KEY} was pasted in a log`,
  '',
  'Risk: password=hunter2 may leak',
  '**Concern:** the cache is slow',
  'Note that this line is plain prose',
  'Open question: keep the old API?',
  '-----BEGIN RSA ' + 'PRIVATE KEY-----', // split: no key header literal sits in this file
  'MIIEowIBAAKCAQEA',
  '-----END RSA PRIVATE KEY-----',
].join('\n');

test('SubagentStop carries a masked report with issues and concerns', () => {
  const ev = redact({ hook_event_name: 'SubagentStop', session_id: 's', last_assistant_message: REPORT }, 1);
  assert.ok(ev.report.startsWith('Done. Added the parser.'));
  const all = JSON.stringify(ev);
  for (const leak of [FAKE_KEY, 'hunter2', 'MIIEowIBAAKCAQEA']) assert.ok(!all.includes(leak), `leaked ${leak}`);
  assert.ok(ev.report.includes('***'));
  assert.deepEqual(ev.issues, ['the e2e run on Windows', 'key *** was pasted in a log', 'password=*** may leak']);
  assert.deepEqual(ev.concerns, ['the cache is slow', 'keep the old API?']);
});

test('report is capped; issue arrays are limited to 10 items of 200 chars', () => {
  const long = 'x '.repeat(3000);
  assert.ok(redact({ hook_event_name: 'SubagentStop', session_id: 's', last_assistant_message: long }, 1).report.length <= 4000);
  const many = Array.from({ length: 15 }, (_, i) => `Issue: ${'y'.repeat(300)} ${i}`).join('\n');
  const ev = redact({ hook_event_name: 'SubagentStop', session_id: 's', last_assistant_message: many }, 1);
  assert.equal(ev.issues.length, 10);
  assert.ok(ev.issues.every((x) => x.length <= 200));
});

test('PostToolUse Agent/Task carries the report from tool_response; other events do not', () => {
  const resp = { content: [{ type: 'text', text: 'Risk: token=abc123secretvalue' }, { type: 'text', text: 'All good' }] };
  for (const tool of ['Agent', 'Task']) {
    const ev = redact({ hook_event_name: 'PostToolUse', session_id: 's', tool_name: tool, tool_input: { subagent_type: 'forger' }, tool_response: resp }, 1);
    assert.equal(ev.report, 'Risk: token=***\nAll good');
    assert.deepEqual(ev.issues, ['token=***']);
  }
  const str = redact({ hook_event_name: 'PostToolUse', session_id: 's', tool_name: 'Task', tool_response: 'plain result' }, 1);
  assert.equal(str.report, 'plain result');
  const bash = redact({ hook_event_name: 'PostToolUse', session_id: 's', tool_name: 'Bash', tool_input: { command: 'ls' }, tool_response: { stdout: 'file contents' } }, 1);
  assert.equal(bash.report, undefined);
  const read = redact({ hook_event_name: 'PostToolUse', session_id: 's', tool_name: 'Read', tool_response: 'secret file' }, 1);
  assert.ok(!JSON.stringify(read).includes('secret file'));
  // the Handler's own Stop (no agent field) carries its last message, masked: the room spends it only as a reply to the boss
  const stop = redact({ hook_event_name: 'Stop', session_id: 's', last_assistant_message: 'done, token=abc123secretvalue' }, 1);   // summarised: the one line, masked
  assert.equal(stop.report, 'done, token=***');
  assert.equal(stop.issues, undefined);
  assert.equal(stop.hookActive, undefined);
  assert.equal(redact({ hook_event_name: 'Stop', session_id: 's', stop_hook_active: true }, 1).hookActive, true);
  const sub = redact({ hook_event_name: 'Stop', session_id: 's', agent_id: 'a1', last_assistant_message: 'op chatter' }, 1);
  assert.equal(sub.report, undefined);
  const long = redact({ hook_event_name: 'Stop', session_id: 's', last_assistant_message: 'x '.repeat(3000) }, 1);
  assert.ok(long.report.length <= REPLY_SUMMARY_MAX);      // a summary, not the 4000 operative cap
  const op = redact({ hook_event_name: 'SubagentStop', session_id: 's', last_assistant_message: 'x '.repeat(3000) }, 1);
  assert.ok(op.report.length > 1000 && op.report.length <= 4000);   // operative reports are unchanged
});

test('summarizeReply: masks before cutting, strips fences and markdown, keeps 1-2 sentences, caps with an ellipsis', () => {
  // a secret that the 240-char cut would split is masked first
  const pad = 'a'.repeat(REPLY_SUMMARY_MAX - 10);
  const cut = summarizeReply(`${pad} token=abc123secretvalue and more`);
  assert.ok(!/abc123|secretvalue|abc12/.test(cut), cut);
  assert.ok(cut.length <= REPLY_SUMMARY_MAX && cut.endsWith('…'));
  assert.ok(!summarizeReply(`${pad} ${FAKE_KEY}`).includes('FAKEKEY'));
  // fenced code, headings, bullets, emphasis, links
  assert.equal(summarizeReply('```js\nconst a = 1;\n```\n## **Done** the [fix](http://x.y). Tests pass. Third one.\n- more'), 'Done the fix. Tests pass.');
  // multi-line: the first line only; no sentence end: the whole first line
  assert.equal(summarizeReply('\n\n  first line here\nsecond line'), 'first line here');
  assert.equal(summarizeReply('One. Two. Three.'), 'One. Two.');
  // empty or code-only: nothing
  assert.equal(summarizeReply(''), undefined);
  assert.equal(summarizeReply('   \n '), undefined);
  assert.equal(summarizeReply('```\nonly code\n```'), undefined);
  assert.equal(summarizeReply(null), undefined);
  assert.equal(redact({ hook_event_name: 'Stop', session_id: 's', last_assistant_message: '' }, 1).report, undefined);
});

test('replayed reports are re-sanitised', () => {
  const ev = redact({ event: 'SubagentStop', session: 's', report: `leak ${FAKE_KEY}`, issues: ['password=zzz', 5, 'ok'], concerns: 'nope', extra: 1 }, 1);
  assert.ok(!JSON.stringify(ev).includes(FAKE_KEY));
  assert.deepEqual(ev.issues, ['password=***', 'ok']);
  assert.equal(ev.concerns, undefined);
  assert.equal(ev.extra, undefined);
  assert.equal(redact({ event: 'Stop', session: 's', report: 'x' }, 1).report, undefined);
});

test('maskSecrets handles bearer, long random strings and JWTs across lines', () => {
  const m = maskSecrets(`a\nAuthorization: Bearer abc.def\nx ${'A1'.repeat(20)}\njwt ${'eyJ' + 'hbGciOiJIUzI1'}.${'eyJ' + 'zdWIiOiIxMjM0'}.abcdefgh`);
  assert.ok(!/abc\.def|A1A1A1A1|eyJhbG/.test(m));
  assert.equal(m.split('\n').length, 4);
});

test('maskSecrets masks quoted JSON keys and URL credentials', () => {
  const m = maskSecrets('{"password": "hunter2", "api_key":"abc", "token" : \'zzz\'}\nclone https://bob:s3cret@git.example.com/x.git');
  assert.ok(!/hunter2|abc|zzz|s3cret/.test(m), m);
  assert.ok(m.includes('https://bob:***@git.example.com/x.git'));
  assert.ok(m.includes('bob'), 'user name stays');
});

test('maskSecrets masks escaped JSON, escaped quotes in values and odd URL credentials', () => {
  const m = maskSecrets(String.raw`{\"password\": \"hunter2\"} {"secret": "ab\"cd"} redis://:pw1@h https://bob:pa/ss@git.x/y`);
  assert.ok(!/hunter2|cd|pw1|pa\/ss/.test(m), m);
  assert.ok(m.includes('redis://:***@h') && m.includes('https://bob:***@git.x/y'), m);
  assert.equal(maskSecrets('see https://x.io:8080/p and Key findings: ok'), 'see https://x.io:8080/p and Key findings: ok');
});

test('maskSecrets without keep masks as before; keep spares only the generic long-word rule', () => {
  const word = 'ab-cd-ef-gh-ij-kl-mn-op-qr-st-uv-wx-1';
  const txt = `id ${word} key sk-ant-api03-FAKEKEY1234567890abcdefXYZ password=hunter2`;
  const plain = maskSecrets(txt);
  assert.ok(!plain.includes(word) && !plain.includes('FAKEKEY') && !plain.includes('hunter2'), plain);
  assert.equal(maskSecrets(txt, {}), plain);
  assert.equal(maskSecrets(txt, { keep: () => false }), plain);
  const kept = maskSecrets(txt, { keep: (w) => w === word });
  assert.ok(kept.includes(word), 'kept word stays');
  assert.ok(!kept.includes('FAKEKEY') && !kept.includes('hunter2'), 'other rules still apply');
  assert.ok(!maskSecrets(`x ${'A1'.repeat(20)}`, { keep: (w) => w !== 'A1'.repeat(20) }).includes('A1A1'), 'other long words masked');
});

test('SubagentHandback message is the report and beats the closing text', () => {
  const hb = redact({ hook_event_name: 'PostToolUse', session_id: 's', agent_id: 'a1', tool_name: 'SubagentHandback',
    tool_input: { message: 'Real report.\nRisk: password=hunter2 in log' }, last_assistant_message: 'closing words' }, 1);
  assert.equal(hb.report, 'Real report.\nRisk: password=*** in log');
  assert.deepEqual(hb.issues, ['password=*** in log']);
  const pre = redact({ hook_event_name: 'PreToolUse', session_id: 's', tool_name: 'SubagentHandback', tool_input: { message: 'via pre' } }, 1);
  assert.equal(pre.report, 'via pre');
});

test('PostToolUse Agent: tool_response.content[] of {type:text,text} is joined', () => {
  const ev = redact({ hook_event_name: 'PostToolUse', session_id: 's', tool_name: 'Agent',
    tool_response: { content: [{ type: 'text', text: 'part one' }, { type: 'text', text: 'part two' }] } }, 1);
  assert.equal(ev.report, 'part one\npart two');
});
