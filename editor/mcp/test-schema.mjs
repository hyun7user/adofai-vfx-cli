#!/usr/bin/env node
// Schema test of the MCP tools, over stdio exactly like a client: starts editor/mcp/server.mjs, reads initialize +
// tools/list, and checks every tool. The only tool it calls is vfx_help (no game, no level).
//
//   node editor/mcp/test-schema.mjs [--quiet] [--out <file.json>]
//
//   --quiet  only failures and totals (no per-tool length table)
//   --out    write the length baseline (instructions, per-tool description and schema sizes) as JSON
// Checks:
//   1. tool names equal the fixed list below, no duplicates
//   2. every name is snake_case
//   3. inputSchema is {type:"object", properties:{…}}
//   4. every key in required is in properties (top level and nested objects)
//   5. every property with type "array" has items (nested too)
//   6. description is a non-empty string
//   7. length limits (the long text lives in vfx_help, see LIMITS below): every tool description ≤ 400 characters, every
//      property description ≤ 200, instructions ≤ 2500, tool + property descriptions together ≤ 12000
//   8. the cautions that must stay in the instructions or in a tool description (KEEP)
//   9. vfx_help: no topic → the instructions text and every topic; each topic and refs answers; every topic named in a
//      description or the instructions exists; every ref="…" section="…" in the help files resolves; the text moved out of
//      the descriptions is still in vfx_help (MOVED: phrases per topic, or per skill reference)
// Then prints the description lengths (per tool and in total) next to the 0.1.0-beta.3 numbers.
// Exit code 0 = all passed, 1 = a check failed.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const QUIET = argv.includes('--quiet');
const OUT = argv.includes('--out') ? argv[argv.indexOf('--out') + 1] : null;

// The tools the server lists.
// Adding, removing or renaming a tool is a change clients see: update these lists on purpose.
const TOOLS_DEFAULT = [
  'vfx_summary', 'vfx_show', 'vfx_state_at', 'vfx_chart_profile', 'vfx_macros',
  'vfx_add', 'vfx_set', 'vfx_rm', 'vfx_mv', 'vfx_batch', 'vfx_settings',
  'vfx_deco_list', 'vfx_deco_show', 'vfx_deco_set', 'vfx_deco_add', 'vfx_deco_tag', 'vfx_deco_rename_tag', 'vfx_deco_rm',
  'vfx_validate', 'vfx_lag', 'vfx_optimize', 'vfx_apply', 'vfx_new',
  'pacl2_events', 'pacl2_check',
  'vfx_history', 'vfx_undo', 'vfx_redo', 'vfx_diff',
  'audio_analyze', 'audio_image',
  'game_status', 'game_open', 'game_reload', 'game_seek', 'game_capture', 'game_strip', 'game_playstrip', 'game_render',
  'vfx_comments', 'vfx_stage', 'vfx_sections', 'vfx_merge', 'game_compare_clips', 'vfx_deco_gen',
  'vfx_help',
];

// Length limits (characters). Keep every description to what the tool does + the one caution that matters; procedures,
// coordinates, recipes, option lists and result fields go to editor/mcp/help/<topic>.md (vfx_help).
const LIMITS = { toolDesc: 400, propDesc: 200, instructions: 2500, descTotal: 12000 };
// 0.1.0-beta.3 numbers (before vfx_help), printed next to the current ones
const BASELINE = { instructions: 4525, descTotal: 14551, propDescTotal: 7945, toolsListJson: 41210 };

