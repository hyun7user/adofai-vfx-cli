// Static build: src/**/*.ts -> dist/js/**/*.js (types stripped, no bundling), web/* -> dist/ (if present),
// cli/*.ts -> dist/js/cli/*.js plus dist/vfx.mjs (the command-line tool: node dist/vfx.mjs help).
//   node editor/tools/build.mjs
// No npm packages: uses Node's built-in TypeScript type stripping (node:module stripTypeScriptTypes),
// so the source must use erasable TypeScript only (no enums, namespaces or parameter properties).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripTypeScriptTypes } from 'node:module';

process.removeAllListeners('warning');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'src'), WEB = path.join(ROOT, 'web'), CLI = path.join(ROOT, 'cli'), DIST = path.join(ROOT, 'dist');
fs.rmSync(DIST, { recursive: true, force: true });
let n = 0, bytes = 0;
const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
const jobs = [...walk(SRC).map((f) => [f, path.relative(SRC, f)]), ...walk(CLI).map((f) => [f, path.join('cli', path.relative(CLI, f))])];
for (const [f, rel] of jobs) {
  let out, code = fs.readFileSync(f, 'utf8');
  if (f.endsWith('.ts')) {
    code = stripTypeScriptTypes(code, { mode: 'strip' });
    // import/export specifiers './x.ts' -> './x.js'
    code = code.replace(/(\bfrom\s*|\bimport\s*\(\s*)(['"])(\.{1,2}\/[^'"]+)\.ts\2/g, '$1$2$3.js$2');
    // cli/ sits next to src/ in the source tree, but next to core/ and io/ in dist/js
    if (rel.startsWith('cli')) code = code.replace(/(['"])\.\.\/src\//g, '$1../');
    out = path.join(DIST, 'js', rel.replace(/\.ts$/, '.js'));
  } else out = path.join(DIST, 'js', rel);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, code);
  n++; bytes += code.length;
}
if (fs.existsSync(WEB)) for (const f of fs.readdirSync(WEB)) { fs.copyFileSync(path.join(WEB, f), path.join(DIST, f)); n++; }
fs.writeFileSync(path.join(DIST, 'vfx.mjs'), '#!/usr/bin/env node\n// vfx command-line tool (built). Usage: node dist/vfx.mjs help\nimport \'./js/cli/vfx.js\';\n'); n++;
console.log(`dist/: ${n} files, js ${(bytes / 1024).toFixed(0)} KB`);
