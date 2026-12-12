// 얼불춤 레벨용 장식 이미지(투명 PNG)를 코드로 그리는 생성기. 남의 에셋 없이, 색에 맞춘 도형만 그린다.
//   vfx deco_gen help                    (레벨 폴더 <레벨>/deco/ 에 PNG + manifest.json, --add 로 vfx batch 를 거쳐 장식 추가)
//   node editor/tools/deco-gen.ts help   (레벨 없이 아무 폴더에: 시연·시험용 단독 실행, 같은 코드)
// 의존성 없음: PNG 인코딩은 cli/png.ts(zlib 내장), 색 계산(hsv·시드 난수)은 src/core/looks.ts 를 import 만 한다.
// 레벨 파일(.adofai)은 이 파일이 직접 쓰지 않는다: 장식 추가는 vfx batch(검증·백업·편집 기록)로 넘긴다.
// erasable TypeScript 만 쓴다(tools/build.mjs 규칙과 같음).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { encodePng, decodePng } from './png.ts';
import { hsvHex, hexHsv, rng, hueRel } from '../src/core/looks.ts';
import { AdofaiDoc } from '../src/core/doc.ts';
import { suggest } from '../src/core/edit.ts';
import { renderPathDoc, sineD, spiralD, heartD, arcD, ribbonD, polylineD, sparkleD, type PathDoc } from './decopath.ts';
import { splitPolys, pieceBox, renderPiece, polyArea, polyCentroid, waveGeom, renderWave, pieceMask, inConvex, crackSegments, renderCracks, SPLIT_MODES, SLASH_ANGLE, type SplitMode, type Pt, type WaveSpec } from './decoflat.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
/** the editor folder (src: editor/cli, dist: editor/dist/js/cli) */
function editorRoot() {
  for (let d = HERE, i = 0; i < 5; i++, d = path.dirname(d)) if (fs.existsSync(path.join(d, 'package.json')) && fs.existsSync(path.join(d, 'src', 'core'))) return d;
  return path.resolve(HERE, '..');
}
export const STATS_PATH = process.env.VFX_LOOKS_STATS || path.join(editorRoot(), 'src', 'data', 'looks-stats.json');
/** manifest.json 의 generator. 출시 전 검사(tools/release-check.ts)는 이 글자에 "deco-gen" 이 들어 있는 manifest 를 장식 생성기 그림으로 센다 */
export const GENERATOR = 'deco-gen (editor/cli/decogen.ts)';

// ------------------------------------------------------------------ 색

