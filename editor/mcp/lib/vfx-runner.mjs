// Runs the `vfx` command-line tool for the text and audio tools. Result: {code, out, err} with out/err trimmed (as
// the server always did); code null = killed (timeout).
//
// Text calls go through ONE serial queue:
//  - writes to a level are read-modify-write of the .adofai file and of _vfxedit_backup/history/…/index.json, so two
//    parallel edits of one level (Claude can issue parallel tool calls) would otherwise lose one;
//  - vfx's library mode keeps its per-call context in a module variable (it queues internally too).
// Audio calls (lane 'audio': audio_analyze, audio_image) write neither the level nor its history (only the analysis
// cache and a PNG) and can take seconds to minutes (ffmpeg decode), so they get their own queue and always run as
// their own process: a slow or stuck song never holds up a vfx_* call, and a timeout kills the whole process
// (a worker thread blocked in spawnSync(ffmpeg) could not be terminated). vfx audio also stops ffmpeg itself
// after 240 s (VFX_FFMPEG_TIMEOUT_MS).
//
// Modes:
//  - 'worker' (default): one resident worker thread imports vfx's library entry `runVfx` (lib/vfx-worker.mjs) and
//    runs each call in-process: ~1 ms of messaging instead of ~140 ms of Node start-up per call. The output is the
//    same bytes as the spawned CLI (same argv, cwd = STUDY). The worker keeps the main thread free (HTTP server,
//    game_render progress) and can be replaced, which gives:
//      * hot reload: fs.watch on editor/{cli,src,dist}; after a change (an edit or `node tools/build.mjs`) the next
//        call starts a fresh worker ("vfx 코드가 바뀌어 다시 불러옴"). No server restart needed. If fs.watch is not
//        available, an mtime scan (at most every 2 s, on call) does the same.
//      * which code: dist/js/cli/vfx.js (the build); if a file in cli/ or src/ is newer than the build, cli/vfx.ts
//        itself (Node strips the types), so a forgotten rebuild never serves old code.
//      * timeout: the worker is terminated and the call answers "시간 초과"; the next call starts a new worker.
//      * crash: the call answers code 3 "내부 오류"; the next call starts a new worker.
//      * import failure (e.g. a syntax error): logged, and calls fall back to spawning until the code changes.
//  - 'spawn' (VFX_MCP_SPAWN=1, and the fallback): one `node cli/vfx.ts …` process per call, cwd = STUDY.
//
// Environment (diagnostics/tests):
//  - VFX_MCP_SPAWN=1   force spawn mode
//  - VFX_MCP_VFX       which vfx entry: unset = automatic (above; spawn runs cli/vfx.ts), "src" = cli/vfx.ts,
//                      "dist" = the build, anything else = that file (e.g. a copy of an older cli/vfx.ts)
//  - VFX_MCP_TEXT_TIMEOUT_MS (+ optional VFX_MCP_TEXT_TIMEOUT_AT="2,5", 1-based call numbers): timeout override,
//    honoured only with VFX_TEST=1 (test-text.mjs case 10)
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { EDITOR, STUDY, VFX, log, serialQueue, envNum } from './common.mjs';

export const MODE = process.env.VFX_MCP_SPAWN === '1' ? 'spawn' : 'worker';
const SEL = process.env.VFX_MCP_VFX || '';
const DIST_JS = path.join(EDITOR, 'dist', 'js', 'cli', 'vfx.js');
const SPAWN_ENTRY = !SEL || SEL === 'src' ? VFX : SEL === 'dist' ? path.join(EDITOR, 'dist', 'vfx.mjs') : path.resolve(SEL);
const q = serialQueue(), aq = serialQueue();

const TEST_MS = process.env.VFX_TEST === '1' ? envNum('VFX_MCP_TEXT_TIMEOUT_MS', null, 1, 600_000, true) : null;   // 1 ms … 10 min
const TEST_AT_N = (process.env.VFX_MCP_TEXT_TIMEOUT_AT || '').split(',').map((s) => Number(s.trim())).filter((n) => Number.isInteger(n) && n >= 1);
const TEST_AT = process.env.VFX_MCP_TEXT_TIMEOUT_AT ? new Set(TEST_AT_N) : null;   // given but no valid number → no call
let calls = 0;

export function runVfx(args, { timeoutMs = 120_000, lane = 'text' } = {}) {
  if (lane === 'audio') return aq(() => spawnRun(args, timeoutMs, spawnEntry()));
  return q(() => {
    calls++;
    if (TEST_MS != null && (!TEST_AT || TEST_AT.has(calls))) timeoutMs = TEST_MS;
    return MODE === 'spawn' ? spawnRun(args, timeoutMs) : workerRun(args, timeoutMs);
  });
}

/** stop the worker (server shutdown) */
export async function close() {
  watcher?.close();
  if (W) { const w = W.w; W = null; await w.terminate().catch(() => {}); }
}

// ---------------------------------------------------------------- spawn mode
function spawnRun(args, timeoutMs, entry = SPAWN_ENTRY) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [entry, ...args], { cwd: STUDY, windowsHide: true });
    let out = '', err = '';
    const timer = setTimeout(() => { p.kill(); err += `\n시간 초과 (${timeoutMs / 1000}s)`; }, timeoutMs);
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('close', (code) => { clearTimeout(timer); resolve({ code, out: out.trim(), err: err.trim() }); });
  });
}

