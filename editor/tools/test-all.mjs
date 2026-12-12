// Runs every editor test in turn: tests/*.test.ts, then the MCP tests (mcp/test-*.mjs, after a build: they use dist/).
//   node tools/test-all.mjs            all of them
//   node tools/test-all.mjs merge      only files whose name contains "merge"
// Prints one line per file and the output of the ones that fail; exit code 1 if any failed.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ED = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const filter = process.argv[2] ?? '';
const list = (dir, re) => fs.readdirSync(path.join(ED, dir)).filter((f) => re.test(f)).sort().map((f) => path.join(dir, f));
const files = [...list('tests', /\.test\.ts$/), ...list('mcp', /^test-.*\.mjs$/)].filter((f) => f.includes(filter));
const args = (f) => (f.endsWith('roundtrip.test.ts') ? [path.join(ED, '..', 'gen', 'out', 'vfx16', 'level.adofai')] : []);
let failed = 0;
if (files.some((f) => f.startsWith('mcp'))) {
  const b = spawnSync(process.execPath, ['tools/build.mjs'], { cwd: ED, encoding: 'utf8' });
  if (b.status !== 0) { console.log(`FAIL  build
${b.stdout}${b.stderr}`); process.exit(1); }
}
const t0 = Date.now();
for (const f of files) {
  const t = Date.now();
  const r = spawnSync(process.execPath, [f, ...args(f)], { cwd: ED, encoding: 'utf8', maxBuffer: 64 << 20 });
  const sec = ((Date.now() - t) / 1000).toFixed(1);
  if (r.status === 0) console.log(`ok    ${f} (${sec}s)`);
  else { failed++; console.log(`FAIL  ${f} (${sec}s)\n${(r.stdout + r.stderr).split('\n').filter((l) => !/^ok\b/.test(l)).slice(-30).join('\n')}`); }
}
console.log(`\n${files.length - failed}/${files.length} passed in ${((Date.now() - t0) / 1000).toFixed(0)}s`);
process.exitCode = failed ? 1 : 0;