// cautions that must survive shortening: where ('instructions' or a tool name) → every string must be in its text
const KEEP = [
  ['instructions', ['dry_run', 'vfx_batch', '아무것도 저장하지 않', '"$N"', 'id는 내용 기반', 'force는 이유가 분명할 때만', '사용자 확인 후에만',
    '게임 도구가 기본', 'vfx_state_at', '1초 3회', 'size = 화면 너비 %', '1.5배', '33333333',
    '장식·플랫 매크로', 'vfx_help']],
  ['vfx_batch', ['아무것도 저장하지 않', '"$N"', 'dry_run', 'topic="edit"']],
  ['vfx_add', ['dry_run', 'vfx_batch']],
  ['vfx_set', ['id는 내용 기반', '새 id']],
  ['vfx_rm', ['33333333']],
  ['vfx_deco_add', ['size = 화면 너비 %', 'u = 이미지 원래 픽셀 %', 'scale', '1.5배', '300/settings.zoom', 'topic="coords"']],
  ['vfx_deco_set', ['1.5배', 'topic="coords"', '새 id']],
  ['vfx_macros', ['bgSplit', 'size = 화면 너비 %']],
  ['game_reload', ['저장 안 한 변경', '사용자 확인 후에만']],
  ['game_open', ['저장 안 한 변경', '사용자 확인 후에만']],
  ['game_capture', ['vfx_state_at', 'at="user"']],
  ['pacl2_events', ['33333333']],
  ['vfx_chart_profile', ['시야를 가리는 연출을 피한다']],
];

// text moved out of the old descriptions and instructions: topic (or "ref:<skill file>") → phrases that must be in it
const MOVED = [
  ['start', ['validate.blocking', 'missingFiles', 'ai16-storyboard/1', 'songFilename ""', 'requiredMods', 'angleOffset', '최근 3개', 'AppData 밖', 'vfx_diff', 'vfx_optimize']],
  ['edit', ['failed.stage', 'validate.newErrors', '"$N.k"', 'idMap', 'finalIds', 'newWarnings', 'settings{set, add, unset}', 'planetEase', '_vfxedit_backup/history/',
    'cursor', 'matches=false', '편집 전 id', '"force": true', 'timing/warnings']],
  ['coords', ['x ±17.8', '300/settings.zoom', 'u=100', 'units:"screen"', '1.5배', 'CameraAspect', 'size: 10']],
  ['deco', ['decText', 'maskingType', 'eventTag', 'glass-sheen', 'manifest.json', 'imageSequence', 'loopCam', 'deco_<이름>', 'fill-rule', 'heart-curve-fill', 'overwrite']],
  ['game', ['VMAF 93→79', 'CRF 18', 'FFV1', '80%', 'cancel=true', 'E 편집기 초', '카메라 줌 고정', '10~20초', '가상화', 'ScalePlanets', 'AnimateTrack', 'CRF 23', '저장 안 한 변경']],
  ['time', ['entryTime', '단순 덧셈', 'angleOffset', '[150, 300)', 'offset 초']],
  ['analyze', ['onsetsPerSec', 'barConf', 'audio.ok=false', '20–150Hz', 'offset 제안', 'drop2', 'fast_ms', 'longestRun', 'levelBeats']],
  ['pipeline', ['_before-restore-', 'snappedFrom', '<태그>_m<n>', 'close_state', 'CRF 20', 'keep-base', '[direct] ', 'pinned', 'lowConf', '원샷 금지']],
  ['pacl2', ['33333333', 'requiredMods', 'Execute 태그', 'High', '"functions"']],
];

let fail = 0;
const ok = (c, msg, detail = '') => { if (!c || !QUIET) console.log((c ? 'ok   ' : 'FAIL ') + msg + (!c && detail ? ` — ${String(detail).slice(0, 400)}` : '')); if (!c) fail++; };

/** start the server, send initialize + tools/list (+ the given tools/call requests, after the list), return
 *  {instructions, tools, calls: [{args, text, isError}]} */
function list(env, calls = []) {
  return new Promise((resolve, reject) => {
    const srv = spawn(process.execPath, [path.join(HERE, 'server.mjs')], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, VFX_TEST: '1', ...env }, windowsHide: true });
    let out = '', err = '';
    const res = {};
    const timer = setTimeout(() => { srv.kill(); reject(new Error(`시간 초과: ${err.slice(-400)}`)); }, 30_000);
    srv.stderr.on('data', (d) => { err += d; });
    srv.stdout.on('data', (d) => {
      out += d;
      let i;
      while ((i = out.indexOf('\n')) >= 0) {
        const line = out.slice(0, i); out = out.slice(i + 1);
        if (!line.trim()) continue;
        const m = JSON.parse(line);
        if (m.id === 1) res.instructions = m.result?.instructions;
        if (m.id === 2) res.tools = m.result?.tools;
        if (m.id >= 3) (res.calls ||= [])[m.id - 3] = { args: calls[m.id - 3], text: (m.result?.content || []).map((c) => c.text).join('\n'), isError: !!m.result?.isError || !!m.error };
        if (res.tools && (res.calls || []).filter(Boolean).length === calls.length) { clearTimeout(timer); srv.stdin.end(); }
      }
    });
    srv.on('exit', () => (res.tools ? resolve(res) : reject(new Error(`tools/list 없음: ${err.slice(-400)}`))));
    srv.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } }) + '\n');
    srv.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }) + '\n');
    calls.forEach((args, i) => srv.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 3 + i, method: 'tools/call', params: { name: 'vfx_help', arguments: args } }) + '\n'));
  });
}