// ---------------------------------------------------------------- code location and change detection
const TREES = ['cli', 'src', 'dist'];
function walkMax(dir) {   // newest mtime under dir (0 if missing)
  let m = 0;
  let ents; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return 0; }
  for (const e of ents) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) m = Math.max(m, walkMax(p));
    else try { m = Math.max(m, fs.statSync(p).mtimeMs); } catch { /* gone */ }
  }
  return m;
}
/** mtime of the build, 0 when it is missing or older than cli/ and src/ */
function freshBuild() {
  let built = 0; try { built = fs.statSync(DIST_JS).mtimeMs; } catch { /* not built */ }
  const src = Math.max(walkMax(path.join(EDITOR, 'cli')), walkMax(path.join(EDITOR, 'src')));
  return built && src <= built + 1000 ? built : 0;
}
/** the file the worker imports */
function pickEntry() {
  if (SEL === 'src') return VFX;
  if (SEL === 'dist') return DIST_JS;
  if (SEL) return path.resolve(SEL);
  if (freshBuild()) return DIST_JS;
  log(fs.existsSync(DIST_JS) ? 'dist가 소스(cli/·src/)보다 오래되어 cli/vfx.ts를 직접 불러옴 (node tools/build.mjs로 다시 빌드하세요)' : 'dist가 없어 cli/vfx.ts를 직접 불러옴');
  return VFX;
}
/** the file an audio call spawns: like the worker (the build when it is fresh, else cli/vfx.ts), or the selection */
function spawnEntry() {
  if (SEL || MODE === 'spawn') return SPAWN_ENTRY;
  return freshBuild() ? path.join(EDITOR, 'dist', 'vfx.mjs') : VFX;
}
const codeSig = () => TREES.map((t) => walkMax(path.join(EDITOR, t))).join('|');

let dirty = false, lastChange = 0, watcher = null, lastScan = 0, scanSig = null;
if (MODE === 'worker') {
  try {
    watcher = fs.watch(EDITOR, { recursive: true }, (_ev, f) => {
      if (f && !TREES.includes(String(f).split(/[\\/]/)[0])) return;
      dirty = true; lastChange = Date.now();
    });
    watcher.on('error', (e) => { log('코드 감시 중단, 호출 때 수정 시각으로 확인:', e?.message || e); watcher = null; });
    watcher.unref?.();
  } catch (e) { log('코드 감시를 못 켜서 호출 때 수정 시각으로 확인:', e?.message || e); watcher = null; }
}
async function reloadIfChanged() {
  if (!watcher && Date.now() - lastScan > 2000) {
    lastScan = Date.now();
    const sig = codeSig();
    if (scanSig != null && sig !== scanSig) { dirty = true; lastChange = 0; }
    scanSig = sig;
  }
  if (!dirty) return;
  // let a build (rm dist + write ~50 files) finish before loading: wait until 300 ms without changes (at most 5 s)
  const until = Date.now() + 5000;
  while (Date.now() - lastChange < 300 && Date.now() < until) await new Promise((r) => setTimeout(r, 100));
  dirty = false; broken = false;
  if (W) { log('vfx 코드가 바뀌어 다시 불러옴'); kill(W); }
}

// ---------------------------------------------------------------- worker mode
let W = null, broken = false, seq = 0;
function startWorker() {
  const entry = pickEntry();
  const w = new Worker(new URL('./vfx-worker.mjs', import.meta.url), { workerData: { entry }, stdout: true, stderr: true });
  // stdout of this process is the JSON-RPC channel: anything the worker prints goes to stderr
  w.stdout.on('data', (d) => process.stderr.write(d));
  w.stderr.on('data', (d) => process.stderr.write(d));
  const st = { w, entry, pending: null, dead: false };
  const settle = (m) => { const p = st.pending; st.pending = null; p?.resolve(m); };
  st.ready = new Promise((resolve) => {
    w.on('message', (m) => {
      if (m.type === 'ready') resolve({ ok: true });
      else if (m.type === 'loadError') resolve({ ok: false, error: m.error });
      else if (m.type === 'result' && st.pending?.id === m.id) settle(m);
    });
    w.on('error', (e) => {
      st.dead = true; resolve({ ok: false, error: String(e?.stack || e) });
      settle({ code: 3, out: '', err: `내부 오류: ${e?.stack || e}` });
    });
    w.on('exit', (c) => {
      st.dead = true; resolve({ ok: false, error: `작업 스레드가 끝났습니다 (code ${c})` });
      settle({ code: 3, out: '', err: `내부 오류: vfx 작업 스레드가 끝났습니다 (code ${c})` });
    });
  });
  return st;
}
function kill(st) {
  st.dead = true;
  if (W === st) W = null;
  st.w.terminate().catch(() => {});
}

async function workerRun(args, timeoutMs) {
  await reloadIfChanged();
  if (broken) return spawnRun(args, timeoutMs);
  if (!W || W.dead) W = startWorker();
  const st = W, t0 = Date.now();
  const timedOut = () => ({ code: null, out: '', err: `시간 초과 (${timeoutMs / 1000}s)` });
  let timer;
  const ready = await Promise.race([st.ready, new Promise((r) => { timer = setTimeout(() => r(null), timeoutMs); })]);
  clearTimeout(timer);
  if (!ready) { kill(st); return timedOut(); }
  if (!ready.ok) {
    log(`vfx 코드를 불러오지 못해 프로세스 실행으로 대신함 (${path.relative(EDITOR, st.entry)}):`, ready.error);
    broken = true; kill(st);
    return spawnRun(args, Math.max(1, timeoutMs - (Date.now() - t0)));
  }
  return new Promise((resolve) => {
    const id = ++seq;
    const t = setTimeout(() => { st.pending = null; kill(st); resolve(timedOut()); }, Math.max(1, timeoutMs - (Date.now() - t0)));
    st.pending = { id, resolve: (m) => { clearTimeout(t); resolve({ code: m.code, out: String(m.out ?? '').trim(), err: String(m.err ?? '').trim() }); } };
    st.w.postMessage({ id, argv: args, cwd: STUDY });
  });
}
