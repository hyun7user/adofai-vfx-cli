// game_render internals: the mod captures frames of the PACL2 timeline and encodes them with ffmpeg (from Shotcut).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { decodePng, encodePng, sheet } from '../png.mjs';
import { STUDY, IMG, textResult } from '../lib/common.mjs';
import { loadCore } from '../lib/core.mjs';
import { GameError, bridge, needFt, g2e, toGame, where, describe, f3, widthArg } from '../lib/bridge.mjs';

// ---- video render helpers (ffmpeg from Shotcut)
export function findFfmpeg() {
  const cands = [process.env.VFX_FFMPEG,
    'C:/Program Files/Shotcut/ffmpeg.exe', 'C:/Program Files (x86)/Shotcut/ffmpeg.exe',
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs', 'Shotcut', 'ffmpeg.exe'),
    ...(process.env.PATH || '').split(path.delimiter).map((d) => d && path.join(d, 'ffmpeg.exe'))].filter(Boolean);
  return cands.find((c) => { try { return fs.statSync(c).isFile(); } catch { return false; } }) || null;
}
/** run a program (no shell); resolves {code, out: Buffer, err: string}. onLine gets stdout lines (ffmpeg -progress) */
export function runExe(exe, args, opts = {}) {
  return new Promise((res) => {
    const p = spawn(exe, args, { windowsHide: true, cwd: opts.cwd, env: { ...process.env, SVT_LOG: '1' } }); const out = []; let err = '', part = '';
    p.stdout.on('data', (d) => {
      if (!opts.onLine) return out.push(d);
      part += d; let i; while ((i = part.indexOf('\n')) >= 0) { opts.onLine(part.slice(0, i).trim()); part = part.slice(i + 1); }
    });
    p.stderr.on('data', (d) => { if (err.length < 8000) err += d; });
    p.on('error', (e) => res({ code: -1, out: Buffer.alloc(0), err: String(e) }));
    p.on('close', (code) => res({ code, out: Buffer.concat(out), err }));
  });
}
/** split concatenated PNG files (ffmpeg image2pipe) */
export function splitPngs(buf) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]); const out = []; let i = buf.indexOf(sig);
  while (i >= 0) { const j = buf.indexOf(sig, i + 8); out.push(buf.subarray(i, j < 0 ? buf.length : j)); i = j; }
  return out;
}

// codec settings shared by the mod (live encoding) and the 2-pass target encode
const CODEC_DESC = {
  av1: (crf, preset) => `AV1(SVT-AV1 preset ${preset ?? 6}${crf != null ? `, CRF ${crf}` : ''}, 10비트)`,
  h264: (crf, preset) => `H.264(x264 ${preset ?? 'slow'}${crf != null ? `, CRF ${crf}` : ''})`,
  hevc: (crf, preset) => `HEVC(x265 ${preset ?? 'medium'}${crf != null ? `, CRF ${crf}` : ''})`,
};
const CODEC_2PASS = {
  av1: ['-c:v', 'libsvtav1', '-preset', '6', '-pix_fmt', 'yuv420p10le'],
  h264: ['-c:v', 'libx264', '-preset', 'slow', '-pix_fmt', 'yuv420p'],
  hevc: ['-c:v', 'libx265', '-preset', 'medium', '-pix_fmt', 'yuv420p', '-tag:v', 'hvc1', '-x265-params', 'log-level=error'],
};
const DENOISE = { light: 'hqdn3d=2:1.5:3:2.25', strong: 'hqdn3d=6:4.5:9:6.75' };
const RENDER_MODES = {
  lossless: { name: '무손실(보관용)', ext: '.mkv', audio: 'flac', codec: () => 'FFV1(RGB, 무손실) + FLAC 소리, mkv' },
  hq: { name: '고화질', ext: '.mp4', audio: 'aac192', codec: (o) => `${CODEC_DESC.h264(o.crf ?? 18, o.preset ?? 'slow')} + AAC 192k 소리, mp4` },
  share: { name: '공유용', ext: '.mp4', audio: 'aac128', codec: (o) => `${CODEC_DESC[o.codec](o.crf, o.preset)} + AAC 128k 소리, mp4` },
  target: { name: '목표 용량', ext: '.mp4', audio: 'aac', codec: (o) => `${CODEC_DESC[o.codec]()} 2패스, ${o.target_mb} MB 이하 + AAC ${o.akbps}k 소리, mp4` },
};
const SIZE = (b) => (b == null || !isFinite(b) ? '?' : b >= 1e9 ? `${(b / 1e9).toFixed(2)} GB` : b >= 1e6 ? `${(b / 1e6).toFixed(1)} MB` : `${(b / 1e3).toFixed(0)} KB`);
const DUR = (s) => (s >= 90 ? `${Math.floor(s / 60)}분 ${Math.round(s % 60)}초` : `${s.toFixed(1)}초`);
function freeBytes(dir) { try { const s = fs.statfsSync(dir); return s.bavail * s.bsize; } catch { return null; } }

