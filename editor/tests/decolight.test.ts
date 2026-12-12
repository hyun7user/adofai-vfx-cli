// 빛 표현 시험 (vfx deco_gen, 2026-12-11 초안 B2): 그라데이션 칸 알파, 원형 그라데이션 중심·반지름·세로 비율,
// 면 번짐(feather)·바깥 후광(glow)·안쪽 글로우(innerGlow), 흐림(blurMask), 생성기 ellipseD·raysD·sparkleD,
// 유리 파편(split --source --glass: 빛 쪽 가장자리 하이라이트·윤기·반짝이), CLI.
//   node editor/tests/decolight.test.ts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { decodePng } from '../cli/png.ts';
import { stopsFn, blurMask, ellipseD, raysD, sparkleD, pathBounds, flatten, parsePath, type PathDoc } from '../cli/decopath.ts';
import { renderShape, splitItems } from '../cli/decogen.ts';
import { runVfx } from '../cli/vfx.ts';

let fail = 0;
const ok = (c: boolean, msg: string, detail = '') => { console.log((c ? 'ok   ' : 'FAIL ') + msg + (detail && !c ? ` — ${detail}` : '')); if (!c) fail++; };
const near = (a: number, b: number, e: number) => Math.abs(a - b) <= e;
const draw = (doc: PathDoc) => {
  const d = decodePng(renderShape({ shape: 'path', path: doc }).canvas.png());
  return { ...d, a: (x: number, y: number) => d.data[(y * d.w + x) * 4 + 3], c: (x: number, y: number) => [...d.data.slice((y * d.w + x) * 4, (y * d.w + x) * 4 + 3)] };
};
const sq = 'M50 50 L150 50 L150 150 L50 150 Z';

// ---- 그라데이션 칸 알파
{ const fn = stopsFn([[0, 'ffffff', 1], [1, '000000', 0]], (c) => c, []);
  const m = fn(0.5);
  ok(near(m[3], 0.5, 1e-6) && near(m[0], 127.5, 1e-6), `칸 알파 보간: 가운데 알파 ${m[3]} 색 ${m[0]}`);
  ok(stopsFn(['ff0000', '00ff00'], (c) => c, [])(0)[3] === 1, '알파 없는 칸은 1 (예전 문서 그대로)'); }
{ const d = draw({ size: [200, 200], layers: [{ d: sq, fill: { gradient: { stops: [[0, 'ffffff', 1], [1, 'ffffff', 0]], angle: 0 } } }] });
  ok(d.a(52, 100) > 240 && d.a(148, 100) < 15 && d.a(100, 100) > 110 && d.a(100, 100) < 145, `선형 알파 그라데이션: 왼 ${d.a(52, 100)} 가운데 ${d.a(100, 100)} 오른 ${d.a(148, 100)}`); }

// ---- 원형 그라데이션 중심·반지름·세로 비율
{ const doc = (g: any) => draw({ size: [200, 200], layers: [{ d: sq, fill: { gradient: { type: 'radial', stops: [[0, 'ffffff', 1], [1, 'ffffff', 0]], ...g } } }] });
  const c0 = doc({ center: [0, 0.5] });
  ok(c0.a(52, 100) > c0.a(148, 100) + 100, `center [0,0.5]: 왼쪽 가장자리가 가장 진함 (${c0.a(52, 100)} > ${c0.a(148, 100)})`);
  const r = doc({ radius: 0.5 });
  ok(r.a(100, 100) > 245 && r.a(100 + 72, 100) === 0 && r.a(140, 100) < 40, `radius 0.5: 반지름 ≈ 70.7px 밖은 투명 (${r.a(140, 100)})`);
  const e = doc({ radius: 0.5, aspect: 0.4 });
  ok(e.a(100, 125) < 20 && e.a(125, 100) > 50, `aspect 0.4: 세로로 납작한 빛 (세로 25px ${e.a(100, 125)} · 가로 25px ${e.a(125, 100)})`);
  let t = false; try { doc({ aspect: 0 }); } catch { t = true; } ok(t, 'aspect 0 거부'); }