/** schema problems of one (sub)schema, with a path for the message */
function schemaProblems(s, at, out = []) {
  if (!s || typeof s !== 'object') { out.push(`${at}: 스키마가 객체가 아님`); return out; }
  const types = [].concat(s.type ?? []);
  if (types.includes('array')) {
    if (!s.items || typeof s.items !== 'object') out.push(`${at}: type array 인데 items 없음`);
    else schemaProblems(s.items, `${at}[]`, out);
  }
  if (s.properties) {
    if (typeof s.properties !== 'object' || Array.isArray(s.properties)) out.push(`${at}: properties 가 객체가 아님`);
    else for (const [k, v] of Object.entries(s.properties)) schemaProblems(v, `${at}.${k}`, out);
  }
  if (s.required !== undefined) {
    if (!Array.isArray(s.required)) out.push(`${at}: required 가 배열이 아님`);
    else for (const k of s.required) if (!s.properties || !(k in s.properties)) out.push(`${at}: required "${k}" 가 properties 에 없음`);
  }
  for (const k of ['anyOf', 'oneOf', 'allOf']) if (Array.isArray(s[k])) s[k].forEach((x, i) => schemaProblems(x, `${at}<${k}${i}>`, out));
  if (s.additionalProperties && typeof s.additionalProperties === 'object') schemaProblems(s.additionalProperties, `${at}{*}`, out);
  return out;
}
/** total length of the description strings inside a schema (property descriptions) */
const propDescLen = (s) => (!s || typeof s !== 'object' ? 0 : (typeof s.description === 'string' ? s.description.length : 0)
  + Object.values(s.properties || {}).reduce((n, v) => n + propDescLen(v), 0) + propDescLen(s.items)
  + ['anyOf', 'oneOf', 'allOf'].reduce((n, k) => n + (Array.isArray(s[k]) ? s[k].reduce((m, x) => m + propDescLen(x), 0) : 0), 0));

const SNAKE = /^[a-z][a-z0-9]*(_[a-z0-9]+)*$/;
const SNAKE_OK = (n) => SNAKE.test(n);
const same = (a, b) => a.length === b.length && [...a].sort().every((x, i) => x === [...b].sort()[i]);

// the checker itself catches what it should (a broken schema made by hand)
{
  const bad = schemaProblems({ type: 'object', required: ['a', 'zz'], properties: { a: { type: 'array' }, b: { type: ['array', 'null'], items: { type: 'object', required: ['q'], properties: { c: { type: 'array' } } } } } }, 's');
  ok(bad.length === 4 && bad.some((x) => /"zz"/.test(x)) && bad.some((x) => /s\.a:/.test(x)) && bad.some((x) => /"q"/.test(x)) && bad.some((x) => /s\.b\[\]\.c:/.test(x)),
    '검사기 자체: 손으로 만든 잘못된 스키마에서 문제 4개를 찾음', bad.join(' · '));
  ok(!SNAKE_OK('vfxShow') && !SNAKE_OK('vfx-show') && !SNAKE_OK('_vfx') && SNAKE_OK('game_compare_clips') && SNAKE_OK('pacl2_check'), '검사기 자체: snake_case 판정');
}