/**
 * Cut the song to the video's span as a file the mod's ffmpeg (or the 2-pass encode) muxes in with -c:a copy.
 * Song-file seconds = editor seconds (the editor clock IS the song file's clock: tile 1 = offset; checked in the game
 * with test_audioclock), so the span is g2e(first frame) .. + frames / fps * pitch, played at the level's pitch
 * (asetrate, like the game's AudioSource.pitch). A start before 0 s of the song becomes leading silence; the end is
 * padded/cut to the video length. kind: flac (the decoded song, no further loss) or AAC at kbps.
 */
async function cutSong(ff, ffprobe, st, m, g0, frames, fps, pitch, kind, kbps, dest) {
  let song = null;
  try {
    const { AdofaiDoc } = await loadCore();
    const d = new AdofaiDoc(await fsp.readFile(st.levelPath, 'utf8'));
    if (d.settings.songFilename) song = path.join(path.dirname(st.levelPath), d.settings.songFilename);
  } catch { }
  if (!song || !fs.existsSync(song)) return { file: null, note: `곡 파일이 없어 소리 없이 만듦 (${song || 'songFilename 없음'})` };
  needFt(m);
  const D = frames / fps, a0 = g2e(m, g0), span = D * pitch;
  const pr = await runExe(ffprobe, ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=sample_rate', '-of', 'csv=p=0', song]);
  const sr = parseInt(String(pr.out).trim(), 10) || 44100;
  const lead = Math.max(0, -a0), start = Math.max(0, a0), take = span - lead;
  const chain = [];
  if (pitch !== 1) chain.push(`asetrate=${Math.round(sr * pitch)}`, `aresample=${sr}`);
  if (lead > 0) chain.push(`adelay=delays=${Math.round(lead / pitch * 1000)}:all=1`);
  chain.push('apad', `atrim=0:${D.toFixed(6)}`, 'asetpts=PTS-STARTPTS');
  const args = ['-y', '-hide_banner', '-loglevel', 'error'];
  if (take > 0) args.push('-ss', start.toFixed(6), '-t', take.toFixed(6), '-i', song);
  else args.push('-f', 'lavfi', '-t', D.toFixed(6), '-i', `anullsrc=r=${sr}:cl=stereo`);
  args.push('-af', chain.join(','), ...(kind === 'flac' ? ['-c:a', 'flac'] : ['-c:a', 'aac', '-b:a', `${kbps}k`]), '-t', D.toFixed(6), dest);
  const r = await runExe(ff, args);
  if (r.code !== 0) { await fsp.rm(dest, { force: true }); return { file: null, note: `곡 자르기 실패, 소리 없이 만듦: ${r.err.trim().slice(0, 300)}` }; }
  return {
    file: dest, bytes: fs.statSync(dest).size,
    note: `소리: ${path.basename(song)} 곡 ${f3(a0)}~${f3(a0 + span)}초${lead > 0 ? ` (앞 ${f3(lead / pitch)}초는 곡 시작 전이라 무음)` : ''}${pitch !== 1 ? `, pitch ${Math.round(pitch * 100)}%로 재생 속도·음높이 바꿈` : ''} · ${kind === 'flac' ? 'FLAC' : `AAC ${kbps}k`}`,
  };
}

/**
 * Size and time estimate: render a few runs of consecutive frames spread over the span with the same settings (real
 * game frames, so noise filters such as Grain count), then scale. Per-packet sizes come from ffprobe.
 * - lossless (FFV1): every frame is a key frame, so size = mean frame size x frames. 5 runs of 36 frames.
 * - hq / share (inter-frame codecs): in a short encode the first ~45 frames after the key frame and the last few come
 *   out smaller than the same frames inside a long encode (encoder warm-up / look-ahead; measured on lossless files of
 *   the same frames). So runs are 96 frames and only frames 48..85 give the mean of ordinary frames; key frames are
 *   counted as one per 250 frames plus the scene cuts the samples showed. 8 runs, because small files vary more with
 *   the picture.
 * When the whole span is no longer than the sample, the sample IS the render: its size is used as it is.
 * sample(path) is called with each run's file before it is deleted (the target mode times its 2-pass encoder on it).
 */
async function estimateRender(ffprobe, base, n, step, g0, q, report, sample) {
  const lossy = q.mode !== 'lossless', run = lossy ? 96 : 36, maxWhole = lossy ? 480 : 180;
  const whole = n <= maxWhole, per = whole ? n : run, c = whole ? 1 : lossy ? 8 : 5;
  const starts = c === 1 ? [0] : Array.from({ length: c }, (_, i) => Math.round(i * (n - per) / (c - 1)));
  const key = [], other = []; let overhead = 0, loop = 0, loopFrames = 0, fixed = 0, extraKeys = 0, sampled = 0, wholeBytes = 0, encTail = 0, encFrames = 0;
  const t0 = Date.now();
  for (let i = 0; i < starts.length; i++) {
    report?.(`용량 추정: 시험 인코딩 ${i + 1}/${starts.length}`);
    const tmp = `${base}.estimate${i}${lossy ? '.mp4' : '.mkv'}`;
    try {
      const s0 = g0 + starts[i] * step;
      const r = await bridge('render', { ...q, game0: s0.toFixed(6), game1: (s0 + per * step).toFixed(6), out: tmp }, 600 + per);
      const pk = await runExe(ffprobe, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'packet=pts,size,flags', '-of', 'csv=p=0', tmp]);
      const rows = String(pk.out).trim().split(/\r?\n/).map((l) => l.split(',')).filter((x) => x.length >= 3)
        .map(([p, z, f]) => ({ p: +p, z: +z, k: f.includes('K') })).sort((x, y) => x.p - y.p);   // display order
      let sum = 0;
      rows.forEach((x, j) => {
        sum += x.z;
        if (x.k) { key.push(x.z); if (j > 0) extraKeys++; }
        else if (!lossy || (j >= 48 && j < per - 10)) other.push(x.z);
      });
      sampled += rows.length;
      const size = fs.statSync(tmp).size;
      overhead = Math.max(overhead, size - sum); wholeBytes += size;
      loop += +r.loopSeconds || 0; loopFrames += Math.max(0, r.frames - 1);
      encTail += +r.encodeWaitSeconds || 0; encFrames += r.frames;
      fixed += Math.max(0, (+r.seconds || 0) - (+r.loopSeconds || 0));
      if (sample && i === 0) await sample(tmp, r.frames);
    } finally { await fsp.rm(tmp, { force: true }); }
  }
  const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
  let video;
  if (whole) video = wholeBytes;
  else if (!lossy) video = mean(key) * n + overhead;
  else {
    const keysN = Math.min(n, Math.ceil(n / 250) + (sampled ? extraKeys / sampled * n : 0));
    video = mean(other) * (n - keysN) + mean(key) * keysN + overhead;
  }
  // a slow encoder (x264 slow on grain) is the bottleneck: the frames it still had to encode after the last capture
  // (encodeWaitSeconds) show it, so time per frame = capture time plus that tail, per frame
  const perFrame = Math.max(loopFrames ? loop / loopFrames : 0.05, encFrames ? (loop + encTail) / encFrames : 0);
  return {
    video, perFrame, seconds: n * perFrame + Math.min(fixed / starts.length, 5) + 2, whole, lossy,
    sampleFrames: sampled, clusters: starts.length, took: (Date.now() - t0) / 1000,
  };
}