export type RGB = [number, number, number];
const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
const r3 = (x: number) => Math.round(x * 1000) / 1000;
export const normHex = (s: string) => {
  const h = String(s).trim().replace(/^#/, '').toLowerCase();
  const full = /^[0-9a-f]{3}$/.test(h) ? h.split('').map((c) => c + c).join('') : h;
  if (!/^[0-9a-f]{6}([0-9a-f]{2})?$/.test(full)) throw new Error(`색은 #rrggbb 형식이어야 합니다: ${s}`);
  return full.slice(0, 6);
};
export const hexRgb = (hex: string): RGB => { const n = parseInt(normHex(hex), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };

/** 색 하나를 파생한다. light = 흰색 쪽(명도↑, 채도↓), dark = 명도↓, comp = 보색(hue +180°), soft = 채도↓, hue±N = hue 이동 */
export function deriveHex(hex: string, op: string, amt?: number): string {
  const [h, s, v] = hexHsv(normHex(hex));
  switch (op) {
    case 'light': { const a = amt ?? 0.5; return hsvHex(h, s * (1 - 0.7 * a), v + (1 - v) * a); }
    case 'dark': { const a = amt ?? 0.35; return hsvHex(h, Math.min(1, s * (1 + 0.15 * a)), v * (1 - a)); }
    case 'comp': return hsvHex(h + 180, s, v);
    case 'soft': { const a = amt ?? 0.4; return hsvHex(h, s * (1 - a), v); }
    case 'hue': return hsvHex(h + (amt ?? 30), s, v);
    default: throw new Error(`모르는 색 파생: ${op} (light·dark·comp·soft·hue)`);
  }
}

/** 색 지정 해석: "#ff66aa" · "ff66aa" · "base" · "base:light" · "base:dark:0.5" · "base:comp:light" · 팔레트 역할 이름("accent", "bg:light"…) */
export function resolveColor(spec: string, ctx: { base?: string; palette?: Record<string, string> } = {}): string {
  const parts = String(spec).trim().split(':');
  let head = parts.shift()!;
  let hex: string;
  if (head === 'base') { if (!ctx.base) throw new Error(`"${spec}": 기준 색(--base)이 없습니다`); hex = normHex(ctx.base); }
  else if (ctx.palette && ctx.palette[head]) hex = ctx.palette[head];
  else hex = normHex(head);
  while (parts.length) {
    const op = parts.shift()!;
    const n = parts.length && /^-?[\d.]+$/.test(parts[0]) ? Number(parts.shift()) : undefined;
    hex = deriveHex(hex, op, n);
  }
  return hex;
}

// ------------------------------------------------------------------ 팔레트 (룩 도구의 색 파생에 맞춤)

export type Derive = { bgValRange: [number, number]; bgSatRange: [number, number]; bgValMax: number; trackValRange: [number, number]; trackSatRange: [number, number]; from: string };
/** looks-stats.json 의 derive(룩 도구가 쓰는 값). 없으면 notes/looks.md 표의 값 */
export function loadDerive(file = STATS_PATH): Derive {
  const def: Derive = { bgValRange: [0.063, 0.251], bgSatRange: [0.446, 1], bgValMax: 0.3, trackValRange: [0.867, 1], trackSatRange: [0.446, 0.775], from: 'notes/looks.md 표(기본값)' };
  try {
    const d = JSON.parse(fs.readFileSync(file, 'utf8'))?.derive;
    if (!d) return def;
    const ok = (r: any) => Array.isArray(r) && r.length === 2 && r.every((x: any) => typeof x === 'number');
    return {
      bgValRange: ok(d.bgValRange) ? d.bgValRange : def.bgValRange, bgSatRange: ok(d.bgSatRange) ? d.bgSatRange : def.bgSatRange,
      bgValMax: typeof d.bgValMax === 'number' ? d.bgValMax : def.bgValMax,
      trackValRange: ok(d.trackValRange) ? d.trackValRange : def.trackValRange, trackSatRange: ok(d.trackSatRange) ? d.trackSatRange : def.trackSatRange,
      from: 'src/data/looks-stats.json derive',
    };
  } catch { return def; }
}

export type Palette = { base: string; colors: Record<string, string>; why: Record<string, string> };
export const PALETTE_ROLES = ['bg', 'bg2', 'deep', 'main', 'soft', 'light', 'white', 'accent'] as const;
/** 기준 색 하나 → 같은 계열 5색(deep·main·soft·light·white) + 배경 2색(bg·bg2) + 강조색(accent).
 *  룩 도구(deriveColors)와 같은 방식: 배경 = 기준 hue ±8°, 채도 bgSatRange, 명도 bgValRange(≤ bgValMax) — "기준 색을 어둡게".
 *  강조색 = 트랙의 complement 관계(기준 hue +180° ±15°, 채도 trackSatRange, 명도 trackValRange). 숫자는 시드로 범위 안에서 뽑는다. */
export function makePalette(baseSpec: string, seed: string | number = 1, D: Derive = loadDerive()): Palette {
  const base = normHex(baseSpec);
  const [h, s, v] = hexHsv(base);
  const R = rng(`deco-palette:${seed}`);
  const at = (u: number, r: [number, number]) => r[0] + (r[1] - r[0]) * u;
  const bgJ = R.uni(-8, 8), bgS = R.next(), bgV = R.next(), acJ = R.uni(-15, 15), acS = R.next(), acV = R.next();
  const chroma = s >= 0.15;
  const bgSat = chroma ? at(bgS, D.bgSatRange) : 0;
  const bgVal = Math.min(D.bgValMax, at(bgV, D.bgValRange));
  const bg = hsvHex(h + bgJ, bgSat, bgVal);
  const bg2 = hsvHex(h + bgJ, bgSat * 0.92, Math.min(D.bgValMax, bgVal * 1.5 + 0.03));
  const acSat = chroma ? Math.max(0.15, at(acS, D.trackSatRange)) : 0;
  const accent = hsvHex(h + 180 + acJ, acSat, at(acV, D.trackValRange));
  const colors: Record<string, string> = {
    bg, bg2,
    deep: hsvHex(h, Math.min(1, s * 1.08), v * 0.68),
    main: base,
    soft: hsvHex(h + 12, s * 0.62, Math.min(1, v * 0.4 + 0.6)),
    light: hsvHex(h, s * 0.32, Math.min(1, v * 0.15 + 0.85)),
    white: hsvHex(h, Math.min(s, 0.08), 1),
    accent,
  };
  const why: Record<string, string> = {
    bg: `기준 hue ${bgJ >= 0 ? '+' : ''}${bgJ.toFixed(1)}° · 채도 ${r3(bgSat)} (${D.from} bgSatRange) · 명도 ${r3(bgVal)} (bgValRange, ≤ bgValMax ${D.bgValMax}) — 룩 도구의 배경 규칙`,
    bg2: 'bg 를 조금 밝게(명도 ×1.5+0.03, ≤ bgValMax) — 햇살 줄무늬의 두 번째 색',
    deep: '기준 색 어둡게(명도 ×0.68)', main: '기준 색', soft: '기준 hue +12° · 채도 ×0.62 · 명도 올림', light: '기준 색 밝게(채도 ×0.32, 명도 0.85 이상)',
    white: '기준 hue 를 아주 조금 머금은 흰색(채도 ≤ 0.08) — 반짝이 심',
    accent: `보색: 기준 hue +180° ${acJ >= 0 ? '+' : ''}${acJ.toFixed(1)}° · 채도 ${r3(acSat)} (trackSatRange) · 명도 (trackValRange) — 룩 도구의 트랙 complement 관계`,
  };
  return { base, colors, why };
}

// ------------------------------------------------------------------ 래스터 (premultiplied float RGBA)

export class Canvas {
  w: number; h: number; px: Float32Array;
  constructor(w: number, h: number) {
    if (!(w >= 1 && h >= 1 && w <= 8192 && h <= 8192)) throw new Error(`캔버스 크기가 이상합니다: ${w}×${h}`);
    this.w = Math.round(w); this.h = Math.round(h); this.px = new Float32Array(this.w * this.h * 4);
  }
  /** src-over, straight colour (0..255) + alpha (0..1) */
  over(i: number, c: RGB, a: number) {
    if (a <= 0) return;
    if (a > 1) a = 1;
    const p = this.px, k = i * 4, ia = 1 - a;
    p[k] = c[0] * a + p[k] * ia; p[k + 1] = c[1] * a + p[k + 1] * ia; p[k + 2] = c[2] * a + p[k + 2] * ia; p[k + 3] = a + p[k + 3] * ia;
  }
  /** straight-alpha RGBA8 */
  rgba(): Uint8Array {
    const n = this.w * this.h, out = new Uint8Array(n * 4), p = this.px;
    for (let i = 0; i < n; i++) {
      const a = p[i * 4 + 3];
      if (a <= 0.5 / 255) continue;
      out[i * 4] = Math.round(clamp(p[i * 4] / a, 0, 255)); out[i * 4 + 1] = Math.round(clamp(p[i * 4 + 1] / a, 0, 255)); out[i * 4 + 2] = Math.round(clamp(p[i * 4 + 2] / a, 0, 255));
      out[i * 4 + 3] = Math.round(clamp(a * 255, 0, 255));
    }
    return out;
  }
  png(): Uint8Array { return encodePng(this.w, this.h, this.rgba()); }
}

// ------------------------------------------------------------------ SDF (픽셀 단위, 바깥 +)

type V2 = [number, number];
/** 다각형 부호 거리 (Inigo Quilez 의 공개 공식을 새로 씀) */
function sdPolygon(x: number, y: number, v: V2[]): number {
  let d = (x - v[0][0]) ** 2 + (y - v[0][1]) ** 2, s = 1;
  for (let i = 0, j = v.length - 1; i < v.length; j = i, i++) {
    const ex = v[j][0] - v[i][0], ey = v[j][1] - v[i][1], wx = x - v[i][0], wy = y - v[i][1];
    const t = clamp((wx * ex + wy * ey) / (ex * ex + ey * ey || 1), 0, 1);
    const bx = wx - ex * t, by = wy - ey * t;
    d = Math.min(d, bx * bx + by * by);
    const c1 = y >= v[i][1], c2 = y < v[j][1], c3 = ex * wy > ey * wx;
    if ((c1 && c2 && c3) || (!c1 && !c2 && !c3)) s = -s;
  }
  return s * Math.sqrt(d);
}
/** 하트: 아래 끝 (0,0), 위가 +y 인 단위 공간 (폭 약 1.207, 높이 약 1.104) */
function sdHeartUnit(x: number, y: number): number {
  x = Math.abs(x);
  if (y + x > 1) return Math.hypot(x - 0.25, y - 0.75) - Math.SQRT2 / 4;
  const a = x * x + (y - 1) ** 2, m = 0.5 * Math.max(x + y, 0), b = (x - m) ** 2 + (y - m) ** 2;
  return Math.sqrt(Math.min(a, b)) * Math.sign(x - y);
}
function sdBox(x: number, y: number, hx: number, hy: number): number {
  const qx = Math.abs(x) - hx, qy = Math.abs(y) - hy;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0);
}
function sdCapsule(x: number, y: number, ax: number, ay: number, bx: number, by: number, r: number): number {
  const px = x - ax, py = y - ay, ex = bx - ax, ey = by - ay;
  const t = clamp((px * ex + py * ey) / (ex * ex + ey * ey || 1), 0, 1);
  return Math.hypot(px - ex * t, py - ey * t) - r;
}
function starPoly(cx: number, cy: number, R: number, ratio: number, n: number, rot = 0): V2[] {
  const v: V2[] = [];
  for (let i = 0; i < n * 2; i++) {
    const a = rot - Math.PI / 2 + (i * Math.PI) / n, r = i % 2 ? R * ratio : R;
    v.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
  }
  return v;
}
/** 오목한 네 갈래 반짝이: |x|^p + |y|^p = R^p (p < 1) 곡선을 다각형으로 */
function sparklePoly(cx: number, cy: number, R: number, p: number, rot = 0, steps = 96): V2[] {
  const v: V2[] = [];
  for (let i = 0; i < steps; i++) {
    const t = (i / steps) * Math.PI * 2, c = Math.cos(t), s = Math.sin(t);
    const r = R / Math.pow(Math.pow(Math.abs(c), p) + Math.pow(Math.abs(s), p), 1 / p);
    const x = r * c, y = r * s;
    v.push([cx + x * Math.cos(rot) - y * Math.sin(rot), cy + x * Math.sin(rot) + y * Math.cos(rot)]);
  }
  return v;
}

/** SDF 하나를 칠한다: 글로우(아래) → 채움 또는 테두리. fill 은 픽셀 위치에 따른 색(세로 음영) */
type PaintOpts = { fill: (x: number, y: number) => RGB; outline?: number; glow?: number; glowColor?: RGB; glowAlpha?: number; aa?: boolean; alpha?: number };
function paintSdf(cv: Canvas, sdf: (x: number, y: number) => number, o: PaintOpts, box?: [number, number, number, number]) {
  const aa = o.aa !== false, A = o.alpha ?? 1, g = o.glow ?? 0, ga = (o.glowAlpha ?? 0.55) * A;
  const [x0, y0, x1, y1] = box ?? [0, 0, cv.w, cv.h];
  for (let y = Math.max(0, Math.floor(y0)); y < Math.min(cv.h, Math.ceil(y1)); y++)
    for (let x = Math.max(0, Math.floor(x0)); x < Math.min(cv.w, Math.ceil(x1)); x++) {
      const px = x + 0.5, py = y + 0.5;
      let d = sdf(px, py);
      if (o.outline && o.outline > 0) d = Math.abs(d + o.outline / 2) - o.outline / 2;
      const i = y * cv.w + x;
      if (g > 0 && d > -1) {
        const t = Math.max(d, 0) / g;
        const a = ga * Math.exp(-3.2 * t * t);
        if (a > 0.002) cv.over(i, o.glowColor ?? o.fill(px, py), a);
      }
      const cov = aa ? clamp(0.5 - d, 0, 1) : d <= 0 ? 1 : 0;
      if (cov > 0) cv.over(i, o.fill(px, py), cov * A);
    }
}
const mix = (a: RGB, b: RGB, t: number): RGB => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
/** 위가 밝은 세로 음영 (shade 0 이면 단색) */
function vshade(c: RGB, top: number, bot: number, shade: number) {
  const hi = mix(c, [255, 255, 255], shade);
  return (_x: number, y: number) => (shade > 0 ? mix(hi, c, clamp((y - top) / Math.max(1, bot - top), 0, 1)) : c);
}

// ------------------------------------------------------------------ 도형

export const SHAPES = ['heart', 'star', 'circle', 'ring', 'diamond', 'sparkle', 'sunburst', 'line', 'stripes', 'grid', 'vignette', 'frame', 'glow', 'particles'] as const;
/** 'path' = 선과 곡선(deco-path.ts): spec.path 에 PathDoc (SVG path + 선·채우기 스타일) */
export type ShapeKind = (typeof SHAPES)[number] | 'path' | 'piece' | 'waveband' | 'cracked';
export const SCREEN_SHAPES = new Set<ShapeKind>(['sunburst', 'stripes', 'grid', 'vignette', 'frame']);
/** 도형 설명(help 와 문서용) */
export const SHAPE_INFO: Record<ShapeKind, string> = {
  heart: '하트 (style fill|outline)', star: '별 (points 5, inner 0.45, round)', circle: '원', ring: '링 (stroke = 두께)', diamond: '다이아몬드 (aspect 세로/가로 1.4)',
  sparkle: '십자 반짝이 (오목한 네 갈래, cross 로 45° 작은 갈래 추가)', sunburst: '햇살 줄무늬 배경, 화면 전체 (rays, color2, center glow)',
  line: '선 하나 (둥근 끝, 글로우)', stripes: '줄무늬, 화면 전체 (angle, period, width)', grid: '격자, 화면 전체 (cell, stroke)',
  vignette: '비네트, 화면 전체 (가장자리만 칠함)', frame: '코너 프레임, 화면 전체 (네 모서리 ㄱ자 + 작은 마름모)', glow: '부드러운 글로우 점', particles: '파티클 점 묶음 (count, 시드로 배치)',
};

export type ShapeSpec = {
  shape: ShapeKind;
  color?: string; color2?: string; colors?: string[]; glowColor?: string;
  size?: number;            // 도형 크기 px (화면 도형은 화면 가로 px, 기본 1920)
  screen?: [number, number]; // 화면 도형의 캔버스 (기본 [1920,1080])
  stroke?: number; glow?: number; glowAlpha?: number; aa?: boolean; seed?: string | number; alpha?: number;
  style?: 'fill' | 'outline'; shade?: number;
  points?: number; inner?: number; round?: number; aspect?: number; cross?: boolean;
  rays?: number; rotation?: number; center?: [number, number]; fade?: number;
  angle?: number; period?: number; width?: number; cell?: number;
  count?: number; spread?: number; minR?: number; maxR?: number;
  name?: string;
  path?: PathDoc; progress?: number;   // shape 'path' 전용: 경로 문서, 그려진 비율 0..1
  poly?: Pt[]; grow?: number;           // shape 'piece' 전용: 화면 px 볼록 다각형, 넓혀 칠할 px
  /** piece·cracked: 단색 대신 이 그림(RGBA8)을 조각 모양으로 잘라 씀. sourceAt = 그림 왼쪽 위가 놓인 화면 px */
  source?: { w: number; h: number; data: Uint8Array }; sourceAt?: [number, number];
  /** cracked 전용: 금 선(화면 px 선분) · 굵기 */
  cracks?: [Pt, Pt][]; crackWidth?: number;
  /** piece(그림 조각) 전용: 빛나는 유리 파편으로 — 가장자리 하이라이트(빛 쪽 모서리가 밝게)·윤기·반짝이. 그림이 있는 곳에만 */
  glass?: GlassStyle;
  wave?: WaveSpec;                      // shape 'waveband' 전용 (color = 채우기, color2 = 위쪽 선)
  /** waveband 입체: colors = [능선, 아래, 배경, 하이라이트, 그림자], haze = 배경 쪽으로 섞는 비율(대기 원근: 대비도 같이 낮아짐) */
  depth3d?: { haze: number; shadeAlpha?: number; lineAlpha?: number };
};
export type Rendered = { canvas: Canvas; spec: ShapeSpec; colors: string[] };
/** 유리 파편 꾸미기. rim = 가장자리 빛 폭 px(기본 7), alpha = 하이라이트 세기(기본 0.85), light = 빛이 오는 쪽(도, 0 = 오른쪽, -90 = 위, 기본 -135 = 왼쪽 위),
 *  sheen = 빛 쪽 절반에 얹는 윤기 알파(기본 0.18), sparkle = 반짝이 반지름 px(0 = 없음), color = 빛 색(기본 ffffff) */
export type GlassStyle = { rim?: number; alpha?: number; light?: number; sheen?: number; sparkle?: number; color?: string };

/** 그림 조각 위에 유리 빛을 얹는다. a(i, j) = 그 픽셀의 그림 알파(0..1, 조각 모양 포함) */
export function glassOverlay(cv: Canvas, poly: Pt[], ox: number, oy: number, a: (i: number, j: number) => number, g: GlassStyle) {
  const rim = g.rim ?? 7, A = g.alpha ?? 0.85, sheen = g.sheen ?? 0.18, sp = g.sparkle ?? 0, col = hexRgb(g.color ?? 'ffffff');
  if (!(rim > 0 && rim <= 200) || !(A >= 0 && A <= 1) || !(sheen >= 0 && sheen <= 1) || !(sp >= 0 && sp <= 200)) throw new Error('glass: rim 0~200 px · alpha 0~1 · sheen 0~1 · sparkle 0~200 px');
  const la = ((g.light ?? -135) * Math.PI) / 180, L: Pt = [Math.cos(la), Math.sin(la)];
  const area = polyArea(poly), sgn = area >= 0 ? 1 : -1;
  const E = poly.map((p, k) => {
    const q = poly[(k + 1) % poly.length], dx = q[0] - p[0], dy = q[1] - p[1], len = Math.hypot(dx, dy) || 1;
    const nx = (sgn * dy) / len, ny = (-sgn * dx) / len;   // 바깥 법선
    return { p, nx, ny, face: 0.3 + 0.7 * Math.max(0, nx * L[0] + ny * L[1]) };
  });
  const ctr = polyCentroid(poly);
  const ext = Math.max(...poly.map((p) => Math.abs((p[0] - ctr[0]) * L[0] + (p[1] - ctr[1]) * L[1]))) || 1;
  for (let j = 0; j < cv.h; j++) for (let i = 0; i < cv.w; i++) {
    const m = clamp(a(i, j) * 4, 0, 1); if (m <= 0.002) continue;
    const x = ox + i + 0.5, y = oy + j + 0.5;
    let w = 0;
    for (const e of E) { const d = -((x - e.p[0]) * e.nx + (y - e.p[1]) * e.ny); if (d < -1) continue; const t = Math.max(0, d) / rim; w = Math.max(w, e.face * Math.exp(-t * t)); }
    const t = ((x - ctr[0]) * L[0] + (y - ctr[1]) * L[1]) / ext;   // 빛 쪽 +1
    const sh = sheen * clamp(t * 1.6, 0, 1);
    const al = Math.max(A * w, sh) * m;
    if (al > 0.002) cv.over(j * cv.w + i, col, al);
  }
  if (sp > 0) {   // 빛 쪽 꼭짓점 안쪽(그림이 있는 곳)에 반짝이
    const cand = poly.map((v) => { const q: Pt = [v[0] + (ctr[0] - v[0]) * 0.3, v[1] + (ctr[1] - v[1]) * 0.3]; return { q, s: (v[0] - ctr[0]) * L[0] + (v[1] - ctr[1]) * L[1] }; })
      .filter(({ q }) => { const i = Math.floor(q[0] - ox), j = Math.floor(q[1] - oy); return i >= 0 && j >= 0 && i < cv.w && j < cv.h && a(i, j) > 0.08; })
      .sort((u, v) => v.s - u.s);
    if (cand.length) {
      const [qx, qy] = [cand[0].q[0] - ox, cand[0].q[1] - oy];
      renderPathDoc(cv, { size: [cv.w, cv.h], layers: [
        { d: sparkleD(qx, qy, sp * 2.2, 4, 0.5), fill: { color: g.color ?? 'ffffff', alpha: 0.35, feather: sp * 1.2 } },
        { d: sparkleD(qx, qy, sp, 4, 0.14), fill: { color: g.color ?? 'ffffff', glow: sp * 0.8, glowAlpha: 0.55 } },
      ] });
    }
  }
}

const DEF_SIZE: Partial<Record<ShapeKind, number>> = { heart: 256, star: 256, circle: 192, ring: 256, diamond: 192, sparkle: 192, line: 768, glow: 256, particles: 512 };

/** 도형 하나를 그린다. 색은 이미 hex 로 풀린 것(resolveColor 를 거친 것)을 받는다 */
export function renderShape(spec: ShapeSpec, resolve: (c: string) => string = (c) => resolveColor(c)): Rendered {
  const k = spec.shape;
  if (k === 'path') {
    if (!spec.path) throw new Error('path 도형에는 path(경로 문서)가 필요합니다');
    const doc = spec.path, cv = new Canvas(doc.size[0], doc.size[1]);
    const used = renderPathDoc(cv, { ...doc, progress: spec.progress ?? doc.progress, aa: spec.aa === false ? false : doc.aa }, resolve);
    return { canvas: cv, spec, colors: used };
  }
  if (k === 'cracked') {
    const src = spec.source, at = spec.sourceAt ?? [0, 0];
    if (!src) throw new Error('cracked 도형에는 source(그림)가 필요합니다');
    const cv = new Canvas(src.w, src.h), mask = new Float32Array(src.w * src.h);
    for (let i = 0; i < src.w * src.h; i++) {
      const a = src.data[i * 4 + 3] / 255;
      if (a > 0) cv.over(i, [src.data[i * 4], src.data[i * 4 + 1], src.data[i * 4 + 2]], a);
      mask[i] = clamp(a * 10, 0, 1);   // 그림이 있는 곳(옅은 유리 면 포함)에만 금
    }
    const col = hexRgb(spec.color ?? 'ffffff');
    renderCracks(cv, spec.cracks ?? [], at[0], at[1], col, { width: spec.crackWidth ?? 2.5, glow: spec.glow ?? 6, glowAlpha: spec.glowAlpha ?? 0.4, mask, aa: spec.aa !== false });
    return { canvas: cv, spec, colors: [normHex(spec.color ?? 'ffffff')] };
  }
  if (k === 'piece' && spec.source) {
    if (!spec.poly || spec.poly.length < 3) throw new Error('piece 도형에는 poly(화면 px 다각형)가 필요합니다');
    const src = spec.source, at = spec.sourceAt ?? [0, 0];
    const b = pieceBox(spec.poly, spec.grow ?? 0.5), cv = new Canvas(b.w, b.h);
    const m = pieceMask(b.w, b.h, spec.poly, b.x, b.y, { grow: spec.grow ?? 0.5, aa: spec.aa !== false });
    for (let j = 0; j < b.h; j++) for (let i = 0; i < b.w; i++) {
      const mm = m[j * b.w + i]; if (mm <= 0) continue;
      const sx = b.x + i - at[0], sy = b.y + j - at[1];
      if (sx < 0 || sy < 0 || sx >= src.w || sy >= src.h) continue;
      const q = (sy * src.w + sx) * 4, a = (src.data[q + 3] / 255) * mm;
      if (a > 0) cv.over(j * b.w + i, [src.data[q], src.data[q + 1], src.data[q + 2]], a);
    }
    if (spec.glass) glassOverlay(cv, spec.poly, b.x, b.y, (i, j) => {
      const mm = m[j * b.w + i], sx = b.x + i - at[0], sy = b.y + j - at[1];
      if (mm <= 0 || sx < 0 || sy < 0 || sx >= src.w || sy >= src.h) return 0;
      return (src.data[(sy * src.w + sx) * 4 + 3] / 255) * mm;
    }, spec.glass);
    return { canvas: cv, spec, colors: spec.glass ? ['ffffff', normHex(spec.glass.color ?? 'ffffff')] : ['ffffff'] };
  }
  if (k === 'piece') {
    if (!spec.poly || spec.poly.length < 3) throw new Error('piece 도형에는 poly(화면 px 다각형)가 필요합니다');
    const b = pieceBox(spec.poly, spec.grow ?? 1), cv = new Canvas(b.w, b.h);
    renderPiece(cv, spec.poly, b.x, b.y, hexRgb(spec.color ?? 'ffffff'), { grow: spec.grow ?? 1, aa: spec.aa !== false, alpha: spec.alpha });
    return { canvas: cv, spec, colors: [normHex(spec.color ?? 'ffffff')] };
  }
  if (k === 'waveband') {
    if (!spec.wave) throw new Error('waveband 도형에는 wave 가 필요합니다');
    const g = waveGeom(spec.wave), cv = new Canvas(g.W, g.H);
    if (spec.depth3d && (spec.colors?.length ?? 0) >= 5) {
      const [top, bot, bg, hi, shd] = spec.colors!.map(hexRgb), hz = clamp(spec.depth3d.haze, 0, 1);
      const toBg = (c: RGB): RGB => [c[0] + (bg[0] - c[0]) * hz, c[1] + (bg[1] - c[1]) * hz, c[2] + (bg[2] - c[2]) * hz];
      renderWave(cv, spec.wave, toBg(top), { bottom: toBg(bot), line: (spec.wave.lineWidth ?? 0) > 0 ? toBg(hi) : undefined, shade: shd,
        shadeAlpha: spec.depth3d.shadeAlpha, lineAlpha: spec.depth3d.lineAlpha, aa: spec.aa !== false, alpha: spec.alpha });
      return { canvas: cv, spec, colors: spec.colors!.map(normHex) };
    }
    const line = spec.color2 && (spec.wave.lineWidth ?? 0) > 0 ? hexRgb(spec.color2) : undefined;
    renderWave(cv, spec.wave, hexRgb(spec.color ?? 'ffffff'), { line, aa: spec.aa !== false, alpha: spec.alpha });
    return { canvas: cv, spec, colors: [normHex(spec.color ?? 'ffffff'), ...(line ? [normHex(spec.color2!)] : [])] };
  }
  if (!SHAPES.includes(k as any)) throw new Error(`모르는 도형: ${k} (${SHAPES.join('·')})`);
  const aa = spec.aa !== false;
  const col = hexRgb(spec.color ?? 'ffffff');
  const used = [normHex(spec.color ?? 'ffffff')];
  const glowC = spec.glowColor ? hexRgb(spec.glowColor) : undefined;
  if (spec.glowColor) used.push(normHex(spec.glowColor));
  const A = spec.alpha ?? 1;

  if (SCREEN_SHAPES.has(k)) return renderScreen(spec, col, used, aa, A);

  const S = Math.round(spec.size ?? DEF_SIZE[k] ?? 256);
  const lineTh = spec.stroke ?? Math.max(4, Math.round(S * 0.016));
  const glow = Math.max(0, spec.glow ?? (k === 'glow' ? 0 : k === 'line' ? lineTh * 3 : Math.round(S * 0.08)));
  const stroke = Math.max(1, spec.stroke ?? Math.max(2, Math.round(S * 0.06)));
  const pad = Math.ceil(glow * 1.2 + 2);
  const shade = spec.shade ?? 0.28;
  const base: PaintOpts = { fill: () => col, glow, glowColor: glowC, glowAlpha: spec.glowAlpha, aa, alpha: A, outline: spec.style === 'outline' ? stroke : undefined };

  if (k === 'line') {
    const th = lineTh;
    const cv = new Canvas(S + 2 * pad, th + 2 * pad), cy = cv.h / 2, r = th / 2;
    paintSdf(cv, (x, y) => sdCapsule(x, y, pad + r, cy, pad + S - r, cy, r), { ...base, outline: undefined });
    return { canvas: cv, spec, colors: used };
  }
  if (k === 'glow') {
    const cv = new Canvas(S, S), c = S / 2, core = hexRgb(spec.color2 ?? deriveHex(spec.color ?? 'ffffff', 'light', 0.75));
    if (!spec.color2) used.push(normHex(deriveHex(spec.color ?? 'ffffff', 'light', 0.75)));
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
      const r = Math.hypot(x + 0.5 - c, y + 0.5 - c) / c;
      if (r >= 1) continue;
      const fall = Math.exp(-4.5 * r * r) * (1 - r * r);   // 가장자리에서 정확히 0
      const i = y * S + x;
      cv.over(i, col, fall * A);
      const hot = Math.exp(-28 * r * r);
      if (hot > 0.002) cv.over(i, core, hot * A);
    }
    return { canvas: cv, spec, colors: used };
  }
  if (k === 'particles') {
    const cv = new Canvas(S, S), c = S / 2, R = rng(`deco-particles:${spec.seed ?? 1}`);
    const cols = (spec.colors?.length ? spec.colors : [spec.color ?? 'ffffff']).map(normHex);
    used.length = 0; used.push(...cols);
    const n = Math.round(spec.count ?? 40), spread = clamp(spec.spread ?? 0.9, 0.05, 1);
    const minR = spec.minR ?? Math.max(1.5, S * 0.006), maxR = spec.maxR ?? Math.max(minR + 1, S * 0.022);
    const g = spec.glow ?? Math.round(maxR * 2.2);
    for (let j = 0; j < n; j++) {
      // 가운데로 몰리는 분포(반지름 = √u 의 1.6제곱): 묶음처럼 보이게
      const ang = R.next() * Math.PI * 2, rr = Math.pow(R.next(), 0.8) * (c - maxR - g - 2) * spread;
      const x = c + Math.cos(ang) * rr, y = c + Math.sin(ang) * rr;
      const rad = minR + (maxR - minR) * Math.pow(R.next(), 2.2);
      const a = (0.45 + 0.55 * R.next()) * A, cc = hexRgb(cols[Math.floor(R.next() * cols.length) % cols.length]);
      const box: [number, number, number, number] = [x - rad - g - 2, y - rad - g - 2, x + rad + g + 2, y + rad + g + 2];
      paintSdf(cv, (px, py) => Math.hypot(px - x, py - y) - rad, { fill: () => cc, glow: g, glowAlpha: 0.5, aa, alpha: a }, box);
    }
    return { canvas: cv, spec, colors: used };
  }

  // 단일 SDF 도형
  let W = S, H = S;
  if (k === 'heart') H = Math.round(S * 1.104 / 1.207);
  if (k === 'diamond') H = Math.round(S * (spec.aspect ?? 1.4)), W = S;
  const cv = new Canvas(W + 2 * pad, H + 2 * pad);
  const cx = cv.w / 2, cy = cv.h / 2, top = pad, bot = pad + H;
  const opts: PaintOpts = { ...base, fill: vshade(col, top, bot, spec.style === 'outline' ? 0 : shade) };
  let sdf: (x: number, y: number) => number;
  if (k === 'heart') {
    const u = W / 1.207;   // 단위 1 = u px
    sdf = (x, y) => sdHeartUnit((x - cx) / u, (bot - y) / u) * u;
  } else if (k === 'circle') sdf = (x, y) => Math.hypot(x - cx, y - cy) - S / 2;
  else if (k === 'ring') { const th = stroke; sdf = (x, y) => Math.abs(Math.hypot(x - cx, y - cy) - (S / 2 - th / 2)) - th / 2; opts.outline = undefined; opts.fill = () => col; }
  else if (k === 'star') {
    const n = Math.max(3, Math.round(spec.points ?? 5)), rd = spec.round ?? S * 0.025;
    // 5각 별은 위아래가 비대칭이라 세로 가운데를 맞춘다
    const R0 = S / 2 - rd, oy = n % 2 ? (R0 - R0 * Math.cos(Math.PI / n)) / 2 : 0;
    const poly = starPoly(cx, cy + oy, R0, spec.inner ?? (n === 4 ? 0.38 : 0.45), n, ((spec.rotation ?? 0) * Math.PI) / 180);
    sdf = (x, y) => sdPolygon(x, y, poly) - rd;
  } else if (k === 'diamond') {
    const rd = spec.round ?? S * 0.02, hw = W / 2 - rd, hh = H / 2 - rd;
    const poly: V2[] = [[cx, cy - hh], [cx + hw, cy], [cx, cy + hh], [cx - hw, cy]];
    sdf = (x, y) => sdPolygon(x, y, poly) - rd;
  } else { // sparkle
    const main = sparklePoly(cx, cy, S / 2, spec.inner ?? 0.55, ((spec.rotation ?? 0) * Math.PI) / 180);
    const small = spec.cross === false ? null : sparklePoly(cx, cy, S * 0.27, spec.inner ?? 0.55, Math.PI / 4 + ((spec.rotation ?? 0) * Math.PI) / 180);
    sdf = (x, y) => (small ? Math.min(sdPolygon(x, y, main), sdPolygon(x, y, small)) : sdPolygon(x, y, main));
    // 반짝이는 가운데가 하얗게 빛나게
    const core = hexRgb(spec.color2 ?? 'ffffff');
    opts.fill = (x, y) => mix(core, col, clamp(Math.hypot(x - cx, y - cy) / (S * 0.32), 0, 1));
    if (!spec.glow) opts.glow = Math.round(S * 0.12);
    used.push(normHex(spec.color2 ?? 'ffffff'));
  }
  paintSdf(cv, sdf, opts);
  return { canvas: cv, spec, colors: used };
}

