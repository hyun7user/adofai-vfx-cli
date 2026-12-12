// 선과 곡선 그리기 (vfx deco_gen 의 path 도형, cli/decogen.ts 가 씀). 의존성 없음: 그릴 캔버스는 부르는 쪽(decogen.ts 의 Canvas)이 준다.
//   - 경로: SVG path 짧은 문법 M L H V Q T C S A Z (소문자 = 상대 좌표), 또는 생성기(sineD · spiralD · heartD · arcD · ribbonD · polylineD)
//   - 선: 굵기, 끝(butt|round|square), 이음(round|bevel|miter + miterLimit), 점선, 시작→끝 색 그라데이션, 굵기 변화(taper), 글로우, 진행률(그려지는 효과)
//   - 채우기: 닫힌 경로(열린 경로는 자동으로 닫힘), 단색 / 선형·원형 그라데이션, 규칙 evenodd|nonzero
// 품질: 곡선을 출력 픽셀 기준 0.02px 오차로 잘게 나눈 뒤, 픽셀마다 정확한 거리(선 = 조각들의 거리장 최솟값, 채우기 = 가장자리 거리)로
// 1px 안티에일리어싱. 굵기 1px 미만은 1px 로 그리고 알파를 굵기만큼 줄인다(가는 선이 끊기지 않게).
// 빛 표현(2026-12-11, 초안 B2): 그라데이션 칸마다 알파([u, 색, 알파]), 원형 그라데이션 중심·반지름·세로 비율, 면의 번짐(feather)·
// 바깥 후광(glow)·안쪽 글로우(innerGlow). 빛은 선이 아니라 이런 면으로 그린다. 생성기 raysD(반투명 빛줄기 면)·sparkleD(반짝이)·ellipseD.

