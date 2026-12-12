// Merge and side-by-side tools:
//   vfx_merge          `vfx merge` (draft range -> base level through one vfx batch: dry run, validation, backup, history)
//   game_compare_clips the same beat range rendered in the game for each level (game_render, one after another with game_open),
//                      numbered + labelled (PNG overlay, the Shotcut ffmpeg has no drawtext), stacked into one mp4 (hstack /
//                      xstack grid) + a frame-strip grid PNG (rows = levels, columns = the same moments).
// composeClips() / stripGrid() need only ffmpeg (no game): editor/mcp/test-compare.mjs tests them on small fake videos.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { LEVEL, DRY, FORCE, lvl, flag, opt, STUDY, IMG, textResult } from '../lib/common.mjs';
import { runVfx } from '../lib/vfx-runner.mjs';
import { GameError, bridge, status, editorState, samePath, f3 } from '../lib/bridge.mjs';
import { encodePng, decodePng, blank, label, sheet } from '../png.mjs';
import { gameRender, findFfmpeg, runExe, splitPngs } from './game-render.mjs';

const even = (x) => Math.max(2, Math.round(x / 2) * 2);
/** label text the PNG font can draw (digits, A-Z, a few signs); anything else becomes '?' in label() */
const asciiLabel = (s) => String(s ?? '').normalize('NFKD').replace(/[^\x20-\x7e]/g, '?').slice(0, 40);

async function probeDuration(ffprobe, file) {
  const r = await runExe(ffprobe, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]);
  return parseFloat(String(r.out).trim()) || 0;
}
async function hasAudio(ffprobe, file) {
  const r = await runExe(ffprobe, ['-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=index', '-of', 'csv=p=0', file]);
  return String(r.out).trim().length > 0;
}
/** grid size for n cells: one row up to 3, else near-square */
export function gridOf(n, layout) {
  if (layout === 'row' || (layout !== 'grid' && n <= 3)) return { cols: n, rows: 1 };
  const cols = Math.ceil(Math.sqrt(n));
  return { cols, rows: Math.ceil(n / cols) };
}

/**
 * Stack clips into one mp4: each clip scaled (letterboxed) to cellW x cellH, a "<n> <label>" PNG laid over its top-left,
 * hstack for one row, xstack (fill black) for a grid; sound from the first clip that has any. Returns {out, cols, rows, w, h}.
 */
export async function composeClips({ ff, clips, labels = [], out, layout = 'auto', cellW = 640, crf = 20, preset = 'veryfast' }) {
  if (!ff) throw new GameError('ffmpeg가 없습니다');
  if (!clips?.length) throw new GameError('합칠 조각이 없습니다');
  const ffprobe = path.join(path.dirname(ff), path.basename(ff).replace(/ffmpeg/i, 'ffprobe'));
  const n = clips.length, W = even(cellW), H = even(cellW * 9 / 16), { cols, rows } = gridOf(n, layout);
  const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'vfx-compare-'));
  try {
    const pngs = [];
    for (let i = 0; i < n; i++) {
      const text = `${i + 1}${labels[i] ? ' ' + asciiLabel(labels[i]) : ''}`, s = W >= 480 ? 3 : 2;
      const img = blank(Math.min(W, text.length * 6 * s + 2 * s + 4), 7 * s + 2 * s + 4, 0);
      label(img, text, 0, 0, s);
      const f = path.join(tmp, `label${i}.png`); await fsp.writeFile(f, encodePng(img)); pngs.push(f);
    }
    let audioIdx = -1;
    for (let i = 0; i < n && audioIdx < 0; i++) if (await hasAudio(ffprobe, clips[i])) audioIdx = i;
    const args = ['-y', '-hide_banner', '-loglevel', 'error'];
    for (const c of clips) args.push('-i', c);
    for (const p of pngs) args.push('-i', p);
    const fc = [];
    for (let i = 0; i < n; i++) {
      fc.push(`[${i}:v]scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30,format=yuv420p,setpts=PTS-STARTPTS[s${i}]`);
      fc.push(`[s${i}][${n + i}:v]overlay=8:8:eof_action=repeat[o${i}]`);
    }
    const ins = clips.map((_, i) => `[o${i}]`).join('');
    if (n === 1) fc.push('[o0]null[v]');
    else if (rows === 1) fc.push(`${ins}hstack=inputs=${n}:shortest=1[v]`);
    else {
      const lay = clips.map((_, i) => `${(i % cols) * W}_${Math.floor(i / cols) * H}`).join('|');
      fc.push(`${ins}xstack=inputs=${n}:layout=${lay}:fill=black:shortest=1[v]`);
    }
    args.push('-filter_complex', fc.join(';'), '-map', '[v]');
    if (audioIdx >= 0) args.push('-map', `${audioIdx}:a:0`, '-c:a', 'aac', '-b:a', '160k');
    args.push('-c:v', 'libx264', '-preset', preset, '-crf', String(crf), '-pix_fmt', 'yuv420p', '-movflags', '+faststart', '-shortest', out);
    await fsp.mkdir(path.dirname(out), { recursive: true });
    const r = await runExe(ff, args);
    if (r.code !== 0) throw new GameError(`조각 합치기(ffmpeg) 실패: ${r.err.trim().slice(0, 600)}`);
    return { out, cols, rows, w: cols * W, h: rows * H, audioFrom: audioIdx };
  } finally { await fsp.rm(tmp, { recursive: true, force: true }); }
}

