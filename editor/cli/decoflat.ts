// 플랫 연출 재료 (vfx deco_gen split · waveband, cli/decogen.ts 가 씀). 의존성 없음: 그릴 캔버스는 부르는 쪽이 준다.
//   - 화면 조각(split): 화면 전체(16:9)를 단색 조각 N장으로 나눈다. 모두 제자리에 두면 틈 없이 한 장의 배경이 된다.
//     나누는 방식: radial(중앙에서 부채꼴) · stripes-h(가로 띠) · stripes-v(세로 띠) · diagonal(대각선 띠) · slash("/" 사선 띠, 양옆으로
//     빠짐 — 바깥 방향은 decogen.ts splitItems) · shards(깨진 유리, 시드 고정 보로노이)
//     조각은 모두 볼록 다각형이라 픽셀마다 정확한 거리로 칠한다. 이웃 경계는 각 조각을 grow(기본 1px)만큼 넓혀 칠해서
//     안티에일리어싱 반투명 줄이 비치지 않는다(같은 색이 1~2px 겹침). 화면 바깥으로 bleed(기본 4px)만큼 더 칠해 화면 끝도 꽉 찬다.
//   - 물결 띠(waveband): 코사인 곡선 아래(또는 위)를 채운 띠. 폭 = 파장(정수 px)의 정수 배라 가로로 이어 붙여도 이음새가 없다.
//     입체(층 세트 기본): 세로 그라데이션(능선 밝게 → 아래 어둡게), 능선 하이라이트 선, 능선 바깥 그림자 띠(뒤층 위에 드리움).
// 좌표: 화면 px, 왼쪽 위 (0,0), y 아래로. 각도: 0° = 화면 위쪽(12시), 시계 방향.
export type RGB = [number, number, number];
export type Surface = { w: number; h: number; over(i: number, c: RGB, a: number): void };
export type Pt = [number, number];

const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);
const r4 = (x: number) => Math.round(x * 1e4) / 1e4;

// ------------------------------------------------------------------ 볼록 다각형

/** 반평면 f(p) = nx·x + ny·y + k ≥ 0 쪽만 남김 (Sutherland–Hodgman) */
export function clipHalf(poly: Pt[], nx: number, ny: number, k: number): Pt[] {
  const out: Pt[] = [];
  const f = (p: Pt) => nx * p[0] + ny * p[1] + k;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length], fa = f(a), fb = f(b);
    if (fa >= 0) out.push(a);
    if ((fa >= 0) !== (fb >= 0)) { const t = fa / (fa - fb); out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]); }
  }
  // 거의 같은 점 정리
  return out.filter((p, i) => { const q = out[(i + out.length - 1) % out.length]; return out.length < 2 || Math.hypot(p[0] - q[0], p[1] - q[1]) > 1e-9; });
}
export function polyArea(poly: Pt[]) { let s = 0; for (let i = 0; i < poly.length; i++) { const a = poly[i], b = poly[(i + 1) % poly.length]; s += a[0] * b[1] - b[0] * a[1]; } return s / 2; }
export function polyCentroid(poly: Pt[]): Pt {
  let cx = 0, cy = 0, A = 0;
  for (let i = 0; i < poly.length; i++) { const a = poly[i], b = poly[(i + 1) % poly.length], c = a[0] * b[1] - b[0] * a[1]; A += c; cx += (a[0] + b[0]) * c; cy += (a[1] + b[1]) * c; }
  if (Math.abs(A) < 1e-12) return poly[0] ?? [0, 0];
  return [cx / (3 * A), cy / (3 * A)];
}
const dirOf = (deg: number): Pt => { const t = (deg * Math.PI) / 180; return [Math.sin(t), -Math.cos(t)]; };

export const SPLIT_MODES = ['radial', 'stripes-h', 'stripes-v', 'diagonal', 'slash', 'shards'] as const;
/** slash 띠 방향 기본(0° = 가로, 반시계): 가파른 "/" */
export const SLASH_ANGLE = 68;
export type SplitMode = (typeof SPLIT_MODES)[number];
export type SplitOpts = { screen?: [number, number]; angle?: number; center?: [number, number]; bleed?: number; seed?: string | number; rand?: () => number };
export type Piece = { poly: Pt[]; index: number; angle?: number; t?: [number, number] };