export type RGB = [number, number, number];
export type Surface = { w: number; h: number; over(i: number, c: RGB, a: number): void };
type P = [number, number];

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
const smooth = (x: number) => { const t = clamp(x, 0, 1); return t * t * (3 - 2 * t); };
const hexRgb = (hex: string): RGB => { const n = parseInt(hex.replace(/^#/, '').slice(0, 6), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };

// ------------------------------------------------------------------ 문서 형식

export type Stops = (string | [number, string] | [number, string, number])[];   // [위치 0..1, 색, 알파 0..1(기본 1)]
export type StrokeStyle = {
  color?: string; gradient?: Stops;          // gradient: 시작→끝(경로 길이 기준) 색. 주면 color 보다 먼저
  width?: number;                            // 출력 px
  cap?: 'butt' | 'round' | 'square'; join?: 'round' | 'bevel' | 'miter'; miterLimit?: number;
  dash?: number[]; dashOffset?: number;      // 출력 px, [켬, 끔, 켬, 끔 …]
  taper?: [number, number];                  // 시작·끝 굵기 비율(0..1), 양 끝 35% 구간에서 부드럽게 1 로
  taperLen?: number;                         // 그 구간 비율 (기본 0.35)
  glow?: number; glowColor?: string; glowAlpha?: number; alpha?: number;
};
export type FillStyle = {
  color?: string; rule?: 'evenodd' | 'nonzero'; alpha?: number;
  /** linear: angle(도, 90 = 위→아래). radial: center = 모양 상자 안 비율(기본 0.5,0.5), radius = 상자 반대각선 배수(기본 1), aspect = 세로/가로 반지름 비(기본 1) */
  gradient?: { type?: 'linear' | 'radial'; stops: Stops; angle?: number; center?: [number, number]; radius?: number; aspect?: number };
  /** 가장자리를 이만큼(px) 부드럽게 번지게: 빛 면·광원 덩어리 */
  feather?: number;
  /** 면 바깥으로 번지는 후광 px (색 기본 = 채우기 가운데 색, 알파 기본 0.5). 면보다 먼저(아래에) 칠한다 */
  glow?: number; glowColor?: string; glowAlpha?: number;
  /** 면 안쪽 가장자리에서 안으로 번지는 빛 px (색 기본 ffffff, 알파 기본 0.6): 안에서 빛나는 문·유리 */
  innerGlow?: number; innerGlowColor?: string; innerGlowAlpha?: number;
};
export type PathLayer = { d: string; stroke?: StrokeStyle | null; fill?: FillStyle | null };
export type PathDoc = {
  size: [number, number];                    // 출력 px
  viewBox?: [number, number, number, number]; // 경로 좌표계 (가운데 맞춤, 가로세로 같은 배율). 없으면 경로 좌표 = 출력 px
  pad?: number;                              // viewBox 를 넣을 때 바깥 여백 px (글로우 자리)
  layers: PathLayer[];
  progress?: number;                         // 0..1: 경로를 처음부터 이만큼만 (그려지는 효과). 채우기는 0.8 이후 나타남
  aa?: boolean;
};

// ------------------------------------------------------------------ SVG path 해석 → 절대 좌표 명령

type Cmd = { k: 'M' | 'L' | 'Q' | 'C' | 'A' | 'Z'; p: number[] };

export function parsePath(d: string): Cmd[] {
  let i = 0;
  const s = d;
  const ws = () => { while (i < s.length && /[\s,]/.test(s[i])) i++; };
  const isNumStart = () => { ws(); return i < s.length && /[-+.\d]/.test(s[i]); };
  const num = (): number => {
    ws();
    const m = /^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/.exec(s.slice(i));
    if (!m) throw new Error(`경로 숫자를 읽을 수 없습니다: …${s.slice(i, i + 12)}`);
    i += m[0].length; return Number(m[0]);
  };
  const flag = (): number => { ws(); const c = s[i]; if (c !== '0' && c !== '1') throw new Error(`호(A)의 플래그는 0 또는 1: …${s.slice(i, i + 12)}`); i++; return Number(c); };
  const out: Cmd[] = [];
  let cx = 0, cy = 0, sx = 0, sy = 0, lastC: P | null = null, lastQ: P | null = null, cmd = '';
  while (true) {
    ws();
    if (i >= s.length) break;
    if (/[A-Za-z]/.test(s[i])) { cmd = s[i++]; if (!/[MLHVQTCSAZmlhvqtcsaz]/.test(cmd)) throw new Error(`모르는 경로 명령: ${cmd}`); }
    else if (!cmd) throw new Error('경로는 M 으로 시작해야 합니다');
    const rel = cmd === cmd.toLowerCase(), C = cmd.toUpperCase();
    const ox = rel ? cx : 0, oy = rel ? cy : 0;
    let nextC: P | null = null, nextQ: P | null = null;
    switch (C) {
      case 'M': { cx = ox + num(); cy = oy + num(); sx = cx; sy = cy; out.push({ k: 'M', p: [cx, cy] }); cmd = rel ? 'l' : 'L'; break; }
      case 'L': { cx = ox + num(); cy = oy + num(); out.push({ k: 'L', p: [cx, cy] }); break; }
      case 'H': { cx = ox + num(); out.push({ k: 'L', p: [cx, cy] }); break; }
      case 'V': { cy = (rel ? cy : 0) + num(); out.push({ k: 'L', p: [cx, cy] }); break; }
      case 'Q': case 'T': {
        let qx: number, qy: number;
        if (C === 'Q') { qx = ox + num(); qy = oy + num(); } else { [qx, qy] = lastQ ? [2 * cx - lastQ[0], 2 * cy - lastQ[1]] : [cx, cy]; }
        const x = ox + num(), y = oy + num();
        out.push({ k: 'Q', p: [qx, qy, x, y] }); nextQ = [qx, qy]; cx = x; cy = y; break;
      }
      case 'C': case 'S': {
        let x1: number, y1: number;
        if (C === 'C') { x1 = ox + num(); y1 = oy + num(); } else { [x1, y1] = lastC ? [2 * cx - lastC[0], 2 * cy - lastC[1]] : [cx, cy]; }
        const x2 = ox + num(), y2 = oy + num(), x = ox + num(), y = oy + num();
        out.push({ k: 'C', p: [x1, y1, x2, y2, x, y] }); nextC = [x2, y2]; cx = x; cy = y; break;
      }
      case 'A': {
        const rx = num(), ry = num(), rot = num(), la = flag(), sw = flag(), x = ox + num(), y = oy + num();
        out.push({ k: 'A', p: [rx, ry, rot, la, sw, x, y] }); cx = x; cy = y; break;
      }
      case 'Z': { out.push({ k: 'Z', p: [] }); cx = sx; cy = sy; cmd = ''; break; }
    }
    lastC = nextC; lastQ = nextQ;
    if (C !== 'Z' && !isNumStart() && i < s.length && !/[A-Za-z]/.test(s[i])) throw new Error(`경로를 읽을 수 없습니다: …${s.slice(i, i + 12)}`);
  }
  if (out.length && out[0].k !== 'M') throw new Error('경로는 M 으로 시작해야 합니다');
  return out;
}

// ------------------------------------------------------------------ 잘게 나누기 (출력 좌표에서)

type Sub = { pts: P[]; corner: boolean[]; closed: boolean };
const TOL = 0.02;

/** 좌표 변환(가로세로 같은 배율 k, 이동) 뒤 곡선을 선분으로. corner[i] = 명령 경계 꼭짓점(이음 모양을 적용할 곳) */
export function flatten(cmds: Cmd[], k = 1, tx = 0, ty = 0): Sub[] {
  const T = (x: number, y: number): P => [x * k + tx, y * k + ty];
  const subs: Sub[] = [];
  let cur: Sub | null = null, last: P = [0, 0], start: P = [0, 0];
  const add = (p: P, corner: boolean) => { cur!.pts.push(p); cur!.corner.push(corner); };
  for (const c of cmds) {
    if (c.k === 'M') { cur = { pts: [], corner: [], closed: false }; subs.push(cur); last = T(c.p[0], c.p[1]); start = last; add(last, true); continue; }
    if (!cur) throw new Error('경로는 M 으로 시작해야 합니다');
    if (c.k === 'Z') {
      cur.closed = true;
      const f = cur.pts[0];
      if (Math.hypot(last[0] - f[0], last[1] - f[1]) < 1e-6 && cur.pts.length > 1) { cur.pts.pop(); cur.corner.pop(); }
      last = start;
      // Z 뒤에 그리면 같은 시작점에서 새 부분 경로
      cur = { pts: [start], corner: [true], closed: false }; subs.push(cur);
      continue;
    }
    if (c.k === 'L') { last = T(c.p[0], c.p[1]); add(last, true); continue; }
    if (c.k === 'Q') {
      const p0 = last, p1 = T(c.p[0], c.p[1]), p2 = T(c.p[2], c.p[3]);
      const dd = Math.hypot(p0[0] - 2 * p1[0] + p2[0], p0[1] - 2 * p1[1] + p2[1]);
      const n = clamp(Math.ceil(Math.sqrt(dd / (4 * TOL))), 1, 4000);
      for (let j = 1; j <= n; j++) { const t = j / n, u = 1 - t; add([u * u * p0[0] + 2 * u * t * p1[0] + t * t * p2[0], u * u * p0[1] + 2 * u * t * p1[1] + t * t * p2[1]], j === n); }
      last = p2; continue;
    }
    if (c.k === 'C') {
      const p0 = last, p1 = T(c.p[0], c.p[1]), p2 = T(c.p[2], c.p[3]), p3 = T(c.p[4], c.p[5]);
      const dd = Math.max(Math.hypot(p0[0] - 2 * p1[0] + p2[0], p0[1] - 2 * p1[1] + p2[1]), Math.hypot(p1[0] - 2 * p2[0] + p3[0], p1[1] - 2 * p2[1] + p3[1]));
      const n = clamp(Math.ceil(Math.sqrt((0.75 * dd) / TOL)), 1, 4000);
      for (let j = 1; j <= n; j++) {
        const t = j / n, u = 1 - t, a = u * u * u, b = 3 * u * u * t, cc = 3 * u * t * t, e = t * t * t;
        add([a * p0[0] + b * p1[0] + cc * p2[0] + e * p3[0], a * p0[1] + b * p1[1] + cc * p2[1] + e * p3[1]], j === n);
      }
      last = p3; continue;
    }
    if (c.k === 'A') {
      // SVG 끝점 호 → 중심 표현 (SVG 1.1 부록 F.6 의 공식)
      let [rx, ry, rotDeg, la, sw, x, y] = c.p;
      const p1 = last, p2 = T(x, y);
      rx = Math.abs(rx) * k; ry = Math.abs(ry) * k;
      if (rx < 1e-9 || ry < 1e-9 || Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) < 1e-9) { add(p2, true); last = p2; continue; }
      const phi = (rotDeg * Math.PI) / 180, cph = Math.cos(phi), sph = Math.sin(phi);
      const dx = (p1[0] - p2[0]) / 2, dy = (p1[1] - p2[1]) / 2;
      const x1 = cph * dx + sph * dy, y1 = -sph * dx + cph * dy;
      const lam = (x1 * x1) / (rx * rx) + (y1 * y1) / (ry * ry);
      if (lam > 1) { rx *= Math.sqrt(lam); ry *= Math.sqrt(lam); }
      const num = rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1, den = rx * rx * y1 * y1 + ry * ry * x1 * x1;
      let co = Math.sqrt(Math.max(0, num / den)); if (la === sw) co = -co;
      const cxp = (co * rx * y1) / ry, cyp = (-co * ry * x1) / rx;
      const cx = cph * cxp - sph * cyp + (p1[0] + p2[0]) / 2, cy = sph * cxp + cph * cyp + (p1[1] + p2[1]) / 2;
      const ang = (ux: number, uy: number, vx: number, vy: number) => Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
      const th1 = ang(1, 0, (x1 - cxp) / rx, (y1 - cyp) / ry);
      let dth = ang((x1 - cxp) / rx, (y1 - cyp) / ry, (-x1 - cxp) / rx, (-y1 - cyp) / ry);
      if (!sw && dth > 0) dth -= 2 * Math.PI; else if (sw && dth < 0) dth += 2 * Math.PI;
      const r = Math.max(rx, ry), step = 2 * Math.acos(clamp(1 - TOL / r, -1, 1)) || 0.1;
      const n = clamp(Math.ceil(Math.abs(dth) / step), 1, 4000);
      for (let j = 1; j <= n; j++) {
        const t = th1 + (dth * j) / n, ex = rx * Math.cos(t), ey = ry * Math.sin(t);
        add(j === n ? p2 : [cph * ex - sph * ey + cx, sph * ex + cph * ey + cy], j === n);
      }
      last = p2; continue;
    }
  }
  return subs.filter((s) => s.pts.length > 1 || s.closed);
}

/** 경로 좌표 상자 (잘게 나눈 점 기준) */
export function pathBounds(d: string): [number, number, number, number] {
  const subs = flatten(parsePath(d));
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const s of subs) for (const [x, y] of s.pts) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  return [x0, y0, x1 - x0, y1 - y0];
}

// ------------------------------------------------------------------ 색 그라데이션

type RGBA = [number, number, number, number];
type ColorFn = (u: number) => RGBA;
/** 그라데이션 칸 → 색·알파 함수. 알파도 칸 사이를 보간한다(빛이 서서히 사라지는 면) */
export function stopsFn(stops: Stops, resolve: (c: string) => string, used: string[]): ColorFn {
  const st = stops.map((s, j) => (Array.isArray(s) ? [s[0], s[1], s[2] ?? 1] as [number, string, number] : [stops.length > 1 ? j / (stops.length - 1) : 0, s, 1] as [number, string, number]))
    .map(([u, c, a]) => { const h = resolve(c); used.push(h); return [u, [...hexRgb(h), clamp(a, 0, 1)]] as [number, RGBA]; }).sort((a, b) => a[0] - b[0]);
  if (!st.length) throw new Error('그라데이션 색이 비었습니다');
  return (u) => {
    if (u <= st[0][0]) return st[0][1];
    for (let j = 1; j < st.length; j++) if (u <= st[j][0]) {
      const [ua, ca] = st[j - 1], [ub, cb] = st[j], t = ub > ua ? (u - ua) / (ub - ua) : 0;
      return [ca[0] + (cb[0] - ca[0]) * t, ca[1] + (cb[1] - ca[1]) * t, ca[2] + (cb[2] - ca[2]) * t, ca[3] + (cb[3] - ca[3]) * t];
    }
    return st[st.length - 1][1];
  };
}

/** 가우스 흐림(상자 흐림 3번, 가로·세로 분리, Kovesi 근사). 캔버스 밖은 0 */
export function blurMask(src: Float32Array, W: number, H: number, sigma: number): Float32Array {
  if (!(sigma > 0.3)) return src.slice();
  const n = 3, wIdeal = Math.sqrt((12 * sigma * sigma) / n + 1);
  let wl = Math.floor(wIdeal); if (wl % 2 === 0) wl--;
  const wu = wl + 2, m = Math.round((12 * sigma * sigma - n * wl * wl - 4 * n * wl - 3 * n) / (-4 * wl - 4));
  const radii = [0, 1, 2].map((i) => ((i < m ? wl : wu) - 1) / 2);
  const a = src.slice(), b = new Float32Array(W * H);
  const pass = (from: Float32Array, to: Float32Array, r: number, horiz: boolean) => {
    const len = horiz ? W : H, lines = horiz ? H : W, step = horiz ? 1 : W, inv = 1 / (2 * r + 1);
    for (let l = 0; l < lines; l++) {
      const base = horiz ? l * W : l;
      let acc = 0;
      for (let k = 0; k <= Math.min(r, len - 1); k++) acc += from[base + k * step];
      for (let k = 0; k < len; k++) {
        to[base + k * step] = acc * inv;
        const add = k + r + 1, sub = k - r;
        if (add < len) acc += from[base + add * step];
        if (sub >= 0) acc -= from[base + sub * step];
      }
    }
  };
  for (const r of radii) { if (r < 1) continue; pass(a, b, r, true); pass(b, a, r, false); }
  return a;
}

// ------------------------------------------------------------------ 선

type Poly = { pts: P[]; s: number[]; corner: boolean[]; closed: boolean };

/** 부분 경로들 → 누적 길이(s)를 단 폴리라인. 길이는 모든 부분 경로를 이어 센다(그라데이션·진행률이 경로 순서를 따름) */
function withLength(subs: Sub[]): { polys: Poly[]; total: number } {
  let acc = 0;
  const polys = subs.map((sb) => {
    const pts = sb.closed ? [...sb.pts, sb.pts[0]] : sb.pts.slice();
    const corner = sb.closed ? [...sb.corner, sb.corner[0]] : sb.corner.slice();
    const s = [acc];
    for (let j = 1; j < pts.length; j++) { acc += Math.hypot(pts[j][0] - pts[j - 1][0], pts[j][1] - pts[j - 1][1]); s.push(acc); }
    return { pts, s, corner, closed: sb.closed };
  });
  return { polys, total: acc };
}

/** [a, b] 길이 구간만 잘라 낸 열린 폴리라인 */
function cutPoly(pl: Poly, a: number, b: number): Poly | null {
  const lo = Math.max(a, pl.s[0]), hi = Math.min(b, pl.s[pl.s.length - 1]);
  if (!(hi > lo)) return null;
  const at = (v: number): P => {
    let j = 1; while (j < pl.s.length - 1 && pl.s[j] < v) j++;
    const t = pl.s[j] > pl.s[j - 1] ? (v - pl.s[j - 1]) / (pl.s[j] - pl.s[j - 1]) : 0;
    return [pl.pts[j - 1][0] + (pl.pts[j][0] - pl.pts[j - 1][0]) * t, pl.pts[j - 1][1] + (pl.pts[j][1] - pl.pts[j - 1][1]) * t];
  };
  const pts: P[] = [at(lo)], s = [lo], corner = [false];
  for (let j = 0; j < pl.s.length; j++) if (pl.s[j] > lo && pl.s[j] < hi) { pts.push(pl.pts[j]); s.push(pl.s[j]); corner.push(pl.corner[j]); }
  pts.push(at(hi)); s.push(hi); corner.push(false);
  return { pts, s, corner, closed: false };
}

/** 선 하나를 거리장(f = 선 가장자리까지 부호 거리, s = 가장 가까운 곳의 경로 길이)으로 칠하고 캔버스에 얹는다 */
function strokePath(cv: Surface, subs: Sub[], st: StrokeStyle, resolve: (c: string) => string, used: string[], progress: number, aa: boolean) {
  const W = cv.w, H = cv.h;
  const { polys, total } = withLength(subs);
  if (!(total > 0)) return;
  const width = st.width ?? 4, glow = st.glow ?? 0, cap = st.cap ?? 'round', join = st.join ?? 'round', mlim = st.miterLimit ?? 4;
  const [ta, tb] = st.taper ?? [1, 1], tl = clamp(st.taperLen ?? 0.35, 0.01, 1);
  const hwAt = (s: number) => {
    const u = s / total;
    const k = (ta >= 1 ? 1 : ta + (1 - ta) * smooth(u / tl)) * (tb >= 1 ? 1 : tb + (1 - tb) * smooth((1 - u) / tl));
    return (width * k) / 2;
  };
  const hwEff = (s: number) => Math.max(0.5, hwAt(s));
  const colorAt: ColorFn = st.gradient?.length ? stopsFn(st.gradient, resolve, used) : (() => { const h = resolve(st.color ?? 'ffffff'); used.push(h); const c: RGBA = [...hexRgb(h), 1]; return () => c; })();
  const glowC = st.glowColor ? (() => { const h = resolve(st.glowColor!); used.push(h); return hexRgb(h); })() : null;

  // 진행률과 점선으로 자르기
  let pieces: Poly[] = polys;
  const end = total * clamp(progress, 0, 1);
  if (end < total) pieces = pieces.map((p) => cutPoly(p, -Infinity, end)).filter((p): p is Poly => !!p);
  if (st.dash && st.dash.length && st.dash.some((x) => x > 0)) {
    const pat = st.dash.length % 2 ? [...st.dash, ...st.dash] : st.dash, per = pat.reduce((a, b) => a + b, 0);
    const out: Poly[] = [];
    for (const p of pieces) {
      const a0 = p.s[0], a1 = p.s[p.s.length - 1];
      let pos = a0 - ((((a0 + (st.dashOffset ?? 0)) % per) + per) % per), j = 0;
      while (pos < a1) {
        const on = pat[j % pat.length], off = pat[(j + 1) % pat.length];
        const c = cutPoly(p, pos, pos + on); if (c) out.push(c);
        pos += on + off; j += 2;
      }
    }
    pieces = out;
  }

  // 굵기 변화가 있으면 긴 선분을 2px 이하로 나눔(선분 안에서는 굵기를 직선 보간하므로)
  if (ta < 1 || tb < 1) pieces = pieces.map((p) => {
    const pts: P[] = [p.pts[0]], s: number[] = [p.s[0]], corner: boolean[] = [p.corner[0]];
    for (let j = 1; j < p.pts.length; j++) {
      const n = Math.max(1, Math.ceil((p.s[j] - p.s[j - 1]) / 2));
      for (let q = 1; q <= n; q++) {
        const t = q / n;
        pts.push([p.pts[j - 1][0] + (p.pts[j][0] - p.pts[j - 1][0]) * t, p.pts[j - 1][1] + (p.pts[j][1] - p.pts[j - 1][1]) * t]);
        s.push(p.s[j - 1] + (p.s[j] - p.s[j - 1]) * t); corner.push(q === n ? p.corner[j] : false);
      }
    }
    return { pts, s, corner, closed: p.closed };
  });
  const F = new Float32Array(W * H).fill(Infinity), S = new Float32Array(W * H);
  const reach = glow * 1.3 + 2;
  const touch = (x0: number, y0: number, x1: number, y1: number, fn: (x: number, y: number) => [number, number]) => {
    for (let y = Math.max(0, Math.floor(y0)); y < Math.min(H, Math.ceil(y1)); y++)
      for (let x = Math.max(0, Math.floor(x0)); x < Math.min(W, Math.ceil(x1)); x++) {
        const [f, s] = fn(x + 0.5, y + 0.5), i = y * W + x;
        if (f < F[i]) { F[i] = f; S[i] = s; }
      }
  };
  /** 선분 조각. 끝이 잘리지 않으면(cutA/cutB false) 그 끝은 캡슐(둥근 끝)이라 이음 근처에서도 거리가 정확하다.
   *  잘린 끝(butt·square 끝, 둥글지 않은 모서리 이음)만 상자 끝으로: ext = 그 끝을 늘이는 길이(square 끝 = 반폭) */
  const seg = (A: P, B: P, sA: number, sB: number, hA: number, hB: number, cutA: boolean, cutB: boolean, extA = 0, extB = 0) => {
    const ex = B[0] - A[0], ey = B[1] - A[1], len = Math.hypot(ex, ey);
    if (len < 1e-9) return;
    const ux = ex / len, uy = ey / len, m = Math.max(hA, hB) + reach + Math.max(extA, extB);
    touch(Math.min(A[0], B[0]) - m, Math.min(A[1], B[1]) - m, Math.max(A[0], B[0]) + m, Math.max(A[1], B[1]) + m, (x, y) => {
      const px = x - A[0], py = y - A[1], al = px * ux + py * uy, pe = -px * uy + py * ux;
      const t = clamp(al / len, 0, 1), hw = hA + (hB - hA) * t, s = sA + (sB - sA) * t;
      if ((al < 0 && !cutA) || (al > len && !cutB)) return [Math.hypot(al - t * len, pe) - hw, s];   // 둥근 끝
      const qx = Math.max(cutA ? -al - extA : -Infinity, cutB ? al - len - extB : -Infinity), qy = Math.abs(pe) - hw;
      if (qx === -Infinity) return [qy, s];
      return [Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0), s];
    });
  };
  const poly = (v: P[], s: number) => {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const [x, y] of v) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
    touch(x0 - reach, y0 - reach, x1 + reach, y1 + reach, (x, y) => [sdPoly(x, y, v), s]);
  };
  const dir = (A: P, B: P): P => { const l = Math.hypot(B[0] - A[0], B[1] - A[1]) || 1; return [(B[0] - A[0]) / l, (B[1] - A[1]) / l]; };

  for (const pl of pieces) {
    const n = pl.pts.length;
    if (n < 2) continue;
    // 꼭짓점마다: 둥글지 않은 이음을 할 모서리인가 (명령 경계이면서 10° 넘게 꺾임)
    const joinAt: (null | { d1: P; d2: P; cross: number })[] = pl.pts.map(() => null);
    const joints: number[] = [];
    for (let j = 1; j < n - 1; j++) joints.push(j);
    if (pl.closed) joints.push(0);
    for (const j of joints) {
      if (join === 'round' || !pl.corner[j]) continue;
      const V = pl.pts[j], prev = pl.pts[j === 0 ? n - 2 : j - 1], next = pl.pts[j + 1];
      const d1 = dir(prev, V), d2 = dir(V, next), cross = d1[0] * d2[1] - d1[1] * d2[0], dot = d1[0] * d2[0] + d1[1] * d2[1];
      if (Math.abs(Math.atan2(cross, dot)) > (10 * Math.PI) / 180) joinAt[j] = { d1, d2, cross };
    }
    if (pl.closed && joinAt[0]) joinAt[n - 1] = joinAt[0];
    const capCut = cap !== 'round', ext = (s: number) => (cap === 'square' ? hwEff(s) : 0);
    for (let j = 1; j < n; j++) {
      const a = j - 1, b = j, openA = !pl.closed && a === 0, openB = !pl.closed && b === n - 1;
      seg(pl.pts[a], pl.pts[b], pl.s[a], pl.s[b], hwEff(pl.s[a]), hwEff(pl.s[b]),
        openA ? capCut : !!joinAt[a], openB ? capCut : !!joinAt[b], openA ? ext(pl.s[a]) : 0, openB ? ext(pl.s[b]) : 0);
    }
    for (const j of joints) {
      const J = joinAt[j];
      if (!J) continue;
      const V = pl.pts[j], s = pl.s[j], hw = hwEff(s), { d1, d2, cross } = J;
      const o = cross > 0 ? -1 : 1;   // 바깥쪽: 왼쪽으로 꺾이면 오른쪽
      const n1: P = [-d1[1], d1[0]], n2: P = [-d2[1], d2[0]];
      const O1: P = [V[0] + o * n1[0] * hw, V[1] + o * n1[1] * hw], O2: P = [V[0] + o * n2[0] * hw, V[1] + o * n2[1] * hw];
      const sx = n1[0] + n2[0], sy = n1[1] + n2[1], sl = Math.hypot(sx, sy), ratio = sl > 1e-9 ? 2 / sl : Infinity;
      if (join === 'miter' && ratio <= mlim) {
        const M: P = [V[0] + (o * sx / sl) * hw * ratio, V[1] + (o * sy / sl) * hw * ratio];
        poly([V, O1, M, O2], s);
      } else poly([V, O1, O2], s);
    }
  }

  const A = st.alpha ?? 1, ga = (st.glowAlpha ?? 0.5) * A;
  for (let i = 0; i < W * H; i++) {
    const f = F[i];
    if (f === Infinity) continue;
    const s = S[i], ca = colorAt(s / total), c: RGB = [ca[0], ca[1], ca[2]], thin = Math.min(1, 2 * hwAt(s));
    if (glow > 0) { const t = Math.max(f, 0) / glow, a = ga * ca[3] * Math.exp(-3.2 * t * t); if (a > 0.002) cv.over(i, glowC ?? c, a); }
    const cov = aa ? clamp(0.5 - f, 0, 1) : f <= 0 ? 1 : 0;
    if (cov > 0) cv.over(i, c, cov * thin * A * ca[3]);
  }
}

