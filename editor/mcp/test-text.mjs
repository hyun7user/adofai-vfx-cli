#!/usr/bin/env node
// Test of the text tools (vfx_*) over stdio, exactly like an MCP client: starts editor/mcp/server.mjs and calls tools.
//
//   node editor/mcp/test-text.mjs [--keep] [--env K=V]...
//
//   Levels are copies of gen/out/vfx16 in work/_s1test/mcp-<time>/{a,b}/ (the original is only read); they are deleted
//   at the end unless --keep.
//   --env       extra environment for the server, e.g. --env VFX_MCP_SPAWN=1
// Cases:
//   1. initialize / tools/list: instructions sections, exact tool names, no duplicates, object schemas, the old tools'
//      schemas equal to the snapshot work/_s1test/tools-before.json (if present) with the description texts left out
//      (the descriptions are short on purpose and the long text is in vfx_help; names, types, enums, required lists and
//      nesting must stay the same; test-schema.mjs checks the moved text)
//   3. new tools: vfx_deco_add → vfx_deco_tag → vfx_deco_rename_tag → vfx_deco_rm (level ends byte-identical),
//      vfx_apply dry_run (creates nothing) and vfx_apply storyboard_json (creates a level)
//   4. temp-file race: 8 parallel vfx_add (params, dry_run) on two levels + pacl2_check
//   5. same-level write race: 2 parallel vfx_set on one level, both edits kept
//   7. the same read/write sequence (summary … batch … history, diff, undo dry_run, an error, audio_analyze) through this
//      server and through a second one with VFX_MCP_SPAWN=1, on twin copies: equal answers, equal final bytes
//   8. vfx_batch: dry_run writes nothing, a failing op → isError + failed.index and nothing written, success = one
//      history entry
//   9. hot reload (worker mode): touch dist/js/cli/vfx.js → the next call works, stderr says "다시 불러옴"
//  10. timeout: VFX_MCP_TEXT_TIMEOUT_MS=1 on call 2 → "시간 초과"; call 3 works again
//  11. no stale data: another process edits a level between two calls, the next call sees it
//  12. vfx_batch of 13 ops (10 adds, set $0, deco add, settings) = one history entry; one vfx_undo restores the bytes,
//      vfx_redo gives the batch result again
//  13. vfx_apply with a tiny storyboard: dry_run, into an existing level (+2 events, +1 deco), same-tag deco skipped,
//      undo, a new level from storyboard_json
//  14. 8 calls at once on two levels (4 writes, 3 reads, pacl2_check): all succeed, each level has exactly its own
//      edits and history entries, no vfx-mcp-* temp file left in the OS temp folder
//  15. for 20 calls (reads, dry runs, 3 errors) the MCP answer is byte-equal to a spawned `node cli/vfx.ts … --json`
//      formatted the way the server formats it
//  16. vfx_state_at · 17. vfx_chart_profile (compact window table, events=true lists, with_audio through the audio lane on
//      the audio_analyze axis, beatmap summary / detail)
//  18. vfx_new: dry_run writes nothing, a straight level with no song (0 errors), refusal to overwrite, force overwrites
//      with a backup and history; vfx_deco_add dry_run preview and size
// Exit code 0 = all passed, 1 = a check failed.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import util from 'node:util';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const EDITOR = path.resolve(HERE, '..'), STUDY = path.resolve(EDITOR, '..');
const argv = process.argv.slice(2);
const has = (k) => argv.includes(k);
const ENV = Object.fromEntries(argv.flatMap((a, i) => (a === '--env' ? [argv[i + 1]] : [])).map((kv) => [kv.slice(0, kv.indexOf('=')), kv.slice(kv.indexOf('=') + 1)]));

const SRC = path.join(STUDY, 'gen', 'out', 'vfx16');
const WORK = path.join(STUDY, 'work', '_s1test', `mcp-${new Date().toISOString().replace(/[:.]/g, '-')}`);
function copyLevel(name) {
  const dst = path.join(WORK, name);
  fs.mkdirSync(dst, { recursive: true });
  for (const f of fs.readdirSync(SRC)) { const p = path.join(SRC, f); if (fs.statSync(p).isFile()) fs.copyFileSync(p, path.join(dst, f)); }
  return path.join(dst, 'level.adofai');
}
const A = copyLevel('a'), B = copyLevel('b');

// ---------------------------------------------------------------- MCP client
const PIDS = [];   // every server this test starts (case 14: their per-call temp files must all be gone)
/** start node mcp/server.mjs with extra env; returns {rpc, call, stop, stderr()} */
function startServer(env = {}) {
  const srv = spawn(process.execPath, [path.join(HERE, 'server.mjs')], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, VFX_TEST: '1', ...env } });
  PIDS.push(srv.pid);
  let errText = '';
  srv.stderr.on('data', (d) => { errText += d; });
  let buf = '', nid = 0; const waiting = new Map();
  srv.stdout.on('data', (d) => {
    buf += d; let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const l = buf.slice(0, i); buf = buf.slice(i + 1);
      if (!l.trim()) continue;
      const m = JSON.parse(l);   // anything else on stdout breaks the JSON-RPC channel (and this test)
      if (m.id != null) { waiting.get(m.id)?.(m); waiting.delete(m.id); }
    }
  });
  const rpc = (method, params) => new Promise((r) => { const n = ++nid; waiting.set(n, r); srv.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: n, method, params }) + '\n'); });
  async function call(name, a = {}) {
    const r = await rpc('tools/call', { name, arguments: a });
    const res = r.result || { isError: true, content: [{ type: 'text', text: r.error?.message || 'rpc error' }] };
    const text = (res.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
    let json = null; try { json = JSON.parse(text); } catch { /* text */ }
    return { ok: !res.isError, text, json };
  }
  const stop = () => new Promise((r) => { srv.on('close', r); srv.stdin.end(); });
  return { srv, rpc, call, stop, stderr: () => errText };
}
const S = startServer(ENV), { rpc, call } = S;
const SPAWN = ENV.VFX_MCP_SPAWN === '1';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let failed = 0;
function check(step, pass, detail) {
  if (!pass) failed++;
  console.log(`${pass ? ' ok ' : 'FAIL'} ${step}${detail ? ` — ${String(detail).split('\n')[0].slice(0, 240)}` : ''}`);
}
const bytes = (f) => fs.readFileSync(f);