function renderScreen(spec: ShapeSpec, col: RGB, used: string[], aa: boolean, A: number): Rendered {
  const k = spec.shape;
  const [W, H] = (spec.screen ?? [spec.size ?? 1920, Math.round((spec.size ?? 1920) * 9 / 16)]).map((x) => Math.round(x));
  const cv = new Canvas(W, H), sc = W / 1920;   // 1920 폭 기준 길이를 비례로
  if (k === 'sunburst') {
    const c2 = hexRgb(spec.color2 ?? deriveHex(spec.color ?? '000000', 'light', 0.12));
    used.push(normHex(spec.color2 ?? deriveHex(spec.color ?? '000000', 'light', 0.12)));
    const n = Math.max(2, Math.round(spec.rays ?? 16)), seg = Math.PI / n;   // 2n 칸, 번갈아 두 색
    const rot = ((spec.rotation ?? 0) * Math.PI) / 180, [ux, uy] = spec.center ?? [0.5, 0.5], cx = W * ux, cy = H * uy;
    const glowC = spec.glowColor ? hexRgb(spec.glowColor) : null, gR = Math.hypot(W, H) * 0.32, fade = spec.fade ?? 0;
    const far = Math.hypot(Math.max(cx, W - cx), Math.max(cy, H - cy));
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const dx = x + 0.5 - cx, dy = y + 0.5 - cy, r = Math.hypot(dx, dy);
      let t = (Math.atan2(dy, dx) - rot) / seg; t = ((t % (2 * n)) + 2 * n) % (2 * n);
      const idx = Math.floor(t), f = t - idx;
      // 칸 경계까지 픽셀 거리 = r · 각도 차
      const dEdge = Math.min(f, 1 - f) * seg * r;
      let w2 = idx % 2 ? 1 : 0;
      if (aa && dEdge < 0.5) { const m = 0.5 + dEdge; w2 = idx % 2 ? m : 1 - m; }
      const c = mix(col, c2, w2), i = y * W + x;
      const a = fade > 0 ? A * (1 - fade * clamp(r / far, 0, 1)) : A;
      cv.over(i, c, a);
      if (glowC) { const g = Math.exp(-((r / gR) ** 2) * 2.2) * 0.85; if (g > 0.002) cv.over(i, glowC, g * A); }
    }
    if (glowC) used.push(normHex(spec.glowColor!));
  } else if (k === 'stripes') {
    const ang = ((spec.angle ?? 45) * Math.PI) / 180, P = (spec.period ?? 96) * sc, wd = (spec.width ?? 0.35) * P;
    const ca = Math.cos(ang), sa = Math.sin(ang);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const u = (x + 0.5) * ca + (y + 0.5) * sa, f = ((u % P) + P) % P;
      const d = Math.min(Math.abs(f - wd / 2), Math.abs(f - wd / 2 - P), Math.abs(f - wd / 2 + P)) - wd / 2;   // 줄 가운데에서
      const cov = aa ? clamp(0.5 - d, 0, 1) : d <= 0 ? 1 : 0;
      if (cov > 0) cv.over(y * W + x, col, cov * A);
    }
  } else if (k === 'grid') {
    const cell = (spec.cell ?? 120) * sc, th = (spec.stroke ?? 2) * sc, ox = (W / 2) % cell, oy = (H / 2) % cell;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const fx = (((x + 0.5 - ox) % cell) + cell) % cell, fy = (((y + 0.5 - oy) % cell) + cell) % cell;
      const d = Math.min(Math.min(fx, cell - fx), Math.min(fy, cell - fy)) - th / 2;
      const cov = aa ? clamp(0.5 - d, 0, 1) : d <= 0 ? 1 : 0;
      if (cov > 0) cv.over(y * W + x, col, cov * A);
    }
  } else if (k === 'vignette') {
    const inner = spec.width ?? 0.55, strength = spec.alpha ?? 0.85;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const nx = (x + 0.5) / W * 2 - 1, ny = (y + 0.5) / H * 2 - 1, r = Math.hypot(nx, ny) / Math.SQRT2;
      const t = clamp((r - inner * 0.72) / (1 - inner * 0.72), 0, 1), a = t * t * (3 - 2 * t);
      if (a > 0) cv.over(y * W + x, col, a * strength);
    }
  } else { // frame
    const m = (spec.width ?? 56) * sc, L = (spec.size && spec.size < 1000 ? spec.size : 220) * sc, th = (spec.stroke ?? 10) * sc, g = (spec.glow ?? 18) * sc;
    const dm = th * 1.8, accent = spec.color2 ? hexRgb(spec.color2) : col;
    if (spec.color2) used.push(normHex(spec.color2));
    const parts: ((x: number, y: number) => number)[] = [];
    for (const [sx, sy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]] as V2[]) {
      const ccx = sx < 0 ? m : W - m, ccy = sy < 0 ? m : H - m;
      // ㄱ자 두 팔: 모서리에서 화면 안쪽으로
      parts.push((x, y) => Math.min(
        sdBox(x - (ccx - sx * L / 2), y - ccy, L / 2, th / 2),
        sdBox(x - ccx, y - (ccy - sy * L / 2), th / 2, L / 2)) - 0);
      // 끝의 작은 마름모
      const dx = ccx - sx * (L + dm * 1.6), dy = ccy - sy * (L + dm * 1.6);
      parts.push((x, y) => (Math.abs(x - dx) + Math.abs(y - ccy)) / Math.SQRT2 - dm / 2);
      parts.push((x, y) => (Math.abs(x - ccx) + Math.abs(y - dy)) / Math.SQRT2 - dm / 2);
    }
    const sdf = (x: number, y: number) => { let d = Infinity; for (const p of parts) d = Math.min(d, p(x, y)); return d; };
    // 모서리 근처만 계산
    const R = L + dm * 3 + g * 1.3 + 4;
    for (const [bx, by] of [[0, 0], [W - m - R, 0], [0, H - m - R], [W - m - R, H - m - R]] as V2[])
      paintSdf(cv, sdf, { fill: () => col, glow: g, glowColor: spec.glowColor ? hexRgb(spec.glowColor) : accent, glowAlpha: spec.glowAlpha ?? 0.5, aa, alpha: A }, [bx, by, bx + m + R, by + m + R]);
  }
  return { canvas: cv, spec, colors: used };
}

const r4 = (x: number) => Math.round(x * 1e4) / 1e4;

// ------------------------------------------------------------------ 권장 크기·용도 (manifest)

/** 화면 가로 % 권장값과 쓰임. size 는 `vfx deco add` 의 size(화면 가로 %, 이미지 폭·settings.zoom 으로 scale 환산) */
export function recommend(spec: ShapeSpec, w: number, h: number): { size: number; depth: number; relativeTo: string; use: string } {
  switch (spec.shape) {
    case 'sunburst': return { size: 125, depth: 90, relativeTo: 'Camera', use: '화면 전체 배경(트랙 뒤). 카메라 회전에도 모서리가 비지 않게 125%. 천천히 rotationOffset 으로 돌리면 좋음' };
    case 'vignette': return { size: 100, depth: -2, relativeTo: 'Camera', use: '화면 가장자리 어둡게/물들이기(트랙 바로 앞, 작은 장식(-5 이하)보다 뒤라 그것들을 가리지 않음. 가운데는 투명)' };
    case 'frame': return { size: 100, depth: -60, relativeTo: 'Camera', use: '화면 네 모서리 장식(트랙 앞)' };
    case 'stripes': return { size: 110, depth: 80, relativeTo: 'Camera', use: '배경 위 줄무늬 질감(트랙 뒤). positionOffset 으로 흘리기' };
    case 'grid': return { size: 110, depth: 80, relativeTo: 'Camera', use: '배경 격자(트랙 뒤)' };
    case 'glow': return { size: 14, depth: 70, relativeTo: 'Camera', use: '부드러운 빛 점. 배경에 여러 개, 또는 박마다 크기 펄스(everyBeat)' };
    case 'particles': return { size: 30, depth: 60, relativeTo: 'Camera', use: '반짝이 가루 묶음. 배경 쪽에 두고 천천히 떠다니게' };
    case 'sparkle': return { size: 4, depth: -5, relativeTo: 'Camera', use: '반짝이. 화면 가장자리에 흩뿌리고 stagger 로 차례로 팝(size 0→4, OutBack)' };
    case 'line': return { size: 40, depth: -5, relativeTo: 'Camera', use: '가로선·속도선. rotation 으로 기울여 쓰기' };
    case 'heart': return { size: 7, depth: -5, relativeTo: 'Camera', use: '하트. ring·grid 로 둘러 배치, 박마다 크기 펄스' };
    case 'star': return { size: 6, depth: -5, relativeTo: 'Camera', use: '별. ring 배치 + spinSteps 회전' };
    case 'diamond': return { size: 5, depth: -5, relativeTo: 'Camera', use: '다이아몬드. grid·stagger 팝' };
    case 'ring': return { size: 18, depth: 40, relativeTo: 'Camera', use: '링. 드롭 진입에 크게 퍼지는 충격파(size 0→40, opacity 100→0)' };
    case 'path': return { size: Math.round((w / 1920) * 1000) / 10, depth: -5, relativeTo: 'Camera', use: '선·곡선 장식. size = 원래 픽셀 크기(1920 폭 화면 기준)' };
    case 'cracked': return { size: r4((w / (spec.screen?.[0] ?? 1920)) * 100), depth: 50, relativeTo: 'Camera', use: '금 간 그림(split --source --crack). 원래 그림과 같은 자리에 두고 바꿔 보인 뒤 조각으로 흩음' };
    case 'piece': return { size: r4((w / (spec.screen?.[0] ?? 1920)) * 100), depth: 85, relativeTo: 'Camera', use: '화면 조각(제자리면 한 장의 단색 배경, 트랙 뒤). position = manifest piece.center, 바깥으로 밀거나 돌려 갈라지게' };
    case 'waveband': return { size: r4((w / (spec.screen?.[0] ?? 1920)) * 100), depth: 90, relativeTo: 'Camera', use: '물결 띠(트랙 뒤). 가로로 layer.loopCam 만큼 흘린 뒤 되돌리면 끊김 없음, 층마다 속도를 달리해 시차' };
    default: return { size: 6, depth: -5, relativeTo: 'Camera', use: '작은 장식' };
  }
}