/** 다각형 부호 거리 (짝홀 규칙) */
function sdPoly(x: number, y: number, v: P[]): number {
  let d = (x - v[0][0]) ** 2 + (y - v[0][1]) ** 2, s = 1;
  for (let i = 0, j = v.length - 1; i < v.length; j = i, i++) {
    const ex = v[j][0] - v[i][0], ey = v[j][1] - v[i][1], wx = x - v[i][0], wy = y - v[i][1];
    const t = clamp((wx * ex + wy * ey) / (ex * ex + ey * ey || 1), 0, 1), bx = wx - ex * t, by = wy - ey * t;
    d = Math.min(d, bx * bx + by * by);
    const c1 = y >= v[i][1], c2 = y < v[j][1], c3 = ex * wy > ey * wx;
    if ((c1 && c2 && c3) || (!c1 && !c2 && !c3)) s = -s;
  }
  return s * Math.sqrt(d);
}

// ------------------------------------------------------------------ 채우기

function fillPath(cv: Surface, subs: Sub[], fs: FillStyle, resolve: (c: string) => string, used: string[], alphaK: number, aa: boolean) {
  const W = cv.w, H = cv.h;
  const edges: [number, number, number, number][] = [];
  let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity;
  for (const sb of subs) {
    const p = sb.pts;
    if (p.length < 3) continue;
    for (let j = 0; j < p.length; j++) {
      const a = p[j], b = p[(j + 1) % p.length];
      edges.push([a[0], a[1], b[0], b[1]]);
      bx0 = Math.min(bx0, a[0]); by0 = Math.min(by0, a[1]); bx1 = Math.max(bx1, a[0]); by1 = Math.max(by1, a[1]);
    }
  }
  if (!edges.length) return;
  const nonzero = fs.rule === 'nonzero';
  // 안쪽 판정: 행마다 교차점 (픽셀 가운데 y)
  const inside = new Uint8Array(W * H);
  for (let y = Math.max(0, Math.floor(by0)); y < Math.min(H, Math.ceil(by1) + 1); y++) {
    const yc = y + 0.5, xs: [number, number][] = [];
    for (const [x0, y0, x1, y1] of edges) {
      if ((y0 <= yc && y1 > yc) || (y1 <= yc && y0 > yc)) xs.push([x0 + ((yc - y0) / (y1 - y0)) * (x1 - x0), y1 > y0 ? 1 : -1]);
    }
    xs.sort((a, b) => a[0] - b[0]);
    let wind = 0;
    for (let j = 0; j < xs.length - 1; j++) {
      wind += xs[j][1];
      const on = nonzero ? wind !== 0 : (j % 2) === 0;
      if (!on) continue;
      for (let x = Math.max(0, Math.ceil(xs[j][0] - 0.5)); x < Math.min(W, Math.ceil(xs[j + 1][0] - 0.5)); x++) inside[y * W + x] = 1;
    }
  }
  // 가장자리 근처만 정확한 거리
  const D = new Float32Array(W * H).fill(Infinity);
  for (const [x0, y0, x1, y1] of edges) {
    const ex = x1 - x0, ey = y1 - y0, ll = ex * ex + ey * ey || 1;
    for (let y = Math.max(0, Math.floor(Math.min(y0, y1) - 1.5)); y < Math.min(H, Math.ceil(Math.max(y0, y1) + 1.5)); y++)
      for (let x = Math.max(0, Math.floor(Math.min(x0, x1) - 1.5)); x < Math.min(W, Math.ceil(Math.max(x0, x1) + 1.5)); x++) {
        const wx = x + 0.5 - x0, wy = y + 0.5 - y0, t = clamp((wx * ex + wy * ey) / ll, 0, 1);
        const d = Math.hypot(wx - ex * t, wy - ey * t), i = y * W + x;
        if (d < D[i]) D[i] = d;
      }
  }
  let colorAt: (x: number, y: number) => RGBA;
  if (fs.gradient?.stops?.length) {
    const g = fs.gradient, fn = stopsFn(g.stops, resolve, used), cx = (bx0 + bx1) / 2, cy = (by0 + by1) / 2;
    if (g.type === 'radial') {
      const [fx, fy] = g.center ?? [0.5, 0.5], ox = bx0 + (bx1 - bx0) * fx, oy = by0 + (by1 - by0) * fy;
      const R = ((Math.hypot(bx1 - bx0, by1 - by0) / 2) || 1) * (g.radius ?? 1), asp = g.aspect ?? 1;
      if (!(R > 0) || !(asp > 0)) throw new Error('원형 그라데이션 radius·aspect 는 0보다 커야 합니다');
      colorAt = (x, y) => fn(Math.hypot(x - ox, (y - oy) / asp) / R);
    } else {
      const a = ((g.angle ?? 90) * Math.PI) / 180, ux = Math.cos(a), uy = Math.sin(a);
      const proj = [[bx0, by0], [bx1, by0], [bx0, by1], [bx1, by1]].map(([x, y]) => (x - cx) * ux + (y - cy) * uy);
      const lo = Math.min(...proj), hi = Math.max(...proj);
      colorAt = (x, y) => fn(((x - cx) * ux + (y - cy) * uy - lo) / (hi - lo || 1));
    }
  } else { const h = resolve(fs.color ?? 'ffffff'); used.push(h); const c: RGBA = [...hexRgb(h), 1]; colorAt = () => c; }
  const A = (fs.alpha ?? 1) * alphaK;
  const feather = fs.feather ?? 0, glow = fs.glow ?? 0, ig = fs.innerGlow ?? 0;
  if ([feather, glow, ig].some((v) => !(v >= 0) || v > 2000)) throw new Error('feather·glow·innerGlow 는 0~2000 px 입니다');
  const y0 = Math.max(0, Math.floor(by0) - 1), y1 = Math.min(H, Math.ceil(by1) + 2), x0 = Math.max(0, Math.floor(bx0) - 1), x1 = Math.min(W, Math.ceil(bx1) + 2);
  const covAt = (i: number) => { const inn = inside[i] === 1, d = D[i]; let cov = inn ? 1 : 0; if (aa && d < 1) cov = inn ? clamp(0.5 + d, 0, 1) : clamp(0.5 - d, 0, 1); return cov; };
  if (!(feather > 0 || glow > 0 || ig > 0)) {   // 효과 없음: 상자 안만 바로 칠함 (예전과 같은 결과)
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const i = y * W + x, cov = covAt(i);
      if (cov > 0) { const c = colorAt(x + 0.5, y + 0.5); cv.over(i, [c[0], c[1], c[2]], cov * A * c[3]); }
    }
    return;
  }
  // 빛 효과: 덮는 비율(마스크) → 흐림으로 번짐(feather)·후광(glow)·안쪽 글로우(innerGlow)
  const M = new Float32Array(W * H);
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) M[y * W + x] = covAt(y * W + x);
  const C = feather > 0 ? blurMask(M, W, H, feather / 2) : M;
  const mid = colorAt((bx0 + bx1) / 2, (by0 + by1) / 2), first: RGB = [mid[0], mid[1], mid[2]];
  const res = (c: string | undefined, fb: RGB): RGB => { if (!c) return fb; const h = resolve(c); used.push(h); return hexRgb(h); };
  if (glow > 0) {
    const G = blurMask(C, W, H, glow / 2), gc = res(fs.glowColor, first), ga = (fs.glowAlpha ?? 0.5) * A;
    for (let i = 0; i < W * H; i++) { const a = ga * Math.min(1, 2 * G[i]); if (a > 0.002) cv.over(i, gc, a); }
  }
  for (let i = 0; i < W * H; i++) {
    const cov = C[i]; if (cov <= 0.001) continue;
    const c = colorAt((i % W) + 0.5, Math.floor(i / W) + 0.5);
    cv.over(i, [c[0], c[1], c[2]], cov * A * c[3]);
  }
  if (ig > 0) {
    const I = blurMask(M, W, H, ig / 2), icol = res(fs.innerGlowColor, [255, 255, 255]), ia = (fs.innerGlowAlpha ?? 0.6) * A;
    for (let i = 0; i < W * H; i++) {
      if (C[i] <= 0.001) continue;
      const a = ia * C[i] * clamp(2 * (1 - I[i]), 0, 1);
      if (a > 0.002) cv.over(i, icol, a);
    }
  }
}