// ---------------------------------------------------------------- 1. initialize, tools/list
const OLD = ['vfx_summary', 'vfx_show', 'vfx_macros', 'vfx_add', 'vfx_set', 'vfx_rm', 'vfx_mv', 'vfx_deco_list', 'vfx_settings', 'vfx_deco_show', 'vfx_deco_set',
  'vfx_validate', 'vfx_lag', 'vfx_optimize', 'pacl2_events', 'pacl2_check', 'vfx_history', 'vfx_undo', 'vfx_redo', 'vfx_diff',
  'audio_analyze', 'audio_image', 'game_status', 'game_open', 'game_reload', 'game_seek', 'game_capture', 'game_strip', 'game_playstrip', 'game_render'];
const NEW = ['vfx_deco_add', 'vfx_deco_tag', 'vfx_deco_rename_tag', 'vfx_deco_rm', 'vfx_apply', 'vfx_state_at', 'vfx_chart_profile', 'vfx_new', 'vfx_comments', 'vfx_stage', 'vfx_sections', 'vfx_merge', 'game_compare_clips', 'vfx_deco_gen', 'vfx_help'];
// old tools whose description/schema was changed on purpose since the snapshot (G3/G4 wording, G9 newWarnings, G11 layers.flash,
// G12): left out of the snapshot comparison
const CHANGED = new Set(['vfx_macros', 'vfx_add', 'vfx_deco_set', 'game_seek', 'game_capture', 'game_strip', 'game_render']);
{
  const init = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test-text', version: '1' } });
  S.srv.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} }) + '\n');
  const ins = init.result?.instructions || '';
  check('1 instructions: [1. 시작] · [4. 고치기 · vfx_batch', ['[1. 시작]', '[4. 고치기', 'vfx_batch'].every((s) => ins.includes(s)));
  const tools = (await rpc('tools/list', {})).result?.tools || [];
  const names = tools.map((t) => t.name);
  const want = new Set([...OLD, ...NEW]), extra = names.filter((n) => !want.has(n) && n !== 'vfx_batch');
  check(`1 tools/list: old ${OLD.length} + new ${NEW.length}${names.includes('vfx_batch') ? ' + vfx_batch' : ''}`, [...want].every((n) => names.includes(n)) && !extra.length,
    `missing ${[...want].filter((n) => !names.includes(n)).join(',') || '-'}, unexpected ${extra.join(',') || '-'}`);
  check('1 no duplicate names', names.length === new Set(names).size);
  check('1 every inputSchema.type is object', tools.every((t) => t.inputSchema?.type === 'object'));
  const old = names.filter((n) => OLD.includes(n));
  check('1 old tools keep their order', util.isDeepStrictEqual(old, OLD));
  const snap = path.join(STUDY, 'work', '_s1test', 'tools-before.json');
  if (fs.existsSync(snap)) {
    const before = JSON.parse(fs.readFileSync(snap, 'utf8')).tools;
    // the schema without any description string (the shape a client validates against)
    const shape = (v) => (Array.isArray(v) ? v.map(shape) : v && typeof v === 'object'
      ? Object.fromEntries(Object.entries(v).filter(([k, x]) => !(k === 'description' && typeof x === 'string')).map(([k, x]) => [k, shape(x)])) : v);
    const diff = before.filter((t) => !CHANGED.has(t.name) && !util.isDeepStrictEqual(shape(t), shape(tools.find((x) => x.name === t.name)))).map((t) => t.name);
    check('1 old tools: name/schema (without description texts) equal to tools-before.json', !diff.length, diff.join(', '));
  } else console.log('note 1 no work/_s1test/tools-before.json: schema snapshot not compared');
  check('1 every tool has a non-empty description', tools.every((t) => typeof t.description === 'string' && t.description.trim()), tools.filter((t) => !t.description?.trim()).map((t) => t.name).join(','));
}


