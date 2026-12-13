// Node side of the song analysis: find ffmpeg (Shotcut's copy first, then PATH), decode the level's song to mono
// float PCM, cache the audio features per song file (sha1 of the bytes), write PNG pictures.
// The analysis itself is src/core/audio.ts (pure TypeScript, no packages).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { computeFeatures, AUDIO_VERSION, SR } from '../src/core/audio.ts';
import type { Features } from '../src/core/audio.ts';
import { encodePng } from './png.ts';
import { envNum } from './envnum.ts';

// ------------------------------------------------------------------ ffmpeg

let ffCache: string | null | undefined;
export function ffmpegCandidates(): string[] {
  const c: string[] = [];
  if (process.env.VFX_FFMPEG) c.push(process.env.VFX_FFMPEG);
  if (process.platform === 'win32') {
    for (const root of [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs'), 'C:\\Program Files', 'D:\\Program Files'])
      if (root) c.push(path.join(root, 'Shotcut', 'ffmpeg.exe'));
  } else if (process.platform === 'darwin') c.push('/Applications/Shotcut.app/Contents/MacOS/ffmpeg');
  else c.push('/usr/share/shotcut/ffmpeg', '/opt/shotcut/ffmpeg');
  return [...new Set(c)];
}
/** path of a working ffmpeg, or null. Only a found ffmpeg is remembered (and re-checked), so a long-lived caller
 *  (the MCP server's worker) notices an ffmpeg installed or removed after its first call. */
export function findFfmpeg(): string | null {
  if (ffCache && (ffCache === 'ffmpeg' || fs.existsSync(ffCache))) return ffCache;
  for (const p of ffmpegCandidates()) if (fs.existsSync(p)) return (ffCache = p);
  const r = spawnSync('ffmpeg', ['-hide_banner', '-version'], { windowsHide: true, encoding: 'utf8' });
  return (ffCache = !r.error && r.status === 0 ? 'ffmpeg' : null);
}

export class AudioError extends Error { hint: string; constructor(m: string, hint = '') { super(m); this.hint = hint; } }

/** decode any audio file ffmpeg reads (ogg, mp3, wav, …) at `sr`: the mono mix (L+R)/2 and the two channels
 *  (one channel only when the file itself is mono: BS.1770 counts both channels of a stereo file, even dual-mono) */
/** a stalled ffmpeg (stuck file or drive) is killed after this long, so no caller (the MCP server's 300 s audio
 *  timeout included) leaves an ffmpeg running; VFX_FFMPEG_TIMEOUT_MS overrides it */
const DECODE_TIMEOUT_MS = envNum('VFX_FFMPEG_TIMEOUT_MS', 240_000, 1_000, 3_600_000);   // 1 s … 1 h
export function decodeAudio(file: string, sr = SR): { mono: Float32Array; channels: Float32Array[] } {
  const ff = findFfmpeg();
  if (!ff) throw new AudioError('ffmpeg를 찾지 못했습니다', 'Shotcut을 설치하거나(그 안의 ffmpeg.exe를 씀) ffmpeg를 PATH에 넣으세요. 다른 위치면 환경 변수 VFX_FFMPEG=<ffmpeg 경로>.');
  const r = spawnSync(ff, ['-nostdin', '-hide_banner', '-v', 'info', '-i', file, '-vn', '-map', '0:a:0', '-ac', '2', '-ar', String(sr), '-f', 'f32le', 'pipe:1'],
    { windowsHide: true, maxBuffer: 1 << 30, timeout: DECODE_TIMEOUT_MS });
  if ((r.error as any)?.code === 'ETIMEDOUT') throw new AudioError(`ffmpeg가 ${Math.round(DECODE_TIMEOUT_MS / 1000)}초 안에 곡을 읽지 못해 멈췄습니다: ${path.basename(file)}`, '곡 파일이 있는 드라이브가 응답하는지, 파일이 깨지지 않았는지 확인하세요.');
  if (r.error) throw new AudioError(`ffmpeg 실행 실패: ${r.error.message}`, `ffmpeg 경로: ${ff}`);
  if (r.status !== 0 || !r.stdout?.length) throw new AudioError(`곡 파일을 읽지 못했습니다: ${path.basename(file)}`, String(r.stderr || '').trim().split('\n').slice(-3).join(' ') || 'ogg, mp3, wav 파일인지 확인하세요.');
  const b = r.stdout as Buffer, n = b.length >> 3;
  const L = new Float32Array(n), R = new Float32Array(n), mono = new Float32Array(n);
  for (let i = 0; i < n; i++) { const l = b.readFloatLE(i * 8), q = b.readFloatLE(i * 8 + 4); L[i] = l; R[i] = q; mono[i] = 0.5 * (l + q); }
  const srcMono = /Stream #\d+:\d+[^\n]*Audio:[^\n]*\bmono\b/.test(String(r.stderr || ''));
  return { mono, channels: srcMono ? [mono] : [L, R] };
}

// ------------------------------------------------------------------ feature cache

export function cacheDir(): string {
  return process.env.VFX_AUDIO_CACHE || (process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'vfx-audio-cache') : path.join(os.homedir(), '.cache', 'vfx-audio'));
}
const ARRAYS: [string, 'f32' | 'u8'][] = [['blkMs', 'f32'], ['blkK', 'f32'], ['band0', 'f32'], ['band1', 'f32'], ['band2', 'f32'], ['flux', 'f32'], ['bandFlux0', 'f32'], ['bandFlux1', 'f32'], ['bandFlux2', 'f32'], ['mel', 'u8'], ['fineEnv', 'f32'], ['onT', 'f32'], ['onS', 'f32'], ['onB', 'u8']];
const getArr = (F: any, k: string) => (/^(band|bandFlux)(\d)$/.test(k) ? F[k.replace(/\d$/, '')][+k.slice(-1)] : F[k]);

function serialise(F: Features): Buffer {
  const head: any = { ...F }; const parts: Buffer[] = [], desc: [string, string, number][] = [];
  for (const k of ['blkMs', 'blkK', 'band', 'flux', 'bandFlux', 'mel', 'fineEnv', 'onT', 'onS', 'onB']) delete head[k];
  let off = 0;
  for (const [k, t] of ARRAYS) {
    const a = getArr(F, k) as Float32Array | Uint8Array, buf = Buffer.from(a.buffer, a.byteOffset, a.byteLength);
    const pad = (4 - (buf.length % 4)) % 4;
    parts.push(buf); if (pad) parts.push(Buffer.alloc(pad));
    desc.push([k, t, a.length]); off += buf.length + pad;
  }
  head.arrays = desc;
  const hj = Buffer.from(JSON.stringify(head), 'utf8'), hpad = (4 - ((hj.length + 8) % 4)) % 4;
  const pre = Buffer.alloc(8); pre.write('VFXA', 0, 'ascii'); pre.writeUInt32LE(hj.length + hpad, 4);
  return Buffer.concat([pre, hj, Buffer.alloc(hpad, 32), ...parts]);
}
function deserialise(b: Buffer): Features {
  if (b.toString('ascii', 0, 4) !== 'VFXA') throw new Error('bad cache');
  const hl = b.readUInt32LE(4), head = JSON.parse(b.toString('utf8', 8, 8 + hl));
  let off = 8 + hl;
  const F: any = { ...head, band: [], bandFlux: [] };
  // copy into fresh, aligned buffers
  for (const [k, t, n] of head.arrays as [string, string, number][]) {
    const bytes = t === 'f32' ? n * 4 : n;
    const ab = new ArrayBuffer(bytes); new Uint8Array(ab).set(b.subarray(off, off + bytes));
    const a = t === 'f32' ? new Float32Array(ab) : new Uint8Array(ab);
    const m = /^(band|bandFlux)(\d)$/.exec(k);
    if (m) F[m[1]][+m[2]] = a; else F[k] = a;
    off += bytes + ((4 - (bytes % 4)) % 4);
  }
  delete F.arrays;
  return F as Features;
}

export type Loaded = { F: Features; hash: string; cached: boolean; ms: number; cacheFile: string | null };
/** features of a song file, from the cache when the file's hash matches */
export function loadFeatures(file: string, o: { noCache?: boolean } = {}): Loaded {
  const t0 = performance.now();
  const bytes = fs.readFileSync(file);
  const hash = crypto.createHash('sha1').update(bytes).digest('hex');
  const dir = cacheDir(), cf = path.join(dir, `${hash}-v${AUDIO_VERSION}.bin`);
  if (!o.noCache && fs.existsSync(cf)) {
    try { const F = deserialise(fs.readFileSync(cf)); if (F.version === AUDIO_VERSION) return { F, hash, cached: true, ms: performance.now() - t0, cacheFile: cf }; } catch { /* rebuild */ }
  }
  const d = decodeAudio(file);
  const F = computeFeatures(d.mono, SR, d.channels);
  let saved: string | null = null;
  try { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(cf + '.tmp', serialise(F)); fs.renameSync(cf + '.tmp', cf); saved = cf; } catch { /* cache is optional */ }
  return { F, hash, cached: false, ms: performance.now() - t0, cacheFile: saved };
}

export function writePng(file: string, r: { w: number; h: number; data: Uint8Array }) {
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  fs.writeFileSync(file, encodePng(r.w, r.h, r.data));
}