// ------------------------------------------------------------------ 세트 · 출력

export type GenItem = { spec: ShapeSpec; name: string; role?: string; frame?: { seq: string; index: number; of: number };
  /** manifest 항목에 그대로 더할 것(piece·layer) */ meta?: Record<string, any>; /** decoAdd 에 덮어쓸 것(position·tag …) */ deco?: Record<string, any> };
/** 팔레트 세트: 기준 색 하나 → 한 테마의 장식 묶음 (색 지정은 팔레트 역할 이름) */
export function paletteSet(seed: string | number = 1, o: { screen?: [number, number] } = {}): GenItem[] {
  const scr = o.screen;
  const it = (name: string, spec: ShapeSpec, role: string): GenItem => ({ name, role, spec });
  return [
    it('sunburst', { shape: 'sunburst', color: 'bg', color2: 'bg2', glowColor: 'deep', rays: 14, screen: scr }, '배경'),
    it('vignette', { shape: 'vignette', color: 'bg', screen: scr }, '화면 가장자리'),
    it('frame', { shape: 'frame', color: 'light', glowColor: 'main', screen: scr }, '모서리'),
    it('stripes', { shape: 'stripes', color: 'soft', alpha: 0.14, angle: 60, period: 110, width: 0.3, screen: scr }, '배경 질감'),
    it('grid', { shape: 'grid', color: 'light', alpha: 0.2, cell: 120, stroke: 3, screen: scr }, '배경 격자'),
    it('heart', { shape: 'heart', color: 'main', glowColor: 'light', size: 256 }, '주 장식'),
    it('heart-outline', { shape: 'heart', style: 'outline', color: 'light', glowColor: 'main', size: 256 }, '주 장식'),
    it('heart-small', { shape: 'heart', color: 'soft', glowColor: 'white', size: 128, glow: 10 }, '흩뿌림'),
    it('star', { shape: 'star', color: 'accent', glowColor: 'accent:light', size: 224 }, '강조'),
    it('sparkle', { shape: 'sparkle', color: 'light', color2: 'white', glowColor: 'main', size: 192 }, '반짝이'),
    it('diamond', { shape: 'diamond', color: 'soft', glowColor: 'light', size: 144 }, '흩뿌림'),
    it('circle', { shape: 'circle', color: 'deep', glowColor: 'main', size: 160, glow: 18 }, '점'),
    it('ring', { shape: 'ring', color: 'light', glowColor: 'main', size: 256 }, '충격파'),
    it('glow', { shape: 'glow', color: 'main', size: 256 }, '빛 점'),
    it('line', { shape: 'line', color: 'light', glowColor: 'main', size: 768 }, '선'),
    it('particles', { shape: 'particles', colors: ['white', 'light', 'accent'], count: 46, size: 512, seed }, '가루'),
  ];
}

export type ManifestEntry = {
  file: string; image: string; shape: ShapeKind; style?: string; role?: string; colors: string[]; pixels: [number, number];
  seed?: string | number; recommend: { size: number; depth: number; relativeTo: string; use: string }; decoAdd: Record<string, any>;
  frame?: { seq: string; index: number; of: number; progress: number };
  /** 이 그림을 만든 명령(vfx deco_gen … 그대로) */
  cmd?: string;
  /** split 조각: 화면 기준 중심·회전 기준점·바깥 방향 (Camera 좌표 x ±10 = 화면 가로, y ±10 = 세로, 위가 +) */
  piece?: Record<string, any>;
  /** waveband 층: 앞뒤 순서·파장·화면 기준 높이·흘리기 한 바퀴 */
  layer?: Record<string, any>;
};
export type Manifest = { generator: string; version: 1; base?: string; palette?: Record<string, string>; paletteWhy?: Record<string, string>; seed?: string | number; files: ManifestEntry[] };

/** 지정한 색 이름(팔레트 역할·base:…·hex)을 hex 로 풀어 놓은 사본 */
function resolveSpec(spec: ShapeSpec, ctx: { base?: string; palette?: Record<string, string> }): ShapeSpec {
  const r = (c?: string) => (c == null ? c : resolveColor(c, ctx));
  return { ...spec, color: r(spec.color), color2: r(spec.color2), glowColor: r(spec.glowColor), colors: spec.colors?.map((c) => resolveColor(c, ctx)) };
}

/** 그리고 쓴다: outDir 에 PNG 들과 manifest.json(있으면 같은 파일 이름 항목만 바꿈). levelDir 를 주면 image 는 레벨 폴더 기준 경로 */
export function generate(items: GenItem[], o: { outDir: string; levelDir?: string; base?: string; palette?: Palette; prefix?: string; seed?: string | number; write?: boolean; cmd?: string }): Manifest {
  const ctx = { base: o.base ?? o.palette?.base, palette: o.palette?.colors };
  const write = o.write !== false;
  if (write) fs.mkdirSync(o.outDir, { recursive: true });
  const relBase = o.levelDir ? path.relative(o.levelDir, o.outDir).split(path.sep).join('/') : '';
  if (o.levelDir && (relBase.startsWith('..') || path.isAbsolute(relBase))) throw new Error(`출력 폴더가 레벨 폴더 밖입니다: ${o.outDir}`);
  const entries: ManifestEntry[] = [];
  for (const item of items) {
    const spec = resolveSpec({ ...item.spec, seed: item.spec.seed ?? o.seed }, ctx);
    const r = renderShape(spec, (c) => resolveColor(c, ctx));
    const file = `${o.prefix ? o.prefix + '-' : ''}${item.name}.png`;
    if (write) fs.writeFileSync(path.join(o.outDir, file), r.canvas.png());
    const image = relBase ? `${relBase}/${file}` : file;
    const rec = recommend(spec, r.canvas.w, r.canvas.h);
    const tag = `deco_${(o.prefix ? o.prefix + '_' : '')}${item.frame ? item.frame.seq : item.name}`.replace(/[^\w]+/g, '_');
    entries.push({
      file, image, shape: spec.shape, style: spec.style, role: item.role, colors: [...new Set(r.colors)], pixels: [r.canvas.w, r.canvas.h],
      seed: spec.shape === 'particles' ? spec.seed ?? 1 : undefined, recommend: rec,
      decoAdd: { image, tag, size: rec.size, depth: rec.depth, relativeTo: rec.relativeTo, visible: true, ...(item.deco ?? {}) },
      frame: item.frame ? { ...item.frame, progress: Math.round((spec.progress ?? 1) * 1000) / 1000 } : undefined,
      cmd: o.cmd,
      ...(item.meta ?? {}),
    });
  }
  const man: Manifest = { generator: GENERATOR, version: 1, base: ctx.base ? normHex(ctx.base) : undefined, palette: o.palette?.colors, paletteWhy: o.palette?.why, seed: o.seed, files: entries };
  if (write) {
    const mf = path.join(o.outDir, 'manifest.json');
    let old: Manifest | null = null;
    try { old = JSON.parse(fs.readFileSync(mf, 'utf8')); } catch {}
    if (old && Array.isArray(old.files)) {
      const names = new Set(entries.map((e) => e.file));
      man.files = [...old.files.filter((e) => !names.has(e.file)), ...entries];
      if (!o.palette && old.palette) { man.palette = old.palette; man.paletteWhy = old.paletteWhy; man.base = man.base ?? old.base; }
    }
    fs.writeFileSync(mf, JSON.stringify(man, null, 2) + '\n');
  }
  return man;
}

// ------------------------------------------------------------------ 선·곡선 프리셋과 그려지는 프레임

export const CURVE_PRESETS = ['ribbon', 'spiral', 'heart-curve', 'heart-curve-fill', 'wave-dash', 'arc-brush', 'zigzag'] as const;
export type CurvePreset = (typeof CURVE_PRESETS)[number];
/** 프리셋 경로 문서 (색은 팔레트 역할 이름). scale 1 = 기본 픽셀 크기, 선 굵기·점선·글로우도 같이 비례 */
export function curvePreset(name: CurvePreset, scale = 1): PathDoc {
  const sz = (w: number, h: number): [number, number] => [Math.max(8, Math.round(w * scale)), Math.max(8, Math.round(h * scale))];
  switch (name) {
    case 'ribbon': { const size = sz(1024, 256), k = size[0] / 400;
      return { size, viewBox: [0, 0, 400, 100], pad: 6 * k, layers: [
        { d: ribbonD(8, 392, 50, 20, 192, 5, 30, 20), fill: { gradient: { type: 'linear', angle: 0, stops: ['light', 'main', 'deep'] } },
          stroke: { color: 'light', width: 1.2 * k, alpha: 0.7, glow: 9 * k, glowColor: 'main', glowAlpha: 0.35, join: 'round' } },
        { d: sineD(8, 392, 50, 20, 192, 20), stroke: { color: 'white', width: 1.4 * k, taper: [0, 0], taperLen: 0.5, alpha: 0.75 } },
      ] }; }
    case 'spiral': { const size = sz(512, 512), k = size[0] / 100;
      return { size, viewBox: [0, 0, 100, 100], layers: [{ d: spiralD(50, 50, 1.5, 42, 3.25), stroke: { gradient: ['white', 'light', 'main'], width: 4.2 * k, taper: [0.08, 1], taperLen: 0.6, cap: 'round', glow: 5 * k, glowColor: 'main', glowAlpha: 0.45 } }] }; }
    case 'heart-curve': { const size = sz(512, 512), k = size[0] / 100;
      return { size, viewBox: [0, 0, 100, 100], layers: [{ d: heartD(50, 51, 74), stroke: { gradient: ['light', 'main', 'soft', 'main', 'light'], width: 4 * k, cap: 'round', join: 'round', glow: 6 * k, glowColor: 'main', glowAlpha: 0.5 } }] }; }
    case 'heart-curve-fill': { const size = sz(512, 512), k = size[0] / 100;
      return { size, viewBox: [0, 0, 100, 100], layers: [{ d: heartD(50, 51, 74), fill: { gradient: { type: 'radial', stops: [[0, 'light'], [0.75, 'main'], [1, 'deep']] } },
        stroke: { color: 'white', width: 1.6 * k, alpha: 0.9, glow: 5 * k, glowColor: 'main', glowAlpha: 0.4 } }] }; }
    case 'wave-dash': { const size = sz(1024, 160), k = size[0] / 400;
      return { size, viewBox: [0, 0, 400, 62.5], layers: [{ d: sineD(8, 392, 31.25, 17, 128), stroke: { color: 'light', width: 2.6 * k, cap: 'round', dash: [9 * k, 6 * k], glow: 4 * k, glowColor: 'main', glowAlpha: 0.45 } }] }; }
    case 'arc-brush': { const size = sz(512, 512), k = size[0] / 100;
      return { size, viewBox: [0, 0, 100, 100], layers: [{ d: arcD(50, 50, 40, 150, 420), stroke: { gradient: ['accent', 'main'], width: 7 * k, taper: [0.05, 0.12], cap: 'round', glow: 4 * k, glowColor: 'main', glowAlpha: 0.35 } }] }; }
    case 'zigzag': { const size = sz(768, 192), k = size[0] / 400, pts: [number, number][] = [];
      for (let j = 0; j <= 8; j++) pts.push([20 + j * 45, j % 2 ? 22 : 78]);
      return { size, viewBox: [0, 0, 400, 100], layers: [{ d: polylineD(pts), stroke: { color: 'soft', width: 5 * k, join: 'miter', cap: 'square', glow: 4 * k, glowColor: 'main', glowAlpha: 0.4 } }] }; }
  }
}
/** 세트에 넣는 곡선들 */
export function curveSet(scale = 1): GenItem[] {
  const role: Record<CurvePreset, string> = { ribbon: '물결 리본', spiral: '나선', 'heart-curve': '곡선 하트(선)', 'heart-curve-fill': '곡선 하트(채움)', 'wave-dash': '점선 물결', 'arc-brush': '붓 호', zigzag: '지그재그(miter 이음)' };
  return CURVE_PRESETS.map((n) => ({ name: n, role: role[n], spec: { shape: 'path', path: curvePreset(n, scale) } }));
}
/** 같은 곡선을 1/n … n/n 만큼 그린 프레임 n장 (그려지는 효과). 모든 프레임은 같은 캔버스 크기라 장식 scale 이 바뀌지 않는다 */
export function frameItems(item: GenItem, n: number): GenItem[] {
  if (item.spec.shape !== 'path') throw new Error('프레임은 path(선·곡선) 도형만 됩니다');
  const N = Math.max(2, Math.min(240, Math.round(n))), w = String(N).length;
  return Array.from({ length: N }, (_, j) => ({ ...item, name: `${item.name}-f${String(j + 1).padStart(Math.max(2, w), '0')}`, frame: { seq: item.name, index: j + 1, of: N }, spec: { ...item.spec, progress: (j + 1) / N } }));
}
/** 프레임들을 넣는 imageSequence 인자 (gapMs = 전체 박 × 60000 / bpm / 프레임 수) */
export function sequenceHint(entries: ManifestEntry[], beats = 2, bpm = 120) {
  const fr = entries.filter((e) => e.frame).sort((a, b) => a.frame!.index - b.frame!.index);
  if (!fr.length) return null;
  return { tag: fr[0].decoAdd.tag, images: fr.map((e) => e.image), gapMs: Math.round((beats * 60000) / bpm / fr.length) };
}

// ------------------------------------------------------------------ 미리보기 격자

/** 여러 폴더(각각 manifest.json)를 한 장에: 폴더 하나 = 한 줄, 칸마다 어두운 바둑판 위에 PNG 를 비율 유지로 줄여 얹음(키우지는 않음).
 *  폴더 이름 끝에 "::zoom" 을 붙이면 그 줄은 칸에 맞게 키움(최근접, 작은 이미지의 안티에일리어싱 픽셀을 보려고).
 *  줄 왼쪽 끝에는 팔레트 색 띠. 글자는 없다(순서는 manifest 순서). */