// ---------------------------------------------------------------- 3. new tools
{
  const start = bytes(A);
  const add = await call('vfx_deco_add', { level: A, deco: { image: 'ai16_dot.png', tag: 't1', u: 10, visible: false } });
  const id1 = add.json?.ids?.[0];
  check('3 vfx_deco_add → ok, saved, new id', add.ok && add.json?.ok && add.json?.saved && /^d/.test(id1 || ''), add.text);
  const tg = await call('vfx_deco_tag', { level: A, ids: [id1], add: 'glow' });
  // the id changes with the content: the result's ids carry the new one, and it is the one vfx_deco_list shows
  const byTag = async (t) => (await call('vfx_deco_list', { level: A, tag: t })).json?.decorations?.map((d) => d.id) || [];
  const id2 = tg.json?.ids?.[0];
  check('3 vfx_deco_tag ids = the id vfx_deco_list shows', id2 && id2 === (await byTag('glow'))[0], `${id2}`);
  check('3 vfx_deco_tag add glow → ok, saved, new id', tg.ok && tg.json?.saved && id2 && id2 !== id1, tg.text);
  const rn = await call('vfx_deco_rename_tag', { level: A, from: 't1', to: 't2' });
  const id3 = rn.json?.ids?.[0];
  check('3 vfx_deco_rename_tag ids = the id vfx_deco_list shows', id3 && id3 === (await byTag('t2'))[0], `${id3}`);
  check('3 vfx_deco_rename_tag t1→t2 → ok, saved, new id', rn.ok && rn.json?.saved && id3 && id3 !== id2, rn.text);
  const show = await call('vfx_deco_show', { level: A, ids: [id3] });
  check('3 the deco now has tag "t2 glow"', show.ok && show.text.includes('t2 glow'), show.text.slice(0, 200));
  const rm = await call('vfx_deco_rm', { level: A, ids: [id3] });
  check('3 vfx_deco_rm → ok, saved', rm.ok && rm.json?.saved, rm.text);
  check('3 level byte-identical to the start after add → tag → rename → rm', bytes(A).equals(start));
  const bad = await call('vfx_deco_rm', { level: A, ids: ['e0000000'] });
  check('3 vfx_deco_rm with an unknown id → isError', !bad.ok, bad.text);

  const sb = path.join(STUDY, 'gen', 'storyboard.json');
  const NEWLV = path.join(WORK, 'a', 'applied.adofai');
  const dry = await call('vfx_apply', { level: NEWLV, storyboard: sb, dry_run: true });
  check('3 vfx_apply dry_run → ok, saved:false, no file', dry.ok && dry.json?.ok && dry.json?.saved === false && !fs.existsSync(NEWLV), dry.text);
  const app = await call('vfx_apply', { level: NEWLV, storyboard_json: JSON.parse(fs.readFileSync(sb, 'utf8')) });
  check('3 vfx_apply storyboard_json → file created, events > 0', app.ok && app.json?.saved && fs.existsSync(NEWLV) && app.json?.events > 0, app.text);
  const both = await call('vfx_apply', { level: NEWLV, storyboard: sb, storyboard_json: {} });
  check('3 vfx_apply with both storyboard and storyboard_json → isError', !both.ok && /하나만/.test(both.text), both.text);
}

// ---------------------------------------------------------------- 4. temp-file race
{
  const jobs = [];
  for (let k = 0; k < 8; k++) jobs.push(call('vfx_add', { level: k % 2 ? B : A, beat: 4, what: 'MoveCamera', params: { zoom: 100 + k, duration: 1 }, dry_run: true }));
  jobs.push(call('pacl2_check', { script: 'SetVariable("x", 1);' }));
  const rs = await Promise.all(jobs);
  const adds = rs.slice(0, 8);
  check('4 8 parallel vfx_add (params, dry_run) all succeed', adds.every((r) => r.ok), adds.filter((r) => !r.ok).map((r) => r.text).join(' | '));
  // same beat, only zoom differs: the content-based new ids differ only if every call got its own params file
  const ids = adds.map((r) => r.json?.ids?.[0]);
  check('4 each vfx_add got its own params (8 different new ids)', ids.every(Boolean) && new Set(ids.map((x, k) => `${k % 2}:${x}`)).size === 8, ids.join(' '));
  check('4 no "파일을 읽을 수 없습니다"', rs.every((r) => !r.text.includes('파일을 읽을 수 없습니다')));
  check('4 pacl2_check answered', rs[8].json != null, rs[8].text.slice(0, 200));
}

// ---------------------------------------------------------------- 5. same-level write race
{
  const list = await call('vfx_deco_list', { level: B, all: true });
  const ds = (list.json?.decorations || []).filter((d) => d.opacity !== 37 && d.opacity !== 42);
  const [d1, d2] = [ds[0], ds.find((d) => d.tag !== ds[0]?.tag) || ds[1]];
  if (!d1 || !d2) check('5 vfx_deco_list gave two decorations to edit', false, list.text.slice(0, 200));
  else {
    const [r1, r2] = await Promise.all([call('vfx_set', { level: B, id: d1.id, set: { opacity: 37 } }), call('vfx_set', { level: B, id: d2.id, set: { opacity: 42 } })]);
    check('5 2 parallel vfx_set on one level both succeed', r1.ok && r2.ok, `${r1.text.slice(0, 120)} | ${r2.text.slice(0, 120)}`);
    const after = (await call('vfx_deco_list', { level: B, all: true })).json?.decorations || [];
    check('5 both edits are in the file (none lost)', after.some((d) => d.opacity === 37) && after.some((d) => d.opacity === 42));
  }
}