// vfx_help requests (default run): no topic, every topic file, refs, every ref="…" section="…" the help files name, the skill
// files of the MOVED checks, and two that must fail (an unknown topic, a ref outside skills/)
const HELP_DIR = path.join(HERE, 'help');
const TOPICS = fs.readdirSync(HELP_DIR).filter((f) => f.endsWith('.md')).map((f) => f.slice(0, -3));
const HELP_REFS = new Map();   // "ref#section" → {topic, ref, section}
for (const t of TOPICS) {
  let last = null;   // a section="…" with no ref on its line belongs to the last ref above it in the same file
  for (const line of fs.readFileSync(path.join(HELP_DIR, t + '.md'), 'utf8').split('\n')) {
    // ref="X" with or without a section="Y" right after it; a bare section="Y" goes with the ref before it
    for (const m of line.matchAll(/ref="([^"]+)"(?:\s+section="([^"]+)")?|section="([^"]+)"/g)) {
      if (m[1]) { last = m[1]; HELP_REFS.set(m[1] + '#' + (m[2] ?? ''), { topic: t, ref: m[1], section: m[2] }); }
      else if (last) HELP_REFS.set(last + '#' + m[3], { topic: t, ref: last, section: m[3] });
    }
  }
}
const MOVED_REFS = MOVED.filter(([w]) => w.startsWith('ref:')).map(([w]) => w.slice(4));
const CALLS = [
  {}, ...TOPICS.map((t) => ({ topic: t })), { topic: 'refs' },
  ...[...HELP_REFS.values()].map((x) => (x.section ? { ref: x.ref, section: x.section } : { ref: x.ref })),
  ...MOVED_REFS.map((r) => ({ ref: r })),
  { topic: 'no-such-topic' }, { ref: '../editor/package.json' },
];

const runs = [
  { label: '도구 목록', env: {}, expect: TOOLS_DEFAULT, calls: CALLS },
];
const got = await Promise.all(runs.map((r) => list(r.env, r.calls)));
let baseline = null;
for (const [i, r] of runs.entries()) {
  const { tools } = got[i];
  const names = tools.map((t) => t.name);
  console.log(`\n== ${r.label}: 도구 ${tools.length}개`);
  const missing = r.expect.filter((n) => !names.includes(n)), extra = names.filter((n) => !r.expect.includes(n));
  ok(same(names, r.expect), `도구 이름 = 고정 목록 (${r.expect.length}개)`, `빠짐 [${missing}] · 더 있음 [${extra}]`);
  ok(new Set(names).size === names.length, '이름 겹침 없음', names.filter((n, j) => names.indexOf(n) !== j).join());
  for (const t of tools) {
    const p = [];
    if (!SNAKE.test(t.name)) p.push('이름이 snake_case 가 아님');
    if (typeof t.description !== 'string' || !t.description.trim()) p.push('description 이 비어 있음');
    const s = t.inputSchema;
    if (!s || s.type !== 'object') p.push('inputSchema.type 이 object 가 아님');
    else if (!s.properties || typeof s.properties !== 'object' || Array.isArray(s.properties)) p.push('inputSchema.properties 가 객체가 아님');
    else p.push(...schemaProblems(s, 'inputSchema'));
    ok(!p.length, `${t.name}: 스키마`, p.join(' · '));
  }
  if (i === 0) baseline = got[i];
}

const { instructions, tools, calls: HELP } = baseline;

