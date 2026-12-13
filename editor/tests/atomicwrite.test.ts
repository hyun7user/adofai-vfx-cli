// Tests for the atomic level write (cli/nodefs.ts atomicWriteFileSync, NodeFolder.write) and that the CLI's writes
// (vfx new, add, undo) leave no temp file behind.
//   node editor/tests/atomicwrite.test.ts      (src: cli/vfx.ts)   VFX=dist node … (built dist/vfx.mjs)
// Temp folder: work/_atomic_test/; removed at the end.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { atomicWriteFileSync, NodeFolder, REAL_IO, RENAME_TRIES } from '../cli/nodefs.ts';
import type { WriteIO } from '../cli/nodefs.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ED = path.resolve(HERE, '..'), STUDY = path.resolve(ED, '..');
const BIN = process.env.VFX === 'dist' ? path.join(ED, 'dist/vfx.mjs') : path.join(ED, 'cli/vfx.ts');
const TMP = path.join(STUDY, 'work', '_atomic_test');
let fail = 0;
const ok = (c: boolean, msg: string, detail = '') => { console.log((c ? 'ok   ' : 'FAIL ') + msg + (!c && detail ? ` — ${detail.slice(0, 300)}` : '')); if (!c) fail++; };
const run = (...args: string[]) => spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8', maxBuffer: 1 << 26 });
const temps = (dir: string) => fs.readdirSync(dir).filter((n) => /\.tmp-\d+-[0-9a-f]+$/.test(n));
const read = (f: string) => fs.readFileSync(f, 'utf8');
const err = (code: string) => Object.assign(new Error(code), { code });
/** REAL_IO with some calls replaced; counts sleeps */
function io(over: Partial<WriteIO>) { const s = { sleeps: 0 }; return { s, io: { ...REAL_IO, sleep: () => { s.sleeps++; }, ...over } as WriteIO }; }
const throws = (f: () => unknown) => { try { f(); return null; } catch (e: any) { return e; } };

fs.rmSync(TMP, { recursive: true, force: true });
fs.mkdirSync(TMP, { recursive: true });
try {
  const F = path.join(TMP, 'a.adofai');

  // ---- normal save
  ok(atomicWriteFileSync(F, 'one') === 'rename' && read(F) === 'one' && temps(TMP).length === 0, 'new file: written by rename, no temp file');
  ok(atomicWriteFileSync(F, new TextEncoder().encode('two')) === 'rename' && read(F) === 'two' && temps(TMP).length === 0, 'overwrite (bytes): rename, no temp file');

  // ---- a failure while writing the temp file: the level is untouched
  {
    const { io: x } = io({ writeFileSync: (f, d) => { fs.writeFileSync(f, String(d).slice(0, 2)); throw err('ENOSPC'); } });
    const e = throws(() => atomicWriteFileSync(F, 'three', x));
    ok(e?.code === 'ENOSPC' && read(F) === 'two' && temps(TMP).length === 0, 'half-written temp then ENOSPC: error passed on, original intact, temp removed', `${e?.code} ${read(F)} ${temps(TMP)}`);
  }
  // ---- rename refused by something other than "file is held": no fallback, original intact
  {
    const { io: x, s } = io({ renameSync: () => { throw err('EXDEV'); } });
    const e = throws(() => atomicWriteFileSync(F, 'four', x));
    ok(e?.code === 'EXDEV' && read(F) === 'two' && temps(TMP).length === 0 && s.sleeps === 0, 'rename EXDEV: error, no retry, original intact, temp removed');
  }
  // ---- target held for a moment: retried, then renamed
  {
    let n = 0;
    const { io: x, s } = io({ renameSync: (a, b) => { if (++n <= 2) throw err('EBUSY'); fs.renameSync(a, b); } });
    ok(atomicWriteFileSync(F, 'five', x) === 'rename' && read(F) === 'five' && n === 3 && s.sleeps === 2 && temps(TMP).length === 0, 'EBUSY twice then free: 3 renames, 2 waits, no temp file', `n=${n} sleeps=${s.sleeps}`);
  }
  // ---- target held the whole time: direct overwrite as before, temp removed
  for (const code of ['EPERM', 'EACCES']) {
    let n = 0;
    const { io: x, s } = io({ renameSync: () => { n++; throw err(code); } });
    ok(atomicWriteFileSync(F, 'six-' + code, x) === 'direct' && read(F) === 'six-' + code && n === RENAME_TRIES && s.sleeps === RENAME_TRIES - 1 && temps(TMP).length === 0,
      `${code} every time: ${RENAME_TRIES} tries, then direct overwrite, no temp file`, `n=${n} sleeps=${s.sleeps}`);
  }
  // ---- the direct fallback fails too: error, temp removed
  {
    const { io: x } = io({ renameSync: () => { throw err('EPERM'); }, writeFileSync: (f, d) => { if (f === F) throw err('EPERM'); fs.writeFileSync(f, d); } });
    const e = throws(() => atomicWriteFileSync(F, 'seven', x));
    ok(e?.code === 'EPERM' && read(F) === 'six-EACCES' && temps(TMP).length === 0, 'rename and direct write both refused: error, original intact, temp removed');
  }

  // ---- NodeFolder.write: backup on the first overwrite, atomic, failure keeps the level and the backup
  {
    const dir = path.join(TMP, 'folder'); fs.mkdirSync(dir);
    const NF = new NodeFolder(dir), L = path.join(dir, 'lv.adofai');
    ok(NF.write('lv.adofai', 'orig') === null && read(L) === 'orig', 'folder: new file, no backup');
    ok(NF.write('lv.adofai', 'edit1') === '_vfxedit_backup/lv.adofai' && read(L) === 'edit1' && read(path.join(dir, '_vfxedit_backup', 'lv.adofai')) === 'orig', 'folder: first overwrite keeps the original');
    const { io: x } = io({ writeFileSync: () => { throw err('EIO'); } });
    const e = throws(() => NF.write('lv.adofai', 'edit2', x));
    ok(e?.code === 'EIO' && read(L) === 'edit1' && temps(dir).length === 0, 'folder: write failure keeps the level, no temp file');
    ok(NF.write('deco/x.png', 'png') === null && read(path.join(dir, 'deco', 'x.png')) === 'png' && temps(path.join(dir, 'deco')).length === 0, 'folder: side file in a sub-folder, no temp file');
  }

  // ---- the CLI: vfx new, add, undo leave no temp file
  {
    const dir = path.join(TMP, 'cli'); fs.mkdirSync(dir);
    const L = path.join(dir, 'lv.adofai');
    ok(run('new', L, '--floors', '16', '--bpm', '120').status === 0, 'vfx new');
    const before = fs.readFileSync(L);
    const r = run('add', L, '--beat', '4', 'Flash');
    ok(r.status === 0 && !fs.readFileSync(L).equals(before), 'vfx add saved', r.stdout + r.stderr);
    const u = run('undo', L);
    ok(u.status === 0 && fs.readFileSync(L).equals(before), 'vfx undo restores the bytes', u.stdout + u.stderr);
    ok(temps(dir).length === 0, 'no temp file left in the level folder', temps(dir).join());
  }
} finally {
  fs.rmSync(TMP, { recursive: true, force: true });
}
console.log(fail ? `\n${fail} FAILED` : '\nall passed');
process.exit(fail ? 1 : 0);