/**
 * Frame-strip grid: `count` moments spread over each clip (the same fractions for every clip, so a column = one moment),
 * rows = clips. cellLabels(i, j, frac) gives each cell's text. Returns {png: Buffer, cols, rows, fracs}.
 */
export async function stripGrid({ ff, clips, count = 6, cellW = 320, cellLabels = (i, j) => `${i + 1}`, at = null }) {
  const ffprobe = path.join(path.dirname(ff), path.basename(ff).replace(/ffmpeg/i, 'ffprobe'));
  // at: 고른 순간(클립 길이 비율 0..1 목록, 최대 12). 없으면 count 개를 고르게
  const k = at ? at.length : Math.max(1, Math.min(12, Math.round(count))), fracs = at ? at.slice(0, 12) : Array.from({ length: k }, (_, j) => (j + 0.5) / k);
  const imgs = [], tags = [];
  for (let i = 0; i < clips.length; i++) {
    const D = await probeDuration(ffprobe, clips[i]);
    const got = await Promise.all(fracs.map((fr) => runExe(ff, ['-v', 'error', '-ss', (D * fr).toFixed(4), '-i', clips[i], '-frames:v', '1', '-vf', `scale=${cellW}:-2`, '-pix_fmt', 'rgb24', '-f', 'image2pipe', '-vcodec', 'png', '-'])
      .then((r) => { const b = splitPngs(r.out)[0]; return b ? decodePng(b) : null; })));
    got.forEach((im, j) => { imgs.push(im || blank(cellW, even(cellW * 9 / 16), 0)); tags.push(cellLabels(i, j, fracs[j])); });
  }
  return { png: encodePng(sheet(imgs, tags, { cellW, cols: k })), cols: k, rows: clips.length, fracs };
}

function parseBeats(s) {
  const m = /^\s*(-?[\d.]+)\s*[-~:]\s*(-?[\d.]+)\s*$/.exec(String(s ?? ''));
  if (!m || !(+m[2] > +m[1])) throw new GameError(`beats는 "a-b" (a < b, 박 0 = 타일 1) 입니다: ${s}`);
  return [+m[1], +m[2]];
}