// ---------------------------------------------------------------- 7. + 8. worker vs spawn on twin copies, vfx_batch
const firstDiff = (x, y) => { let i = 0; while (i < x.length && x[i] === y[i]) i++; return [x.slice(Math.max(0, i - 60), i + 120), y.slice(Math.max(0, i - 60), i + 120)]; };
const norm = (t) => t.replace(/\bh[0-9a-f]{7}\b/g, 'hID').replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z/g, 'TIME').replace(/\(\d+ ms\)|"ms": ?\d+/g, 'MS').replace(/_p7[ws]/g, '_p7').replace(/(캐시|분석) \d+(\.\d+)?초/g, 'AUDIO');
async function sequence(c, lv) {
  const dir = path.dirname(lv), texts = [];
  const hist = async () => (await c.call('vfx_history', { level: lv })).json?.entries?.length ?? -1;
  const T = async (name, a) => { const r = await c.call(name, a); texts.push(`## ${name} ${r.ok ? 'ok' : 'ERR'}\n${r.text}`); return r; };
  const r = {};
  await T('vfx_summary', { level: lv });
  await T('vfx_show', { level: lv, beats: '0-16' });
  await T('vfx_validate', { level: lv });
  await T('vfx_deco_list', { level: lv, limit: 5 });
  await T('vfx_macros', { name: 'glitchBurst' });
  await T('pacl2_events', { event: 'KeyLimiter' });
  r.add = await T('vfx_add', { level: lv, beat: 4, what: 'MoveCamera', params: { zoom: 130, duration: 1 } });
  const h0 = await hist(), b0 = bytes(lv);
  const ops = [
    { op: 'settings', set: { trackColor: 'ff8800' } },
    { op: 'add', beat: 8, what: 'MoveCamera', params: { zoom: 150, duration: 1, ease: 'OutCubic' } },
    { op: 'set', id: '$1', set: { zoom: 160 } },
    { op: 'mv', ids: ['$1'], by: 0.5 },
    { op: 'deco', action: 'add', deco: { image: 'ai16_dot.png', tag: 'bt', u: 10, visible: false } },
    { op: 'deco', action: 'tag', ids: ['$4'], add: 'glow' },
  ];
  r.dry = await T('vfx_batch', { level: lv, ops, dry_run: true });
  r.dryKeep = bytes(lv).equals(b0) && (await hist()) === h0;
  r.bad = await T('vfx_batch', { level: lv, ops: [...ops.slice(0, 2), { op: 'set', id: '$1', set: { zom: 1 } }] });
  r.badKeep = bytes(lv).equals(b0) && (await hist()) === h0;
  r.ok = await T('vfx_batch', { level: lv, ops });
  r.hist = (await hist()) - h0;
  await T('vfx_history', { level: lv });
  await T('vfx_diff', { a: path.join(dir, '_vfxedit_backup', 'level.adofai'), b: lv });
  await T('vfx_undo', { level: lv, dry_run: true });
  await T('vfx_set', { level: lv, id: 'e0000000', set: { zoom: 1 } });
  await T('audio_analyze', { level: lv });
  return { texts, r, final: bytes(lv) };
}
{
  const W7 = copyLevel('_p7w/lv'), S7 = copyLevel('_p7s/lv');
  const sp = startServer({ ...ENV, VFX_MCP_SPAWN: '1' });
  const [a, b] = await Promise.all([sequence(S, W7), sequence(sp, S7)]);
  await sp.stop();
  const diffAt = a.texts.findIndex((t, i) => norm(t) !== norm(b.texts[i] ?? ''));
  check(`7 ${SPAWN ? 'spawn' : 'worker'} vs spawn: ${a.texts.length} answers equal (history ids/times normalized)`, diffAt < 0 && a.texts.length === b.texts.length,
    diffAt >= 0 ? `#${diffAt} ${JSON.stringify(firstDiff(norm(a.texts[diffAt]), norm(b.texts[diffAt] ?? "")))}` : "");
  check('7 final level bytes equal', a.final.equals(b.final));
  const { r } = a;
  check('8 vfx_batch dry_run → ok, saved:false, file/history unchanged, add preview', r.dry.ok && r.dry.json?.saved === false && r.dry.json?.dryRun === true && r.dryKeep && Array.isArray(r.dry.json?.ops?.[1]?.preview), r.dry.text);
  check('8 vfx_batch failing op → isError, failed.index 2, file/history unchanged', !r.bad.ok && r.bad.json?.failed?.index === 2 && /zoom\?/.test(r.bad.json?.error || '') && r.badKeep, r.bad.text);
  check('8 vfx_batch → ok, saved, exactly one history entry, per-op finalIds', r.ok.ok && r.ok.json?.saved && r.hist === 1 && r.ok.json?.ops?.length === 6 && r.ok.json.ops[5].finalIds?.[0]?.startsWith('d'), `hist +${r.hist} ${r.ok.text.slice(0, 200)}`);
}

// ---------------------------------------------------------------- 9. hot reload (worker mode)
if (!SPAWN) {
  const f = path.join(EDITOR, 'dist', 'js', 'cli', 'vfx.js'), st = fs.statSync(f);
  const before = S.stderr().length;
  fs.utimesSync(f, new Date(), new Date());   // mtime only, no content change
  await sleep(300);
  const r = await call('vfx_summary', { level: A });
  check('9 after touching dist/js/cli/vfx.js the next call works and stderr says 다시 불러옴', r.ok && r.json?.tiles > 0 && S.stderr().slice(before).includes('다시 불러옴'), S.stderr().slice(before).trim());
  fs.utimesSync(f, st.atime, st.mtime);
}

// ---------------------------------------------------------------- 10. timeout: call 2 gets 1 ms, call 3 works again
{
  const t = startServer({ ...ENV, VFX_MCP_TEXT_TIMEOUT_MS: '1', VFX_MCP_TEXT_TIMEOUT_AT: '2' });
  const r1 = await t.call('vfx_summary', { level: A });
  const r2 = await t.call('vfx_summary', { level: A });
  const r3 = await t.call('vfx_summary', { level: A });
  await t.stop();
  check('10 a call over its time limit → isError 시간 초과', r1.ok && !r2.ok && r2.text.includes('시간 초과'), r2.text);
  check('10 the next call works (new worker)', r3.ok && r3.json?.tiles > 0, r3.text.slice(0, 200));
}

