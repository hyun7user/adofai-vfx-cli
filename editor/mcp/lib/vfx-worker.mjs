// Worker thread for lib/vfx-runner.mjs: imports the vfx command-line tool once (its library entry `runVfx`) and
// answers {id, argv, cwd} with {type:'result', id, code, out, err}. One call at a time (the runner sends the next
// one only after the answer; vfx's runVfx also queues internally).
//   workerData.entry = absolute path of dist/js/cli/vfx.js or cli/vfx.ts (or a test copy)
// First message: {type:'ready'} or {type:'loadError', error} (the runner then falls back to spawning a process).
// stdin is never offered: the MCP passes JSON through @tempfile, so "-" fails with vfx's own message.
import { parentPort, workerData } from 'node:worker_threads';
import { pathToFileURL } from 'node:url';

let mod = null;
try {
  mod = await import(pathToFileURL(workerData.entry).href);
  if (typeof mod.runVfx !== 'function') throw new Error(`${workerData.entry} 에 runVfx(라이브러리 진입점)가 없습니다`);
  parentPort.postMessage({ type: 'ready' });
} catch (e) {
  parentPort.postMessage({ type: 'loadError', error: String(e?.stack || e) });
}

if (mod) parentPort.on('message', async ({ id, argv, cwd }) => {
  try {
    const r = await mod.runVfx(argv, { cwd });
    parentPort.postMessage({ type: 'result', id, code: r.code, out: r.out, err: r.err });
  } catch (e) {
    parentPort.postMessage({ type: 'result', id, code: 3, out: '', err: `내부 오류: ${e?.stack || e}` });
  }
});