// ---- 7. length limits
/** every description string inside a schema, with its path */
const descStrings = (s, at, out = []) => {
  if (!s || typeof s !== 'object') return out;
  if (typeof s.description === 'string') out.push([at, s.description]);
  for (const [k, v] of Object.entries(s.properties || {})) descStrings(v, `${at}.${k}`, out);
  if (s.items) descStrings(s.items, `${at}[]`, out);
  for (const k of ['anyOf', 'oneOf', 'allOf']) if (Array.isArray(s[k])) s[k].forEach((x, i) => descStrings(x, `${at}<${k}${i}>`, out));
  return out;
};
console.log(`\n== 길이 상한 (도구 ≤ ${LIMITS.toolDesc}, 속성 ≤ ${LIMITS.propDesc}, instructions ≤ ${LIMITS.instructions}, 도구+속성 합 ≤ ${LIMITS.descTotal})`);
{
  const longTools = tools.filter((t) => t.description.length > LIMITS.toolDesc).map((t) => `${t.name} ${t.description.length}`);
  ok(!longTools.length, `도구 description ≤ ${LIMITS.toolDesc}자`, longTools.join(' · '));
  const longProps = tools.flatMap((t) => descStrings(t.inputSchema, t.name).filter(([, d]) => d.length > LIMITS.propDesc).map(([p, d]) => `${p} ${d.length}`));
  ok(!longProps.length, `속성 description ≤ ${LIMITS.propDesc}자`, longProps.join(' · '));
  ok((instructions?.length ?? 0) <= LIMITS.instructions, `instructions ≤ ${LIMITS.instructions}자`, `${instructions?.length}자`);
  const total = tools.reduce((n, t) => n + t.description.length + propDescLen(t.inputSchema), 0);
  ok(total <= LIMITS.descTotal, `도구 + 속성 description 합 ≤ ${LIMITS.descTotal}자`, `${total}자`);
}

// ---- 8. cautions that must stay
console.log('\n== 남겨야 하는 주의 (instructions·도구 description)');
for (const [where, must] of KEEP) {
  const textOf = where === 'instructions' ? instructions : tools.find((t) => t.name === where)?.description;
  const miss = textOf == null ? ['(도구 없음)'] : must.filter((m) => !textOf.includes(m));
  ok(!miss.length, `${where}: ${must.length}개`, `빠짐: ${miss.join(' · ')}`);
}

// ---- 8b. vfx_deco_gen enums = the lists the CLI accepts (cli/decoflat.ts, cli/decogen.ts), so MCP can pass every mode
console.log('\n== vfx_deco_gen enum = CLI');
{
  const CLI = path.join(HERE, '..', 'cli');
  const constList = (file, name) => {
    const m = new RegExp(`export const ${name} = \\[([^\\]]*)\\]`).exec(fs.readFileSync(path.join(CLI, file), 'utf8'));
    return m ? [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]) : null;
  };
  const dg = tools.find((t) => t.name === 'vfx_deco_gen')?.inputSchema?.properties || {};
  for (const [prop, file, name] of [['mode', 'decoflat.ts', 'SPLIT_MODES'], ['shape', 'decogen.ts', 'SHAPES'], ['preset', 'decogen.ts', 'CURVE_PRESETS']]) {
    const cli = constList(file, name), mcp = dg[prop]?.enum;
    ok(cli && mcp && same(mcp, cli), `${prop} = ${name}`, `CLI [${cli}] · MCP [${mcp}]`);
  }
}

// ---- 9. vfx_help
console.log('\n== vfx_help');
{
  const ans = (args) => HELP.find((c) => JSON.stringify(c.args) === JSON.stringify(args));
  const none = ans({});
  ok(none && !none.isError && none.text.startsWith(instructions) && TOPICS.every((t) => none.text.includes(`- ${t} (`)),
    `topic 없이: instructions 그대로 + 주제 ${TOPICS.length}개 목록`, none?.text.slice(0, 200));
  for (const t of TOPICS) {
    const a = ans({ topic: t });
    ok(a && !a.isError && a.text.length > 200, `topic="${t}" (${a?.text.length ?? 0}자)`, a?.text.slice(0, 200));
  }
  const refsList = ans({ topic: 'refs' });
  ok(refsList && !refsList.isError && /adofai-effects\/references\/decorations\.md/.test(refsList.text), 'topic="refs": 스킬 문서 목록', refsList?.text.slice(0, 200));
  for (const x of HELP_REFS.values()) {
    const a = ans(x.section ? { ref: x.ref, section: x.section } : { ref: x.ref });
    ok(a && !a.isError && a.text.length > 100, `${x.topic}.md 의 ref="${x.ref}"${x.section ? ` section="${x.section}"` : ''} 이 열림`, a?.text.slice(0, 200));
  }
  ok(ans({ topic: 'no-such-topic' })?.isError, '없는 주제 → isError');
  ok(ans({ ref: '../editor/package.json' })?.isError, 'skills/ 밖 ref → isError');
  // every topic named in a description or in the instructions exists
  const named = new Set([...[instructions, ...tools.map((t) => t.description)].join('\n').matchAll(/topic[= ]"?([a-z0-9]+)"?/g)].map((m) => m[1]));
  const unknown = [...named].filter((n) => !TOPICS.includes(n) && n !== 'refs');
  ok(!unknown.length, `설명·instructions 가 가리키는 주제가 모두 있음 (${[...named].join(', ')})`, unknown.join(', '));
  // the moved text is still somewhere in vfx_help
  for (const [where, must] of MOVED) {
    const a = where.startsWith('ref:') ? ans({ ref: where.slice(4) }) : ans({ topic: where });
    const miss = !a || a.isError ? ['(답 없음)'] : must.filter((m) => !a.text.includes(m));
    ok(!miss.length, `옮긴 내용 ${where}: ${must.length}개`, `빠짐: ${miss.join(' · ')}`);
  }
}