/** 화면을 조각 N개(볼록 다각형)로. 조각 합 = 화면 + bleed 테두리 */
export function splitPolys(mode: SplitMode, n: number, o: SplitOpts = {}): Piece[] {
  const [W, H] = o.screen ?? [1920, 1080];
  const B = o.bleed ?? 4;
  if (!(Number.isInteger(n) && n >= 1 && n <= 64)) throw new Error(`조각 수는 1~64 정수입니다: ${n}`);
  const rect: Pt[] = [[-B, -B], [W + B, -B], [W + B, H + B], [-B, H + B]];
  const c: Pt = [(o.center?.[0] ?? 0.5) * W, (o.center?.[1] ?? 0.5) * H];
  const a0 = o.angle ?? 0;
  const out: Piece[] = [];
  if (mode === 'radial') {
    if (n === 1) return [{ poly: rect, index: 0, angle: a0 }];
    const span = 360 / n;
    for (let i = 0; i < n; i++) {
      const t1 = a0 + i * span, t2 = t1 + span, d1 = dirOf(t1), d2 = dirOf(t2), m = dirOf(t1 + span / 2);
      // 시작 광선의 m 쪽, 끝 광선의 m 쪽 (cross(d, v) 부호가 cross(d, m) 과 같은 쪽)
      let p = rect;
      const keep = (d: Pt) => { const s = Math.sign(d[0] * m[1] - d[1] * m[0]) || 1; p = clipHalf(p, -s * d[1], s * d[0], -s * (-d[1] * c[0] + d[0] * c[1])); };
      keep(d1); keep(d2);
      out.push({ poly: p, index: i, angle: t1 + span / 2 });
    }
    return out;
  }
  if (mode === 'stripes-h' || mode === 'stripes-v' || mode === 'diagonal' || mode === 'slash') {
    // 띠의 법선 nrm 방향으로 t 를 N 등분. 가로 띠: 법선 = 아래, 세로 띠: 오른쪽, 대각선: 띠 방향 angle(0° = 가로, 반시계)의 법선
    const ang = mode === 'stripes-h' ? 0 : mode === 'stripes-v' ? 90 : mode === 'slash' ? (o.angle ?? SLASH_ANGLE) : (o.angle ?? 45);
    const th = (ang * Math.PI) / 180, nrm: Pt = [Math.sin(th), Math.cos(th)];
    const proj = (p: Pt) => (p[0] - c[0]) * nrm[0] + (p[1] - c[1]) * nrm[1];
    const scr: Pt[] = [[0, 0], [W, 0], [W, H], [0, H]];
    const ts = scr.map(proj), tmin = Math.min(...ts), tmax = Math.max(...ts);
    for (let i = 0; i < n; i++) {
      const lo = tmin + ((tmax - tmin) * i) / n, hi = tmin + ((tmax - tmin) * (i + 1)) / n;
      let p = rect;
      if (i > 0) p = clipHalf(p, nrm[0], nrm[1], -(nrm[0] * c[0] + nrm[1] * c[1]) - lo);       // t ≥ lo
      if (i < n - 1) p = clipHalf(p, -nrm[0], -nrm[1], nrm[0] * c[0] + nrm[1] * c[1] + hi);   // t ≤ hi
      out.push({ poly: p, index: i, t: [r4(lo), r4(hi)] });
    }
    return out;
  }
  if (mode === 'shards') {
    const R = o.rand ?? Math.random;
    // 고르게 흩은 점(가장 먼 후보 고르기, 시드 고정) → 보로노이 칸
    const pts: Pt[] = [];
    for (let i = 0; i < n; i++) {
      let best: Pt = [R() * W, R() * H], bd = -1;
      for (let k = 0; k < 24 && pts.length; k++) {
        const q: Pt = [R() * W, R() * H];
        let d = Infinity; for (const p of pts) d = Math.min(d, Math.hypot(p[0] - q[0], (p[1] - q[1]) * 1.2));
        d = Math.min(d, q[0] * 0.8, (W - q[0]) * 0.8, q[1], (H - q[1]));   // 가장자리에 너무 붙지 않게
        if (d > bd) { bd = d; best = q; }
      }
      pts.push(best);
    }
    for (let i = 0; i < n; i++) {
      let p = rect;
      const a = pts[i];
      for (let j = 0; j < n && p.length; j++) {
        if (j === i) continue;
        const b = pts[j], nx = a[0] - b[0], ny = a[1] - b[1];
        // |p-a| ≤ |p-b|  ⇔  (a-b)·p - (|a|²-|b|²)/2 ≥ 0
        p = clipHalf(p, nx, ny, -(a[0] * a[0] + a[1] * a[1] - b[0] * b[0] - b[1] * b[1]) / 2);
      }
      out.push({ poly: p, index: i });
    }
    return out;
  }
  throw new Error(`모르는 나누기: ${mode} (${SPLIT_MODES.join(' ')})`);
}