// ---- 흐림: 질량 보존, 퍼짐
{ const W = 101, H = 101, m = new Float32Array(W * H); m[50 * W + 50] = 1;
  const b = blurMask(m, W, H, 6); let sum = 0; for (const v of b) sum += v;
  ok(near(sum, 1, 1e-3) && b[50 * W + 50] < 0.05 && b[50 * W + 50] > b[50 * W + 62], `blurMask σ6: 합 ${sum.toFixed(4)}, 가운데가 가장 진하고 퍼짐`);
  ok(blurMask(m, W, H, 0)[50 * W + 50] === 1, 'σ 0 = 그대로'); }

// ---- 효과 없는 채우기는 예전처럼 딱 떨어짐
{ const d = draw({ size: [200, 200], layers: [{ d: sq, fill: { color: '3355ff' } }] });
  ok(d.a(100, 100) === 255 && d.a(45, 100) === 0 && d.a(155, 100) === 0, '효과 없음: 안 255 · 밖 0'); }

// ---- 번짐(feather)
{ const d = draw({ size: [200, 200], layers: [{ d: sq, fill: { color: 'ffffff', feather: 20 } }] });
  ok(d.a(100, 100) > 250 && d.a(50, 100) > 100 && d.a(50, 100) < 160 && d.a(40, 100) > 10 && d.a(25, 100) < 10,
    `feather 20: 가운데 ${d.a(100, 100)} · 가장자리 ${d.a(50, 100)} (≈ 절반) · 10px 밖 ${d.a(40, 100)} · 25px 밖 ${d.a(25, 100)}`); }

// ---- 바깥 후광(glow): 밖으로 서서히, 안은 면 그대로
{ const d = draw({ size: [200, 200], layers: [{ d: sq, fill: { color: '2040a0', glow: 24, glowColor: 'cfe6ff', glowAlpha: 0.6 } }] });
  const a1 = d.a(46, 100), a2 = d.a(36, 100), a3 = d.a(20, 100);
  ok(d.a(100, 100) === 255 && a1 > a2 && a2 > a3 && a1 > 60 && a3 < 60, `glow 24: 안 255 · 밖 4px ${a1} > 14px ${a2} > 30px ${a3}`);
  ok(d.c(100, 100)[2] === 0xa0, `glow 는 면 아래(가운데 색은 면 색 ${d.c(100, 100)})`);
  const g = d.c(46, 100); ok(g[0] > 180 && g[2] > 230, `후광 색 = glowColor (${g})`); }

// ---- 안쪽 글로우(innerGlow): 가장자리 안쪽이 밝고 가운데는 면 색
{ const d = draw({ size: [200, 200], layers: [{ d: sq, fill: { color: '203080', innerGlow: 20, innerGlowColor: 'ffffff', innerGlowAlpha: 0.8 } }] });
  const edge = d.c(53, 100), mid = d.c(100, 100);
  ok(edge[0] > mid[0] + 80 && near(mid[0], 0x20, 3), `innerGlow: 가장자리 안 ${edge} 밝고 가운데 ${mid} 그대로`);
  ok(d.a(45, 100) === 0, 'innerGlow 는 면 밖으로 안 번짐');
  let t = false; try { draw({ size: [50, 50], layers: [{ d: sq, fill: { color: 'fff', glow: -1 } }] }); } catch { t = true; } ok(t, '음수 glow 거부'); }