// ---- length baseline (default list: what clients see)
const rows = tools.map((t) => ({ name: t.name, desc: t.description.length, props: propDescLen(t.inputSchema), schema: JSON.stringify(t.inputSchema).length }))
  .sort((a, b) => b.desc - a.desc);
const sum = (k) => rows.reduce((n, r) => n + r[k], 0);
const tlJson = JSON.stringify(tools).length;
console.log(`\n== 글자 수 (기본 목록 ${rows.length}개)`);
console.log(`instructions ${instructions?.length ?? 0}자`);
console.log(`도구 description 합계 ${sum('desc')}자 · 속성 description 합계 ${sum('props')}자 · inputSchema JSON 합계 ${sum('schema')}자 · tools/list JSON ${tlJson}자`);
const pct = (a, b) => `${Math.round((a / b) * 100)}%`;
console.log('0.1.0-beta.3 대비:');
console.log(`  instructions          ${String(BASELINE.instructions).padStart(6)} → ${String(instructions?.length ?? 0).padStart(6)}  (${pct(instructions?.length ?? 0, BASELINE.instructions)})`);
console.log(`  도구 description      ${String(BASELINE.descTotal).padStart(6)} → ${String(sum('desc')).padStart(6)}  (${pct(sum('desc'), BASELINE.descTotal)})`);
console.log(`  속성 description      ${String(BASELINE.propDescTotal).padStart(6)} → ${String(sum('props')).padStart(6)}  (${pct(sum('props'), BASELINE.propDescTotal)})`);
console.log(`  도구 + 속성           ${String(BASELINE.descTotal + BASELINE.propDescTotal).padStart(6)} → ${String(sum('desc') + sum('props')).padStart(6)}  (${pct(sum('desc') + sum('props'), BASELINE.descTotal + BASELINE.propDescTotal)})`);
console.log(`  tools/list JSON       ${String(BASELINE.toolsListJson).padStart(6)} → ${String(tlJson).padStart(6)}  (${pct(tlJson, BASELINE.toolsListJson)})`);
console.log(`  vfx_help 주제 ${TOPICS.length}개: ` + TOPICS.map((t) => `${t} ${fs.readFileSync(path.join(HELP_DIR, t + '.md'), 'utf8').length}자`).join(' · '));
if (!QUIET) {
  console.log('\n  description  속성설명  스키마JSON  도구');
  for (const r of rows) console.log(`  ${String(r.desc).padStart(11)}  ${String(r.props).padStart(8)}  ${String(r.schema).padStart(10)}  ${r.name}`);
} else {
  console.log('상위 10개: ' + rows.slice(0, 10).map((r) => `${r.name} ${r.desc}`).join(' · '));
}
if (OUT) {
  fs.writeFileSync(OUT, JSON.stringify({ when: new Date().toISOString(), instructions: instructions?.length ?? 0, tools: rows.length,
    descTotal: sum('desc'), propDescTotal: sum('props'), schemaTotal: sum('schema'), toolsListJson: tlJson, perTool: rows }, null, 1) + '\n');
  console.log(`기준선 저장: ${OUT}`);
}
console.log(fail ? `\n${fail} FAILED` : '\nall passed');
process.exit(fail ? 1 : 0);
