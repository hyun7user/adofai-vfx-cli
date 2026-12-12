// vfx looks check — after-the-fact check of game captures of a look (cN/capture.png): mean luminance and track / background
// contrast. The look generator's washout estimate (src/core/looks.ts screenEstimate) is a model; this reads the real pixels so a
// preview step can drop a candidate whose capture turned (near) white or lost the track, and draw a replacement.
//   vfx looks check <png…> [--max-y 235] [--min-contrast 2.5] [--box x0,y0,x1,y1 | --box full] [--json]
// Luminance Y = 0.2126R + 0.7152G + 0.0722B (0..255). Screen background = median Y of the whole frame. Track = the pixels inside
// the track box: p95 on a dark screen, p5 on a bright one (median ≥ 128) — the side further from the background; contrast
// CR = (brighter + 5) / (darker + 5). The default box (x 24~57 %, y 26~54 %) is where the track sat in the looks-preview2/3 scene
// (960×540 captures: x 230~545, y 140~290); give --box for another scene (fractions 0..1, or full).
// Thresholds (기본 해석, notes/looks.md): mean Y > 235 → too bright (looks-preview3 #1 · #6 · #8 were 248~254 and looked white,
// their Bloom-off copies 195~223 did not); CR < 2.5 → the track floats / sinks into the background (looks-preview2 #2 2.4 ·
// #6 1.8 · #9 2.2 looked lifted, #8 2.9 did not).
import fs from 'node:fs';
import path from 'node:path';
import { decodePng } from './png.ts';

export const LOOKCHECK = { maxY: 235, minContrast: 2.5, box: [230 / 960, 140 / 540, 545 / 960, 290 / 540] as [number, number, number, number] };
export type LookCheckOpts = { maxY?: number; minContrast?: number; box?: [number, number, number, number] | 'full' };
export type LookCheckResult = {
  file: string; w: number; h: number; meanY: number; medianY: number; trackY: number; contrast: number; polarity: 'dark' | 'bright';
  ok: boolean; reasons: string[];
};

const r1 = (x: number) => Math.round(x * 10) / 10;

/** mean / median luminance and track-box contrast of an RGB(A) raster */
export function lookCheckPixels(w: number, h: number, data: Uint8Array | Uint8ClampedArray, o: LookCheckOpts = {}, file = '') : LookCheckResult {
  const maxY = o.maxY ?? LOOKCHECK.maxY, minC = o.minContrast ?? LOOKCHECK.minContrast;
  const box = o.box === 'full' ? [0, 0, 1, 1] : o.box ?? LOOKCHECK.box;
  const ch = data.length >= w * h * 4 ? 4 : 3;
  const hist = new Float64Array(256), bh = new Float64Array(256);
  let sum = 0, nb = 0;
  const x0 = Math.floor(box[0] * w), x1 = Math.ceil(box[2] * w), y0 = Math.floor(box[1] * h), y1 = Math.ceil(box[3] * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * ch, Y = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
    sum += Y; hist[Math.min(255, Math.round(Y))]++;
    if (x >= x0 && x < x1 && y >= y0 && y < y1) { bh[Math.min(255, Math.round(Y))]++; nb++; }
  }
  const q = (H: Float64Array, n: number, p: number) => { const t = p * n; let c = 0; for (let v = 0; v < 256; v++) { c += H[v]; if (c > t) return v; } return 255; };
  const n = w * h, med = q(hist, n, 0.5), mean = sum / n;
  const polarity: 'dark' | 'bright' = med >= 128 ? 'bright' : 'dark';
  const tr = nb ? (polarity === 'dark' ? q(bh, nb, 0.95) : q(bh, nb, 0.05)) : med;
  const contrast = (Math.max(tr, med) + 5) / (Math.min(tr, med) + 5);
  const reasons: string[] = [];
  if (mean > maxY) reasons.push(`너무 밝음: 평균 휘도 ${r1(mean)} > ${maxY} (하얗게 날아감)`);
  if (contrast < minC) reasons.push(`트랙 대비 낮음: ${r1(contrast)} < ${minC} (화면 배경 ${med} · 트랙 ${tr}, ${polarity === 'dark' ? '어두운 화면' : '밝은 화면'})`);
  return { file, w, h, meanY: r1(mean), medianY: med, trackY: tr, contrast: r1(contrast), polarity, ok: !reasons.length, reasons };
}

export function lookCheckFile(file: string, o: LookCheckOpts = {}): LookCheckResult {
  const r = decodePng(new Uint8Array(fs.readFileSync(file)));
  if (!r.data) throw new Error(`PNG 픽셀을 읽지 못함: ${file}`);
  return lookCheckPixels(r.w, r.h, r.data, o, file);
}