export function previewSheet(dirs: string[], o: { cell?: number; gap?: number } = {}): Canvas {
  const cell = o.cell ?? 160, gap = o.gap ?? 10;
  const rows = dirs.map((dz) => {
    const zoom = dz.endsWith('::zoom'), d = zoom ? dz.slice(0, -6) : dz;
    const man: Manifest = JSON.parse(fs.readFileSync(path.join(d, 'manifest.json'), 'utf8'));
    return { man, zoom, imgs: man.files.map((f) => decodePng(new Uint8Array(fs.readFileSync(path.join(d, f.file))))) };
  });
  const cols = Math.max(...rows.map((r) => r.imgs.length)) + 1;
  const W = gap + cols * (cell + gap), H = gap + rows.length * (cell + gap);
  const cv = new Canvas(W, H);
  for (let i = 0; i < W * H; i++) cv.over(i, [18, 18, 22], 1);
  rows.forEach((row, ry) => {
    const y0 = gap + ry * (cell + gap);
    // 팔레트 띠
    const pal = Object.values(row.man.palette ?? {});
    pal.forEach((hex, j) => {
      const bh = cell / Math.max(1, pal.length), c = hexRgb(hex);
      for (let y = Math.floor(y0 + j * bh); y < Math.floor(y0 + (j + 1) * bh); y++) for (let x = gap; x < gap + cell; x++) cv.over(y * W + x, c, 1);
    });
    row.imgs.forEach((im, cx) => {
      const x0 = gap + (cx + 1) * (cell + gap);
      for (let y = 0; y < cell; y++) for (let x = 0; x < cell; x++) {
        const chk = ((x >> 4) + (y >> 4)) % 2 ? 40 : 30;
        cv.over((y0 + y) * W + x0 + x, [chk, chk, chk + 4], 1);
      }
      const s = row.zoom ? Math.min(cell / im.w, cell / im.h) : Math.min(1, cell / im.w, cell / im.h), dw = Math.max(1, Math.round(im.w * s)), dh = Math.max(1, Math.round(im.h * s));
      const ox = x0 + Math.floor((cell - dw) / 2), oy = y0 + Math.floor((cell - dh) / 2);
      // 상자 평균 축소 (premultiplied)
      for (let y = 0; y < dh; y++) for (let x = 0; x < dw; x++) {
        const sx0 = Math.floor(x / s), sx1 = Math.max(sx0 + 1, Math.floor((x + 1) / s)), sy0 = Math.floor(y / s), sy1 = Math.max(sy0 + 1, Math.floor((y + 1) / s));
        let r = 0, g = 0, b = 0, a = 0, n = 0;
        for (let yy = sy0; yy < Math.min(sy1, im.h); yy++)
          for (let xx = sx0; xx < Math.min(sx1, im.w); xx++) {
            const k = (yy * im.w + xx) * 4, al = im.data[k + 3] / 255;
            r += im.data[k] * al; g += im.data[k + 1] * al; b += im.data[k + 2] * al; a += al; n++;
          }
        if (!n || a <= 0) continue;
        cv.over((oy + y) * W + ox + x, [r / a, g / a, b / a], a / n);
      }
    });
  });
  return cv;
}

// ------------------------------------------------------------------ CLI

// ------------------------------------------------------------------ 플랫 재료: 화면 조각 · 물결 띠 (cli/decoflat.ts)

const camX = (px: number, SW: number) => r4((px / SW - 0.5) * 20);
const camY = (py: number, SH: number) => r4((0.5 - py / SH) * 20);
export type SplitBuild = { mode: SplitMode; count: number; angle?: number; center?: [number, number]; seed?: string | number; screen?: [number, number];
  color?: string; colors?: string[]; grow?: number; bleed?: number; name?: string; depth?: number; aa?: boolean;
  /** 그림 조각: 화면 대신 이 그림(1 px = 1920 폭 화면 1 px)을 나눈다. at = 그림 중심 Camera 좌표(기본 0,0) */
  source?: { w: number; h: number; data: Uint8Array; at?: [number, number]; file?: string };
  /** source 와 함께: 금 간 그림 한 장(<name>-cracked) 더. 값 = 금 선 굵기 px */
  crack?: number; crackColor?: string;
  /** source 조각 중 그림이 거의 없는 것(최대 알파 < minAlpha) 은 뺀다. 기본 0.03 */
  minAlpha?: number;
  /** source 조각을 빛나는 유리 파편으로(가장자리 하이라이트·윤기·반짝이). sparkle 은 조각 하나 건너 하나 */
  glass?: GlassStyle };
/** 화면 조각 세트: 조각마다 GenItem 하나. manifest piece = 중심·회전 기준점·바깥 방향, decoAdd = 제자리(position·size) */
export function splitItems(o: SplitBuild): GenItem[] {
  const [SW, SH] = o.screen ?? [1920, 1080];
  const name = o.name ?? `split-${o.mode}`;
  const src = o.source;
  // 그림 조각: 그림이 놓인 화면 범위(정수 px)를 화면처럼 나눈 뒤 화면 px 로 옮긴다
  const region = src ? { x: Math.round(SW / 2 + ((src.at?.[0] ?? 0) / 20) * SW - src.w / 2), y: Math.round(SH / 2 - ((src.at?.[1] ?? 0) / 20) * SH - src.h / 2), w: src.w, h: src.h } : null;
  let pieces = region
    ? splitPolys(o.mode, o.count, { screen: [region.w, region.h], angle: o.angle, center: o.center, bleed: 0, rand: rng(`${o.seed ?? 1}:split`).next })
        .map((p) => ({ ...p, poly: p.poly.map((q) => [q[0] + region.x, q[1] + region.y] as Pt) }))
    : splitPolys(o.mode, o.count, { screen: [SW, SH], angle: o.angle, center: o.center, bleed: o.bleed, rand: rng(`${o.seed ?? 1}:split`).next });
  const allPolys = pieces.map((p) => p.poly);
  if (src && region) {   // 그림이 거의 없는 조각(그림 바깥 모서리)은 뺀다
    const minA = o.minAlpha ?? 0.03;
    pieces = pieces.filter((p) => {
      const b = pieceBox(p.poly, 0);
      for (let y = b.y; y < b.y + b.h; y += 2) for (let x = b.x; x < b.x + b.w; x += 2) {
        const sx = x - region.x, sy = y - region.y;
        if (sx < 0 || sy < 0 || sx >= src.w || sy >= src.h || !inConvex(p.poly, x + 0.5, y + 0.5)) continue;
        if (src.data[(sy * src.w + sx) * 4 + 3] / 255 >= minA) return true;
      }
      return false;
    }).map((p, i) => ({ ...p, index: i }));
  }
  const c: Pt = region ? [region.x + (o.center?.[0] ?? 0.5) * region.w, region.y + (o.center?.[1] ?? 0.5) * region.h] : [(o.center?.[0] ?? 0.5) * SW, (o.center?.[1] ?? 0.5) * SH];
  const total = SW * SH, grow = o.grow ?? (src ? 0.5 : 1), n = pieces.length, dig = n >= 10 ? 2 : 1;
  const tagBase = `deco_${name}`.replace(/[^\w]+/g, '_');
  // slash: "/" 띠가 가운데 기준 왼쪽 띠는 왼쪽, 오른쪽 띠는 오른쪽으로 빠진다. 방향 = 가로 + 띠 방향으로 SLASH_TILT 만큼 비스듬히
  // (오른쪽 띠는 오른쪽 위, 왼쪽 띠는 왼쪽 아래). 거리(outwardCam = distance 1) = 가장 안쪽 띠가 화면 밖으로 다 나가는 거리
  // × (1 + SLASH_SPREAD × 바깥 순위) → 바깥 띠일수록 더 멀리 가서 띠 사이 틈도 같이 벌어진다(같은 ease 라 서로 추월하지 않음).
  // 가운데에 걸친 띠(홀수 장의 가운데)는 바깥 방향이 없어 bgSplit 에서 제자리에서 사라진다.
  const slash = new Map<number, { u: [number, number]; L: number; rank: number; spread: number }>();
  if (o.mode === 'slash' && n > 1) {
    const SLASH_TILT = 0.3, SLASH_SPREAD = 0.35;
    const a = ((o.angle ?? SLASH_ANGLE) * Math.PI) / 180, d: Pt = [Math.cos(a), Math.sin(a)];   // 띠 방향, y 위
    const info = pieces.map((p) => {
      const b = pieceBox(p.poly, grow), sx = polyCentroid(p.poly)[0] - c[0];
      if (Math.abs(sx) <= 1) return null;
      const sg = Math.sign(sx), vx = sg * (1 + SLASH_TILT * Math.abs(d[0])), vy = sg * SLASH_TILT * d[1], Lv = Math.hypot(vx, vy);
      const u: [number, number] = [vx / Lv, vy / Lv];
      const shiftX = sg > 0 ? SW - b.x : b.x + b.w;   // 조각 범위 전체가 화면 밖으로
      return { i: p.index, sg, dist: Math.abs(sx), u, exit: shiftX / Math.abs(u[0]) };
    });
    const Lmax = Math.max(...info.map((x) => x?.exit ?? 0));
    for (const x of info) if (x) {
      const rank = info.filter((y) => y && y.sg === x.sg && y.dist < x.dist).length;
      slash.set(x.i, { u: x.u, L: Lmax * (1 + SLASH_SPREAD * rank), rank, spread: SLASH_SPREAD });
    }
  }
  const items: GenItem[] = pieces.map((p) => {
    const b = pieceBox(p.poly, grow), cx = b.x + b.w / 2, cy = b.y + b.h / 2;
    const ctr = polyCentroid(p.poly);
    let ux = 0, uy = 0;
    if (o.mode === 'radial' && p.angle !== undefined && n > 1) { const t = (p.angle * Math.PI) / 180; ux = Math.sin(t); uy = Math.cos(t); }
    else if (o.mode === 'slash') { const q = slash.get(p.index); if (q) [ux, uy] = q.u; }
    else { const dx = ctr[0] - c[0], dy = c[1] - ctr[1], L = Math.hypot(dx, dy); if (L > 1) { ux = dx / L; uy = dy / L; } }
    const sl = slash.get(p.index), Lpx = sl ? sl.L : SW;
    // 회전 기준점: radial 은 갈라지는 중심(꼭짓점), 나머지는 조각 무게중심
    const pv: Pt = o.mode === 'radial' ? c : ctr;
    const idx = String(p.index + 1).padStart(dig, '0');
    const color = o.colors?.length ? o.colors[p.index % o.colors.length] : o.color ?? 'main';
    const clippedArea = Math.abs(polyArea(p.poly));
    return {
      name: `${name}-${idx}`,
      spec: { shape: 'piece' as ShapeKind, poly: p.poly, grow, color, screen: [SW, SH] as [number, number], aa: o.aa,
        ...(src && region ? { source: { w: src.w, h: src.h, data: src.data }, sourceAt: [region.x, region.y] as [number, number] } : {}),
        ...(src && o.glass ? { glass: { ...o.glass, sparkle: p.index % 2 === 0 ? o.glass.sparkle : 0 } } : {}) },
      meta: { piece: {
        set: name, mode: o.mode, index: p.index, of: n,
        center: [camX(cx, SW), camY(cy, SH)], centerPx: [r4(cx), r4(cy)],
        centroid: [camX(ctr[0], SW), camY(ctr[1], SH)],
        pivot: [camX(pv[0], SW), camY(pv[1], SH)], pivotPx: [r4(pv[0] - b.x), r4(pv[1] - b.y)],
        outward: [r4(ux), r4(uy)], outwardCam: [r4(ux * 20 * Lpx / SW), r4(uy * 20 * Lpx / SH)],
        ...(sl ? { slash: { rank: sl.rank, spread: sl.spread, distancePx: r4(sl.L) } } : {}),
        angle: p.angle !== undefined ? r4(((p.angle % 360) + 360) % 360) : undefined, t: p.t,
        areaShare: r4(clippedArea / total), boxPx: [b.x, b.y, b.w, b.h], screen: [SW, SH], grow,
      } },
      deco: { position: [camX(cx, SW), camY(cy, SH)], tag: `${tagBase}_${idx} ${tagBase}`, ...(o.depth !== undefined ? { depth: o.depth } : {}) },
    };
  });
  if (src && region && o.crack) {   // 금 간 그림: 원래 그림 + 조각 경계(= 금) 선, 그림이 있는 곳에만
    const rcx = region.x + region.w / 2, rcy = region.y + region.h / 2;
    items.push({ name: `${name}-cracked`, role: '금 간 그림(원래 그림 자리에 바꿔 보임)',
      spec: { shape: 'cracked' as ShapeKind, source: { w: src.w, h: src.h, data: src.data }, sourceAt: [region.x, region.y], cracks: crackSegments(allPolys, region), crackWidth: o.crack,
        color: o.crackColor ?? 'ffffff', screen: [SW, SH], aa: o.aa },
      meta: { piece: { set: name, role: 'cracked', of: n, center: [camX(rcx, SW), camY(rcy, SH)], boxPx: [region.x, region.y, region.w, region.h], screen: [SW, SH], source: src.file } },
      deco: { position: [camX(rcx, SW), camY(rcy, SH)], tag: `${tagBase}_cracked`, ...(o.depth !== undefined ? { depth: o.depth } : {}) } });
  }
  return items;
}

export type WaveBuild = { wavelength?: number; amplitude?: number; phase?: number; base?: number; side?: 'below' | 'above'; screen?: [number, number];
  color?: string; lineColor?: string; lineWidth?: number; layers?: number; seed?: string | number; name?: string; depth?: number; aa?: boolean; minWidth?: number;
  /** 그림 폭 상한 px(기본 2048, 0 = 없음): 넘는 층은 화면을 줄인 좌표로 그린다(비율·loopCam·권장 size 그대로, 조금 흐려짐) */
  maxWidth?: number;
  /** 대기 원근 0~1: 뒤 층일수록 배경색(bg) 쪽으로 섞는다(흐리고 대비 낮게; 밝은 배경이면 밝은 쪽으로). 기본 0(preset depth 0.6), 앞 층은 그대로 */
  haze?: number;
  /** 섞을 배경색(대기 원근 기준). 기본 = 기준색:dark:0.7(어두운 배경) */
  bg?: string;
  /** 층 세트 입체 그리기(기본 끔, preset depth 면 켬): 세로 그라데이션 + 능선 하이라이트(highlight px) + 능선 바깥 그림자(shadow px) */
  gradient?: boolean; highlight?: number; shadow?: number;
  /** 이름 붙인 출발점: depth = 초안 D(gradient · haze 0.6 · highlight 3 · shadow 26). 준 옵션이 언제나 우선 */
  preset?: string };