/** 조각 그림의 캔버스 범위(화면 px, 정수): 다각형 + grow + AA 1px */
export function pieceBox(poly: Pt[], grow = 1): { x: number; y: number; w: number; h: number } {
  const xs = poly.map((p) => p[0]), ys = poly.map((p) => p[1]), g = grow + 1.5;
  const x0 = Math.floor(Math.min(...xs) - g), y0 = Math.floor(Math.min(...ys) - g), x1 = Math.ceil(Math.max(...xs) + g), y1 = Math.ceil(Math.max(...ys) + g);
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** 볼록 다각형을 칠한다. (ox, oy) = 캔버스 (0,0) 이 놓인 화면 px. grow px 만큼 넓혀 칠함(이웃 조각과 겹쳐 AA 줄 없앰) */
export function renderPiece(cv: Surface, poly: Pt[], ox: number, oy: number, color: RGB, o: { grow?: number; aa?: boolean; alpha?: number } = {}) {
  const grow = o.grow ?? 1, aa = o.aa !== false, alpha = o.alpha ?? 1;
  if (poly.length < 3) return;
  const sgn = polyArea(poly) >= 0 ? 1 : -1;   // y 아래 좌표에서 면적 양수 = 시계 방향
  const E = poly.map((a, i) => {
    const b = poly[(i + 1) % poly.length], dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy) || 1;
    // 바깥 법선
    return { a, b, dx, dy, L, nx: (sgn * dy) / L, ny: (-sgn * dx) / L };
  });
  for (let j = 0; j < cv.h; j++) {
    const py = oy + j + 0.5;
    for (let i = 0; i < cv.w; i++) {
      const px = ox + i + 0.5;
      let d = -Infinity;
      for (const e of E) { const s = (px - e.a[0]) * e.nx + (py - e.a[1]) * e.ny; if (s > d) d = s; }
      if (d > 0) {   // 바깥: 경계까지 정확한 거리(모서리 밖이 뾰족하게 늘어나지 않게)
        let m = Infinity;
        for (const e of E) {
          const t = clamp01(((px - e.a[0]) * e.dx + (py - e.a[1]) * e.dy) / (e.L * e.L));
          m = Math.min(m, Math.hypot(px - (e.a[0] + e.dx * t), py - (e.a[1] + e.dy * t)));
        }
        d = m;
      }
      const cov = aa ? clamp01(grow + 0.5 - d) : d <= grow ? 1 : 0;
      if (cov > 0) cv.over(j * cv.w + i, color, cov * alpha);
    }
  }
}

// ------------------------------------------------------------------ 그림 조각(split --source) · 금(crack)