async function compareClips(a, ctx) {
  const ff = findFfmpeg();
  if (!ff) throw new GameError('ffmpeg를 찾지 못했습니다. Shotcut을 설치하거나 VFX_FFMPEG에 ffmpeg.exe 경로를 넣으세요.');
  const levels = (Array.isArray(a.levels) ? a.levels : []).map((p) => path.resolve(String(p)));
  if (levels.length < 1 || levels.length > 9) throw new GameError('levels는 레벨 경로 1~9개 배열입니다 (하나면 번호 붙은 결과 영상 + 프레임 띠).');
  for (const p of levels) if (!fs.existsSync(p)) throw new GameError(`레벨 파일이 없습니다: ${p}`);
  const [b0, b1] = parseBeats(a.beats);
  const labels = Array.isArray(a.labels) ? a.labels.map(String) : levels.map((p) => path.basename(p, '.adofai'));
  const mode = a.mode || 'share';
  if (!['hq', 'share', 'lossless'].includes(mode)) throw new GameError('mode는 share(기본), hq, lossless 중 하나');
  const n = levels.length, cellW = Math.round(+a.width || (n <= 2 ? 960 : 640));
  const out = path.resolve(a.out || path.join(STUDY, 'work', 'render', `compare_b${b0}-${b1}_${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.mp4`));
  if (path.extname(out).toLowerCase() !== '.mp4') throw new GameError(`out은 .mp4 여야 합니다: ${out}`);
  // the game: refuse when the open level has changes not saved (they would be lost by game_open)
  const st0 = await status();
  if (st0.unsaved) throw new GameError('게임 편집기에 저장 안 한 변경이 있습니다. 게임에서 저장하거나 되돌린 뒤 다시 부르세요(레벨을 차례로 열면 그 변경이 사라짐).');
  const orig = st0.editor ? st0.levelPath : null;
  await fsp.mkdir(path.dirname(out), { recursive: true });
  const tmp = await fsp.mkdtemp(path.join(path.dirname(out), '.compare-'));
  const clips = [], notes = [];
  const token = ctx?.meta?.progressToken;
  const say = (msg, p, t) => { if (token != null && ctx?.progress) ctx.progress(token, p, t, msg); };
  let current = orig;
  try {
    for (let i = 0; i < n; i++) {
      say(`${i + 1}/${n} ${path.basename(levels[i])} 렌더`, i, n + 1);
      const s = await status();
      if (s.unsaved) throw new GameError(`게임 편집기에 저장 안 한 변경이 생겼습니다(${s.levelPath}). 멈춤.`);
      if (s.editor && samePath(s.levelPath, levels[i])) await bridge('reload', {});   // pick up the file as it is on disk now
      else await bridge('open', { path: levels[i] });
      current = levels[i];
      const { st, m } = await editorState({ level: levels[i] });
      const clip = path.join(tmp, `clip${i + 1}${mode === 'lossless' ? '.mkv' : '.mp4'}`);
      await gameRender({ from: b0, to: b1, unit: 'beat', mode, width: Math.max(cellW, 640), fps: +a.fps || 30, audio: i === 0, thumbs: 0, out: clip, force: !!a.force }, st, m, ctx);
      clips.push(clip);
    }
  } finally {
    if (orig && current && !samePath(orig, current)) {
      try { await bridge('open', { path: orig }); notes.push(`게임에 원래 열려 있던 레벨을 다시 엶: ${orig}`); }
      catch (e) { notes.push(`주의: 원래 레벨을 다시 열지 못함 (${e?.message || e})`); }
    }
  }
  try {
    say('조각 합치기', n, n + 1);
    const c = await composeClips({ ff, clips, labels, out, layout: a.layout || 'auto', cellW });
    // frameBeats: 프레임 띠에 잡을 박 목록(레벨 박은 곡 시간에 비례하므로 클립 길이 비율로 바꿈)
    const fb = Array.isArray(a.frameBeats) ? a.frameBeats.map(Number).filter((b) => b >= b0 && b < b1).slice(0, 12) : null;
    const g = await stripGrid({ ff, clips, count: a.frames ?? 6, cellW: 320, at: fb?.length ? fb.map((b) => (b - b0) / (b1 - b0)) : null, cellLabels: (i, j, fr) => `${i + 1}${j === 0 ? ' ' + asciiLabel(labels[i]).slice(0, 14) : ''} B${f3(b0 + (b1 - b0) * fr).replace(/\.?0+$/, '')}` });
    const png = out.replace(/\.mp4$/i, '_frames.png');
    await fsp.writeFile(png, g.png);
    const lines = [
      `영상: ${out} (${c.cols}×${c.rows} ${c.rows === 1 ? '가로' : '격자'}, ${c.w}×${c.h}${c.audioFrom >= 0 ? `, 소리는 ${c.audioFrom + 1}번 조각` : ''})`,
      `프레임 띠 격자: ${png} (행 = 레벨, 열 = 같은 순간 ${g.cols}개)`,
      `박 ${b0}–${b1} · 조각 모드 ${mode}`,
      ...labels.map((l, i) => `${i + 1}. ${l} — ${levels[i]}`),
      ...(labels.some((l) => /[^\x20-\x7e]/.test(l)) ? ['주의: 영상·사진 라벨 글꼴은 영문·숫자만 그려 다른 글자는 ?로 나옴 (번호는 그대로)'] : []),
      ...notes,
    ];
    return textResult(lines.join('\n'), [IMG(g.png)]);
  } finally { await fsp.rm(tmp, { recursive: true, force: true }); }
}