// ---- 생성기
{ const [x, y, w, h] = pathBounds(ellipseD(100, 80, 40, 20));
  ok(near(x, 60, 0.05) && near(y, 60, 0.05) && near(w, 80, 0.1) && near(h, 40, 0.1), `ellipseD 상자 ${[x, y, w, h].map((v) => v.toFixed(2))}`);
  const rays = raysD(100, 100, [-90, -60, -120], 10, 90, 4, 30), subs = flatten(parsePath(rays)).filter((s) => s.closed);
  ok(subs.length === 3, `raysD: 빛줄기 면 3개 (${subs.length})`);
  const up = flatten(parsePath(raysD(100, 100, [-90], 10, 90, 4, 30)))[0].pts;
  ok(near(Math.min(...up.map((p) => p[1])), 10, 1e-6) && near(Math.max(...up.map((p) => p[0])) - Math.min(...up.map((p) => p[0])), 30, 1e-6), 'raysD -90°: 위로 90px, 끝 폭 30px');
  const sp = flatten(parsePath(sparkleD(50, 50, 20, 4, 0.16)))[0].pts;
  const rmax = Math.max(...sp.map((p) => Math.hypot(p[0] - 50, p[1] - 50)));
  ok(near(rmax, 20, 1e-6) && near(Math.min(...sp.map((p) => p[1])), 30, 1e-6), `sparkleD: 끝 반지름 20, 첫 끝은 위 (${rmax.toFixed(3)})`);
  const d = draw({ size: [100, 100], layers: [{ d: sparkleD(50, 50, 40, 4, 0.12), fill: { color: 'ffffff' } }] });
  ok(d.a(50, 50) === 255 && d.a(50, 15) > 0 && d.a(72, 28) === 0, '반짝이: 가운데 꽉, 끝 있음, 끝 사이 대각선은 비어 있음(오목)'); }

// ---- 유리 파편 (split --source --glass)
{ const W = 480, H = 270, sw = 120, sh = 80, data = new Uint8Array(sw * sh * 4);
  for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) if (x >= 10 && x < 110 && y >= 5 && y < 75) { const k = (y * sw + x) * 4; data[k] = 60; data[k + 1] = 80; data[k + 2] = 160; data[k + 3] = 140; }
  const src = { w: sw, h: sh, data, at: [0, 0] as [number, number] };
  const plain = splitItems({ mode: 'shards', count: 6, seed: 'g', screen: [W, H], source: src });
  const glass = splitItems({ mode: 'shards', count: 6, seed: 'g', screen: [W, H], source: src, glass: { rim: 6, sparkle: 6 } });
  ok(plain.length === glass.length && glass.every((g, i) => JSON.stringify(g.meta!.piece.boxPx) === JSON.stringify(plain[i].meta!.piece.boxPx)), '--glass 는 조각 모양·자리를 바꾸지 않음');
  ok(glass.every((g) => g.spec.glass) && glass.filter((g) => (g.spec.glass!.sparkle ?? 0) > 0).length === Math.ceil(glass.length / 2), '반짝이는 조각 하나 건너 하나');
  const lum = (it: any) => { const c = renderShape(it.spec).canvas, d = c.rgba(); let s = 0; for (let i = 0; i < c.w * c.h; i++) s += (d[i * 4] + d[i * 4 + 1] + d[i * 4 + 2]) * d[i * 4 + 3]; return s; };
  ok(glass.every((g, i) => lum(g) > lum(plain[i]) * 1.05), '유리 조각이 원래 조각보다 밝음(하이라이트·윤기)');
  // 빛 쪽(왼쪽 위) 모서리 vs 반대쪽 모서리 밝기: 가장 큰 조각에서
  // (그림이 조각 전체를 덮는 원본으로: 걸어 나가다 닿는 곳이 조각 모서리가 되게)
  const full = { ...src, data: new Uint8Array(data) };
  for (let i = 0; i < sw * sh; i++) { full.data[i * 4] = 60; full.data[i * 4 + 1] = 80; full.data[i * 4 + 2] = 160; full.data[i * 4 + 3] = 140; }
  const fg = splitItems({ mode: 'shards', count: 3, seed: 'g', screen: [W, H], source: full, glass: { rim: 6, sparkle: 0 } });
  const big = fg.reduce((a, b) => (a.meta!.piece.areaShare > b.meta!.piece.areaShare ? a : b));
  const poly = big.spec.poly!, [bx, by] = big.meta!.piece.boxPx as number[], cv = renderShape({ ...big.spec, glass: { ...big.spec.glass!, sparkle: 0 } }).canvas, px = cv.rgba();
  const ctr = poly.reduce((s, p) => [s[0] + p[0] / poly.length, s[1] + p[1] / poly.length], [0, 0]);
  const at = (x: number, y: number) => { const i = Math.round(y - by) * cv.w + Math.round(x - bx); return px[i * 4] ; };
  const edgeToward = (dx: number, dy: number) => { let x = ctr[0], y = ctr[1]; const s = cv.rgba(); for (let k = 0; k < 400; k++) { const nx = x + dx, ny = y + dy, i = Math.round(ny - by) * cv.w + Math.round(nx - bx); if (nx - bx < 0 || ny - by < 0 || nx - bx >= cv.w || ny - by >= cv.h || s[i * 4 + 3] < 40) break; x = nx; y = ny; } return at(x - dx * 2, y - dy * 2); };
  const lit = edgeToward(-0.7, -0.7), dark = edgeToward(0.7, 0.7);
  ok(lit > dark, `빛 쪽(왼쪽 위) 가장자리 ${lit} > 반대쪽 ${dark}`);
  // 그림이 없는 곳에는 빛을 얹지 않음
  const holeSrc = { ...src, data: new Uint8Array(data) };
  for (let y = 0; y < sh; y++) for (let x = 0; x < 60; x++) holeSrc.data[(y * sw + x) * 4 + 3] = 0;
  const hg = splitItems({ mode: 'shards', count: 6, seed: 'g', screen: [W, H], source: holeSrc, glass: { sparkle: 0 } });
  let leak = 0;
  for (const it of hg) { const c = renderShape(it.spec).canvas, d = c.rgba(), [x0] = it.meta!.piece.boxPx as number[];
    const rx = Math.round(W / 2 - sw / 2);
    for (let y = 0; y < c.h; y++) for (let x = 0; x < c.w; x++) if (x0 + x < rx + 58 && d[(y * c.w + x) * 4 + 3] > 0) leak++; }
  ok(leak === 0, `그림 없는 곳엔 하이라이트 없음 (${leak}px)`); }

