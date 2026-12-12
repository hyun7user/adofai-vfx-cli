// File I/O adapter layer. The editor only talks to a LevelFolder, so the storage behind it can
// change: File System Access API (Chrome / Edge), uploaded files + downloads (Safari / Firefox),
// a URL (demo / dev server), or later a Tauri file-system plugin implementing the same interface.
//
// Paths are relative to the level folder and use '/' (e.g. "level.adofai", "img/a.png").

export interface LevelFolder {
  readonly kind: 'fsa' | 'upload' | 'url';
  readonly name: string;
  /** true: write() changes the user's folder; false: changes stay in memory until downloadChanges() */
  readonly writesToDisk: boolean;
  list(): Promise<Map<string, number>>;            // path -> size in bytes
  read(path: string): Promise<Blob | null>;
  write(path: string, data: Blob | string): Promise<void>;
  /** move a file into a sub-folder (nothing is deleted) */
  move(path: string, toDir: string): Promise<boolean>;
  /** files written but not yet on disk (upload / url folders) */
  changes(): string[];
  downloadChanges?(): Promise<number>;
}

export const BACKUP_DIR = '_vfxedit_backup';
export const UNUSED_DIR = '_vfxedit_unused';
const MAX_DEPTH = 3;

const blobOf = (d: Blob | string) => (typeof d === 'string' ? new Blob([d], { type: 'text/plain;charset=utf-8' }) : d);

// ------------------------------------------------------------------ File System Access API

type DirHandle = any;   // FileSystemDirectoryHandle (types vary between lib.dom versions)

export const hasFsa = () => typeof (globalThis as any).showDirectoryPicker === 'function';

export class FsaFolder implements LevelFolder {
  readonly kind = 'fsa' as const;
  readonly writesToDisk = true;
  readonly name: string;
  root: DirHandle;
  private backedUp = new Set<string>();
  constructor(root: DirHandle) { this.root = root; this.name = root.name; }

  static async pick(): Promise<FsaFolder> {
    const h = await (globalThis as any).showDirectoryPicker({ id: 'adofai-level', mode: 'readwrite' });
    await rememberHandle(h);
    return new FsaFolder(h);
  }
  /** re-open the last folder (asks the browser for permission again) */
  static async reopen(): Promise<FsaFolder | null> {
    const h = await recallHandle();
    if (!h) return null;
    const p = await h.requestPermission?.({ mode: 'readwrite' });
    if (p && p !== 'granted') return null;
    return new FsaFolder(h);
  }

  private async dir(parts: string[], create = false): Promise<DirHandle> {
    let d = this.root;
    for (const p of parts) d = await d.getDirectoryHandle(p, { create });
    return d;
  }
  private split(path: string) { const parts = path.split('/').filter(Boolean); return { dirs: parts.slice(0, -1), file: parts[parts.length - 1] }; }

  async list() {
    const out = new Map<string, number>();
    const walk = async (d: DirHandle, rel: string, depth: number) => {
      for await (const [name, h] of d.entries()) {
        const r = rel ? rel + '/' + name : name;
        if (h.kind === 'directory') { if (depth < MAX_DEPTH && !name.startsWith('_vfxedit') && !name.startsWith('.')) await walk(h, r, depth + 1); }
        else out.set(r, (await h.getFile()).size);
      }
    };
    await walk(this.root, '', 0);
    return out;
  }
  async read(path: string) {
    try {
      const { dirs, file } = this.split(path);
      return await (await (await this.dir(dirs)).getFileHandle(file)).getFile();
    } catch { return null; }
  }
  async write(path: string, data: Blob | string) {
    const { dirs, file } = this.split(path);
    if (!this.backedUp.has(path)) {           // keep the first original
      const old = await this.read(path);
      const bak = await this.read(BACKUP_DIR + '/' + path);
      if (old && !bak) await this.rawWrite([BACKUP_DIR, ...dirs], file, old);
      this.backedUp.add(path);
    }
    await this.rawWrite(dirs, file, blobOf(data));
  }
  private async rawWrite(dirs: string[], file: string, blob: Blob) {
    const fh = await (await this.dir(dirs, true)).getFileHandle(file, { create: true });
    const w = await fh.createWritable();
    await w.write(blob);
    await w.close();
  }
  async move(path: string, toDir: string) {
    const b = await this.read(path);
    if (!b) return false;
    const { dirs, file } = this.split(path);
    await this.rawWrite([toDir, ...dirs], file, b);
    await (await this.dir(dirs)).removeEntry(file);
    return true;
  }
  changes() { return []; }
}