/** ctx = {meta, progress(token, progress, total, message)} from the MCP loop */
export async function gameRender(a, st, m, ctx) {
  const text = textResult;
  const ff = findFfmpeg();
  if (!ff) throw new GameError('ffmpeg를 찾지 못했습니다. Shotcut(https://shotcut.org)을 설치하거나, ffmpeg.exe 경로를 환경 변수 VFX_FFMPEG에 넣으세요. 찾은 곳: C:\\Program Files\\Shotcut, %LOCALAPPDATA%\\Programs\\Shotcut, PATH.');
  const ffprobe = path.join(path.dirname(ff), 'ffprobe.exe');
  if (a.from == null || a.to == null) throw new GameError('from, to가 필요합니다(unit 기본 editor).');
  const unit = a.unit || 'editor';
  if (!['editor', 'game', 'beat', 'tile'].includes(unit)) throw new GameError('unit은 editor, game, beat, tile 중 하나');
  const mode = a.mode || 'hq', M = RENDER_MODES[mode];
  if (!M) throw new GameError('mode는 lossless(무손실·보관용), hq(고화질), share(공유용), target(목표 용량) 중 하나');
  const lossy = mode === 'hq' || mode === 'share';
  if (!lossy && (a.crf != null || a.preset != null)) throw new GameError('crf·preset은 고화질(hq)·공유용(share)에서만 씁니다.');
  if ((mode === 'lossless' || mode === 'hq') && a.codec) throw new GameError('codec은 공유용(share)·목표 용량(target)에서만 고릅니다.');
  if (mode === 'lossless' && a.denoise && a.denoise !== 'none') throw new GameError('무손실 모드에는 노이즈 제거(denoise)를 쓸 수 없습니다(화면을 바꾸므로).');
  const codec = mode === 'share' ? a.codec || 'h264' : mode === 'target' ? a.codec || 'hevc' : mode === 'hq' ? 'h264' : 'ffv1';
  // SVT-AV1 2-pass missed badly on grainy frames (a 15 s test clip, aim 9.4 MB -> 47 MB) while x265/x264 hit 99.9%/101.6%
  if (mode === 'target' && codec === 'av1') throw new GameError('목표 용량(target)은 hevc(기본) 또는 h264로 맞춥니다. AV1(SVT-AV1) 2패스는 Grain 같은 노이즈가 있는 화면에서 목표를 크게 넘겨서(10 MB 목표가 45 MB) 쓰지 않습니다. 작은 AV1 파일은 mode="share"로 만드세요.');
  if (!['av1', 'h264', 'hevc', 'ffv1'].includes(codec)) throw new GameError('codec은 av1, h264, hevc 중 하나');
  const denoise = a.denoise || 'none';
  if (!['none', 'light', 'strong'].includes(denoise)) throw new GameError('denoise는 none, light, strong 중 하나');
  if (mode === 'target' && !(+a.target_mb > 0)) throw new GameError('목표 용량(target) 모드에는 target_mb(MB)가 필요합니다. 예: 25');
  let g0 = await toGame(m, unit, a.from), g1 = await toGame(m, unit, a.to);
  if (!(g1 > g0)) throw new GameError('to가 from보다 뒤여야 합니다.');
  const notes = [];
  if (g1 <= 1 / 120) throw new GameError(`구간 전체가 게임 0초 앞입니다(게임 ${f3(g0)}~${f3(g1)}초). 타임라인은 게임 0초(타일 0)부터 그릴 수 있습니다.`);
  if (g0 < 0) { notes.push(`타임라인은 0초 앞으로 갈 수 없어 시작을 게임 0초로 당김(${f3(g0)} → 0)`); g0 = 0; }
  const fps = Math.round(+a.fps || 60);
  if (fps < 1 || fps > 120) throw new GameError('fps는 1~120 (보통 30 또는 60)');
  const w = widthArg(a.width ?? 1920, 1920);
  const pitch = (+m.pitch || 100) / 100, step = pitch / fps;
  const n = Math.max(1, Math.round((g1 - g0) / step));                     // same count the mod computes
  const D = n / fps;
  const base = path.basename(st.levelPath, path.extname(st.levelPath)).replace(/[^\p{L}\p{N}._-]+/gu, '_').slice(0, 40);
  const tag = mode === 'target' ? `target${+a.target_mb}MB_${codec}` : mode === 'share' ? `share_${codec}` : mode;
  const out = path.resolve(a.out || path.join(STUDY, 'work', 'render', `${base}_${unit}${(+a.from).toFixed(2)}-${(+a.to).toFixed(2)}_${w === 'full' ? 'full' : w}p${fps}_${tag}${M.ext}`));
  if (path.extname(out).toLowerCase() !== M.ext) throw new GameError(`${M.name}(mode="${mode}")의 파일은 ${M.ext}여야 합니다: ${out}`);
  await fsp.mkdir(path.dirname(out), { recursive: true });
  const stem = out.slice(0, -M.ext.length);

  // target: split the byte budget (3% safety margin, ~0.5% container) between sound and picture
  let akbps = mode === 'share' ? 128 : 192, vbitrate = null, targetBytes = null;
  if (mode === 'target') {
    targetBytes = +a.target_mb * 1e6;
    const budget = targetBytes * 0.97 * 0.995 * 8;
    akbps = 128;
    for (const k of [128, 96, 64]) { akbps = k; if (a.audio === false || (budget - k * 1000 * D) / D >= 400e3) break; }
    vbitrate = Math.floor((budget - (a.audio === false ? 0 : akbps * 1000 * D)) / D);
    if (vbitrate < 50e3) throw new GameError(`목표 ${a.target_mb} MB는 ${D.toFixed(1)}초 영상에 너무 작습니다(영상에 ${Math.round(vbitrate / 1000)} kbps). 구간을 줄이거나 목표를 키우세요.`);
  }
  const opts = { codec, crf: a.crf ?? (mode === 'hq' ? 18 : codec === 'av1' ? 32 : codec === 'hevc' ? 24 : 23), preset: a.preset, target_mb: a.target_mb, akbps };
  // what the mod encodes live: target captures losslessly first and encodes in two passes afterwards
  const q = { fps, width: w === 'full' ? 'full' : w, ffmpeg: ff, mode: mode === 'target' ? 'lossless' : mode,
    ...(lossy ? { codec, crf: opts.crf, ...(a.preset ? { preset: a.preset } : {}), denoise } : {}) };

  const token = ctx?.meta?.progressToken;
  const say = (msg, p = 0, total = 1) => { if (token != null && ctx?.progress) ctx.progress(token, p, total, msg); };
  const audioKind = mode === 'lossless' ? 'flac' : 'aac';
  const tmpAudio = `${stem}.audio${audioKind === 'flac' ? '.flac' : '.m4a'}`;
  const inter = `${stem}.intermediate.mkv`, passlog = `${stem}.2pass`;
  let song = { file: null, note: '오디오 없음(audio=false)' };
  const cleanup = async () => {
    for (const f of [song.file, inter, `${passlog}-0.log`, `${passlog}-0.log.mbtree`, `${passlog}-0.log.cutree`, `${passlog}-0.log.temp`, `${passlog}-0.log.mbtree.temp`]) if (f) await fsp.rm(f, { force: true });
  };
  try {
    // 1. the cut song (exact size), 2. test-encode samples of the span -> estimate, 3. disk check
    if (a.audio !== false) song = await cutSong(ff, ffprobe, st, m, g0, n, fps, pitch, audioKind, akbps, tmpAudio);
    // (_free_bytes: test-only stand-in for the free disk space, honoured only when the server runs with VFX_TEST=1)
    const free0 = process.env.VFX_TEST === '1' && a._free_bytes != null ? +a._free_bytes : freeBytes(path.dirname(out));
    let encPerFrame = 0;   // target: seconds per frame for the two passes, timed on the first sample
    const est = await estimateRender(ffprobe, stem, n, step, g0, q, (msg) => say(msg), mode !== 'target' ? null : async (file, frames) => {
      const t0 = Date.now(), vf = DENOISE[denoise] ? ['-vf', DENOISE[denoise]] : [];
      for (const pass of [1, 2]) await runExe(ff, ['-v', 'error', '-y', '-i', file, ...vf, ...CODEC_2PASS[codec], '-b:v', String(vbitrate), '-pass', String(pass), '-passlogfile', `${passlog}-est`, '-an', '-f', pass === 1 ? 'null' : 'mp4', pass === 1 ? '-' : `${passlog}-est.mp4`]);
      encPerFrame = (Date.now() - t0) / 1000 / Math.max(1, frames);
      for (const f of [`${passlog}-est.mp4`, `${passlog}-est-0.log`, `${passlog}-est-0.log.mbtree`, `${passlog}-est-0.log.cutree`]) await fsp.rm(f, { force: true });
    });
    const final = mode === 'target' ? targetBytes * 0.97 : est.video + (song.bytes || 0);   // expected final file
    const seconds = est.seconds + (mode === 'target' ? n * encPerFrame + 3 : 0);
    const need = final + (song.bytes || 0) + (mode === 'target' ? est.video : 0);   // + the cut song, + the lossless intermediate
    const tooBig = free0 != null && need > free0 * 0.8;
    const err = mode === 'target' ? '' : est.whole ? '' : est.lossy ? ' (압축 모드는 그림에 따라 ±20% 정도 어긋날 수 있음)' : '';
    const estLines = [
      `모드: ${M.name} (${M.codec(opts)}${denoise !== 'none' ? `, 노이즈 제거 ${denoise}` : ''})`,
      `구간: ${describe(where(m, g0))} → ${describe(where(m, g0 + n * step))}`,
      `영상 ${D.toFixed(3)}초 · ${n}프레임 · ${fps} fps · 가로 ${w === 'full' ? '게임 창 크기' : w}`,
      mode === 'target'
        ? `예상 용량 ${SIZE(final)} (목표 ${a.target_mb} MB의 97%: 영상 ${(vbitrate / 1e6).toFixed(2)} Mbps 2패스${song.bytes ? `, 소리 AAC ${akbps}k ${SIZE(song.bytes)}` : ''}) · 예상 시간 ${DUR(seconds)} (찍기 ${DUR(est.seconds)} + 2패스 인코딩 ${DUR(n * encPerFrame)}) · 작업 중 무손실 중간 파일 약 ${SIZE(est.video)}`
        : `예상 용량 ${SIZE(final)}${err} (영상 ${SIZE(est.video)} ≈ ${(est.video * 8 / D / 1e6).toFixed(est.video * 8 / D < 10e6 ? 2 : 0)} Mbps${song.bytes ? `, 소리 ${SIZE(song.bytes)}` : ''}) · 예상 시간 ${DUR(seconds)} (프레임당 ${(est.perFrame * 1000).toFixed(0)}ms)`,
      `남은 디스크 ${SIZE(free0)} (${path.parse(out).root}) · 필요한 공간 ${SIZE(need)}은 그 ${free0 ? ((need / free0) * 100).toFixed(1) : '?'}%`,
      est.whole ? `추정 방법: 구간이 짧아 전체(${est.sampleFrames}프레임)를 같은 설정으로 시험 인코딩해 잼 (${est.took.toFixed(1)}초)`
        : `추정 방법: 구간 ${est.clusters}곳에서 연속 ${Math.round(est.sampleFrames / est.clusters)}프레임씩(${est.sampleFrames}프레임) 실제로 찍어 ${mode === 'target' ? '무손실로 인코딩하고 2패스 속도를 잼' : '같은 설정으로 인코딩해 잼'} (${est.took.toFixed(1)}초)`,
    ];
    if (tooBig) estLines.push(`경고: 필요한 공간(${SIZE(need)})이 남은 디스크의 80%(${SIZE(free0 * 0.8)})를 넘습니다.${mode === 'lossless' || mode === 'hq' ? ' 공유용(mode="share")이면 훨씬 작습니다.' : ''}`);
    if (a.estimate) return text(['추정만 했습니다(렌더하지 않음).', ...estLines, ...notes].join('\n'));
    if (tooBig && !a.force) throw new GameError(`${estLines.join('\n')}\n렌더하지 않았습니다. 그래도 하려면 force=true, 아니면 구간·가로 크기를 줄이거나 다른 디스크(out)를 고르세요.`);

    // 4. render; progress shows bytes written so far against the estimate
    let polling = true;
    const poll = (async () => {
      while (polling) {
        await new Promise((r) => setTimeout(r, 2000));
        if (!polling) break;
        try { const s = await bridge('status'); if (s.render) say(`${mode === 'target' ? '찍기(무손실 중간 파일) ' : ''}${s.render.frame}/${s.render.frames}프레임 · ${s.render.fps} fps · 남은 약 ${Math.round(s.render.eta)}초 · 현재 ${SIZE(s.render.bytes)} / 예상 ${SIZE(mode === 'target' ? est.video : final)}`, s.render.frame, s.render.frames); } catch { }
      }
    })();
    const check = mode === 'lossless' ? [...new Set([0, Math.floor(n / 2), n - 1])] : [];
    let r;
    const t0 = Date.now();
    try {
      r = await bridge('render', { ...q, game0: g0.toFixed(6), game1: g1.toFixed(6), out: mode === 'target' ? inter : out,
        ...(song.file && mode !== 'target' ? { audio: song.file } : {}), ...(check.length ? { dump: check.join(',') } : {}) },
        Math.min(6 * 3600, 600 + n * 0.6));
    } finally { polling = false; await poll; }
    if (r.frames !== n) notes.push(`주의: 모드가 찍은 프레임 ${r.frames}개 ≠ 계산한 ${n}개 (소리 길이는 ${n}프레임 기준)`);

    // 4b. target: two passes from the lossless intermediate, sound muxed in on the second
    let passSecs = 0;
    if (mode === 'target') {
      const tp = Date.now(), vf = DENOISE[denoise] ? ['-vf', DENOISE[denoise]] : [];
      const encode = async (pass, rate, label) => {
        const args = ['-v', 'error', '-y', '-progress', 'pipe:1', '-nostats', '-i', inter];
        if (pass === 2 && song.file) args.push('-i', song.file, '-map', '0:v', '-map', '1:a', '-c:a', 'copy');
        args.push(...vf, ...CODEC_2PASS[codec], '-b:v', String(rate), '-pass', String(pass), '-passlogfile', passlog);
        if (pass === 1) args.push('-an', '-f', 'null', '-'); else args.push('-movflags', '+faststart', out);
        const e = await runExe(ff, args, { onLine: (l) => { const mm = /^frame=(\d+)/.exec(l); if (mm) say(`${label}: ${mm[1]}/${n}프레임`, (pass - 1) * n + +mm[1], 2 * n); } });
        if (e.code !== 0) throw new GameError(`${label} 실패: ${e.err.trim().slice(0, 400)}`);
      };
      await encode(1, vbitrate, '2패스 인코딩 1/2');
      await encode(2, vbitrate, '2패스 인코딩 2/2');
      // safety net: if the file still came out over the limit, redo the second pass once, lower by the overshoot
      const got = fs.statSync(out).size;
      if (got > targetBytes) {
        const rate2 = Math.floor(vbitrate * (targetBytes * 0.95 - (song.bytes || 0)) / Math.max(1, got - (song.bytes || 0)));
        notes.push(`첫 결과 ${SIZE(got)}가 목표를 넘어 영상 비트레이트를 ${(vbitrate / 1e6).toFixed(2)} → ${(rate2 / 1e6).toFixed(2)} Mbps로 낮춰 2패스를 다시 함`);
        await encode(2, rate2, '2패스 다시 인코딩');
      }
      passSecs = (Date.now() - tp) / 1000;
    }
    const bytes = fs.statSync(out).size;
    const totalSecs = (Date.now() - t0) / 1000;

    // 5. checks: frame count (packets; no decoding of gigabytes), lossless pixel check, thumbnails
    const pv = await runExe(ffprobe, ['-v', 'error', '-count_packets', '-select_streams', 'v:0', '-show_entries', 'stream=nb_read_packets,width,height,codec_name,pix_fmt', '-of', 'json', out]);
    let probe = {}; try { probe = JSON.parse(String(pv.out)); } catch { }
    const vs = probe.streams?.[0] || {}, readFrames = +vs.nb_read_packets;
    const frameCheck = readFrames === r.frames ? `파일 프레임 ${readFrames}개 = 찍은 프레임 (빠짐·중복 없음)` : `주의: 파일 프레임 ${readFrames}개 ≠ 찍은 프레임 ${r.frames}개`;
    let pixelCheck = null;
    if (check.length) {
      await new Promise((res) => setTimeout(res, 300));                    // the mod writes the dumps on a worker thread
      const res = [];
      for (const k of check) {
        const raw = `${out}.frame${k}.rgb`;
        try {
          const want = await fsp.readFile(raw);
          const got = await runExe(ff, ['-v', 'error', '-ss', Math.max(0, (k - 0.25) / fps).toFixed(6), '-i', out, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']);
          let diff = 0; const len = Math.min(want.length, got.out.length);
          for (let i = 0; i < len; i++) if (want[i] !== got.out[i]) diff++;
          res.push({ k, ok: want.length === got.out.length && diff === 0, diff, len: want.length });
        } catch (e) { res.push({ k, ok: false, err: String(e?.message || e) }); }
        finally { await fsp.rm(raw, { force: true }); }
      }
      pixelCheck = res.every((x) => x.ok)
        ? `무손실 확인: 프레임 ${check.join(', ')}의 찍은 원본과 영상에서 다시 읽은 픽셀이 모두 같음(바이트 차이 0)`
        : `주의: 무손실 검사 실패 — ${res.map((x) => `프레임 ${x.k}: ${x.err || `다른 바이트 ${x.diff}/${x.len}`}`).join(', ')}`;
    }
    const extra = [];
    const nt = Math.max(0, Math.min(16, a.thumbs == null ? 8 : Math.round(+a.thumbs)));
    if (nt > 0) {
      const idx = [...new Set(Array.from({ length: nt }, (_, i) => Math.round(i * (r.frames - 1) / Math.max(1, nt - 1))))];
      // one ffmpeg per thumbnail; -ss takes the first frame at or after the time, so aim a quarter frame early
      const got = await Promise.all(idx.map((k) => runExe(ff, ['-v', 'error', '-ss', Math.max(0, (k - 0.25) / fps).toFixed(6), '-i', out, '-frames:v', '1', '-vf', 'scale=320:-2', '-pix_fmt', 'rgb24', '-f', 'image2pipe', '-vcodec', 'png', '-'])
        .then((th) => { const b = splitPngs(th.out)[0]; return b ? decodePng(b) : null; })));
      const keep = idx.filter((_, i) => got[i]); const pngs = got.filter(Boolean);
      if (pngs.length) {
        const tags = pngs.map((_, i) => { const k = keep[i]; const x = where(m, r.game0 + k * r.step); return `F${k} ${(k / fps).toFixed(2)}S  E ${f3(x.editor)}  T ${x.tile}`; });
        extra.push(IMG(encodePng(sheet(pngs, tags, { cellW: 320, cols: 4 }))));
      }
    }
    const lines = [
      `영상: ${out}`,
      `모드: ${M.name} (${M.codec(opts)}${denoise !== 'none' ? `, 노이즈 제거 ${denoise}` : ''}${vs.codec_name ? ` · ${vs.codec_name} ${vs.pix_fmt}` : ''})`,
      mode === 'target'
        ? `최종 용량 ${SIZE(bytes)} (목표 ${a.target_mb} MB의 ${(bytes / targetBytes * 100).toFixed(1)}%${bytes > targetBytes ? ' — 주의: 목표를 넘음' : ''}) · ${(bytes * 8 / D / 1e6).toFixed(2)} Mbps · 남은 디스크 ${SIZE(freeBytes(path.dirname(out)))}`
        : `최종 용량 ${SIZE(bytes)} (예상 ${SIZE(final)}, 실제/예상 ${(bytes / final * 100).toFixed(0)}%) · ${(bytes * 8 / D / 1e6).toFixed(bytes * 8 / D < 10e6 ? 2 : 0)} Mbps · 남은 디스크 ${SIZE(freeBytes(path.dirname(out)))}`,
      `길이 ${D.toFixed(3)}초 · ${r.frames}프레임 · ${fps} fps · ${vs.width || r.width}×${vs.height || r.height}${r.superSize > 1 ? ` (게임이 ${r.superSize}배로 그린 뒤 줄임)` : ''}`,
      `구간: ${describe(where(m, r.game0))} → ${describe(where(m, r.gameEnd))}`,
      `걸린 시간 ${totalSecs.toFixed(1)}초 + 추정 ${est.took.toFixed(1)}초 (예상 ${DUR(seconds)}; 찍기 ${(+r.seconds).toFixed(1)}초 = ${(+r.renderFps).toFixed(1)} 프레임/초${passSecs ? `, 2패스 인코딩 ${passSecs.toFixed(1)}초` : `, 마지막 인코딩 대기 ${(+r.encodeWaitSeconds).toFixed(1)}초`}) · 곡 전체는 곡 길이 × ${(totalSecs / D).toFixed(1)} 정도`,
      song.note, frameCheck, ...(pixelCheck ? [pixelCheck] : []),
      r.unconfirmed ? `주의: ${r.unconfirmed}프레임은 PACL2가 그 시각을 다 그렸는지 확인하지 못하고 찍음` : `모든 프레임에서 PACL2가 그 시각을 그린 것을 확인함 (최대 오차 ${r.maxDrawErrMs}ms)`,
      ...(tooBig ? ['force=true로 디스크 80% 경고를 넘기고 렌더함'] : []),
      ...notes,
      '한계: 행성 없음, 트랙 등장·사라짐은 근사, 파티클 등 실시간으로 흐르는 효과는 어색할 수 있음.',
    ];
    return text(lines.join('\n'), extra);
  } finally {
    await cleanup();
  }
}
