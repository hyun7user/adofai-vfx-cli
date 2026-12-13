// Tests for numeric environment variables (cli/envnum.ts envNum, mcp/lib/common.mjs envNum): not a number → default,
// out of range → clipped; and that the CLI's history limit survives a bad VFX_HISTORY_MAX.
//   node editor/tests/envnum.test.ts      (src: cli/vfx.ts)   VFX=dist node … (built dist/vfx.mjs)
// Temp folder: work/_envnum_test/; removed at the end.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { envNum } from '../cli/envnum.ts';
// @ts-ignore  plain .mjs
import { envNum as envNumMcp } from '../mcp/lib/common.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ED = path.resolve(HERE, '..'), STUDY = path.resolve(ED, '..');
const BIN = process.env.VFX === 'dist' ? path.join(ED, 'dist/vfx.mjs') : path.join(ED, 'cli/vfx.ts');
const TMP = path.join(STUDY, 'work', '_envnum_test');
let fail = 0;
const ok = (c: boolean, msg: string, detail = '') => { console.log((c ? 'ok   ' : 'FAIL ') + msg + (!c && detail ? ` — ${detail.slice(0, 300)}` : '')); if (!c) fail++; };

const cases: [string | undefined, boolean, number][] = [
  [undefined, false, 100], ['', false, 100], ['  ', false, 100], ['abc', false, 100], ['NaN', false, 100], ['Infinity', false, 100], ['1e999', false, 100],
  ['50', false, 50], [' 50 ', false, 50], ['0', false, 1], ['-5', false, 1], ['99999', false, 1000], ['2.7', false, 2.7], ['2.7', true, 2], ['0x10', true, 16],
];
for (const f of [envNum, envNumMcp]) {
  const bad = cases.filter(([raw, int, want]) => f('X', 100, 1, 1000, int, { X: raw }) !== want);
  ok(!bad.length, `${f === envNum ? 'cli' : 'mcp'} envNum: ${cases.length} cases`, bad.map(([r, i, w]) => `${JSON.stringify(r)}${i ? ' int' : ''} → ${f('X', 100, 1, 1000, i, { X: r })} (want ${w})`).join('; '));
}
ok(envNumMcp('X', null, 1, 10, true, {}) === null && envNumMcp('X', null, 1, 10, true, { X: 'x' }) === null, 'mcp envNum: default null stays null (test-only timeout off)');

// ---- CLI: a bad VFX_HISTORY_MAX falls back to a safe value instead of NaN / 0
fs.rmSync(TMP, { recursive: true, force: true });
fs.mkdirSync(TMP, { recursive: true });
try {
  const L = path.join(TMP, 'lv.adofai');
  const run = (env: Record<string, string>, ...args: string[]) => spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8', env: { ...process.env, ...env } });
  ok(run({}, 'new', L, '--floors', '16', '--bpm', '120').status === 0, 'vfx new');
  for (const [i, v] of ['0', '-3', 'abc'].entries()) ok(run({ VFX_HISTORY_MAX: v }, 'settings', L, `zoom=${301 + i}`).status === 0, `settings with VFX_HISTORY_MAX=${v}`);
  // 0 and -3 are clipped to 1 (before: a 0 limit), so each of those writes keeps only itself; abc is not a number →
  // default 100, so the last write keeps the one before it
  const h = JSON.parse(run({}, 'history', L, '--json').stdout);
  const cmds = (h.entries || []).map((e: any) => e.cmd).join(' | ');
  ok(h.entries?.length === 2 && /zoom=302/.test(h.entries[0].cmd) && /zoom=303/.test(h.entries[1].cmd), 'VFX_HISTORY_MAX=0/-3 → 1 kept, abc → default (2 kept)', cmds);
} finally {
  fs.rmSync(TMP, { recursive: true, force: true });
}
console.log(fail ? `\n${fail} FAILED` : '\nall passed');
process.exit(fail ? 1 : 0);