/** 볼록 다각형이 덮는 비율(0..1)을 픽셀마다: renderPiece 와 같은 거리·AA. 캔버스 (0,0) = 화면 px (ox, oy) */
export function pieceMask(w: number, h: number, poly: Pt[], ox: number, oy: number, o: { grow?: number; aa?: boolean } = {}): Float32Array {
  const m = new Float32Array(w * h);
  renderPiece({ w, h, over(i: number, _c: RGB, a: number) { m[i] = a; } }, poly, ox, oy, [0, 0, 0], { grow: o.grow, aa: o.aa });
  return m;
}
/** 점이 볼록 다각형 안인지 */
export function inConvex(poly: Pt[], x: number, y: number): boolean {
  let s = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length], c = (b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0]);
    if (Math.abs(c) < 1e-9) continue;
    const g = Math.sign(c); if (!s) s = g; else if (g !== s) return false;
  }
  return true;
}
/** 조각들의 안쪽 경계선(이웃 조각과 맞닿은 변, 겹치는 것 하나로). 바깥 사각형(box) 위의 변은 뺀다 = 금 간 선 */
export function crackSegments(polys: Pt[][], box: { x: number; y: number; w: number; h: number }, eps = 0.75): [Pt, Pt][] {
  const onEdge = (p: Pt, q: Pt) => (Math.abs(p[0] - box.x) < eps && Math.abs(q[0] - box.x) < eps) || (Math.abs(p[0] - box.x - box.w) < eps && Math.abs(q[0] - box.x - box.w) < eps)
    || (Math.abs(p[1] - box.y) < eps && Math.abs(q[1] - box.y) < eps) || (Math.abs(p[1] - box.y - box.h) < eps && Math.abs(q[1] - box.y - box.h) < eps);
  const seen = new Set<string>(), out: [Pt, Pt][] = [];
  const key = (p: Pt) => `${Math.round(p[0] * 4)},${Math.round(p[1] * 4)}`;
  for (const poly of polys) for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 0.5 || onEdge(a, b)) continue;
    const k = [key(a), key(b)].sort().join('|');
    if (seen.has(k)) continue;
    seen.add(k); out.push([a, b]);
  }
  return out;
}
/** 금 선을 그린다(둥근 끝 선 + 부드러운 글로우). mask(캔버스 크기, 0..1) 를 주면 그 비율만큼만(그림이 있는 곳에만 금) */
export function renderCracks(cv: Surface, segs: [Pt, Pt][], ox: number, oy: number, color: RGB, o: { width?: number; glow?: number; glowAlpha?: number; mask?: Float32Array; aa?: boolean } = {}) {
  const hw = (o.width ?? 2) / 2, glow = o.glow ?? 0, ga = o.glowAlpha ?? 0.45, aa = o.aa !== false, reach = hw + glow * 1.3 + 1.5;
  const S = segs.map(([a, b]) => ({ ax: a[0] - ox, ay: a[1] - oy, dx: b[0] - a[0], dy: b[1] - a[1], L2: (b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2,
    x0: Math.min(a[0], b[0]) - ox - reach, x1: Math.max(a[0], b[0]) - ox + reach, y0: Math.min(a[1], b[1]) - oy - reach, y1: Math.max(a[1], b[1]) - oy + reach }));
  for (let j = 0; j < cv.h; j++) {
    const py = j + 0.5;
    for (let i = 0; i < cv.w; i++) {
      const px = i + 0.5;
      let d = Infinity;
      for (const s of S) {
        if (px < s.x0 || px > s.x1 || py < s.y0 || py > s.y1) continue;
        const t = s.L2 > 0 ? clamp01(((px - s.ax) * s.dx + (py - s.ay) * s.dy) / s.L2) : 0;
        d = Math.min(d, Math.hypot(px - (s.ax + s.dx * t), py - (s.ay + s.dy * t)));
      }
      if (d === Infinity) continue;
      const m = o.mask ? o.mask[j * cv.w + i] : 1;
      if (m <= 0) continue;
      const core = aa ? clamp01(hw + 0.5 - d) : d <= hw ? 1 : 0;
      const g = glow > 0 ? ga * Math.exp(-3.2 * (Math.max(0, d - hw) / glow) ** 2) : 0;
      const a = Math.max(core, g) * m;
      if (a > 0.002) cv.over(j * cv.w + i, color, a);
    }
  }
}

// ------------------------------------------------------------------ 물결 띠

export type WaveSpec = {
  wavelength: number;      // 파장 px (정수로 반올림)
  amplitude: number;       // 진폭 px
  phase?: number;          // 위상 도
  base: number;            // 곡선 가운데 높이: 화면 아래(side below) 또는 위(above)에서 px
  side?: 'below' | 'above';
  screen?: [number, number];
  minWidth?: number;       // 폭 최소 px (기본 화면 폭 + 파장: 한 파장 흘린 뒤 되돌려도 끊기지 않음)
  pad?: number;            // 화면 밖으로 더 칠하는 px (기본 4)
  lineWidth?: number;      // 위쪽 선 굵기 px (0 = 없음)
  shadow?: number;         // 능선 바깥(위)으로 번지는 그림자 띠 px (0 = 없음): 이 층 뒤에 있는 층 위에 드리움
};
export type WaveGeom = { W: number; H: number; lambda: number; k: number; pad: number; centerPx: Pt };
export function waveGeom(s: WaveSpec): WaveGeom {
  const [SW, SH] = s.screen ?? [1920, 1080];
  const lambda = Math.max(8, Math.round(s.wavelength));
  if (!(s.amplitude >= 0) || !(s.base >= 0)) throw new Error('물결 띠: amplitude·base 는 0 이상입니다');
  const pad = s.pad ?? 4, lw = s.lineWidth ?? 0;
  const k = Math.max(1, Math.ceil((s.minWidth ?? SW + lambda) / lambda));
  const W = k * lambda;
  const H = Math.ceil(pad + s.base + s.amplitude + Math.max(lw / 2, s.shadow ?? 0) + 2);
  if (W > 8192 || H > 8192) throw new Error(`물결 띠가 너무 큽니다: ${W}×${H} (파장·폭을 줄이세요)`);
  const cy = (s.side ?? 'below') === 'below' ? SH + pad - H / 2 : -pad + H / 2;
  return { W, H, lambda, k, pad, centerPx: [SW / 2, cy] };
}
/** 물결 띠를 칠한다(cv 크기 = waveGeom 의 W×H). 픽셀 열은 x 에 대해 주기 λ 라 좌우 끝이 이어진다.
 *  bottom 을 주면 세로 그라데이션(능선 = fill → 화면 끝 = bottom), shade 를 주면 능선 바깥 shadow px 에 그 색 그림자(바깥으로 갈수록 옅게) */
export function renderWave(cv: Surface, s: WaveSpec, fill: RGB, o: { line?: RGB; aa?: boolean; alpha?: number; bottom?: RGB; shade?: RGB; shadeAlpha?: number; lineAlpha?: number } = {}) {
  const g = waveGeom(s), A = s.amplitude, ph = ((s.phase ?? 0) * Math.PI) / 180, lw = s.lineWidth ?? 0, aa = o.aa !== false, alpha = o.alpha ?? 1;
  const above = s.side === 'above';
  const w2 = (2 * Math.PI) / g.lambda;
  const sh = s.shadow ?? 0, shA = o.shadeAlpha ?? 0.22, lA = o.lineAlpha ?? 1, full = s.base + A || 1;
  const mix = (a: RGB, b: RGB, t: number): RGB => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  for (let i = 0; i < cv.w; i++) {
    const x = i + 0.5, hx = s.base + A * Math.cos(w2 * x + ph), slope = -A * w2 * Math.sin(w2 * x + ph), nrm = Math.sqrt(1 + slope * slope);
    for (let j = 0; j < cv.h; j++) {
      const row = above ? cv.h - 1 - j : j;               // 위에 매달린 띠는 위아래를 뒤집어 같은 식
      const hp = cv.h - (j + 0.5) - g.pad;                 // 화면 끝에서 잰 높이
      const d = (hp - hx) / nrm;                           // + = 곡선 바깥(띠 밖)
      const cf = aa ? clamp01(0.5 - d) : d <= 0 ? 1 : 0;
      const idx = row * cv.w + i;
      if (sh > 0 && o.shade && d > 0 && d < sh) { const q = 1 - d / sh; cv.over(idx, o.shade, q * q * shA * alpha); }
      if (cf > 0) cv.over(idx, o.bottom ? mix(fill, o.bottom, clamp01((hx - hp) / full)) : fill, cf * alpha);
      if (lw > 0 && o.line) {
        const cl = aa ? clamp01(lw / 2 + 0.5 - Math.abs(d)) : Math.abs(d) <= lw / 2 ? 1 : 0;
        if (cl > 0) cv.over(idx, o.line, cl * alpha * lA);
      }
    }
  }
}