// ------------------------------------------------------------------ 문서 그리기

/** PathDoc 을 캔버스에 그린다. resolve = 색 이름 → hex (팔레트 역할·base:… 를 푸는 deco-gen 의 resolveColor) */
export function renderPathDoc(cv: Surface, doc: PathDoc, resolve: (c: string) => string = (c) => c.replace(/^#/, '').toLowerCase()): string[] {
  const used: string[] = [];
  let k = 1, tx = 0, ty = 0;
  if (doc.viewBox) {
    const [vx, vy, vw, vh] = doc.viewBox, pad = doc.pad ?? 0;
    k = Math.min((cv.w - 2 * pad) / vw, (cv.h - 2 * pad) / vh);
    tx = (cv.w - vw * k) / 2 - vx * k; ty = (cv.h - vh * k) / 2 - vy * k;
  }
  const progress = doc.progress ?? 1, aa = doc.aa !== false;
  for (const L of doc.layers) {
    const subs = flatten(parsePath(L.d), k, tx, ty);
    if (L.fill) fillPath(cv, subs, L.fill, resolve, used, progress >= 1 ? 1 : smooth((progress - 0.8) / 0.2), aa);
    if (L.stroke) strokePath(cv, subs, L.stroke, resolve, used, progress, aa);
  }
  return used;
}

// ------------------------------------------------------------------ 경로 생성기 (모두 SVG path 문자열을 돌려줌)

const f3 = (x: number) => (Math.round(x * 1000) / 1000).toString();
/** 점들 → M/L (closed 면 Z) */
export function polylineD(pts: P[], closed = false) { return pts.map((p, j) => `${j ? 'L' : 'M'}${f3(p[0])} ${f3(p[1])}`).join(' ') + (closed ? ' Z' : ''); }
/** 사인 파형: x0→x1, 가운데 y, 진폭 amp, 파장 wl, 위상(도) */
export function sineD(x0: number, x1: number, y: number, amp: number, wl: number, phase = 0, step = wl / 64) {
  const pts: P[] = [], n = Math.max(2, Math.ceil(Math.abs(x1 - x0) / step));
  for (let j = 0; j <= n; j++) { const x = x0 + ((x1 - x0) * j) / n; pts.push([x, y - amp * Math.sin(((x - x0) / wl) * 2 * Math.PI + (phase * Math.PI) / 180)]); }
  return polylineD(pts);
}
/** 아르키메데스 나선: 반지름 r0→r1, turns 바퀴, 시작 각(도) */
export function spiralD(cx: number, cy: number, r0: number, r1: number, turns: number, start = -90) {
  const n = Math.max(8, Math.ceil(turns * 96)), pts: P[] = [];
  for (let j = 0; j <= n; j++) { const t = j / n, a = ((start + 360 * turns * t) * Math.PI) / 180, r = r0 + (r1 - r0) * t; pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]); }
  return polylineD(pts);
}
/** 원호 (도, 시계 방향 = 화면 y 아래) */
export function arcD(cx: number, cy: number, r: number, a0: number, a1: number) {
  const P0 = (a: number): P => [cx + r * Math.cos((a * Math.PI) / 180), cy + r * Math.sin((a * Math.PI) / 180)];
  const sweep = a1 - a0, parts = Math.ceil(Math.abs(sweep) / 179.9) || 1;
  let d = `M${f3(P0(a0)[0])} ${f3(P0(a0)[1])}`;
  for (let j = 1; j <= parts; j++) { const p = P0(a0 + (sweep * j) / parts); d += ` A${f3(r)} ${f3(r)} 0 0 ${sweep > 0 ? 1 : 0} ${f3(p[0])} ${f3(p[1])}`; }
  return d;
}
/** 하트 (3차 베지어 4개, 위 오목점에서 시작해 왼쪽으로 돌아 아래 끝 → 오른쪽 → 다시 위). 가운데 (cx,cy), 폭 s */
export function heartD(cx: number, cy: number, s: number) {
  const P = (x: number, y: number) => `${f3(cx + x * s)} ${f3(cy + y * s)}`;
  return `M${P(0, -0.22)} C${P(-0.08, -0.42)} ${P(-0.3, -0.5)} ${P(-0.44, -0.44)} C${P(-0.6, -0.36)} ${P(-0.58, -0.12)} ${P(-0.46, 0.04)} `
    + `C${P(-0.33, 0.21)} ${P(-0.1, 0.36)} ${P(0, 0.46)} C${P(0.1, 0.36)} ${P(0.33, 0.21)} ${P(0.46, 0.04)} `
    + `C${P(0.58, -0.12)} ${P(0.6, -0.36)} ${P(0.44, -0.44)} C${P(0.3, -0.5)} ${P(0.08, -0.42)} ${P(0, -0.22)} Z`;
}
/** 물결 리본 (닫힌 띠): 가운데선이 사인, 두께가 양 끝에서 t0 → 가운데 t1 → 끝 t0 */
export function ribbonD(x0: number, x1: number, y: number, amp: number, wl: number, t0: number, t1: number, phase = 0) {
  const n = Math.max(16, Math.ceil(Math.abs(x1 - x0) / (wl / 64))), top: P[] = [], bot: P[] = [];
  for (let j = 0; j <= n; j++) {
    const u = j / n, x = x0 + (x1 - x0) * u, a = ((x - x0) / wl) * 2 * Math.PI + (phase * Math.PI) / 180;
    const cyy = y - amp * Math.sin(a), th = t0 + (t1 - t0) * Math.sin(Math.PI * u);
    // 띠의 두께는 가운데선의 법선 방향으로
    const dy = -amp * Math.cos(a) * (2 * Math.PI / wl), l = Math.hypot(1, dy), nx = -dy / l, ny = 1 / l;
    top.push([x - (nx * th) / 2, cyy - (ny * th) / 2]); bot.push([x + (nx * th) / 2, cyy + (ny * th) / 2]);
  }
  return polylineD([...top, ...bot.reverse()], true);
}
/** 타원 (닫힌 경로) */
export function ellipseD(cx: number, cy: number, rx: number, ry: number) {
  return `M${f3(cx - rx)} ${f3(cy)} A${f3(rx)} ${f3(ry)} 0 1 1 ${f3(cx + rx)} ${f3(cy)} A${f3(rx)} ${f3(ry)} 0 1 1 ${f3(cx - rx)} ${f3(cy)} Z`;
}
/** 빛줄기 면들 (선이 아니라 사다리꼴 면, 닫힌 부분 경로 여러 개 → 채우기 rule nonzero). 각도 = 도(0 = 오른쪽, 90 = 아래, -90 = 위),
 *  반지름 r0 → r1, 폭 w0 → w1 로 넓어짐. 채우기에 그라데이션 알파 + feather 를 주면 번지는 빛줄기 */
