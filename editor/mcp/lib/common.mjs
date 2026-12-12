// Shared pieces of the MCP server: paths, argument helpers, schema pieces, per-call temp files, a serial queue.
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const EDITOR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const STUDY = path.resolve(EDITOR, '..');
export const VFX = path.join(EDITOR, 'cli', 'vfx.ts');
export const log = (...a) => process.stderr.write('[vfx-mcp] ' + a.join(' ') + '\n');

// ---- tool arguments -> vfx arguments
export const lvl = (a) => { if (!a?.level) throw new Error('level(레벨 .adofai 파일 경로)이 필요합니다'); return path.resolve(String(a.level)); };
export const flag = (on, name) => (on ? [`--${name}`] : []);
export const opt = (v, name) => (v === undefined || v === null || v === '' ? [] : [`--${name}`, String(v)]);
export const val = (v) => (typeof v === 'string' ? v : JSON.stringify(v));
/** {set, add, unset} -> key=value, key+=d (key-=|d| for negative numbers), -key */
export function pairs(a) {
  const out = Object.entries(a.set || {}).map(([k, v]) => `${k}=${val(v)}`);
  for (const [k, v] of Object.entries(a.add || {})) out.push(typeof v === 'number' && v < 0 ? `${k}-=${-v}` : `${k}+=${val(v)}`);
  for (const k of a.unset || []) out.push('-' + k);
  return out;
}

// ---- schema pieces shared by several tools
export const LEVEL = { type: 'string', description: '레벨 .adofai 파일의 절대 경로' };
export const DRY = { type: 'boolean', description: '저장하지 않고 결과만 보기' };
export const FORCE = { type: 'boolean', description: '검증 오류·모르는 필드가 있어도 저장 (이유가 있을 때만)' };

// ---- results
export const IMG = (buf) => ({ type: 'image', data: Buffer.isBuffer(buf) ? buf.toString('base64') : buf, mimeType: 'image/png' });
export const textResult = (t, extra = []) => ({ content: [{ type: 'text', text: t }, ...extra] });

/** run async jobs one after another (each job starts when the previous one settled) */
export function serialQueue() {
  let tail = Promise.resolve();
  return (fn) => {
    const p = tail.then(fn);
    tail = p.catch(() => {});
    return p;
  };
}

/**
 * Temp files that belong to ONE call: fn(tmp) gets tmp.json(obj) / tmp.text(str), each returning a new file path in
 * the OS temp folder. Only this scope's files are removed when fn settles (concurrent calls never delete each
 * other's files).
 */
export async function tempScope(fn) {
  const mine = [];
  const make = async (ext, data) => {
    const f = path.join(os.tmpdir(), `vfx-mcp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}${ext}`);
    mine.push(f);
    await fsp.writeFile(f, data);
    return f;
  };
  const tmp = { json: (obj) => make('.json', JSON.stringify(obj)), text: (str) => make('.txt', String(str)) };
  try { return await fn(tmp); }
  finally { await Promise.all(mine.map((f) => fsp.rm(f, { force: true }).catch(() => {}))); }
}