// ---- CLI
{ const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'decolight-'));
  const lv = path.join(dir, 'level.adofai');
  try {
    await runVfx(['new', lv, '--floors', '8', '--bpm', '120'], { cwd: dir });
    const r0 = await runVfx(['deco_gen', 'split', lv, '--mode', 'shards', '--glass', '--json'], { cwd: dir });
    ok(r0.code !== 0 && /--source/.test(r0.err + r0.out), '--glass 는 --source 없이 거부');
    const spec = { size: [160, 160], layers: [{ d: sq.replace(/(\d+)/g, (m) => String(Number(m) - 20)), fill: { color: 'ffffff', alpha: 0.6, feather: 4, glow: 12, innerGlow: 10 } }] };
    fs.writeFileSync(path.join(dir, 'light.json'), JSON.stringify(spec));
    const r1 = await runVfx(['deco_gen', 'path', lv, '--spec', path.join(dir, 'light.json'), '--json'], { cwd: dir });
    ok(r1.code === 0 && fs.existsSync(path.join(dir, 'deco', 'light.png')), 'CLI path --spec: 빛 면 문서 그림', r1.err);
    const r2 = await runVfx(['deco_gen', 'split', lv, '--mode', 'shards', '--count', '5', '--seed', 'x', '--source', path.join(dir, 'deco', 'light.png'), '--glass', '--glass-sparkle', '5', '--crack', '2', '--name', 'gl', '--json'], { cwd: dir });
    const man = JSON.parse(fs.readFileSync(path.join(dir, 'deco', 'manifest.json'), 'utf8'));
    const gl = man.files.filter((f: any) => f.piece?.set === 'gl');
    ok(r2.code === 0 && gl.length >= 3 && gl.some((f: any) => f.piece.role === 'cracked') && /--glass/.test(gl[0].cmd), `CLI split --source --glass --crack: 조각 ${gl.length}장 + 금 간 그림, manifest cmd 에 --glass`, r2.err);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

console.log(fail ? `\n${fail}개 실패` : '\n모두 통과');
process.exit(fail ? 1 : 0);
