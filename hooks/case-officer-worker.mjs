// The worker thread of the Case Officer's write check (started by case-officer-run.mjs). Gets the hook's stdin text,
// answers { ok: true } for an allowed write and { ok: false, why } for anything else, including any error.
import { parentPort, workerData } from 'node:worker_threads';
import { checkWrite } from './case-officer-rules.mjs';

let why;
try {
  const j = JSON.parse(workerData);
  why = checkWrite({ tool: j.tool_name, filePath: j.tool_input?.file_path, content: j.tool_input?.content, cwd: j.cwd || process.cwd() });
} catch (e) {
  why = `the write could not be checked (${e.message}).`;
}
parentPort.postMessage(why === null ? { ok: true } : { ok: false, why });