// ------------------------------------------------------------------ in-memory folders (upload / url)

abstract class MemoryFolder implements LevelFolder {
  abstract readonly kind: 'upload' | 'url';
  readonly writesToDisk = false;
  name: string;
  protected overlay = new Map<string, Blob>();
  protected moved = new Map<string, string>();
  constructor(name: string) { this.name = name; }
  protected abstract baseList(): Promise<Map<string, number>>;
  protected abstract baseRead(path: string): Promise<Blob | null>;
  async list() {
    const m = await this.baseList();
    for (const p of this.moved.keys()) m.delete(p);
    for (const [p, b] of this.overlay) m.set(p, b.size);
    return m;
  }
  async read(path: string) {
    if (this.moved.has(path)) return null;
    return this.overlay.get(path) ?? this.baseRead(path);
  }
  async write(path: string, data: Blob | string) { this.overlay.set(path, blobOf(data)); this.moved.delete(path); }
  async move(path: string, toDir: string) { if (!(await this.read(path))) return false; this.moved.set(path, toDir); return true; }
  changes() { return [...this.overlay.keys()]; }
  /** Download the changed files: one file as is, several as a zip that keeps the folder layout. */
  async downloadChanges() {
    const names = this.changes();
    if (!names.length) return 0;
    if (names.length === 1) download(this.overlay.get(names[0])!, names[0].split('/').pop()!);
    else {
      const { zip } = await import('./zip.ts');
      download(await zip(names.map((n) => [n, this.overlay.get(n)!] as [string, Blob])), `${this.name}-changes.zip`);
    }
    return names.length;
  }
}

/** Files from <input type=file webkitdirectory> (works in every browser). */
export class UploadFolder extends MemoryFolder {
  readonly kind = 'upload' as const;
  private files = new Map<string, File>();
  constructor(list: FileList | File[]) {
    const arr = [...list];
    const first = (arr[0] as any)?.webkitRelativePath || '';
    super(first.split('/')[0] || 'level');
    for (const f of arr) {
      const rel = ((f as any).webkitRelativePath || f.name).split('/');
      if (rel.length > 1) rel.shift();          // drop the picked folder's own name
      this.files.set(rel.join('/'), f);
    }
  }
  protected async baseList() { return new Map([...this.files].map(([p, f]) => [p, f.size])); }
  protected async baseRead(path: string) { return this.files.get(path) ?? null; }
}

/** A folder served over HTTP with a directory index (python3 -m http.server, demo hosting). */
export class UrlFolder extends MemoryFolder {
  readonly kind = 'url' as const;
  base: string;
  private index: Map<string, number> | null = null;
  constructor(base: string) {
    const b = new URL(base.endsWith('/') ? base : base + '/', location.href).href;
    super(decodeURIComponent(b.replace(/\/$/, '').split('/').pop() || 'level'));
    this.base = b;
  }
  protected async baseList() {
    if (!this.index) {
      this.index = new Map();
      const walk = async (rel: string, depth: number) => {
        const r = await fetch(this.base + rel);
        if (!r.ok) return;
        const html = await r.text();
        for (const m of html.matchAll(/href="([^"?#]+)"/g)) {
          const name = decodeURIComponent(m[1]);
          if (name.startsWith('/') || name.startsWith('..') || name.includes('://')) continue;
          if (name.endsWith('/')) { if (depth < MAX_DEPTH && !name.startsWith('_vfxedit')) await walk(rel + m[1], depth + 1); }
          else this.index!.set(decodeURIComponent(rel) + name, -1);
        }
      };
      await walk('', 0);
    }
    return new Map(this.index);
  }
  protected async baseRead(path: string) {
    const r = await fetch(this.base + path.split('/').map(encodeURIComponent).join('/'));
    return r.ok ? r.blob() : null;
  }
}

export function download(blob: Blob, name: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

// ------------------------------------------------------------------ last folder handle (IndexedDB)

function idb(): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    const r = indexedDB.open('vfxedit', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function rememberHandle(h: DirHandle) {
  try { const db = await idb(); db.transaction('kv', 'readwrite').objectStore('kv').put(h, 'lastDir'); } catch { /* private mode */ }
}
export async function recallHandle(): Promise<DirHandle | null> {
  try {
    const db = await idb();
    return await new Promise((res) => {
      const r = db.transaction('kv').objectStore('kv').get('lastDir');
      r.onsuccess = () => res(r.result ?? null);
      r.onerror = () => res(null);
    });
  } catch { return null; }
}