const T = {
  vfx_merge: {
    description: '초안 레벨(같은 채보의 다른 사본; 타일 수·각도·타일 시각이 다르면 거부)의 박 범위 [from, to) 이펙트 이벤트를 본 레벨로 옮긴다(vfx merge). 게임플레이(SetSpeed·Twirl·Pause·Hold·MultiPlanet·FreeRoam·AutoPlayTiles·ScaleMargin·PositionTrack·SetConditionalEvents·KeyLimiter …)·소리(PlaySound·SetHitsound)·EditorComment·Bookmark·모르는 종류는 옮기지 않음(개수 보고). decos=true면 장식 이벤트(MoveDecorations·SetText·SetObject·파티클·PACL2 Follow/OrbitDecoration)와 그들이 쓰는 장식 정의도(본 레벨에 같은 태그의 다른 장식이 있으면 <태그>_m<n>로 바꿔 복사), pacl2=true면 PACL2 로직(SetVariable·Program …)도. 초안과 똑같은 이벤트는 건너뜀. overlap: keep-base(기본; 같은 순간·종류·대상이 겹치는 초안 이벤트는 버림) | both(다른 것 모두 추가) | replace(범위 안 본 레벨의 같은 종류 이펙트를 지우고 초안 것; PACL2 이벤트는 지우지 않음). close_state(기본 true): 박 to 직전 SetFilter·SetFilterAdvanced·Bloom·HallOfMirrors·배경·카메라 줌/회전·트랙 색(ColorTrack)이 본 레벨과 다르면 박 to에 되돌리는 이벤트를 그 순간 본 레벨 이벤트보다 앞에 넣음(끄기 먼저; 박 to에서 움직이는 중인 카메라, 카메라 위치·ScreenScroll·ScreenTile은 보고만). 결과: 추가·지움·버림 목록, 진입 표(박 from 직전 켜져 있던 것이 범위 안에서 꺼지는지 본/합친 뒤), 경계 표, to를 넘어가는 이벤트, batch 결과. 쓰기는 vfx batch 한 번(dry_run 먼저, 검증·백업·편집 기록 1개, vfx_undo 한 번에 되돌림).',
    props: {
      level: { ...LEVEL, description: '본 레벨 .adofai 절대 경로 (여기에 씀)' }, draft: { type: 'string', description: '초안 레벨 .adofai 절대 경로 (읽기만)' },
      beats: { type: 'string', description: '박 범위 "a-b" (a 이상 b 미만, 박 0 = 타일 1)' },
      decos: { type: 'boolean' }, pacl2: { type: 'boolean' },
      overlap: { type: 'string', enum: ['keep-base', 'replace', 'both'] }, close_state: { type: 'boolean', description: '기본 true' },
      dry_run: DRY, force: FORCE,
    }, required: ['level', 'draft', 'beats'],
    call: async (a) => {
      if (!a.draft) throw new Error('draft(초안 레벨 경로)가 필요합니다');
      const args = ['merge', lvl(a), path.resolve(String(a.draft)), '--beats', String(a.beats ?? ''), ...flag(a.decos, 'decos'), ...flag(a.pacl2, 'pacl2'), ...opt(a.overlap, 'overlap'),
        ...(a.close_state === false ? ['--no-close-state'] : []), ...flag(a.dry_run, 'dry-run'), ...flag(a.force, 'force'), '--json'];
      const r = await runVfx(args);
      let body = r.out.trim(); try { body = JSON.stringify(JSON.parse(body), null, 1); } catch { }
      const err = r.err.trim();
      return { content: [{ type: 'text', text: (body + (err ? `\n[stderr]\n${err}` : '')) || '(출력 없음)' }], isError: r.code !== 0 };
    },
  },
  game_compare_clips: {
    description: '같은 박 범위를 레벨마다 게임에서 렌더(game_render, 레벨을 차례로 game_open/game_reload)해 번호·라벨을 붙인 조각을 한 영상으로 나란히(3개까지 가로, 그 이상 격자) 합치고, 같은 순간들의 프레임 띠 격자 PNG(행 = 레벨, 열 = 같은 순간)도 만든다. 초안 여러 개 비교용. 게임 편집기에 저장 안 한 변경이 있으면 거부. 끝나면 원래 열려 있던 레벨을 다시 연다. 라벨은 PNG로 겹침(영문·숫자만, 다른 글자는 ?). 소리는 1번 조각. 조각마다 game_render 한 번이라 시간이 걸린다(estimate로 한 조각 크기를 먼저 보려면 game_render).',
    props: {
      levels: { type: 'array', items: { type: 'string' }, description: '레벨 .adofai 절대 경로 1~9개 (번호 순서; 하나면 결과 확인용 한 조각)' },
      beats: { type: 'string', description: '박 범위 "a-b"' },
      labels: { type: 'array', items: { type: 'string' }, description: '라벨 (기본 파일 이름)' },
      out: { type: 'string', description: '합친 mp4 경로 (기본 work/render/compare_b<a>-<b>_<시각>.mp4; 프레임 격자는 <out>_frames.png)' },
      mode: { type: 'string', enum: ['share', 'hq', 'lossless'], description: '조각 렌더 모드 (기본 share; 합친 영상은 늘 H.264 CRF 20)' },
      layout: { type: 'string', enum: ['auto', 'row', 'grid'] }, width: { type: 'number', description: '칸 하나 가로 (기본 2개 960, 그 이상 640)' },
      fps: { type: 'number', description: '기본 30' }, frames: { type: 'number', description: '프레임 띠 열 수 (기본 6, 최대 12)' },
      frameBeats: { type: 'array', items: { type: 'number' }, description: '프레임 띠에 잡을 박 목록(최대 12, beats 범위 안). 주면 frames 대신 이 순간들' },
      force: { type: 'boolean', description: 'game_render의 디스크 80% 경고를 넘김' },
    }, required: ['levels', 'beats'],
    call: (a, ctx) => compareClips(a, ctx),
  },
};

export const tools = T;
