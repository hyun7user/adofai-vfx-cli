// 플랫 재료 시험: 화면 조각(split)이 빈틈·경계 줄 없이 화면을 덮는지, 물결 띠(waveband)의 좌우 끝이 이어지는지.
//   node editor/tests/decoflat.test.ts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { splitPolys, polyArea, waveGeom, SPLIT_MODES } from '../cli/decoflat.ts';
import { splitItems, waveItems, renderShape, generate, makePalette, resolveColor, hexRgb, type GenItem } from '../cli/decogen.ts';
import { runVfx } from '../cli/vfx.ts';

let failed = 0;
const check = (name: string, ok: boolean, detail = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`); };
const W = 480, H = 270;   // 작은 화면으로 빠르게 (비율 16:9 같음)

// 1. 기하: 조각 넓이 합 = 화면 넓이 (bleed 0)
const cases: [string, number, any][] = [['radial', 8, {}], ['radial', 5, { angle: 17, center: [0.4, 0.6] }], ['radial', 2, {}], ['stripes-h', 6, {}], ['stripes-v', 5, {}],
  ['diagonal', 7, {}], ['diagonal', 4, { angle: -30 }], ['shards', 12, { seed: 's1' }]];
for (const [mode, n, o] of cases) {
  const ps = splitPolys(mode as any, n, { screen: [W, H], bleed: 0, ...o, rand: o.seed ? (() => { let a = 1; return () => ((a = (a * 16807) % 2147483647) / 2147483647); })() : undefined });
  const sum = ps.reduce((t, p) => t + Math.abs(polyArea(p.poly)), 0);
  check(`${mode} ${n}: 조각 ${ps.length}개, 넓이 합 = 화면`, ps.length === n && Math.abs(sum - W * H) < 1e-6 * W * H && ps.every((p) => p.poly.length >= 3), `${sum.toFixed(3)} vs ${W * H}`);
}

// 2. 래스터: 모든 조각을 제자리에 겹치면 화면 모든 픽셀이 불투명, 색이 하나, 겹침은 경계 띠뿐
function composite(items: GenItem[], resolve: (c: string) => string) {
  const A = new Float32Array(W * H), cnt = new Uint8Array(W * H), col = new Float32Array(W * H * 3);
  for (const it of items) {
    const r = renderShape({ ...it.spec, color: resolve(it.spec.color!) });
    const [bx, by] = (it.meta!.piece.boxPx as number[]), rgba = r.canvas.rgba();
    for (let y = 0; y < r.canvas.h; y++) for (let x = 0; x < r.canvas.w; x++) {
      const sx = bx + x, sy = by + y;
      if (sx < 0 || sy < 0 || sx >= W || sy >= H) continue;
      const a = rgba[(y * r.canvas.w + x) * 4 + 3] / 255, i = sy * W + sx;
      if (a <= 0) continue;
      if (a >= 0.5) cnt[i]++;
      for (let k = 0; k < 3; k++) col[i * 3 + k] = col[i * 3 + k] * (1 - a) + rgba[(y * r.canvas.w + x) * 4 + k] * a;
      A[i] = A[i] + a * (1 - A[i]);
    }
  }
  return { A, cnt, col };
}
const pal = makePalette('#ff6fa8', 1), res = (c: string) => resolveColor(c, { base: '#ff6fa8', palette: pal.colors });
for (const [mode, n, o] of cases) {
  const items = splitItems({ mode: mode as any, count: n, screen: [W, H], color: 'main', seed: o.seed, angle: o.angle, center: o.center });
  const { A, cnt, col } = composite(items, res);
  let minA = 1, over = 0, bad = 0;
  const main = hexRgb(pal.colors.main);
  for (let i = 0; i < W * H; i++) {
    minA = Math.min(minA, A[i]); if (cnt[i] >= 2) over++;
    if (A[i] > 0.99 && [0, 1, 2].some((k) => Math.abs(col[i * 3 + k] / A[i] - main[k]) > 1.01)) bad++;
  }
  check(`${mode} ${n}: 제자리 합성 빈틈 없음 (최소 알파 ${minA.toFixed(4)})`, minA >= 0.999);
  check(`${mode} ${n}: 색이 하나 (경계 줄 없음)`, bad === 0, `다른 색 픽셀 ${bad}`);
  check(`${mode} ${n}: 겹침은 경계 띠뿐 (${(over / (W * H) * 100).toFixed(2)}%)`, over / (W * H) < 0.06);
}

// 3. 조각 정보: radial 회전 기준점 = 중심, 바깥 방향 = 부채꼴 가운데 각
{
  const it = splitItems({ mode: 'radial', count: 4, angle: 0, screen: [1920, 1080], color: '#ffffff' });
  const p0 = it[0].meta!.piece, p2 = it[2].meta!.piece;
  check('radial 4: 첫 조각 가운데 각 45°, 바깥 방향 오른쪽 위', p0.angle === 45 && p0.outward[0] > 0.7 && p0.outward[1] > 0.7, JSON.stringify(p0.outward));
  check('radial 4: pivot = 화면 중심 (0,0), pivotPx 는 이미지 안 꼭짓점', p0.pivot[0] === 0 && p0.pivot[1] === 0 && p0.pivotPx[0] >= 0 && p0.pivotPx[1] <= it[0].meta!.piece.boxPx[3]);
  check('radial 4: 세 번째 조각 바깥 방향 왼쪽 아래', p2.outward[0] < -0.7 && p2.outward[1] < -0.7);
  check('radial 4: center 는 Camera 좌표(오른쪽 위 조각 x>0, y>0)', p0.center[0] > 0 && p0.center[1] > 0);
  check('decoAdd 자리 = piece.center, size = 조각 폭 / 화면 폭', JSON.stringify(it[0].deco!.position) === JSON.stringify(p0.center));
  const st = splitItems({ mode: 'stripes-h', count: 3, screen: [1920, 1080], color: '#ffffff' });
  check('stripes-h 3: 위 띠 바깥 방향 위, 가운데 띠 제자리, 아래 띠 아래', st[0].meta!.piece.outward[1] === 1 && st[1].meta!.piece.outward[1] === 0 && st[2].meta!.piece.outward[1] === -1,
    st.map((x) => JSON.stringify(x.meta!.piece.outward)).join(' '));
  const s1 = splitItems({ mode: 'shards', count: 7, seed: 'a' }).map((x) => JSON.stringify(x.spec.poly)).join();
  const s2 = splitItems({ mode: 'shards', count: 7, seed: 'a' }).map((x) => JSON.stringify(x.spec.poly)).join();
  const s3 = splitItems({ mode: 'shards', count: 7, seed: 'b' }).map((x) => JSON.stringify(x.spec.poly)).join();
  check('shards: 같은 시드 = 같은 조각, 다른 시드 = 다른 조각', s1 === s2 && s1 !== s3);
}

// 4. 물결 띠: 폭 = 파장 정수 배 (≥ 화면 + 파장), 좌우 끝 이음
{
  const spec = { wavelength: 300, amplitude: 40, phase: 33, base: 200, screen: [1920, 1080] as [number, number], lineWidth: 5 };
  const g = waveGeom(spec);
  check('waveband: 폭 = 파장 × 정수, 화면 + 파장 이상', g.W % g.lambda === 0 && g.W >= 1920 + g.lambda, `${g.W} = ${g.lambda} × ${g.k}`);
  const one = renderShape({ shape: 'waveband', wave: spec, color: '#3366ff', color2: '#ffffff' }).canvas.rgba();
  const two = renderShape({ shape: 'waveband', wave: { ...spec, minWidth: g.W * 2 }, color: '#3366ff', color2: '#ffffff' }).canvas;
  const tw = two.rgba();
  let same = two.w === g.W * 2;
  for (let y = 0; y < g.H && same; y++) for (let x = 0; x < g.W; x++) for (let k = 0; k < 4; k++) {
    if (tw[(y * two.w + x + g.W) * 4 + k] !== one[(y * g.W + x) * 4 + k]) { same = false; break; }
  }
  check('waveband: 두 장 이어 붙인 것 = 두 배 폭으로 그린 것 (이음새 없음)', same);
  // 맨 오른쪽 열 → 맨 왼쪽 열 차이가 안쪽 이웃 열 차이보다 크지 않음
  let edge = 0, inner = 0;
  for (let y = 0; y < g.H; y++) for (let k = 0; k < 4; k++) {
    edge = Math.max(edge, Math.abs(one[(y * g.W + g.W - 1) * 4 + k] - one[(y * g.W) * 4 + k]));
    inner = Math.max(inner, Math.abs(one[(y * g.W + 1) * 4 + k] - one[(y * g.W) * 4 + k]));
  }
  check('waveband: 오른쪽 끝 열 → 왼쪽 끝 열이 보통 이웃 열처럼 이어짐', edge <= inner + 1, `끝 ${edge} · 안 ${inner}`);
  // 위상 0 → x=0 에서 마루: 첫 불투명 행의 높이 ≈ pad + base + amp
  const g0 = waveGeom({ ...spec, phase: 0, lineWidth: 0 }), c0 = renderShape({ shape: 'waveband', wave: { ...spec, phase: 0, lineWidth: 0 }, color: '#000000' }).canvas.rgba();
  let top = -1; for (let y = 0; y < g0.H; y++) if (c0[(y * g0.W) * 4 + 3] >= 128) { top = y; break; }
  const hgt = g0.H - top - g0.pad;
  check('waveband: 마루 높이 = base + amp (±1px)', Math.abs(hgt - 240) <= 1, `${hgt}`);
  const ab = renderShape({ shape: 'waveband', wave: { ...spec, side: 'above' }, color: '#000000' }).canvas;
  check('waveband above: 위쪽이 차 있고 아래 끝이 비어 있음', ab.rgba()[3] === 255 && ab.rgba()[((ab.h - 1) * ab.w) * 4 + 3] === 0);
}

// 5. 물결 층 세트
{
  const L = waveItems({ layers: 4, color: '#3fa9ff', seed: 's' });
  const m = L.map((x) => x.meta!.layer);
  check('layers 4: 순서 back · mid · mid · front', m.map((x) => x.order).join() === 'back,mid,mid,front');
  check('layers 4: 뒤 층일수록 높음 · 파장 짧음 · depth 큼(더 뒤)', m.every((x, i) => i === 0 || (x.baseHeightPx < m[i - 1].baseHeightPx && x.wavelengthPx > m[i - 1].wavelengthPx && L[i].deco!.depth < L[i - 1].deco!.depth)));
  const F = waveItems({ layers: 4, color: '#3fa9ff', seed: 's', gradient: false });
  const v = F.map((x) => { const [r, g, b] = hexRgb(resolveColor(x.spec.color!)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; });
  check('layers 4 --gradient false: 앞 층일수록 어두움(휘도, 예전 단색 층)', v.every((x, i) => i === 0 || x < v[i - 1]), v.map((x) => x.toFixed(0)).join(' '));
  // 기본은 중립(단색, haze 0) · preset depth: 뒤 층일수록 배경 쪽으로 더 섞임, 앞 층은 0; 그림자는 맨 뒤 층만 없음; 그림 폭 2048 이하
  check('waveband 기본 중립: 입체·haze 없음', L.every((x) => !(x.spec as any).depth3d && !x.spec.wave!.shadow));
  const P = waveItems({ layers: 4, color: '#3fa9ff', seed: 's', preset: 'depth' });
  const P2 = waveItems({ layers: 4, color: '#3fa9ff', seed: 's', preset: 'depth', haze: 0.2, shadow: 0 });
  check('waveband preset depth: 준 옵션이 우선(haze 0.2, shadow 0)', (P2[0].spec as any).depth3d.haze === 0.2 && P2.every((x) => !x.spec.wave!.shadow) && (P[0].spec as any).depth3d.haze === 0.6);
  const hz = P.map((x) => (x.spec as any).depth3d?.haze ?? -1);
  check('layers 4 입체: haze 뒤 → 앞 줄어 앞 층 0, 그림자 i>0, 폭 ≤ 2048', hz.every((x, i) => i === 0 || x < hz[i - 1]) && hz[3] === 0 && P.every((x, i) => !!x.spec.wave!.shadow === (i > 0) && waveGeom(x.spec.wave!).W <= 2048), hz.join(' '));
  // 앞 층 그림: 능선 바로 아래가 화면 끝 쪽보다 밝다(세로 그라데이션)
  const fr = P[3], cvF = renderShape({ ...fr.spec, colors: fr.spec.colors!.map((c) => resolveColor(c, { base: '3fa9ff' })), color: resolveColor(fr.spec.color!, { base: '3fa9ff' }) } as any).canvas;
  const px = cvF.rgba(), col = 5;
  const lum = (y: number) => { const i = (y * cvF.w + col) * 4; return 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2]; };
  let topY = -1; for (let y = 0; y < cvF.h; y++) if (px[(y * cvF.w + col) * 4 + 3] >= 250) { topY = y; break; }
  check('앞 층: 능선 근처가 아래보다 밝음(그라데이션)', topY >= 0 && lum(topY + 6) > lum(cvF.h - 3) + 20, `${topY >= 0 ? lum(topY + 6).toFixed(0) : '?'} > ${lum(cvF.h - 3).toFixed(0)}`);
  check('layers 4: 같은 시드 = 같은 위상', JSON.stringify(waveItems({ layers: 4, color: '#3fa9ff', seed: 's' }).map((x) => x.meta!.layer.phaseDeg)) === JSON.stringify(m.map((x) => x.phaseDeg)));
  check('layers: loopCam = 파장 / 화면 폭 × 20', m.every((x) => Math.abs(x.loopCam - x.wavelengthPx / 1920 * 20) < 1e-3));
}

// 6. CLI · manifest
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'decoflat-'));
  const lv = path.join(dir, 'level.adofai');
  try {
    await runVfx(['new', lv, '--floors', '16', '--bpm', '120'], { cwd: dir });
    const r = await runVfx(['deco_gen', 'split', lv, '--mode', 'radial', '--count', '6', '--base', '#ff6fa8', '--add', '--dry-run', '--json'], { cwd: dir });
    const j = JSON.parse(r.out);
    check('CLI split --add --dry-run: 조각 6장 · deco add 6개 · 아무것도 안 씀', r.code === 0 && j.files.length === 6 && j.batch.ops.length === 6 && !fs.existsSync(path.join(dir, 'deco')), r.err);
    const r2 = await runVfx(['deco_gen', 'waveband', lv, '--layers', '3', '--base', '#3fa9ff', '--json'], { cwd: dir });
    const man = JSON.parse(fs.readFileSync(path.join(dir, 'deco', 'manifest.json'), 'utf8'));
    check('CLI waveband --layers 3: manifest layer(order·wavelengthPx·baseHeightScreen)', r2.code === 0 && man.files.length === 3 && man.files.every((f: any) => f.layer?.order && f.layer.wavelengthPx > 0 && f.layer.baseHeightScreen > 0), r2.err);
    const r3 = await runVfx(['deco_gen', 'split', lv, '--mode', 'stripes-v', '--count', '4', '--colors', '#ff0000,#00ff00', '--json'], { cwd: dir });
    const m3 = JSON.parse(fs.readFileSync(path.join(dir, 'deco', 'manifest.json'), 'utf8')).files.filter((f: any) => f.piece?.mode === 'stripes-v');
    check('CLI split --colors: 번갈아 칠함 + piece 정보', r3.code === 0 && m3.length === 4 && m3[0].colors[0] === 'ff0000' && m3[1].colors[0] === '00ff00' && m3.every((f: any) => f.piece.pivot && f.piece.outward));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

// 6. 그림 조각(split --source): 조각을 제자리에 겹치면 원래 그림, 그림 없는 조각은 빠짐, 금 간 그림은 원래 크기
{
  const sw = 120, sh = 80, data = new Uint8Array(sw * sh * 4);
  for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) if (x >= 20 && x < 100 && y >= 10 && y < 70) { const k = (y * sw + x) * 4; data[k] = 255; data[k + 1] = 200; data[k + 2] = 100; data[k + 3] = 255; }
  const items = splitItems({ mode: 'shards', count: 10, seed: 'src', screen: [W, H], source: { w: sw, h: sh, data, at: [2, -1] }, crack: 2 });
  const pieces = items.filter((it) => it.spec.shape === 'piece'), cracked = items.filter((it) => it.spec.shape === 'cracked');
  const rx = Math.round(W / 2 + (2 / 20) * W - sw / 2), ry = Math.round(H / 2 + (1 / 20) * H - sh / 2);
  const A = new Float32Array(W * H);
  for (const it of pieces) {
    const r = renderShape(it.spec), [bx, by] = it.meta!.piece.boxPx as number[], rgba = r.canvas.rgba();
    for (let y = 0; y < r.canvas.h; y++) for (let x = 0; x < r.canvas.w; x++) { const a = rgba[(y * r.canvas.w + x) * 4 + 3] / 255, sx = bx + x, sy = by + y; if (a > 0 && sx >= 0 && sy >= 0 && sx < W && sy < H) A[sy * W + sx] = A[sy * W + sx] + a * (1 - A[sy * W + sx]); }
  }
  let bad = 0, inside = 0;
  for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) { const want = data[(y * sw + x) * 4 + 3] / 255, got = A[(ry + y) * W + rx + x]; if (want > 0) inside++; if (Math.abs(want - got) > 0.02) bad++; }
  check('split --source: 조각을 겹치면 원래 그림(알파 차 > 0.02 픽셀 1% 미만)', bad < sw * sh * 0.01 && inside > 0, `다른 픽셀 ${bad}`);
  check('split --source: 그림 없는 조각은 빠지고 번호는 이어짐', pieces.length >= 1 && pieces.length <= 10 && pieces.every((p, i) => p.meta!.piece.index === i));
  const cr = cracked[0] && renderShape(cracked[0].spec);
  check('split --source --crack: 금 간 그림 1장, 원래 크기, 자리 = at', cracked.length === 1 && cr.canvas.w === sw && cr.canvas.h === sh && Math.abs(cracked[0].deco!.position[0] - 2) < 0.05 && Math.abs(cracked[0].deco!.position[1] + 1) < 0.05);
}

console.log(failed ? `\n실패 ${failed}개` : '\n모두 통과');
process.exitCode = failed ? 1 : 0;