export function raysD(cx: number, cy: number, angles: number[], r0: number, r1: number, w0: number, w1: number) {
  return angles.map((deg) => {
    const a = (deg * Math.PI) / 180, ux = Math.cos(a), uy = Math.sin(a), nx = -uy, ny = ux;
    const Q = (r: number, w: number, sg: number): P => [cx + ux * r + nx * (w / 2) * sg, cy + uy * r + ny * (w / 2) * sg];
    return polylineD([Q(r0, w0, -1), Q(r1, w1, -1), Q(r1, w1, 1), Q(r0, w0, 1)], true);
  }).join(' ');
}
/** 반짝이: 끝이 뾰족하고 허리가 오목한 별 (points 개 끝, 반지름 r, waist = 오목한 곳 반지름 비, rot = 첫 끝 각도(도, -90 = 위)) */
export function sparkleD(cx: number, cy: number, r: number, points = 4, waist = 0.16, rot = -90) {
  let d = '';
  for (let j = 0; j < points; j++) {
    const a = ((rot + (360 * j) / points) * Math.PI) / 180, m = ((rot + (360 * (j + 0.5)) / points) * Math.PI) / 180;
    const na = ((rot + (360 * (j + 1)) / points) * Math.PI) / 180;
    if (!j) d += `M${f3(cx + r * Math.cos(a))} ${f3(cy + r * Math.sin(a))}`;
    d += ` Q${f3(cx + r * waist * Math.cos(m))} ${f3(cy + r * waist * Math.sin(m))} ${f3(cx + r * Math.cos(na))} ${f3(cy + r * Math.sin(na))}`;
  }
  return d + ' Z';
}