// ---------------------------------------------------------------- 11. no stale data: an edit by another process is seen
{
  const sum = async () => (await call('vfx_summary', { level: B })).json;
  const s0 = await sum(), h0 = (await call('vfx_history', { level: B })).json?.entries?.length;
  // another process writes the level (like the game editor saving it): a separate `node cli/vfx.ts add`
  const p = spawnSync(process.execPath, [path.join(EDITOR, 'cli', 'vfx.ts'), 'add', B, '--beat', '2', 'Flash', '--json'], { cwd: STUDY, encoding: 'utf8' });
  check('11 an outside process edited the level', p.status === 0, p.stderr || p.stdout);
  const s1 = await sum(), h1 = (await call('vfx_history', { level: B })).json?.entries?.length;
  check('11 the next call sees the outside edit (events +1, history +1)', s1?.events === s0?.events + 1 && h1 === h0 + 1, `${s0?.events}→${s1?.events}, history ${h0}→${h1}`);
}

// ---------------------------------------------------------------- 12. vfx_batch → vfx_undo → vfx_redo
{
  const C = copyLevel('c12'), b0 = bytes(C);
  const hist = async () => (await call('vfx_history', { level: C })).json;
  const h0 = (await hist())?.entries?.length ?? 0;
  const ops = [
    ...Array.from({ length: 10 }, (_, k) => ({ op: 'add', beat: 2 + k, what: 'MoveCamera', params: { zoom: 110 + k, duration: 0.5 } })),
    { op: 'set', id: '$0', set: { ease: 'OutCubic' } },
    { op: 'deco', action: 'add', deco: { image: 'ai16_dot.png', tag: 'b12', u: 5, visible: false } },
    { op: 'settings', set: { trackColor: '00ff88' } },
  ];
  const r = await call('vfx_batch', { level: C, ops });
  const b1 = bytes(C), h1 = await hist();
  const sum = (await call('vfx_summary', { level: C })).json;
  check('12 vfx_batch 13 ops → ok, saved, 13 op results, one history entry', r.ok && r.json?.saved && r.json?.ops?.length === 13 && h1?.entries?.length === h0 + 1, `hist ${h0}→${h1?.entries?.length} ${r.text.slice(0, 200)}`);
  check('12 batch result: 10 add ids, the set followed $0, deco id d…', r.json?.ops?.slice(0, 10).every((o) => o.ids?.length >= 1) && r.json?.ops?.[11]?.ids?.[0]?.startsWith('d') && r.json?.ops?.[10]?.ids?.length === 1, JSON.stringify(r.json?.ops?.map((o) => o.ids)));
  check('12 history entry command is "vfx batch"', /\bbatch\b/.test(h1?.entries?.at(-1)?.cmd || ''), h1?.entries?.at(-1)?.cmd);
  const deco = (await call('vfx_deco_list', { level: C, tag: 'b12' })).json?.decorations || [];
  check('12 level has the deco and trackColor after the batch', deco.length === 1 && /00ff88/.test((await call('vfx_settings', { level: C, keys: ['trackColor'] })).text), `${deco.length} ${sum?.events}`);
  const un = await call('vfx_undo', { level: C });
  check('12 one vfx_undo restores the bytes from before the whole batch', un.ok && un.json?.steps?.length === 1 && bytes(C).equals(b0), un.text.slice(0, 200));
  const re = await call('vfx_redo', { level: C });
  check('12 vfx_redo gives the batch result again (byte-identical)', re.ok && bytes(C).equals(b1), re.text.slice(0, 200));
}

// ---------------------------------------------------------------- 13. vfx_apply with a tiny storyboard
{
  const C = copyLevel('c13'), b0 = bytes(C);
  const big = JSON.parse(fs.readFileSync(path.join(STUDY, 'gen', 'storyboard.json'), 'utf8'));
  const tiny = { schema: big.schema, meta: big.meta, palette: big.palette, fonts: big.fonts, assets: [], decoDefaults: big.decoDefaults,
    decorations: [{ tag: 'tiny_dot', image: 'ai16_dot.png', depth: 5 }],
    timeline: [{ at: [2, 0], do: 'raw', event: { eventType: 'EditorComment', comment: 'tiny storyboard' } },
      { at: [3, 0], do: 'shake', strength: 20, intensity: 200, beats: 0.5, ease: 'Linear', fadeOut: false }] };
  const sbf = path.join(WORK, 'tiny-storyboard.json');
  fs.writeFileSync(sbf, JSON.stringify(tiny));
  const s0 = (await call('vfx_summary', { level: C })).json;
  const dry = await call('vfx_apply', { level: C, storyboard: sbf, dry_run: true });
  check('13 vfx_apply dry_run into an existing level → ok, nothing written', dry.ok && dry.json?.saved === false && bytes(C).equals(b0), dry.text.slice(0, 200));
  const ap = await call('vfx_apply', { level: C, storyboard: sbf });
  const s1 = (await call('vfx_summary', { level: C })).json;
  check('13 vfx_apply into an existing level: events +2, decorations +1, saved', ap.ok && ap.json?.saved && s1?.events === s0?.events + 2 && s1?.decorations === s0?.decorations + 1,
    `events ${s0?.events}→${s1?.events}, decos ${s0?.decorations}→${s1?.decorations} ${ap.text.slice(0, 160)}`);
  const again = await call('vfx_apply', { level: C, storyboard: sbf, dry_run: true });
  check('13 applying again skips the same-tag decoration (warning)', again.ok && /건너뜀/.test(again.text), again.text.slice(0, 200));
  const un = await call('vfx_undo', { level: C });
  check('13 vfx_undo after vfx_apply restores the level', un.ok && bytes(C).equals(b0), un.text.slice(0, 160));
  const NEWLV = path.join(WORK, 'c13', 'tiny-new.adofai');
  const mk = await call('vfx_apply', { level: NEWLV, storyboard_json: tiny });
  const sn = (await call('vfx_summary', { level: NEWLV })).json;
  check('13 vfx_apply storyboard_json → new level with exactly the 2 timeline events', mk.ok && mk.json?.created && sn?.events === 2 && sn?.tiles === 25, `${sn?.events} events, ${sn?.tiles} tiles ${mk.text.slice(0, 160)}`);
}

