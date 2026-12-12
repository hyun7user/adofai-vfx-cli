// Checks on a rendered video (game_render): is the sound in sync with the picture, and which frame shows what.
//   audioLag(ff, mp4, hits)  hits = times (s, video clock) when a tile is hit. The song's rhythm lands on the tiles, so
//                            the audio's onsets (sharp rises in loudness) line up with them when the sound is in sync.
//                            Returns the shift (ms) that lines them up best; about 0 means in sync.
//   frameColors(ff, mp4)     mean RGB of every frame (to find a flash and its frame number)
import { spawn } from 'node:child_process';

function run(exe, args) {
  return new Promise((res) => {
    const p = spawn(exe, args, { windowsHide: true }); const out = []; let err = '';
    p.stdout.on('data', (d) => out.push(d)); p.stderr.on('data', (d) => { if (err.length < 4000) err += d; });
    p.on('error', (e) => res({ code: -1, out: Buffer.alloc(0), err: String(e) }));
    p.on('close', (code) => res({ code, out: Buffer.concat(out), err }));
  });
}

/** onset strength per millisecond (rise of loudness over 10 ms); ss / t read only that part of the file */
export async function onsets(ff, file, { rate = 8000, ss = null, t = null, filter = null } = {}) {
  const r = await run(ff, ['-v', 'error', ...(ss != null ? ['-ss', String(ss)] : []), ...(t != null ? ['-t', String(t)] : []), '-i', file, '-vn',
    ...(filter ? ['-af', filter] : []), '-ac', '1', '-ar', String(rate), '-f', 's16le', '-']);
  if (r.code !== 0) throw new Error('소리 추출 실패: ' + r.err);
  const pcm = new Int16Array(r.out.buffer, r.out.byteOffset, r.out.length >> 1);
  const hop = rate / 1000, win = hop * 5;                       // 1 ms hop, 5 ms window
  const nE = Math.max(0, Math.floor((pcm.length - win) / hop));
  const e = new Float64Array(nE);
  for (let j = 0; j < nE; j++) { let s = 0; const o = j * hop; for (let k = 0; k < win; k++) { const v = pcm[o + k] / 32768; s += v * v; } e[j] = Math.log(1e-7 + s / win); }
  const on = new Float64Array(nE);
  for (let j = 10; j < nE; j++) on[j] = Math.max(0, e[j] - e[j - 10]);
  return on;
}

/** onsets of the video's sound vs tile-hit times (s, video clock): the shift (ms) that lines them up best */
export async function audioLag(ff, mp4, hits, { maxLagMs = 150, ss = null, t = null } = {}) {
  const on = await onsets(ff, mp4, { ss, t });
  const dur = on.length / 1000;
  const used = hits.filter((h) => h > 0.2 && h < dur - 0.2);
  if (used.length < 4) return { lagMs: null, hits: used.length, note: '구간 안의 타일이 너무 적음' };
  const score = (lag) => { let s = 0; for (const h of used) { const c = Math.round(h * 1000 + lag); let m = 0; for (let d = -3; d <= 3; d++) m = Math.max(m, on[c + d] || 0); s += m; } return s / used.length; };
  let best = 0, bestS = -1; const all = [];
  for (let lag = -maxLagMs; lag <= maxLagMs; lag++) { const s = score(lag); all.push(s); if (s > bestS) { bestS = s; best = lag; } }
  const sorted = all.slice().sort((x, y) => x - y), median = sorted[sorted.length >> 1];
  return { lagMs: best, score: +bestS.toFixed(3), scoreAt0: +score(0).toFixed(3), median: +median.toFixed(3), contrast: +(bestS / Math.max(1e-9, median)).toFixed(2), hits: used.length };
}

/** how far (ms) sound b is shifted against sound a: + = b later. Cross-correlation of onset strength, 1 ms steps */
export function shiftMs(a, b, maxLagMs = 300) {
  const n = Math.min(a.length, b.length); let best = 0, bestS = -Infinity, s0 = 0;
  const norm = (x) => { let m = 0; for (let i = 0; i < n; i++) m += x[i]; m /= n; let v = 0; for (let i = 0; i < n; i++) v += (x[i] - m) ** 2; return [m, Math.sqrt(v) || 1]; };
  const [ma, sa] = norm(a), [mb, sb] = norm(b);
  for (let lag = -maxLagMs; lag <= maxLagMs; lag++) {
    let s = 0, c = 0;
    for (let i = Math.max(0, -lag); i < n && i + lag < n; i++) { s += (a[i] - ma) * (b[i + lag] - mb); c++; }
    s /= c ? sa * sb / n * c : 1;
    if (lag === 0) s0 = s;
    if (s > bestS) { bestS = s; best = lag; }
  }
  return { shiftMs: best, corr: +(bestS).toFixed(3), corrAt0: +s0.toFixed(3) };
}

export async function frameColors(ff, mp4) {
  const r = await run(ff, ['-v', 'error', '-i', mp4, '-an', '-vf', 'scale=16:9,format=rgb24', '-f', 'rawvideo', '-']);
  if (r.code !== 0) throw new Error('프레임 읽기 실패: ' + r.err);
  const per = 16 * 9 * 3, out = [];
  for (let i = 0; i + per <= r.out.length; i += per) { let R = 0, G = 0, B = 0; for (let k = 0; k < per; k += 3) { R += r.out[i + k]; G += r.out[i + k + 1]; B += r.out[i + k + 2]; } out.push([R / 144, G / 144, B / 144]); }
  return out;
}