/** 물결 띠 하나, 또는 layers N 층 세트(뒤 → 앞: 밝고 높고 잔잔 → 어둡고 낮고 크게, 위상은 시드) */
export const WAVE_PRESETS = ['depth'];
function wavePreset(p?: string) { if (p != null && !WAVE_PRESETS.includes(p)) throw new Error(`waveband --preset 은 ${WAVE_PRESETS.join(' | ')} 입니다: ${p}`); return p; }
export function waveItems(o: WaveBuild): GenItem[] {
  const [SW, SH] = o.screen ?? [1920, 1080];
  const N = o.layers ?? 1;
  if (!(Number.isInteger(N) && N >= 1 && N <= 12)) throw new Error(`층 수는 1~12 정수입니다: ${o.layers}`);
  const name = o.name ?? (N > 1 ? 'waves' : 'waveband');
  const tagBase = `deco_${name}`.replace(/[^\w]+/g, '_');
  const R = rng(`${o.seed ?? 1}:waves`);
  const col0 = o.color ?? 'base';
  const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
  const out: GenItem[] = [];
  for (let i = 0; i < N; i++) {
    const t = N === 1 ? 1 : i / (N - 1);
    const single = N === 1;
    const wavelength = Math.round(single ? o.wavelength ?? 480 : (o.wavelength ?? SW * 0.42) * lerp(0.6, 1.35, t));
    const amplitude = single ? o.amplitude ?? 36 : (o.amplitude ?? SH * 0.045) * lerp(0.55, 1.25, t);
    const base = single ? o.base ?? SH * 0.3 : (o.base ?? SH * 0.4) * lerp(1.55, 0.45, t);
    const phase = single ? o.phase ?? 0 : (o.phase ?? 0) + Math.round(R.next() * 360);
    // 입체(층 세트 기본): 층 색은 모두 같은 그라데이션(능선 밝게 → 아래 어둡게)에서 출발해, 먼 층(t 작음)일수록 배경색 쪽으로 섞인다(대기 원근).
    // 앞 층(t = 1)이 가장 진하고 대비가 크다. 능선 하이라이트는 뒤로 갈수록 가늘게, 그림자는 앞 층들이 뒤 층 위에 드리운다(맨 뒤 층은 없음).
    const pd = o.preset === 'depth';
    const g3 = !single && (o.gradient ?? pd);
    const hz = single ? 0 : Math.min(1, Math.max(0, o.haze ?? (pd ? 0.6 : 0))) * (1 - t);
    const color0 = single ? col0 : t < 0.5 ? `${col0}:light:${r3((0.5 - t) * 1.3)}` : t > 0.5 ? `${col0}:dark:${r3((t - 0.5) * 0.7)}` : col0;
    const color = g3 ? `${col0}:light:0.3` : color0;
    const bgCol = o.bg ?? `${col0}:dark:0.7`;
    // 그리기 색: 입체면 [능선, 아래, 배경, 하이라이트, 그림자], 단색 층에 haze 만 주면 [층색, 층색, 배경, 층색, -] (배경 쪽으로만 섞음)
    const g3colors = g3 ? [`${col0}:light:0.3`, `${col0}:dark:0.55`, bgCol, `${col0}:light:0.8`, `${bgCol}:dark:0.6`]
      : hz > 0 ? [color0, color0, bgCol, color0, `${bgCol}:dark:0.6`] : undefined;
    const hlW = g3 ? (o.highlight ?? 3) * lerp(0.5, 1, t) : 0, shW = g3 && i > 0 ? (o.shadow ?? 26) * lerp(0.6, 1, t) : 0;
    const full: WaveSpec = { wavelength, amplitude: r3(amplitude), phase, base: r3(base), side: o.side ?? 'below', screen: [SW, SH],
      lineWidth: g3 ? r3(hlW) : o.lineWidth ?? 0, minWidth: o.minWidth, ...(shW > 0 ? { shadow: r3(shW) } : {}) };
    // 폭 상한: 넘으면 화면을 sc 배로 줄인 좌표로 그린다(Camera 좌표·loopCam·권장 size 는 비율이라 그대로, 게임에서 size 로 늘어남)
    const maxW = o.maxWidth ?? 2048;
    let sc = 1, wave = full, g = waveGeom(full);
    const scaled = (k: number): WaveSpec => ({ ...full, wavelength: wavelength * k, amplitude: r3(amplitude * k), base: r3(base * k), screen: [SW * k, SH * k],
      lineWidth: (full.lineWidth ?? 0) * k, ...(full.shadow ? { shadow: full.shadow * k } : {}), minWidth: o.minWidth !== undefined ? o.minWidth * k : undefined });
    if (maxW > 0 && g.W > maxW) {
      sc = maxW / g.W;
      for (let tries = 0; tries < 200; tries++) { wave = scaled(sc); g = waveGeom(wave); if (g.W <= maxW) break; sc *= 0.99; }
    }
    const [sw, sh] = wave.screen as [number, number];
    const idx = String(i + 1).padStart(N >= 10 ? 2 : 1, '0');
    const nm = single ? name : `${name}-${idx}`;
    const order = single ? 'single' : i === 0 ? 'back' : i === N - 1 ? 'front' : 'mid';
    out.push({
      name: nm,
      spec: { shape: 'waveband' as ShapeKind, wave, color, color2: o.lineColor ?? (o.lineWidth ? `${col0}:light:0.6` : undefined), screen: [sw, sh], aa: o.aa,
        ...(g3colors ? { colors: g3colors, depth3d: { haze: hz, shadeAlpha: 0.22, lineAlpha: 0.85 } } : {}) },
      meta: { layer: {
        set: name, index: i, of: N, order, frontRank: N - 1 - i,
        wavelengthPx: r3(g.lambda / sc), amplitudePx: r3(amplitude), phaseDeg: phase, side: wave.side,
        baseHeightPx: r3(base), baseHeightScreen: r4(base / SH), crestScreen: r4((base + amplitude) / SH), troughScreen: r4(Math.max(0, base - amplitude) / SH),
        tileWidthPx: g.W, periods: g.k, loopPx: g.lambda, loopCam: r4((g.lambda / sw) * 20),
        center: [camX(g.centerPx[0], sw), camY(g.centerPx[1], sh)], speed: r3(single ? 1 : lerp(0.35, 1, t)), screen: [SW, SH],
        ...(sc < 1 ? { renderScale: r4(sc) } : {}), ...(hz > 0 ? { haze: r3(hz) } : {}), ...(g3 ? { gradient: true, highlightPx: r3(hlW), shadowPx: r3(shW) } : {}),
      } },
      deco: { position: [camX(g.centerPx[0], sw), camY(g.centerPx[1], sh)], tag: single ? `${tagBase}` : `${tagBase}_${idx} ${tagBase}`, depth: o.depth !== undefined ? o.depth + (N - 1 - i) : 90 - i * 4 },
    });
  }
  return out;
}

const HELP = `장식 PNG 생성기 (레벨 파일은 건드리지 않음)

  node editor/tools/deco-gen.ts shape <도형> --out <폴더> [옵션]      도형 하나
  node editor/tools/deco-gen.ts set --base <#hex> --out <폴더> [--seed s] [--prefix p]   팔레트 묶음(16장)
  node editor/tools/deco-gen.ts palette --base <#hex> [--seed s]       팔레트 색만 보기
  node editor/tools/deco-gen.ts preview <폴더>[::zoom]... --out <sheet.png>   미리보기 격자 한 장 (::zoom = 그 줄을 키워 보기)
  node editor/tools/deco-gen.ts path --out <폴더> (--d "<SVG path>" | --preset <이름> | --spec <문서.json>) [선·채우기 옵션] [--frames N]
  node editor/tools/deco-gen.ts curves --base <#hex> --out <폴더> [--scale 1] [--prefix p]   곡선 프리셋 ${CURVE_PRESETS.length}장

  선·곡선(path): --size 512x512  --view x,y,w,h (경로 좌표계, 가운데 맞춤)  --pad px
    --width px  --cap butt|round|square  --join round|bevel|miter  --miter-limit 4  --dash 12,8  --dash-offset px
    --color 색 | --gradient a,b,c (시작→끝)  --taper 0.2,0.1 (시작·끝 굵기 비율)  --taper-len 0.35  --glow px --glow-color 색
    --fill 색 | --fill-gradient a,b[,c] [--fill-radial] [--fill-angle 90]  --fill-rule evenodd|nonzero  --no-stroke
    --progress 0..1 (이만큼만 그림)  --frames N (1/N … N/N 그린 N장, 이름-f01…; imageSequence 인자를 알려 줌)  --beats 2 --bpm 120 (gapMs 계산)
    프리셋: ${CURVE_PRESETS.join(' ')}

  --level <레벨.adofai 또는 폴더>  주면 --out 은 레벨 폴더 기준(예 --out deco), manifest 의 image 도 레벨 폴더 기준 경로
  --color <색>       "#ff66aa" · "base" · "base:light" · "base:dark:0.5" · "base:comp" · 팔레트 역할(bg bg2 deep main soft light white accent)
  --color2 --glow-color --colors a,b,c   보조 색 · 글로우 색 · 파티클 색 목록
  --base <#hex>      기준 색   --size <px>   --stroke <px>   --glow <px>   --no-aa   --seed <s>   --name <파일 이름>
  --style fill|outline  --points N  --inner R  --rays N  --angle 도  --period px  --cell px  --count N  --alpha 0..1
  --screen 1920x1080   화면 도형(sunburst stripes grid vignette frame) 캔버스
  --json             결과 manifest 를 JSON 으로

도형: ${SHAPES.join(' ')}`;

const BOOL_OPTS = new Set(['json', 'pretty', 'help', 'dry-run', 'add', 'overwrite', 'fill-radial', 'glass']);
function parseArgs(argv: string[]) {
  const pos: string[] = [], opt: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      const k = eq > 0 ? a.slice(2, eq) : a.slice(2);
      if (eq > 0) opt[k] = a.slice(eq + 1);
      else if (k.startsWith('no-')) opt[k.slice(3)] = false;
      else if (!BOOL_OPTS.has(k) && i + 1 < argv.length && !argv[i + 1].startsWith('--')) opt[k] = argv[++i];
      else opt[k] = true;
    } else pos.push(a);
  }
  return { pos, opt };
}
function levelDirOf(p: string | boolean | undefined): string | undefined {
  if (typeof p !== 'string') return undefined;
  const abs = path.resolve(p);
  return fs.existsSync(abs) && fs.statSync(abs).isDirectory() ? abs : path.dirname(abs);
}
const num = (v: any) => (v === undefined || v === true || v === false ? undefined : Number(v));

/** 그릴 것: shape · set · path · curves 의 옵션을 GenItem 목록으로. seq = --frames 로 만든 프레임 묶음 이름 */
export type GenPlan = { items: GenItem[]; base?: string; palette?: Palette; seed: string | number; prefix?: string; seq?: string; frames?: number };
export function planItems(cmd: string, shapeArg: string | undefined, opt: Record<string, string | boolean>, readFile: (p: string) => string = (p) => fs.readFileSync(p, 'utf8'),
  readBin: (p: string) => Uint8Array = (p) => new Uint8Array(fs.readFileSync(path.resolve(p)))): GenPlan {
  const s = (k: string) => (typeof opt[k] === 'string' ? (opt[k] as string) : undefined);
  const list = (k: string) => s(k)?.split(',').map((x) => x.trim()).filter(Boolean);
  const nums = (k: string) => list(k)?.map(Number);
  const seed = s('seed') ?? 1, base = s('base'), prefix = s('prefix');
  const pal = base ? makePalette(base, seed) : undefined;
  const scr = s('screen') ? (s('screen')!.split(/[x×,]/).map(Number) as [number, number]) : undefined;
  if (cmd === 'set') {
    if (!base) throw new Error('--base 가 필요합니다 (예 --base "#ff6fa8")');
    return { items: paletteSet(seed, { screen: scr }), base, palette: pal, seed, prefix };
  }
  if (cmd === 'curves') return { items: curveSet(num(opt.scale) ?? 1), base, palette: pal, seed, prefix };
  if (cmd === 'path') {
    let doc: PathDoc, name: string;
    if (s('preset')) {
      if (!CURVE_PRESETS.includes(s('preset') as any)) throw new Error(`모르는 프리셋: ${s('preset')} (${CURVE_PRESETS.join(' ')})`);
      doc = curvePreset(s('preset') as CurvePreset, num(opt.scale) ?? 1); name = s('preset')!;
    } else if (s('spec')) {
      const j = JSON.parse(readFile(s('spec')!));
      doc = Array.isArray(j) ? { size: [512, 512], layers: j } : j; name = path.basename(s('spec')!).replace(/\.json$/i, '');
    } else if (s('d')) {
      const stroke: any = opt.stroke === false ? null : {
        color: s('color') ?? (base ? 'base' : undefined), gradient: list('gradient'), width: num(opt.width), cap: s('cap'), join: s('join'), miterLimit: num(opt['miter-limit']),
        dash: nums('dash'), dashOffset: num(opt['dash-offset']), taper: nums('taper'), taperLen: num(opt['taper-len']), glow: num(opt.glow), glowColor: s('glow-color'), glowAlpha: num(opt['glow-alpha']), alpha: num(opt.alpha),
      };
      if (stroke) for (const k of Object.keys(stroke)) if (stroke[k] === undefined) delete stroke[k];
      const fill: any = s('fill') ? { color: s('fill') } : list('fill-gradient') ? { gradient: { type: opt['fill-radial'] ? 'radial' : 'linear', stops: list('fill-gradient'), angle: num(opt['fill-angle']) } } : null;
      if (fill && s('fill-rule')) fill.rule = s('fill-rule');
      const size = (s('size')?.split(/[x×,]/).map(Number) ?? [512, 512]) as [number, number];
      if (size.length === 1) size.push(size[0]);
      doc = { size, viewBox: nums('view') as any, pad: num(opt.pad), layers: [{ d: s('d')!, stroke, fill }] };
      name = 'path';
    } else throw new Error('--d "<SVG path>", --preset <이름>, --spec <문서.json> 중 하나가 필요합니다');
    name = s('name') ?? name;
    const item: GenItem = { name, spec: { shape: 'path', path: doc, progress: num(opt.progress), aa: opt.aa !== false } };
    const nF = num(opt.frames);
    if (nF !== undefined && !(Number.isInteger(nF) && nF >= 2 && nF <= 120)) throw new Error(`--frames 는 2~120 정수입니다: ${opt.frames}`);
    return { items: nF ? frameItems(item, nF) : [item], base, palette: pal, seed, prefix, seq: nF ? name : undefined, frames: nF };
  }
  if (cmd === 'split') {
    const mode = (s('mode') ?? 'radial') as SplitMode;
    if (!SPLIT_MODES.includes(mode)) throw new Error(`--mode 는 ${SPLIT_MODES.join(' | ')} 입니다: ${mode}`);
    const count = num(opt.count) ?? (mode === 'shards' ? 9 : mode === 'radial' ? 8 : mode === 'slash' ? 4 : 6);
    const ctr = nums('center') as [number, number] | undefined;
    let source: SplitBuild['source'];
    if (s('source')) {
      let r: { w: number; h: number; data: Uint8Array };
      try { r = decodePng(readBin(s('source')!)) as any; } catch (e: any) { throw new Error(`--source 그림을 읽지 못했습니다: ${s('source')} (${e?.message ?? e})`); }
      const at = nums('at') as [number, number] | undefined;
      if (at && (at.length !== 2 || at.some((v) => !isFinite(v)))) throw new Error(`--at 은 Camera 좌표 x,y 입니다: ${opt.at}`);
      source = { w: r.w, h: r.h, data: r.data, at, file: s('source') };
    } else if (opt.at !== undefined || opt.crack !== undefined) throw new Error('--at · --crack 은 --source 와 함께 씁니다');
    const crack = num(opt.crack);
    if (crack !== undefined && !(crack > 0 && crack <= 20)) throw new Error(`--crack 은 금 선 굵기 px(0~20)입니다: ${opt.crack}`);
    const glassKeys = ['glass-rim', 'glass-alpha', 'glass-light', 'glass-sheen', 'glass-sparkle', 'glass-color'];
    const wantGlass = opt.glass === true || glassKeys.some((k) => opt[k] !== undefined);
    if (wantGlass && !source) throw new Error('--glass 는 --source(그림 조각)와 함께 씁니다');
    const glass: GlassStyle | undefined = wantGlass ? { rim: num(opt['glass-rim']), alpha: num(opt['glass-alpha']), light: num(opt['glass-light']), sheen: num(opt['glass-sheen']),
      sparkle: num(opt['glass-sparkle']) ?? 8, color: s('glass-color') } : undefined;
    if (glass) for (const [k, v] of Object.entries(glass)) if (typeof v === 'number' && !isFinite(v)) throw new Error(`--glass-${k} 는 숫자입니다`);
    return { items: splitItems({ mode, count, angle: num(opt.angle), center: ctr, seed, screen: scr, color: s('color') ?? (source ? 'ffffff' : base ? 'main' : undefined), colors: list('colors'),
      grow: num(opt.grow), bleed: num(opt.bleed), name: s('name') ?? (source ? `split-${path.basename(s('source')!).replace(/\.png$/i, '')}` : undefined), depth: num(opt.depth), aa: opt.aa !== false,
      source, crack, crackColor: s('crack-color'), minAlpha: num(opt['min-alpha']), glass }), base, palette: pal, seed, prefix };
  }
  if (cmd === 'waveband') {
    const side = s('side') ?? 'below';
    if (side !== 'below' && side !== 'above') throw new Error(`--side 는 below | above 입니다: ${side}`);
    const lw = num(opt['line-width']);
    if (!base && !s('color')) throw new Error('--base 나 --color 가 필요합니다 (층 색을 그 색에서 만듦)');
    return { items: waveItems({ wavelength: num(opt.wavelength), amplitude: num(opt.amp), phase: num(opt.phase), base: num(opt['base-height']), side: side as any, screen: scr,
      color: s('color'), lineColor: s('line-color'), lineWidth: lw, layers: num(opt.layers), seed, name: s('name'), depth: num(opt.depth), aa: opt.aa !== false, minWidth: num(opt['min-width']),
      maxWidth: num(opt['max-width']), haze: num(opt.haze), bg: s('bg'), gradient: opt.gradient === undefined ? undefined : opt.gradient !== false && opt.gradient !== 'false',
      highlight: num(opt.highlight), shadow: num(opt.shadow), preset: wavePreset(s('preset')) }),
      base, palette: pal, seed, prefix };
  }
  if (cmd === 'shape') {
    const shape = shapeArg as ShapeKind;
    if (!SHAPES.includes(shape as any)) throw new Error(`도형을 주세요: ${SHAPES.join(' ')}${shapeArg ? ` (받은 것: ${shapeArg})` : ''}`);
    const spec: ShapeSpec = {
      shape, color: s('color') ?? (base ? 'base' : undefined), color2: s('color2'), glowColor: s('glow-color'), colors: s('colors')?.split(','),
      size: num(opt.size), stroke: num(opt.stroke), glow: num(opt.glow), aa: opt.aa !== false, seed, alpha: num(opt.alpha),
      style: s('style') as any, points: num(opt.points), inner: num(opt.inner), rays: num(opt.rays), angle: num(opt.angle), period: num(opt.period),
      width: num(opt.width), cell: num(opt.cell), count: num(opt.count), rotation: num(opt.rotation), screen: scr, shade: num(opt.shade),
    };
    for (const k of Object.keys(spec) as (keyof ShapeSpec)[]) if (spec[k] === undefined) delete spec[k];
    return { items: [{ name: s('name') ?? shape + (spec.style === 'outline' ? '-outline' : ''), spec }], base, palette: pal, seed };
  }
  throw new Error(`모르는 명령: ${cmd}`);
}