// ---------------------------------------------------------------- 14. 8 calls at once on two levels, writes included; no temp-file leak
{
  const P = copyLevel('c14p'), Q = copyLevel('c14q');
  const hist = async (lv) => (await call('vfx_history', { level: lv })).json?.entries?.length ?? 0;
  const [sp0, sq0, hp0, hq0] = [(await call('vfx_summary', { level: P })).json, (await call('vfx_summary', { level: Q })).json, await hist(P), await hist(Q)];
  const tmpNow = () => fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith('vfx-mcp-'));
  const before = new Set(tmpNow());
  let peak = 0; const poll = setInterval(() => { peak = Math.max(peak, tmpNow().filter((f) => !before.has(f)).length); }, 2);
  const rs = await Promise.all([
    call('vfx_add', { level: P, beat: 6, what: 'MoveCamera', params: { zoom: 177, duration: 1 } }),                        // write P (params file)
    call('vfx_batch', { level: Q, ops: [{ op: 'add', beat: 6, what: 'Flash', params: {} }, { op: 'add', beat: 7, what: 'MoveCamera', params: { zoom: 133 } }] }),   // write Q (ops file)
    call('vfx_deco_add', { level: P, deco: { image: 'ai16_dot.png', tag: 'p14', u: 7, visible: false } }),                 // write P (deco file)
    call('vfx_settings', { level: Q, set: { trackColor: '123456' } }),                                                     // write Q
    call('pacl2_check', { script: 'mov _i 0\nloop:\npush _i\njge done\njmp loop\ndone:', type: 'Low' }),                // script file
    call('vfx_summary', { level: P }),
    call('vfx_show', { level: Q, beats: '6-8' }),
    call('vfx_validate', { level: P }),
  ]);
  clearInterval(poll);
  check('14 8 calls at once (4 writes on 2 levels) all succeed', rs.every((r) => r.ok), rs.map((r, i) => (r.ok ? '' : `#${i} ${r.text.slice(0, 100)}`)).join(' '));
  const [sp1, sq1, hp1, hq1] = [(await call('vfx_summary', { level: P })).json, (await call('vfx_summary', { level: Q })).json, await hist(P), await hist(Q)];
  check('14 level P: +1 event, +1 decoration, +2 history entries', sp1?.events === sp0?.events + 1 && sp1?.decorations === sp0?.decorations + 1 && hp1 === hp0 + 2, `${sp0?.events}→${sp1?.events}, ${sp0?.decorations}→${sp1?.decorations}, h ${hp0}→${hp1}`);
  check('14 level Q: +2 events, trackColor 123456, +2 history entries', sq1?.events === sq0?.events + 2 && hq1 === hq0 + 2 && /123456/.test((await call('vfx_settings', { level: Q, keys: ['trackColor'] })).text), `${sq0?.events}→${sq1?.events}, h ${hq0}→${hq1}`);
  check('14 no edit leaked into the other level', !(await call('vfx_deco_list', { level: Q, tag: 'p14' })).json?.decorations?.length && !/177/.test((await call('vfx_show', { level: Q, beats: '6-7', type: 'MoveCamera', full: true })).text));
  check('14 the reads answered for their own level', rs[5].json?.file?.includes('c14p') && String(rs[6].json?.file).includes('c14q') && rs[7].json != null, `${rs[5].json?.file} ${rs[6].text.slice(0, 80)}`);
  const left = tmpNow().filter((f) => !before.has(f));
  check(`14 temp files: seen while running (peak ${peak}), none left in ${os.tmpdir()}`, !left.length, left.join(' '));
}