export const LOOKCHECK_HELP = `vfx looks check <png…> [--max-y ${LOOKCHECK.maxY}] [--min-contrast ${LOOKCHECK.minContrast}] [--box x0,y0,x1,y1 | --box full] [--json]
      룩을 넣은 게임 캡처(game_capture PNG)를 실측 검사: 평균 휘도 Y(0~255)와 트랙/배경 대비.
      화면 배경 = 전체 Y 중앙값, 트랙 = 트랙 상자 안 Y p95(어두운 화면) 또는 p5(밝은 화면), 대비 = (밝은 쪽+5)/(어두운 쪽+5).
      기본 상자는 looks-preview 장면의 트랙 자리(가로 24~57%, 세로 26~54%); 다른 장면은 --box(0~1 비율) 또는 --box full.
      평균 Y > --max-y 또는 대비 < --min-contrast 이면 ok:false — 미리보기 단계에서 그 후보를 빼고 다음 후보로 보충한다.
      종료 코드: 모두 통과 0, 하나라도 걸리면 1, 오류 2.`;

type Ctx = { cwd: string; out: (s: string) => void; err: (s: string) => void };
export async function runLookCheck(argv: string[], io: Ctx): Promise<number> {
  const line = (s = '') => io.out(s + '\n');
  const files: string[] = [], o: LookCheckOpts = {};
  let json = false;
  const bad = (m: string, hint = '') => { if (json) line(JSON.stringify({ ok: false, error: m, hint })); else { io.err(`오류: ${m}\n`); if (hint) io.err(`고치는 법: ${hint}\n`); } return 2; };
  json = argv.includes('--json');
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') continue;
    if (a === '--help' || a === 'help') { line(LOOKCHECK_HELP); return 0; }
    if (a.startsWith('--')) {
      const eq = a.indexOf('='), k = eq > 0 ? a.slice(2, eq) : a.slice(2);
      const v = eq > 0 ? a.slice(eq + 1) : argv[++i];
      if (v == null) return bad(`--${k} 뒤에 값이 필요합니다`);
      if (k === 'max-y' || k === 'min-contrast') { const x = Number(v); if (!isFinite(x)) return bad(`--${k} 는 숫자입니다: ${v}`); if (k === 'max-y') o.maxY = x; else o.minContrast = x; }
      else if (k === 'box') {
        if (v === 'full') o.box = 'full';
        else { const b = v.split(',').map(Number); if (b.length !== 4 || b.some((x) => !(x >= 0 && x <= 1)) || !(b[0] < b[2] && b[1] < b[3])) return bad(`--box 는 x0,y0,x1,y1 (0~1 비율, x0<x1, y0<y1) 또는 full 입니다: ${v}`); o.box = b as any; }
      } else return bad(`looks check 에는 --${k} 옵션이 없습니다`, '옵션: --max-y --min-contrast --box --json');
    } else files.push(a);
  }
  if (!files.length) return bad('검사할 캡처 PNG 가 필요합니다', '예: vfx looks check work/looks-preview3/c1/capture.png work/looks-preview3/c2/capture.png');
  const res: LookCheckResult[] = [];
  for (const f of files) {
    const p = path.resolve(io.cwd, f);
    if (!fs.existsSync(p)) return bad(`파일이 없습니다: ${f}`);
    try { res.push({ ...lookCheckFile(p, o), file: f }); } catch (e: any) { return bad(`PNG 를 읽지 못했습니다: ${f} (${e?.message ?? e})`); }
  }
  const allOk = res.every((r) => r.ok);
  const th = { maxY: o.maxY ?? LOOKCHECK.maxY, minContrast: o.minContrast ?? LOOKCHECK.minContrast, box: o.box ?? LOOKCHECK.box };
  if (json) line(JSON.stringify({ ok: allOk, thresholds: th, results: res, failed: res.filter((r) => !r.ok).map((r) => r.file) }));
  else {
    line(`캡처 ${res.length}장 · 평균 Y ≤ ${th.maxY} · 대비 ≥ ${th.minContrast}`);
    for (const r of res) line(`  ${r.ok ? 'ok  ' : '빼기'}  ${r.file}  평균 Y ${r.meanY} · 중앙 ${r.medianY} · 트랙 ${r.trackY} · 대비 ${r.contrast}${r.reasons.length ? '  — ' + r.reasons.join('; ') : ''}`);
    if (!allOk) line(`걸린 ${res.filter((r) => !r.ok).length}장은 빼고 같은 시드에서 더 큰 --n 으로 다음 후보를 보충하세요.`);
  }
  return allOk ? 0 : 1;
}
