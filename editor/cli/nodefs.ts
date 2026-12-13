// Level folder on the local disk for the `vfx` CLI. Same rules as the browser editor's folders:
// paths relative to the folder with '/', sub-folders up to 3 deep, `_vfxedit*` folders skipped,
// and the first overwrite of a file keeps the original in _vfxedit_backup/<path>.
// Every write goes through atomicWriteFileSync: a temp file next to the target, then rename, so a crash or a failed write
// never leaves a half-written level.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { BACKUP_DIR } from '../src/io/folder.ts';

const MAX_DEPTH = 3;

/** The fs calls atomicWriteFileSync uses; tests pass their own to simulate failures. */
export type WriteIO = {
  writeFileSync: (f: string, d: Uint8Array | string) => void;
  renameSync: (a: string, b: string) => void;
  rmSync: (f: string) => void;
  sleep: (ms: number) => void;
};
const SLEEP = new Int32Array(new SharedArrayBuffer(4));
export const REAL_IO: WriteIO = {
  writeFileSync: (f, d) => fs.writeFileSync(f, d),
  renameSync: (a, b) => fs.renameSync(a, b),
  rmSync: (f) => fs.rmSync(f, { force: true }),
  sleep: (ms) => { Atomics.wait(SLEEP, 0, 0, ms); },
};
/** rename errors that mean "someone holds the target right now" on Windows (the game, an antivirus, an indexer) */
const BUSY = new Set(['EPERM', 'EBUSY', 'EACCES']);
export const RENAME_TRIES = 5, RENAME_WAIT_MS = 50;

/** Write `data` to `dst` without ever leaving it half-written: write `<name>.tmp-<pid>-<rand>` in the same folder, then
 *  rename it over `dst`. If the rename keeps failing because the target is held (EPERM/EBUSY/EACCES, RENAME_TRIES tries
 *  RENAME_WAIT_MS apart), fall back to overwriting `dst` directly, as before. The temp file is removed in every case.
 *  Returns how it was written: 'rename' or 'direct'. */
export function atomicWriteFileSync(dst: string, data: Uint8Array | string, io: WriteIO = REAL_IO): 'rename' | 'direct' {
  const tmp = path.join(path.dirname(dst), `${path.basename(dst)}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`);
  try {
    io.writeFileSync(tmp, data);
    for (let i = 1; ; i++) {
      try { io.renameSync(tmp, dst); return 'rename'; }
      catch (e: any) {
        if (!BUSY.has(e?.code)) throw e;
        if (i >= RENAME_TRIES) break;
        io.sleep(RENAME_WAIT_MS);
      }
    }
    io.writeFileSync(dst, data);
    return 'direct';
  } finally {
    try { io.rmSync(tmp); } catch { /* already gone (renamed) or cannot be removed: nothing more to do */ }
  }
}

export class NodeFolder {
  root: string;
  constructor(root: string) { this.root = path.resolve(root); }
  abs(p: string) { return path.join(this.root, ...p.split('/')); }
  list(): Map<string, number> {
    const out = new Map<string, number>();
    const walk = (dir: string, rel: string, depth: number) => {
      let ents: fs.Dirent[];
      try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const e of ents) {
        const r = rel ? rel + '/' + e.name : e.name;
        if (e.isDirectory()) { if (depth < MAX_DEPTH && !e.name.startsWith('_vfxedit')) walk(path.join(dir, e.name), r, depth + 1); }
        else if (e.isFile()) out.set(r, fs.statSync(path.join(dir, e.name)).size);
      }
    };
    walk(this.root, '', 0);
    return out;
  }
  read(p: string): Uint8Array | null { try { return new Uint8Array(fs.readFileSync(this.abs(p))); } catch { return null; } }
  exists(p: string) { return fs.existsSync(this.abs(p)); }
  /** write (atomically, see atomicWriteFileSync); returns the backup path when this call made one */
  write(p: string, data: Uint8Array | string, io: WriteIO = REAL_IO): string | null {
    const dst = this.abs(p), bak = path.join(this.root, BACKUP_DIR, ...p.split('/'));
    let made: string | null = null;
    if (fs.existsSync(dst) && !fs.existsSync(bak)) { fs.mkdirSync(path.dirname(bak), { recursive: true }); fs.copyFileSync(dst, bak); made = BACKUP_DIR + '/' + p; }
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    atomicWriteFileSync(dst, data, io);
    return made;
  }
}