// ---------------------------------------------------------------- 15. MCP answer = spawned `node cli/vfx.ts … --json`, formatted like the server
{
  const C = copyLevel('c15'), dir = path.dirname(C);
  await call('vfx_add', { level: C, beat: 3, what: 'Flash', params: {} });   // gives history and a _vfxedit_backup for diff
  const pf = path.join(WORK, 'c15-params.json'), of = path.join(WORK, 'c15-ops.json');
  fs.writeFileSync(pf, JSON.stringify({ zoom: 140, duration: 1 }));
  const ops = [{ op: 'add', beat: 5, what: 'MoveCamera', params: { zoom: 150 } }, { op: 'set', id: '$0', set: { ease: 'OutCubic' } }];
  fs.writeFileSync(of, JSON.stringify(ops));
  const cli = (argv) => {
    const p = spawnSync(process.execPath, [path.join(EDITOR, 'cli', 'vfx.ts'), ...argv, '--json'], { cwd: STUDY, encoding: 'utf8' });
    let body = p.stdout.trim(); try { body = JSON.stringify(JSON.parse(body), null, 1); } catch { /* text */ }
    const err = p.stderr.trim();
    return { ok: p.status === 0, text: (body + (err ? `\n[stderr]\n${err}` : '')) || '(출력 없음)' };
  };
  const cases = [
    ['vfx_summary', { level: C }, ['summary', C]],
    ['vfx_show', { level: C, beats: '0-8', full: true }, ['show', C, '--beats', '0-8', '--full']],
    ['vfx_validate', { level: C, info: true }, ['validate', C, '--info']],
    ['vfx_deco_list', { level: C, limit: 5 }, ['deco', 'list', C, '--limit', '5']],
    ['vfx_deco_show', { level: C, tag: 'ai16_tun' }, ['deco', 'show', C, '--tag', 'ai16_tun']],
    ['vfx_settings', { level: C, keys: ['bpm', 'trackColor'] }, ['settings', C, 'bpm', 'trackColor']],
    ['vfx_macros', { name: 'glitchBurst' }, ['macros', 'glitchBurst']],
    ['pacl2_events', { event: 'KeyLimiter' }, ['pacl2', 'KeyLimiter']],
    ['vfx_lag', { level: C }, ['lag', C]],
    ['vfx_history', { level: C }, ['history', C]],
    ['vfx_diff', { a: path.join(dir, '_vfxedit_backup', 'level.adofai'), b: C }, ['diff', path.join(dir, '_vfxedit_backup', 'level.adofai'), C]],
    ['vfx_undo', { level: C, dry_run: true }, ['undo', C, '--dry-run']],
    ['vfx_add', { level: C, beat: 4, what: 'MoveCamera', params: { zoom: 140, duration: 1 }, dry_run: true }, ['add', C, '--beat', '4', 'MoveCamera', '@' + pf, '--dry-run']],
    ['vfx_batch', { level: C, ops, dry_run: true }, ['batch', C, '@' + of, '--dry-run']],
    ['vfx_set', { level: C, id: 'e0000000', set: { zoom: 1 } }, ['set', C, 'e0000000', 'zoom=1']],          // error: unknown id
    ['vfx_show', { level: C, beats: 'x-y' }, ['show', C, '--beats', 'x-y']],                                    // error: bad option
    ['vfx_state_at', { level: C, beat: 16.5, only: 'camera,filters,decorations' }, ['state_at', C, '--beat', '16.5', '--only', 'camera,filters,decorations']],
    ['vfx_chart_profile', { level: C, step: 4 }, ['chart_profile', C, '--step', '4']],
    ['vfx_chart_profile', { level: C, step: 4, events: true }, ['chart_profile', C, '--step', '4', '--events']],
    ['vfx_chart_profile', { level: C, beats: '8-24', step: 8, fast_ms: 300, turn: 90 }, ['chart_profile', C, '--beats', '8-24', '--step', '8', '--fast', '300', '--turn', '90']],
    ['vfx_chart_profile', { level: C, by: 'bar' }, ['chart_profile', C, '--by', 'bar']],                       // error: bad --by
    ['vfx_chart_profile', { level: C, beatmap: 'summary' }, ['chart_profile', C, '--beatmap']],
    ['vfx_chart_profile', { level: C, beatmap: 'detail', beats: '0-16' }, ['chart_profile', C, '--beats', '0-16', '--beatmap', '--detail']],
  ];
  const b0 = bytes(C);
  const bad = [];
  for (const [name, a, argv] of cases) {
    const m = await call(name, a), c = cli(argv);
    if (m.ok !== c.ok || m.text !== c.text) bad.push(`${name}: ${m.ok}/${c.ok} ${JSON.stringify(firstDiff(m.text, c.text))}`);
  }
  check(`15 ${cases.length} MCP answers byte-equal to the spawned CLI (incl. 3 errors, stderr)`, !bad.length, bad.join(' | '));
  check('15 (all of those were reads or dry runs: level unchanged)', bytes(C).equals(b0));
  // vfx_state_at: what is on at beat 16.5 of vfx16 (TV_VHS tween, Glitch3, Bloom, the tension paper deco moving), ids
  // from vfx_show; tile 17 + 90 degrees is the same moment
  const st = await call('vfx_state_at', { level: C, beat: 16.5 }), j = st.json || {};
  const ids = new Set(((await call('vfx_show', { level: C, all: true })).json?.events || []).map((e) => e.id));
  const vhs = (j.filters || []).find((f) => f.name === 'TV_VHS');
  check('16 vfx_state_at: camera, filters (TV_VHS tweening), Bloom on, decorations, running events',
    st.ok && j.time?.beat === 16.5 && typeof j.camera?.zoom === 'number' && vhs?.tweening === true && j.bloom?.on === true &&
    j.decorations?.visible >= 1 && (j.active || []).some((a) => a.eventType === 'MoveCamera'), st.text.slice(0, 200));
  check('16 vfx_state_at: every source id is a vfx_show id', [...(vhs?.ids || []), ...(j.bloom?.ids || []), ...(j.camera?.ids?.zoom || []), ...(j.active || []).map((a) => a.id)].every((x) => ids.has(x)) && ids.size > 0);
  const st2 = await call('vfx_state_at', { level: C, tile: 17, angle: 90, only: 'time' });
  check('16 vfx_state_at: unknown --only is an error with a hint', !st2.ok && /only/.test(st2.text));
  const st3 = await call('vfx_state_at', { level: C, tile: 17, angle: 90, only: 'camera' });
  check('16 vfx_state_at: tile 17 @ 90 = beat 16.5, only camera', st3.ok && st3.json?.time?.beat === 16.5 && st3.json.camera && !st3.json.filters);
  // vfx_chart_profile: windows on the vfx audio axis; with_audio goes through the audio lane (its own process) and adds the
  // music columns, and a text call made meanwhile is not held up by it
  // the compact window table (cols + rows) as objects
  const wins = (j) => (j?.windows?.rows || []).map((r) => Object.fromEntries(j.windows.cols.map((c, i) => [c, r[i]])));
  const cp = await call('vfx_chart_profile', { level: C }), cj = cp.json || {}, cw = wins(cj);
  check('17 vfx_chart_profile: level, totals, 16-beat window table, camera, no event lists by default', cp.ok && cj.ok && cj.level?.hits > 0 && cw.length > 0 && cw[0].from === 0 && cw[0].to === 16 &&
    cw.reduce((s2, w) => s2 + w.hits, 0) === cj.totals.hits && !cj.events && /events=true/.test(cj.more || '') && cj.camera?.checked === true, cp.text.slice(0, 200));
  const ce = await call('vfx_chart_profile', { level: C, events: true });
  check('17 vfx_chart_profile events=true: per-item lists', ce.ok && Array.isArray(ce.json?.events?.streaks) && Array.isArray(ce.json.events.offscreen) && ce.json.events.midspins.length === cj.totals.midspins, ce.text.slice(0, 200));
  const [wa, quick] = await Promise.all([call('vfx_chart_profile', { level: C, with_audio: true, step: 8 }), (async () => { await sleep(30); const t0 = Date.now(); const r = await call('vfx_summary', { level: C }); return { ok: r.ok, ms: Date.now() - t0 }; })()]);
  const en = await call('audio_analyze', { level: C, views: ['energy'], json: true });
  const rowOf = (b) => (en.json?.energy || []).find((e) => e.beat === b);
  check('17 vfx_chart_profile with_audio: audio.ok, each window has section / LUFS / onsets, starts on the audio_analyze energy axis',
    wa.ok && wa.json?.audio?.ok === true && wins(wa.json).every((w) => typeof w.section === 'string' && typeof w.lufs === 'number' && (!rowOf(w.from) || (Math.abs(rowOf(w.from).sec - w.sec) <= 0.051 && rowOf(w.from).tile <= w.tiles[0]))) && wins(wa.json).some((w) => rowOf(w.from)), wa.text.slice(0, 200));
  check('17 a vfx_summary during vfx_chart_profile with_audio answers at once (audio lane)', quick.ok && quick.ms < 5000, quick.ms + ' ms');
  // beatmap: the estimate warning first, segments with a music BPM and confidence; detail lists the beats
  const bm = await call('vfx_chart_profile', { level: C, beatmap: 'summary' }), bj = bm.json?.beatmap || {};
  check('17 vfx_chart_profile beatmap: warning, segments (bpm, onBeat, conf), no beat list', bm.ok && /^추정값이다/.test(bj.warning || '') && bj.segments?.length > 0 &&
    bj.segments.every((x) => x.bpm > 0 && x.onBeat && ['high', 'mid', 'low'].includes(x.conf)) && !bj.beats && !bm.json.windows, bm.text.slice(0, 200));
  const bd = await call('vfx_chart_profile', { level: C, beatmap: 'detail', beats: '0-16' });
  check('17 vfx_chart_profile beatmap detail: beats inside 0-16 with tile and sec', bd.ok && bd.json?.beatmap?.beats?.length > 0 && bd.json.beatmap.beats.every((b) => b.beat >= 0 && b.beat < 16 && typeof b.tile === 'number'), bd.text.slice(0, 200));
}

