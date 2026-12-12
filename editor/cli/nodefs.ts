// Level folder on the local disk for the `vfx` CLI. Same rules as the browser editor's folders:
// paths relative to the folder with '/', sub-folders up to 3 deep, `_vfxedit*` folders skipped,
// and the first overwrite of a file keeps the original in _vfxedit_backup/<path>.
import fs from 'node:fs';
import path from 'node:path';
import { BACKUP_DIR } from '../src/io/folder.ts';

const MAX_DEPTH = 3;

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
  /** write; returns the backup path when this call made one */
  write(p: string, data: Uint8Array | string): string | null {
    const dst = this.abs(p), bak = path.join(this.root, BACKUP_DIR, ...p.split('/'));
    let made: string | null = null;
    if (fs.existsSync(dst) && !fs.existsSync(bak)) { fs.mkdirSync(path.dirname(bak), { recursive: true }); fs.copyFileSync(dst, bak); made = BACKUP_DIR + '/' + p; }
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.writeFileSync(dst, data);
    return made;
  }
}