/** 단독 실행(node editor/tools/deco-gen.ts): 레벨 없이 아무 폴더에 */
export function main(argv: string[]): number {
  const { pos, opt } = parseArgs(argv);
  const cmd = pos[0];
  if (!cmd || cmd === 'help' || opt.help) { console.log(HELP); return 0; }
  const levelDir = levelDirOf(opt.level);
  const outOpt = typeof opt.out === 'string' ? opt.out : undefined;
  const outDir = outOpt ? (levelDir && !path.isAbsolute(outOpt) ? path.join(levelDir, outOpt) : path.resolve(outOpt)) : undefined;
  const say = (man: Manifest) => {
    if (opt.json) { console.log(JSON.stringify(man, null, 2)); return; }
    for (const f of man.files) console.log(`${f.file}  ${f.shape}${f.style ? '/' + f.style : ''}  ${f.pixels[0]}×${f.pixels[1]}  색 ${f.colors.join(',')}  권장 size ${f.recommend.size}% depth ${f.recommend.depth}`);
    console.log(`→ ${outDir}${path.sep}manifest.json`);
  };
  if (cmd === 'palette') {
    if (typeof opt.base !== 'string') throw new Error('--base 가 필요합니다');
    const p = makePalette(opt.base, typeof opt.seed === 'string' ? opt.seed : 1);
    if (opt.json) console.log(JSON.stringify(p, null, 2));
    else for (const k of PALETTE_ROLES) console.log(`${k.padEnd(7)} #${p.colors[k]}  ${p.why[k]}`);
    return 0;
  }
  if (cmd === 'preview') {
    if (!outOpt) throw new Error('--out <sheet.png> 가 필요합니다');
    const dirs = pos.slice(1);
    if (!dirs.length) throw new Error('미리볼 폴더(manifest.json 이 있는)를 주세요');
    const cv = previewSheet(dirs.map((d) => path.resolve(d)), { cell: num(opt.cell) });
    fs.mkdirSync(path.dirname(path.resolve(outOpt)), { recursive: true });
    fs.writeFileSync(path.resolve(outOpt), cv.png());
    console.log(`미리보기 ${cv.w}×${cv.h} → ${path.resolve(outOpt)}`);
    return 0;
  }
  if (!['shape', 'set', 'path', 'curves', 'split', 'waveband'].includes(cmd)) { console.error(`모르는 명령: ${cmd}\n\n${HELP}`); return 2; }
  if (!outDir) throw new Error('--out <폴더> 가 필요합니다');
  const P = planItems(cmd, pos[1], opt, (p) => fs.readFileSync(path.resolve(p), 'utf8'));
  const man = generate(P.items, { outDir, levelDir, base: P.base, palette: P.palette, prefix: P.prefix, seed: P.seed });
  say(man);
  if (P.seq) {
    const hint = sequenceHint(man.files.filter((f) => f.frame?.seq === P.seq), num(opt.beats) ?? 2, num(opt.bpm) ?? 120);
    console.log(`그려지는 효과: 첫 프레임을 장식으로 넣고(deco add, tag ${hint?.tag}) imageSequence 로 바꿉니다 (${num(opt.beats) ?? 2}박 · BPM ${num(opt.bpm) ?? 120} 기준)
  vfx add <레벨> --beat <박> imageSequence '${JSON.stringify(hint)}'`);
  }
  return 0;
}

// ------------------------------------------------------------------ vfx deco_gen (레벨 폴더에 저장 + 장식 추가)

export type DecoGenIO = { cwd: string; out: (s: string) => void; err: (s: string) => void; vfx?: (argv: string[]) => Promise<{ code: number; out: string; err: string }> };
class DecoGenError extends Error { hint: string; constructor(m: string, hint = '') { super(m); this.hint = hint; } }
const dfail = (m: string, hint = ''): never => { throw new DecoGenError(m, hint); };

export const DG_SUBS = ['shape', 'set', 'path', 'curves', 'split', 'waveband', 'palette', 'list'];
const COMMON = ['json', 'pretty', 'help'];
const DRAW = ['color', 'color2', 'glow-color', 'colors', 'base', 'seed', 'aa', 'alpha', 'glow', 'name', 'prefix'];
const PLACE = ['out', 'overwrite', 'dry-run', 'add', 'tag', 'deco', 'beat', 'beats'];
const DG_OPTS: Record<string, string[]> = {
  shape: [...DRAW, ...PLACE, 'size', 'stroke', 'style', 'points', 'inner', 'rays', 'angle', 'period', 'width', 'cell', 'count', 'rotation', 'screen', 'shade'],
  set: [...DRAW, ...PLACE, 'screen'],
  curves: [...DRAW, ...PLACE, 'scale'],
  path: [...DRAW, ...PLACE, 'd', 'preset', 'spec', 'scale', 'size', 'view', 'pad', 'width', 'cap', 'join', 'miter-limit', 'dash', 'dash-offset', 'gradient', 'taper', 'taper-len',
    'glow-alpha', 'fill', 'fill-gradient', 'fill-radial', 'fill-angle', 'fill-rule', 'stroke', 'progress', 'frames'],
  split: [...DRAW, ...PLACE, 'mode', 'count', 'angle', 'center', 'grow', 'bleed', 'screen', 'depth', 'source', 'at', 'crack', 'crack-color', 'min-alpha', 'glass', 'glass-rim', 'glass-alpha', 'glass-light', 'glass-sheen', 'glass-sparkle', 'glass-color'],
  waveband: [...DRAW, ...PLACE, 'wavelength', 'amp', 'phase', 'base-height', 'side', 'line-width', 'line-color', 'layers', 'screen', 'depth', 'min-width', 'max-width', 'haze', 'bg', 'gradient', 'highlight', 'shadow', 'preset'],
  palette: ['base', 'seed'],
  list: ['out'],
};

export const DG_HELP = `vfx deco_gen — 장식 그림(투명 PNG)을 코드로 그려 레벨 폴더에 넣는다 (남의 에셋 없음)
  vfx deco_gen shape  <레벨> <도형> [옵션]      도형 하나   도형: ${SHAPES.join(' ')}
  vfx deco_gen set    <레벨> --base <#hex>      기준 색 하나로 팔레트 묶음 16장
  vfx deco_gen path   <레벨> (--d "<SVG path>" | --preset <이름> | --spec <문서.json>) [선·채우기 옵션] [--frames N]
  vfx deco_gen curves <레벨> [--base <#hex>] [--scale 1]   곡선 프리셋 ${CURVE_PRESETS.length}장 (${CURVE_PRESETS.join(' ')})
  vfx deco_gen split  <레벨> [--mode radial|stripes-h|stripes-v|diagonal|slash|shards] [--count N] [--angle 도] [--color 색|--colors a,b]
                    화면 전체를 덮는 단색 조각 N장(제자리면 틈 없는 한 장). 조각마다 PNG(조각 범위만), manifest piece =
                    center(Camera 좌표)·pivot(회전 기준점, radial 은 중심)·outward(바깥 방향)·angle. --add 면 제자리에 놓음(depth 85)
                    radial: --angle = 첫 경계(0° = 위, 시계 방향), --center 0.5,0.5 · diagonal: --angle = 띠 방향(기본 45) · shards: --seed
                    slash: "/" 사선 띠(기본 4장, --angle 기본 ${SLASH_ANGLE}). 가운데 기준 왼쪽 띠는 왼쪽 아래, 오른쪽 띠는 오른쪽 위로 화면 밖까지
                      (outwardCam = distance 1 에 다 빠지는 거리, 바깥 띠일수록 1.35배씩 더 멀리 → 틈이 벌어짐). bgSplit preset slash 재료
                    --grow 1 (이웃과 겹쳐 칠할 px, 경계 줄 방지) --bleed 4 (화면 밖으로 더 칠할 px)
                    그림 조각(깨진 유리 문 등): --source <그림.png> [--at x,y] 화면 대신 그 그림(1 px = 1920 폭 화면 1 px, 중심 Camera 좌표 at)을
                      나눈다. 조각 = 그림을 조각 모양으로 자른 것(그림이 거의 없는 조각은 뺌, --min-alpha 0.03), 바깥 방향은 그림 중심 기준.
                      --crack px = 금 간 그림 <이름>-cracked 한 장 더(원래 그림 + 조각 경계선, 그림이 있는 곳에만; --crack-color, --glow).
                      원래 그림을 size = 폭px/19.2 · position at 에 두면 조각·금 간 그림이 같은 자리에 겹친다
                      --glass = 조각을 빛나는 유리 파편으로: 빛 쪽 가장자리 하이라이트(--glass-rim 7 px, --glass-alpha 0.85, --glass-light -135 도 = 왼쪽 위),
                      윤기(--glass-sheen 0.18), 반짝이(--glass-sparkle 8 px, 조각 하나 건너 하나, 0 = 없음), --glass-color ffffff. 그림이 있는 곳에만
  vfx deco_gen waveband <레벨> [--layers N] [--base <#hex>|--color 색] [--wavelength px] [--amp px] [--phase 도] [--base-height px] [--side below|above]
                    코사인 물결 아래(위)를 채운 띠. 폭 = 파장의 정수 배(≥ 화면 폭 + 파장)라 이음새 없이 흘릴 수 있음.
                    --line-width px --line-color 색 (위쪽 선). --layers N: 뒤→앞 밝고 높고 잔잔 → 어둡고 낮고 크게, 위상은 --seed.
                    manifest layer = order(back·mid·front)·wavelengthPx·baseHeightScreen·loopCam(한 바퀴 흘릴 Camera 거리)·speed(시차 권장)
                    기본은 단색 층(중립). --preset depth = 입체 출발점(초안 D): 세로 그라데이션(능선 밝게 → 아래 어둡게) + 능선 하이라이트
                    (--highlight px 3) + 능선 위 그림자(--shadow px 26, 앞 층들이 뒤 층 위에 드리움) + --haze 0.6. 준 옵션이 프리셋보다 우선
                    (--gradient true|false 로 입체만 켜고 끄기). --haze 0~1 대기 원근(뒤 층일수록 --bg 배경색 쪽으로 섞어 흐리고 대비 낮게, 기본 0)
                    --bg 색(섞을 배경, 기본 기준색:dark:0.7; 밝은 배경이면 밝은 쪽으로 섞임) · --max-width px (기본 2048, 0 = 끔):
                    그림 폭이 넘으면 그 층만 낮은 해상도로 그림(화면 크기·loopCam 은 그대로, size 로 늘려 보임) → vfx lag 의 2048px 경고 없음
  vfx deco_gen palette [--base <#hex>] [--seed s]          팔레트 색만 보기 (레벨 필요 없음)
  vfx deco_gen list   <레벨> [--out deco]                  그 폴더 manifest 의 그림 목록

  저장: <레벨 폴더>/<--out, 기본 deco>/ 에 PNG + manifest.json(파일·크기·색·권장 size/depth·만든 명령). 레벨 폴더 밖은 거부.
        같은 이름 파일이 있으면 아무것도 쓰지 않고 알림 → --name·--prefix 로 다른 이름, 일부러 다시 그리면 --overwrite.
        manifest generator 는 "deco-gen": 출시 전 검사(tools/release-check.ts)가 이 그림을 AI 도구 그림으로 센다.
  장식 추가: --add  만든 그림마다 vfx batch 의 deco add 하나(검증·백업·편집 기록 1개, vfx undo 로 통째로 되돌림).
        기본값은 manifest 의 권장값(size = 화면 너비 %, depth, relativeTo Camera, visible true, tag deco_<이름>).
        --tag 이름 (그림이 하나면 tag 를 바꾸고, 여럿이면 각자 tag 뒤에 덧붙임)  --deco '{"position":[0,3],"depth":-3}' (모든 장식에 덮어씀)
        --dry-run  PNG 도 레벨도 쓰지 않고 그림 목록과 batch 미리보기만 (그림이 아직 없어 size 를 같은 식의 scale 로 바꿔 보여 줌)
  그려지는 효과: path --frames N  1/N … N/N 만큼 그린 N장(이름-f01…, 캔버스 크기 같음). imageSequence 인자(gapMs = --beats 박을 레벨 BPM 으로)를 알려 준다.
        --add 면 첫 프레임만 장식으로 넣고, --beat B 를 주면 그 장식을 처음엔 숨겼다가 박 B 에 보이게 + imageSequence 로 프레임을 바꾼다.

  색: --base <#hex>  --color "#ff66aa"|base|base:light|base:dark:0.5|base:comp|팔레트 역할(bg bg2 deep main soft light white accent)
      --color2 --glow-color --colors a,b,c  --alpha 0..1  --glow px  --no-aa  --seed s
  도형: --size px --stroke px --style fill|outline --points N --inner R --rays N --angle 도 --period px --width px --cell px --count N --rotation 도 --screen 1920x1080
  선·곡선: --size 512x512 --view x,y,w,h --pad px --width px --cap butt|round|square --join round|bevel|miter --miter-limit 4 --dash 12,8 --dash-offset px
      --gradient a,b,c --taper 0.2,1 --taper-len 0.35 --glow-alpha a --fill 색 | --fill-gradient a,b [--fill-radial] [--fill-angle 90] --fill-rule evenodd|nonzero
      --no-stroke --progress 0..1 --scale k (프리셋 크기)
  예: vfx deco_gen shape work/맵/level.adofai heart --base "#ff6fa8" --size 128 --glow 12 --add --deco '{"position":[0,2]}' --dry-run
      vfx deco_gen path work/맵/level.adofai --preset heart-curve --base "#ff6fa8" --frames 8 --add --beat 32 --beats 2`;

