// Edit history of one level on disk, for `vfx history / undo / redo`. Every write the CLI makes to a level
// (add, set, rm, mv, settings, deco …, optimize, apply) becomes one entry: a line patch of the level text
// (core/history.ts) plus, for files the edit wrote next to the level (optimize's PNGs), their old and new bytes.
//
//   <level folder>/_vfxedit_backup/history/<level file name>/
//     index.json          entries [{ id, time, cmd, what, before, after, … }] and `cursor` (= entries applied)
//     <id>.json.gz        the patch (or both texts when the diff is too big) and the side files
//
// `before` / `after` are SHA-1 hashes of the level file. Undo needs the file to be exactly `after` of the entry
// it undoes, redo exactly `before`: if the game or the editor saved the level in between, the hashes differ and
// we say so instead of patching blindly. Limits: newest MAX_ENTRIES entries and MAX_BYTES of patch files;
// older entries are dropped (the very first original stays in _vfxedit_backup/<file> as before).
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { diff, invert, apply, patchSize } from '../src/core/history.ts';
import type { Patch } from '../src/core/history.ts';
import { BACKUP_DIR } from '../src/io/folder.ts';
import { envNum } from './envnum.ts';

export const MAX_ENTRIES = envNum('VFX_HISTORY_MAX', 100, 1, 10_000, true);                     // entries
export const MAX_BYTES = envNum('VFX_HISTORY_BYTES', 32 * (1 << 20), 1 << 20, 1 << 30, true);  // 1 MiB … 1 GiB

export type SideFile = { path: string; before: string | null; after: string | null };   // base64, null = absent
export type Entry = {
  id: string; time: string; cmd: string; what: string;
  before: string | null; after: string;       // level hashes (before null: the level did not exist)
  bytes: number;                              // size of the stored patch file
  kind: 'patch' | 'full';
  lines: [number, number];                    // lines removed / added (for the list)
  files: string[];                            // side files the entry also restores
  external?: boolean;                         // the level had been changed outside vfx before this edit
};
export type Index = { version: 1; file: string; cursor: number; entries: Entry[] };
type Body = { level: { kind: 'patch'; patch: Patch } | { kind: 'full'; before: string | null; after: string }; files: SideFile[] };

export const sha1 = (b: Uint8Array | string) => crypto.createHash('sha1').update(b).digest('hex');
const dec = new TextDecoder('utf-8', { ignoreBOM: true });
const text = (b: Uint8Array) => dec.decode(b);