// ---------------------------------------------------------------- 18. vfx_new, vfx_deco_add preview / size
{
  const dir = path.join(WORK, 'new'), NL = path.join(dir, 'level.adofai');
  const dry = await call('vfx_new', { level: NL, floors: 24, bpm: 140, dry_run: true });
  check('18 vfx_new dry_run → ok, saved:false, no file', dry.ok && dry.json?.saved === false && !fs.existsSync(NL), dry.text.slice(0, 200));
  const mk = await call('vfx_new', { level: NL, floors: 24, bpm: 140, angle: 0, zoom: 150 });
  const sm = await call('vfx_summary', { level: NL }), v = await call('vfx_validate', { level: NL });
  check('18 vfx_new → created, 25 tiles, BPM 140, no events, 0 errors', mk.ok && mk.json?.created && sm.json?.tiles === 25 && sm.json?.events === 0 && v.json?.errors === 0, `${mk.text.slice(0, 160)} | ${sm.text.slice(0, 120)}`);
  const again = await call('vfx_new', { level: NL, floors: 8, bpm: 100 });
  check('18 vfx_new on an existing file → isError, file unchanged', !again.ok && /이미 있습니다/.test(again.text) && sm.json?.tiles === 25, again.text.slice(0, 160));
  const forced = await call('vfx_new', { level: NL, floors: 8, bpm: 100, force: true });
  const hist = await call('vfx_history', { level: NL });
  check('18 vfx_new force → overwritten, backup, 2 history entries', forced.ok && forced.json?.created === false && forced.json?.backups?.length === 1 && hist.json?.entries?.length === 2, forced.text.slice(0, 200));
  const png = path.join(path.dirname(A), fs.readdirSync(path.dirname(A)).find((n) => n.endsWith('.png')));
  fs.copyFileSync(png, path.join(dir, 'img.png'));
  const da = await call('vfx_deco_add', { level: NL, deco: { image: 'img.png', tag: 'x', size: 10 }, dry_run: true });
  check('18 vfx_deco_add dry_run: preview with the final fields, scale from size', da.ok && da.json?.preview?.[0]?.decorationImage === 'img.png' && Array.isArray(da.json.preview[0].scale) && da.json.preview[0].scale[0] > 0, da.text.slice(0, 200));
}

await S.stop();
const errText = S.stderr();
{
  const mine = fs.readdirSync(os.tmpdir()).filter((f) => PIDS.some((p) => f.startsWith(`vfx-mcp-${p}-`)));
  check(`end: no temp file of the ${PIDS.length} servers left in the OS temp folder`, !mine.length, mine.join(' '));
}
if (!has('--keep')) fs.rmSync(WORK, { recursive: true, force: true });
else console.log(`kept: ${WORK}`);
console.log(failed ? `${failed} FAILED` : 'all passed');
if (failed && errText.trim()) console.log(`[server stderr]\n${errText.trim().slice(-2000)}`);
process.exit(failed ? 1 : 0);