const quoteArg = (a: string) => (/^[\w@%+=:,./#-]+$/u.test(a) ? a : `'${a.replace(/'/g, "'\\''")}'`);

export async function runDecoGen(argv: string[], io: DecoGenIO): Promise<number> {
  let json = false, pretty = false;
  const out = (s = '') => io.out(s + '\n');
  try {
    const { pos, opt } = parseArgs(argv);
    json = !!opt.json; pretty = !!opt.pretty;
    const J = (v: any) => out(JSON.stringify(v, null, pretty ? 2 : undefined));
    if (opt.help || !pos.length || pos[0] === 'help') { out(DG_HELP); return 0; }
    const sub = pos[0];
    if (!DG_SUBS.includes(sub)) dfail(`알 수 없는 할 일: ${sub}`, `${suggest(sub, DG_SUBS) ? `${suggest(sub, DG_SUBS)}? ` : ''}${DG_SUBS.join(' | ')} (vfx deco_gen help)`);
    for (const k of Object.keys(opt)) if (!COMMON.includes(k) && !DG_OPTS[sub].includes(k)) dfail(`deco_gen ${sub} 에는 --${k} 옵션이 없습니다`, `${suggest(k, DG_OPTS[sub]) ? `--${suggest(k, DG_OPTS[sub])}? ` : ''}옵션: ${DG_OPTS[sub].map((x) => '--' + x).join(' ')}`);
    const s = (k: string) => (typeof opt[k] === 'string' ? (opt[k] as string) : undefined);
    const wrap = <T>(f: () => T): T => { try { return f(); } catch (e: any) { if (e instanceof DecoGenError) throw e; return dfail(String(e?.message ?? e), 'vfx deco_gen help'); } };

    if (sub === 'palette') {
      if (!s('base')) dfail('--base 가 필요합니다', '예: vfx deco_gen palette --base "#ff6fa8"');
      const p = wrap(() => makePalette(s('base')!, s('seed') ?? 1));
      if (json) { J({ ok: true, ...p }); return 0; }
      for (const k of PALETTE_ROLES) out(`${k.padEnd(7)} #${p.colors[k]}  ${p.why[k]}`);
      return 0;
    }

    if (!pos[1]) dfail(`deco_gen ${sub}: 레벨 파일 경로가 필요합니다`, `예: vfx deco_gen ${sub} work/맵/level.adofai${sub === 'shape' ? ' heart' : ''}`);
    const level = path.resolve(io.cwd, pos[1]);
    if (!fs.existsSync(level) || fs.statSync(level).isDirectory()) dfail(`레벨 파일이 없습니다: ${pos[1]}`, '레벨 폴더 안의 .adofai 파일을 가리키세요 (그림은 그 폴더 아래에 저장됨).');
    const levelDir = path.dirname(level);
    const outRel = s('out') ?? 'deco';
    const outDir = path.resolve(levelDir, outRel);
    const relOut = path.relative(levelDir, outDir);
    if (!relOut || relOut.startsWith('..') || path.isAbsolute(relOut)) dfail(`--out 은 레벨 폴더 안의 하위 폴더여야 합니다: ${outRel}`, '예: --out deco (기본) · --out deco/hearts');
    if (relOut.split(path.sep).length > 2) dfail(`--out 이 너무 깊습니다: ${outRel}`, 'vfx 는 레벨 폴더 3단계까지만 파일을 봅니다. --out deco 또는 deco/<이름> 정도로.');
    if (relOut.split(path.sep)[0].startsWith('_vfxedit') || relOut.split(path.sep)[0] === 'stages') dfail(`--out 에 ${relOut.split(path.sep)[0]} 는 쓸 수 없습니다`, '예: --out deco');
    const relLevel = path.relative(io.cwd, level) || path.basename(level);

    if (sub === 'list') {
      let man: Manifest | null = null;
      try { man = JSON.parse(fs.readFileSync(path.join(outDir, 'manifest.json'), 'utf8')); } catch {}
      const files = (man?.files ?? []).map((f) => ({ file: f.file, image: f.image, shape: f.shape, pixels: f.pixels, colors: f.colors, exists: fs.existsSync(path.join(outDir, f.file)), cmd: f.cmd }));
      if (json) { J({ ok: true, level: relLevel, outDir: relOut.split(path.sep).join('/'), generator: man?.generator ?? null, base: man?.base ?? null, files }); return 0; }
      if (!files.length) { out(`${relOut}/manifest.json: 그림 없음 (vfx deco_gen shape ${quoteArg(relLevel)} heart --base "#ff6fa8" 처럼 만듦)`); return 0; }
      for (const f of files) out(`${f.image}  ${f.shape}  ${f.pixels[0]}×${f.pixels[1]}  색 ${f.colors.join(',')}${f.exists ? '' : '  (파일 없음)'}`);
      return 0;
    }

    const P = wrap(() => planItems(sub, pos[2], opt, (p) => fs.readFileSync(path.resolve(io.cwd, p), 'utf8'),
      (p) => new Uint8Array(fs.readFileSync(fs.existsSync(path.resolve(io.cwd, p)) ? path.resolve(io.cwd, p) : path.resolve(levelDir, p)))));   // --source: 지금 폴더, 없으면 레벨 폴더 기준
    const extra = pos.slice(sub === 'shape' ? 3 : 2);
    if (extra.length) dfail(`남는 인자: ${extra.join(' ')}`, '빈칸이 있는 값(예 --d 의 경로)은 따옴표로 묶으세요 (vfx deco_gen help)');
    const dry = !!opt['dry-run'];
    const li = argv.indexOf(pos[1]);
    const cmd = ['vfx', 'deco_gen', ...argv.map((a, i) => (i === li ? path.basename(level) : a)).filter((a) => !['--json', '--pretty', '--dry-run'].includes(a))].map(quoteArg).join(' ');
    const genOpts = { outDir, levelDir, base: P.base, palette: P.palette, prefix: P.prefix, seed: P.seed, cmd };
    const preview = wrap(() => generate(P.items, { ...genOpts, write: false }));
    const taken = preview.files.filter((f) => fs.existsSync(path.join(outDir, f.file))).map((f) => f.image);
    if (taken.length && !opt.overwrite) dfail(`같은 이름 그림이 이미 있습니다: ${taken.slice(0, 8).join(', ')}${taken.length > 8 ? ` 외 ${taken.length - 8}개` : ''}`,
      '아무것도 쓰지 않았습니다. --name <새 이름> 이나 --prefix <앞말> 로 다른 이름을 주세요. 일부러 다시 그리려면 --overwrite (그 그림을 쓰는 장식도 바뀜).');
    const man = dry ? preview : wrap(() => generate(P.items, genOpts));
    const mine = man.files.filter((f) => preview.files.some((p) => p.file === f.file));

    // 레벨 설정 (BPM: gapMs, zoom: dry-run 의 size → u)
    let settings: any = {};
    try { settings = new AdofaiDoc(new TextDecoder('utf-8', { ignoreBOM: true }).decode(fs.readFileSync(level))).settings ?? {}; }
    catch (e: any) { dfail(`레벨을 읽지 못했습니다: ${e?.message ?? e}`); }
    const bpm = Number(settings.bpm) > 0 ? Number(settings.bpm) : 100, zoom = Number(settings.zoom) > 0 ? Number(settings.zoom) : 300;
    const beats = num(opt.beats) ?? 2;
    if (!(beats > 0)) dfail(`--beats 는 양수입니다: ${opt.beats}`);
    const seqEntries = P.seq ? mine.filter((f) => f.frame?.seq === P.seq) : [];
    const sequence = P.seq ? sequenceHint(seqEntries, beats, bpm) : null;
    const beat = num(opt.beat);
    if (opt.beat !== undefined && !(beat !== undefined && isFinite(beat) && beat >= 0)) dfail(`--beat 는 0 이상 숫자입니다: ${opt.beat}`);
    if (beat !== undefined && !opt.add) dfail('--beat 는 --add 와 함께 씁니다', '그려지는 프레임을 장식으로 넣고 박 B 에서 바꾸려면: --frames N --add --beat B');
    if (beat !== undefined && !P.seq) dfail('--beat 는 path --frames 와 함께 씁니다', '도형 하나를 특정 박에 보이게 하려면 --add 뒤 vfx add <레벨> --beat B MoveDecorations \'{"tag":"…","visible":true}\'');

    const res: any = { ok: true, dryRun: dry, level: relLevel, outDir: relOut.split(path.sep).join('/'), manifest: `${relOut.split(path.sep).join('/')}/manifest.json`,
      overwritten: taken, files: mine.map((f) => ({ file: f.file, image: f.image, shape: f.shape, style: f.style, pixels: f.pixels, colors: f.colors, recommend: f.recommend, decoAdd: f.decoAdd, frame: f.frame })),
      palette: P.palette ? P.palette.colors : undefined, sequence: sequence ? { ...sequence, beats, bpm } : undefined };

    let batchCode = 0;
    if (opt.add) {
      if (!io.vfx) dfail('--add 는 vfx 안에서만 됩니다 (vfx deco_gen …)');
      let over: Record<string, any> = {};
      if (s('deco')) {
        try { over = JSON.parse(s('deco')!); } catch (e: any) { dfail(`--deco 가 JSON 이 아닙니다: ${s('deco')} (${e.message})`, `예: --deco '{"position":[0,2],"depth":-3}' (셸 따옴표가 어려우면 MCP vfx_deco_gen 의 deco)`); }
        if (!over || typeof over !== 'object' || Array.isArray(over)) dfail('--deco 는 JSON 객체입니다', '예: {"position":[0,2]}');
      }
      const toAdd = P.seq ? seqEntries.slice(0, 1) : mine;
      const ops: any[] = [];
      for (const f of toAdd) {
        const d: Record<string, any> = { ...f.decoAdd };
        if (s('tag')) d.tag = toAdd.length === 1 && !P.seq ? s('tag') : `${d.tag} ${s('tag')}`;
        if (P.seq && sequence) d.tag = s('tag') ? `${sequence.tag} ${s('tag')}` : sequence.tag;
        if (beat !== undefined) d.visible = false;
        Object.assign(d, over);
        if (over.u != null || over.scale != null) delete d.size;
        const op: any = { op: 'deco', action: 'add', deco: d };
        if (dry && d.size != null && !Array.isArray(d.size)) {   // 그림이 아직 없어 vfx 가 크기를 못 읽는다: size(화면 너비 %) → vfx 와 같은 식의 scale
          const k = Math.round(Number(d.size) * 1920 / f.pixels[0] * 2.79 * zoom / 300 * 1000) / 1000;
          d.scale = [k, k]; delete d.size; op.force = true;
        } else if (dry) op.force = true;
        ops.push(op);
      }
      if (P.seq && sequence && beat !== undefined) {
        const tag0 = sequence.tag;
        ops.push({ op: 'add', beat, what: 'MoveDecorations', params: { tag: tag0, visible: true } });
        ops.push({ op: 'add', beat, what: 'imageSequence', params: { tag: tag0, images: sequence.images, gapMs: sequence.gapMs } });
      }
      if (dry) for (const op of ops) op.force = true;   // 미리보기: 아직 없는 그림 파일 때문에 생기는 검증 오류만 넘긴다(저장 안 함)
      const r = await io.vfx(['batch', level, JSON.stringify(ops), ...(dry ? ['--dry-run'] : []), '--json']);
      let body: any = null;
      try { body = JSON.parse(r.out); } catch { body = { raw: r.out.trim(), err: r.err.trim() }; }
      res.batch = { code: r.code, ops, result: body };
      batchCode = r.code;
      if (r.code !== 0) res.ok = false;
    }

    if (json) { J(res); return batchCode; }
    out(`${dry ? '미리보기(아무것도 쓰지 않음)' : '그림 저장'}: ${res.outDir}/ · ${mine.length}장${taken.length ? ` (덮어씀 ${taken.length})` : ''} · manifest ${res.manifest}`);
    for (const f of mine) out(`  ${f.image}  ${f.shape}${f.style ? '/' + f.style : ''}  ${f.pixels[0]}×${f.pixels[1]}  색 ${f.colors.join(',')}  권장 size ${f.decoAdd.size ?? f.recommend.size}% depth ${f.decoAdd.depth ?? f.recommend.depth}${f.piece ? `  자리 ${JSON.stringify(f.piece.center)}` : f.layer ? `  ${f.layer.order} 파장 ${f.layer.wavelengthPx}px` : ''}`);
    if (sequence) out(`그려지는 효과: ${sequence.images.length}프레임, ${beats}박 · BPM ${bpm} → gapMs ${sequence.gapMs}\n  imageSequence ${JSON.stringify({ tag: sequence.tag, images: sequence.images, gapMs: sequence.gapMs })}`);
    if (res.batch) {
      const b = res.batch.result;
      if (batchCode === 0) {
        out(`장식 ${dry ? '추가 미리보기' : '추가'}: deco add ${res.batch.ops.filter((o: any) => o.op === 'deco').length}개${res.batch.ops.some((o: any) => o.op === 'add') ? ` + 박 ${beat} 이벤트 ${res.batch.ops.filter((o: any) => o.op === 'add').length}개` : ''}${b?.historyId || b?.history ? ` · 기록 ${b.historyId ?? b.history?.id ?? ''}` : ''}`);
        const ids = b?.finalIds ?? b?.ids;
        if (ids) out(`  id: ${JSON.stringify(ids)}`);
        if (dry) out('  (미리보기: 그림이 아직 없어 size 를 같은 식의 scale 로 바꿔 보였고 이미지 확인은 건너뜀. --dry-run 없이 다시 실행하면 그림을 쓰고 넣습니다)');
      } else {
        io.err(`장식 추가 실패 (그림은 ${dry ? '쓰지 않음' : '저장됨'}): ${b?.error ?? b?.raw ?? ''}\n`);
        if (b?.hint) io.err(`고치는 법: ${b.hint}\n`);
      }
    } else if (!dry) out(`장식으로 넣기: vfx deco add ${quoteArg(relLevel)} '${JSON.stringify(mine[0]?.decoAdd)}'  (또는 같은 명령에 --add)`);
    return batchCode;
  } catch (e: any) {
    if (!(e instanceof DecoGenError)) throw e;
    if (json) io.out(JSON.stringify({ ok: false, error: e.message, hint: e.hint }, null, pretty ? 2 : undefined) + '\n');
    else { io.err(`오류: ${e.message}\n`); if (e.hint) io.err(`고치는 법: ${e.hint}\n`); }
    return 2;
  }
}

// hueRel 은 테스트·문서에서 팔레트 관계(accent = complement)를 확인할 때 쓴다
export { hueRel };