export class History {
  level: string; dir: string; ixPath: string;
  constructor(levelFile: string) {
    this.level = path.resolve(levelFile);
    this.dir = path.join(path.dirname(this.level), BACKUP_DIR, 'history', path.basename(this.level));
    this.ixPath = path.join(this.dir, 'index.json');
  }
  load(): Index {
    try {
      const ix = JSON.parse(fs.readFileSync(this.ixPath, 'utf8'));
      if (ix?.version === 1 && Array.isArray(ix.entries)) return ix;
    } catch { /* none yet / unreadable: start over */ }
    return { version: 1, file: path.basename(this.level), cursor: 0, entries: [] };
  }
  save(ix: Index) {
    fs.mkdirSync(this.dir, { recursive: true });
    const tmp = this.ixPath + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(ix, null, 1));
    fs.renameSync(tmp, this.ixPath);
  }
  body(e: Entry): Body { return JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(this.dir, e.id + '.json.gz'))).toString('utf8')); }
  /** hash of the level file now (null if it does not exist) */
  current(): string | null { try { return sha1(fs.readFileSync(this.level)); } catch { return null; } }

  /** Record one edit. `before` = level bytes before the write (null: new file), `after` = what was written.
   *  `files` = side files written by the same edit, with their bytes before (null: did not exist). */
  record(cmd: string, what: string, before: Uint8Array | null, after: Uint8Array | string, files: { path: string; before: Uint8Array | null; after: Uint8Array }[] = []): Entry {
    const ix = this.load();
    const aBytes = typeof after === 'string' ? new TextEncoder().encode(after) : after;
    const hb = before ? sha1(before) : null, ha = sha1(aBytes);
    const last = ix.entries[ix.cursor - 1];
    // anything after the cursor was undone; a new edit replaces it (like any editor)
    for (const e of ix.entries.splice(ix.cursor)) this.drop(e);
    const tb = before ? text(before) : '', ta = text(aBytes);
    const p = before ? diff(tb, ta) : null;
    const level: Body['level'] = p && patchSize(p) < Math.max(4096, ta.length * 0.6) ? { kind: 'patch', patch: p } : { kind: 'full', before: before ? tb : null, after: ta };
    const body: Body = { level, files: files.map((f) => ({ path: f.path, before: f.before ? Buffer.from(f.before).toString('base64') : null, after: Buffer.from(f.after).toString('base64') })) };
    const id = 'h' + sha1(`${Date.now()}|${process.pid}|${cmd}|${ha}|${Math.random()}`).slice(0, 7);
    const gz = zlib.gzipSync(JSON.stringify(body), { level: 9 });
    fs.mkdirSync(this.dir, { recursive: true });
    fs.writeFileSync(path.join(this.dir, id + '.json.gz'), gz);
    const nl = level.kind === 'patch' ? [level.patch.reduce((s, h) => s + h.del.length, 0), level.patch.reduce((s, h) => s + h.add.length, 0)] as [number, number] : [0, 0] as [number, number];
    const e: Entry = { id, time: new Date().toISOString(), cmd, what, before: hb, after: ha, bytes: gz.length, kind: level.kind, lines: nl, files: files.map((f) => f.path) };
    if (last && hb !== last.after) e.external = true;
    ix.entries.push(e); ix.cursor = ix.entries.length;
    this.prune(ix);
    this.save(ix);
    return e;
  }
  drop(e: Entry) { try { fs.rmSync(path.join(this.dir, e.id + '.json.gz')); } catch { /* already gone */ } }
  prune(ix: Index) {
    let total = ix.entries.reduce((s, e) => s + e.bytes, 0);
    while (ix.entries.length > 1 && (ix.entries.length > MAX_ENTRIES || total > MAX_BYTES)) {
      const e = ix.entries.shift()!; total -= e.bytes; this.drop(e); ix.cursor = Math.max(0, ix.cursor - 1);
    }
  }

  /** The level text and side files one step back (undo) or forward (redo) from `cur`. Throws a Step error. */
  step(e: Entry, dir: 'undo' | 'redo', curBytes: Uint8Array | null, force: boolean): { level: Uint8Array | null; files: { path: string; data: Uint8Array | null; current: Buffer | null; changed: boolean }[]; fuzzy: boolean } {
    const want = dir === 'undo' ? e.after : e.before, got = curBytes ? sha1(curBytes) : null;
    const b = this.body(e);
    const mismatch = got !== want;
    if (mismatch && !force) throw new StepError('changed', want, got);
    let level: Uint8Array | null, fuzzy = false;
    if (b.level.kind === 'full') {
      // a whole-text entry cannot be merged with changes made outside: writing it would drop them
      if (mismatch) throw new StepError('conflict', want, got, '이 기록은 차이가 너무 커서 텍스트를 통째로 담았기 때문에, 바깥에서 바뀐 내용과 합칠 수 없음');
      const t = dir === 'undo' ? b.level.before : b.level.after;
      level = t === null ? null : new TextEncoder().encode(t);
    } else {
      const p = dir === 'undo' ? invert(b.level.patch) : b.level.patch;
      const cur = curBytes ? text(curBytes) : '';
      let r = apply(cur, p, false);
      if (!r.ok && mismatch) { r = apply(cur, p, true); fuzzy = true; }
      if (!r.ok) throw new StepError('conflict', want, got, `${r.reason} (패치 ${r.hunk + 1}번째, ${r.at + 1}줄)`);
      level = new TextEncoder().encode(r.text);
    }
    // side files (optimize's images) must also be as this entry left them; otherwise refuse, or with --force keep a copy
    const dirn = path.dirname(this.level), changedFiles: string[] = [];
    const files = b.files.map((f) => {
      const want = dir === 'undo' ? f.after : f.before, s = dir === 'undo' ? f.before : f.after;
      let cur: Buffer | null = null; try { cur = fs.readFileSync(path.join(dirn, ...f.path.split('/'))); } catch { /* absent */ }
      const same = want === null ? cur === null : cur !== null && cur.equals(Buffer.from(want, 'base64'));
      if (!same) changedFiles.push(f.path);
      return { path: f.path, data: s === null ? null : new Uint8Array(Buffer.from(s, 'base64')), current: cur, changed: !same };
    });
    if (changedFiles.length && !force) throw new StepError('files', null, null, changedFiles.slice(0, 5).join(', ') + (changedFiles.length > 5 ? ` 외 ${changedFiles.length - 5}개` : ''));
    return { level, files, fuzzy: fuzzy || mismatch };
  }
  /** keep a copy of a level the user changed outside vfx before we overwrite it (undo/redo --force) */
  keepExternal(bytes: Uint8Array, name = path.basename(this.level)): string {
    fs.mkdirSync(this.dir, { recursive: true });
    const n = `external-${new Date().toISOString().replace(/[:.]/g, '-')}-${name.replace(/[\\/]/g, '_')}`;
    fs.writeFileSync(path.join(this.dir, n), bytes);
    return path.join(BACKUP_DIR, 'history', path.basename(this.level), n).split(path.sep).join('/');
  }
}

export class StepError extends Error {
  kind: 'changed' | 'conflict' | 'files'; want: string | null; got: string | null;
  constructor(kind: 'changed' | 'conflict' | 'files', want: string | null, got: string | null, msg = '') { super(msg || kind); this.kind = kind; this.want = want; this.got = got; }
}
