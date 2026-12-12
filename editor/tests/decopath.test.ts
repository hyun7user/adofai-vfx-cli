// Tests for line/curve drawing (tools/deco-path.ts through deco-gen's 'path' shape): SVG path parsing, flattening accuracy,
// stroke styles (width, caps, joins, dash, gradient, taper, thin lines), fills (rules, gradient), smooth antialiasing,
// progress frames (draw-on effect), presets, CLI.
//   node editor/tests/decopath.test.ts
// Temp folder: work/_decopath_test/ (removed at the end).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { decodePng } from '../cli/png.ts';
import { parsePath, flatten, pathBounds, sineD, spiralD, arcD, heartD, ribbonD, polylineD, type PathDoc } from '../tools/deco-path.ts';
import { renderShape, curvePreset, CURVE_PRESETS, frameItems, curveSet, generate, makePalette, sequenceHint, type GenItem } from '../tools/deco-gen.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ED = path.resolve(HERE, '..'), STUDY = path.resolve(ED, '..');
const TMP = path.join(STUDY, 'work', '_decopath_test');
let fail = 0;
const ok = (c: boolean, msg: string) => { console.log((c ? 'ok   ' : 'FAIL ') + msg); if (!c) fail++; };
const near = (a: number, b: number, e: number) => Math.abs(a - b) <= e;
fs.rmSync(TMP, { recursive: true, force: true });

/** 그리고 디코드: 알파 함수와 색 함수 */
const draw = (doc: PathDoc, progress?: number) => {
  const d = decodePng(renderShape({ shape: 'path', path: doc, progress }).canvas.png());
  return { ...d, a: (x: number, y: number) => d.data[(y * d.w + x) * 4 + 3], c: (x: number, y: number) => [...d.data.slice((y * d.w + x) * 4, (y * d.w + x) * 4 + 3)] };
};
const alphaSum = (d: any) => { let s = 0; for (let i = 3; i < d.data.length; i += 4) s += d.data[i]; return s / 255; };

// ---- 해석
{ const c = parsePath('M10 10 L20 10 h5 v5 l-5 0 Q 0 0 1 1 T 4 4 C1 2 3 4 5 6 S 7 8 9 10 A5 5 0 0 1 20 20 Z');
  ok(c.map((x) => x.k).join('') === 'MLLLLQQCCAZ', `명령 해석: ${c.map((x) => x.k).join('')}`);
  ok(c[2].p[0] === 25 && c[3].p[1] === 15 && c[4].p[0] === 20, 'H·V·상대 l 좌표');
  ok(c[6].p[0] === 2 && c[6].p[1] === 2, `T: 반사 제어점 (${c[6].p.slice(0, 2)})`);
  ok(c[8].p[0] === 7 && c[8].p[1] === 8, `S: 반사 제어점 (${c[8].p.slice(0, 2)})`);
  ok(parsePath('M0,0l10-5').at(-1)!.p.join() === '10,-5', '쉼표·붙은 음수');
  ok(parsePath('M0 0 a10 10 0 0110 10').at(-1)!.p.join() === '10,10,0,0,1,10,10', '호의 붙은 플래그(0110)');
  for (const bad of ['L 1 2', 'M 1', 'M0 0 X 1 2', 'M0 0 A 1 1 0 2 0 3 3'])
    { let t = false; try { parsePath(bad); } catch { t = true; } ok(t, `잘못된 경로 거부: "${bad}"`); } }

// ---- 잘게 나누기 정확도
{ const [sub] = flatten(parsePath('M0 0 C 0 100 100 100 100 0'), 3);
  let worst = 0;
  for (let j = 1; j < sub.pts.length; j++) {
    const [ax, ay] = sub.pts[j - 1], [bx, by] = sub.pts[j];
    // 선분 가운데점과 실제 곡선 점의 거리(근사: 같은 t 를 모르니, 가운데점에서 곡선까지 촘촘히 찾음)
    const mx = (ax + bx) / 2, my = (ay + by) / 2;
    let best = Infinity;
    for (let t = 0; t <= 1; t += 1 / 20000) { const u = 1 - t, x = 3 * (3 * u * t * t * 100 + t * t * t * 100), y = 3 * (3 * u * u * t * 100 + 3 * u * t * t * 100); best = Math.min(best, Math.hypot(x - mx, y - my)); }
    worst = Math.max(worst, best);
  }
  ok(worst < 0.12, `3차 베지어 평탄화 오차 ${worst.toFixed(3)}px (< 0.12, 배율 3)`); }
{ const [sub] = flatten(parsePath(arcD(0, 0, 50, 0, 180)), 2);
  const err = Math.max(...sub.pts.map(([x, y]) => Math.abs(Math.hypot(x, y) - 100)));
  ok(err < 0.01 && near(sub.pts.at(-1)![0], -100, 0.01), `원호: 점이 반지름 100 위 (오차 ${err.toFixed(4)}), 끝 (-100,0)`); }
{ const [sub] = flatten(parsePath('M0 0 A 30 30 0 1 1 0 60'));
  const xs = sub.pts.map((p) => p[0]);
  ok(near(Math.max(...xs), 30, 0.1) || near(Math.min(...xs), -30, 0.1), 'A 큰 호 플래그'); }
{ const b = pathBounds(sineD(0, 200, 50, 20, 100)); ok(near(b[3], 40, 0.2) && near(b[2], 200, 0.01), `사인: 높이 2×진폭 (${b[3].toFixed(2)})`); }
{ const [sub] = flatten(parsePath(spiralD(0, 0, 0, 40, 3))), r = sub.pts.map(([x, y]) => Math.hypot(x, y));
  ok(near(r.at(-1)!, 40, 0.01) && r.every((v, j) => j === 0 || v >= r[j - 1] - 1e-9), `나선: 반지름이 0→40 으로 늘어남 (끝 ${r.at(-1)!.toFixed(2)})`); }

// ---- 선: 굵기 · 끝 모양
const H = (y = 32) => `M16 ${y} L112 ${y}`;
{ const d = draw({ size: [128, 64], layers: [{ d: H(), stroke: { color: 'ffffff', width: 10, cap: 'butt' } }] });
  let col = 0; for (let y = 0; y < 64; y++) col += d.a(64, y) / 255;
  ok(near(col, 10, 0.05), `굵기 10px: 세로 알파 합 ${col.toFixed(3)}`);
  ok(d.a(64, 32) === 255 && d.a(64, 20) === 0, '선 가운데 불투명, 바깥 투명');
  ok(d.a(10, 32) === 0 && d.a(117, 32) === 0, 'butt: 끝 바깥 없음'); }
{ const r = draw({ size: [128, 64], layers: [{ d: H(), stroke: { color: 'ffffff', width: 10, cap: 'round' } }] });
  const q = draw({ size: [128, 64], layers: [{ d: H(), stroke: { color: 'ffffff', width: 10, cap: 'square' } }] });
  ok(r.a(12, 32) === 255 && r.a(11, 28) < 30 && q.a(11, 28) === 255, `round 끝은 둥글고 square 끝은 각짐 (모서리 픽셀 round ${r.a(11, 28)} · square ${q.a(11, 28)})`); }
// ---- 이음
{ const V = 'M10 90 L60 20 L110 90';
  const j = (join: any) => draw({ size: [120, 110], layers: [{ d: V, stroke: { color: 'ffffff', width: 12, join, miterLimit: 10 } }] });
  const m = j('miter'), b = j('bevel'), r = j('round');
  const top = (d: any) => { for (let y = 0; y < 30; y++) if (d.a(60, y) > 127) return y; return 99; };
  ok(top(m) < top(r) && top(r) < top(b), `이음: miter 끝이 가장 위(${top(m)}) < round(${top(r)}) < bevel(${top(b)})`);
  const mm = draw({ size: [120, 110], layers: [{ d: V, stroke: { color: 'ffffff', width: 12, join: 'miter', miterLimit: 1.5 } }] });
  ok(top(mm) === top(b), `miterLimit 넘으면 bevel (${top(mm)})`); }
// ---- 점선
{ const d = draw({ size: [128, 64], layers: [{ d: 'M0 32 L128 32', stroke: { color: 'ffffff', width: 6, cap: 'butt', dash: [10, 6] } }] });
  let on = 0; for (let x = 0; x < 128; x++) if (d.a(x, 32) > 127) on++;
  ok(near(on / 128, 10 / 16, 0.04), `점선 10/6: 켜진 비율 ${(on / 128).toFixed(3)} (0.625)`);
  ok(d.a(5, 32) === 255 && d.a(13, 32) === 0, '점선 패턴 위치'); }
// ---- 그라데이션 · 굵기 변화
{ const d = draw({ size: [128, 64], layers: [{ d: H(), stroke: { gradient: ['ff0000', '0000ff'], width: 10, cap: 'butt' } }] });
  const L = d.c(18, 32), R = d.c(110, 32), M = d.c(64, 32);
  ok(L[0] > 240 && L[2] < 15 && R[2] > 240 && R[0] < 15 && near(M[0], 128, 6), `그라데이션 시작 빨강 ${L} · 가운데 ${M} · 끝 파랑 ${R}`); }
{ const d = draw({ size: [128, 64], layers: [{ d: H(), stroke: { color: 'ffffff', width: 16, cap: 'butt', taper: [0.1, 1] } }] });
  const th = (x: number) => { let s = 0; for (let y = 0; y < 64; y++) s += d.a(x, y) / 255; return s; };
  ok(th(18) < 4 && near(th(100), 16, 0.2), `taper: 시작 굵기 ${th(18).toFixed(2)} · 끝 ${th(100).toFixed(2)}`); }
// ---- 가는 선: 1px 미만도 끊기지 않고 알파로 연해짐
{ const d = draw({ size: [128, 64], layers: [{ d: 'M8 8 L120 56', stroke: { color: 'ffffff', width: 0.5 } }] });
  let gaps = 0; for (let x = 12; x < 116; x++) { let m = 0; for (let y = 0; y < 64; y++) m = Math.max(m, d.a(x, y)); if (m < 60) gaps++; }
  ok(gaps === 0, `0.5px 사선: 끊긴 열 ${gaps}`);
  ok(near(alphaSum(d) / Math.hypot(112, 48), 0.5, 0.08), `0.5px 사선: 길이당 알파 ${(alphaSum(d) / Math.hypot(112, 48)).toFixed(3)} ≈ 0.5`); }
// ---- 안티에일리어싱이 매끄러움: 원호 가장자리 알파가 반지름 방향 거리에 맞음 (계단 없음)
{ const R = 40, W = 6, d = draw({ size: [100, 100], layers: [{ d: arcD(50, 50, R, 0, 359.9), stroke: { color: 'ffffff', width: W } }] });
  let worst = 0, mid = 0;
  for (let y = 0; y < 100; y++) for (let x = 0; x < 100; x++) {
    const dist = Math.abs(Math.hypot(x + 0.5 - 50, y + 0.5 - 50) - R) - W / 2, want = Math.min(1, Math.max(0, 0.5 - dist)), got = d.a(x, y) / 255;
    worst = Math.max(worst, Math.abs(want - got)); if (got > 0.05 && got < 0.95) mid++;
  }
  ok(worst < 0.03, `원 가장자리 알파 = 이상적인 거리 기반 값 (최대 차 ${worst.toFixed(4)})`);
  ok(mid > 2 * 2 * Math.PI * R * 0.6, `가장자리 중간 알파 픽셀 ${mid}개`); }
{ const off = decodePng(renderShape({ shape: 'path', aa: false, path: { size: [64, 64], layers: [{ d: arcD(32, 32, 20, 0, 359), stroke: { color: 'ffffff', width: 4 } }] } }).canvas.png());
  let mid = 0; for (let i = 3; i < off.data.length; i += 4) if (off.data[i] > 0 && off.data[i] < 255) mid++;
  ok(mid === 0, '--no-aa: 0/255 만'); }
// ---- 채우기
{ const sq = 'M10 10 L90 10 L90 90 L10 90 Z M30 30 L30 70 L70 70 L70 30 Z';   // 안쪽 사각형은 반대 방향
  const eo = draw({ size: [100, 100], layers: [{ d: sq, fill: { color: 'ffffff', rule: 'evenodd' } }] });
  const nz = draw({ size: [100, 100], layers: [{ d: sq, fill: { color: 'ffffff', rule: 'nonzero' } }] });
  const same = 'M10 10 L90 10 L90 90 L10 90 Z M30 30 L70 30 L70 70 L30 70 Z';
  const nz2 = draw({ size: [100, 100], layers: [{ d: same, fill: { color: 'ffffff', rule: 'nonzero' } }] });
  ok(eo.a(50, 50) === 0 && eo.a(20, 20) === 255, 'evenodd: 구멍');
  ok(nz.a(50, 50) === 0 && nz2.a(50, 50) === 255, 'nonzero: 반대 방향이면 구멍, 같은 방향이면 채움');
  ok(near(alphaSum(eo), 80 * 80 - 40 * 40, 2), `채움 면적 ${alphaSum(eo).toFixed(1)} = 4800`); }
{ const d = draw({ size: [100, 100], viewBox: [0, 0, 100, 100], layers: [{ d: arcD(50, 50, 40, 0, 359.99) + ' Z', fill: { color: 'ffffff' } }] });
  ok(near(alphaSum(d), Math.PI * 1600, 6), `원 채움 면적 ${alphaSum(d).toFixed(1)} ≈ πr² ${(Math.PI * 1600).toFixed(1)}`); }
{ const d = draw({ size: [100, 40], layers: [{ d: 'M0 0 L100 0 L100 40 L0 40 Z', fill: { gradient: { type: 'linear', angle: 0, stops: ['000000', 'ffffff'] } } }] });
  ok(d.c(1, 20)[0] < 8 && d.c(98, 20)[0] > 247 && near(d.c(50, 20)[0], 128, 6), `선형 채움 그라데이션 ${d.c(1, 20)[0]}→${d.c(50, 20)[0]}→${d.c(98, 20)[0]}`); }
{ const d = draw({ size: [100, 100], layers: [{ d: 'M0 0 L100 0 L100 100 L0 100 Z', fill: { gradient: { type: 'radial', stops: ['ffffff', '000000'] } } }] });
  ok(d.c(50, 50)[0] > 245 && d.c(1, 1)[0] < 10, '원형 채움 그라데이션 (가운데 흰색, 모서리 검정)'); }
// ---- viewBox: 가운데 맞춤 · 같은 배율
{ const d = draw({ size: [200, 100], viewBox: [0, 0, 10, 10], layers: [{ d: 'M0 0 L10 0 L10 10 L0 10 Z', fill: { color: 'ffffff' } }] });
  ok(d.a(49, 50) === 0 && d.a(50, 50) === 255 && d.a(149, 50) === 255 && d.a(150, 50) === 0, 'viewBox 10×10 → 200×100 가운데 100×100'); }
// ---- 진행률 (그려지는 효과)
{ const base: PathDoc = { size: [128, 64], layers: [{ d: H(), stroke: { color: 'ffffff', width: 8, cap: 'butt' } }] };
  const sums = [0.25, 0.5, 1].map((p) => alphaSum(draw(base, p)));
  ok(near(sums[0] / sums[2], 0.25, 0.01) && near(sums[1] / sums[2], 0.5, 0.01), `진행률 25%·50% → 그린 양 ${(sums[0] / sums[2]).toFixed(3)}·${(sums[1] / sums[2]).toFixed(3)}`);
  const half = draw(base, 0.5); ok(half.a(40, 32) === 255 && half.a(90, 32) === 0, '진행률 50%: 앞 절반만'); }
{ const doc: PathDoc = { size: [128, 64], layers: [{ d: H(), stroke: { gradient: ['ff0000', '0000ff'], width: 8, taper: [0.2, 1], cap: 'butt' } }] };
  const full = draw(doc), half = draw(doc, 0.5);
  ok(JSON.stringify(full.c(40, 32)) === JSON.stringify(half.c(40, 32)) && full.a(40, 28) === half.a(40, 28), '진행률: 그린 부분의 색·굵기는 완성본과 같음'); }
{ const doc: PathDoc = { size: [100, 100], layers: [{ d: heartD(50, 50, 80), fill: { color: 'ff0000' }, stroke: { color: 'ffffff', width: 3 } }] };
  const p5 = draw(doc, 0.5), p1 = draw(doc, 1);
  ok(p5.a(50, 50) === 0 && p1.a(50, 50) === 255, '채우기는 진행률 0.8 이후 나타남'); }
{ const it: GenItem = { name: 'h', spec: { shape: 'path', path: curvePreset('heart-curve', 0.25) } };
  const fr = frameItems(it, 6);
  ok(fr.length === 6 && fr[0].name === 'h-f01' && fr[5].spec.progress === 1 && fr.every((f) => f.frame?.seq === 'h'), `프레임 6장: ${fr.map((f) => f.name).join(' ')}`);
  const out = path.join(TMP, 'frames');
  const man = generate(fr, { outDir: out, palette: makePalette('ff6fa8', 1) });
  const sz = man.files.map((f) => f.pixels.join('x'));
  const sums = man.files.map((f) => alphaSum(decodePng(new Uint8Array(fs.readFileSync(path.join(out, f.file))))));
  ok(new Set(sz).size === 1, `프레임 크기가 모두 같음 (${sz[0]})`);
  ok(sums.every((v, j) => j === 0 || v > sums[j - 1]), `프레임마다 그린 양이 늘어남 (${sums.map((v) => v.toFixed(0)).join(' < ')})`);
  ok(man.files.every((f) => f.decoAdd.tag === man.files[0].decoAdd.tag) && man.files[2].frame?.index === 3 && man.files[2].frame?.of === 6, 'manifest: 같은 태그, frame 번호');
  const hint = sequenceHint(man.files, 2, 120)!;
  ok(hint.images.length === 6 && hint.gapMs === 167 && hint.images[0].endsWith('h-f01.png'), `imageSequence 인자: gapMs ${hint.gapMs} (2박·BPM120·6장)`);
  let threw = false; try { frameItems({ name: 'x', spec: { shape: 'heart' } }, 4); } catch { threw = true; } ok(threw, '도형(path 아님) 프레임 → 거부'); }

// ---- 프리셋 (작게·크게 모두), 결정성, 팔레트 색
{ const pal = makePalette('3fa9ff', 1);
  for (const sc of [0.0625, 1]) {
    const man = generate(curveSet(sc), { outDir: path.join(TMP, 'p' + sc), palette: pal });
    ok(man.files.length === CURVE_PRESETS.length && man.files.every((f) => f.colors.length > 0 && f.pixels[0] >= 8), `곡선 프리셋 ${CURVE_PRESETS.length}장 (배율 ${sc}: ${man.files.map((f) => f.pixels.join('x')).join(' ')})`);
    ok(man.files.every((f) => { const d = decodePng(new Uint8Array(fs.readFileSync(path.join(TMP, 'p' + sc, f.file)))); const s = alphaSum(d); return s > 2 && s < d.w * d.h * 0.9; }), `배율 ${sc}: 모두 보이는 픽셀과 투명 영역이 있음`);
    // 모서리가 비어 있음(글로우가 잘리지 않음): 캔버스 가장자리 알파 최대
    const edge = man.files.map((f) => { const d = decodePng(new Uint8Array(fs.readFileSync(path.join(TMP, 'p' + sc, f.file)))); let m = 0; for (let x = 0; x < d.w; x++) m = Math.max(m, d.data[x * 4 + 3], d.data[((d.h - 1) * d.w + x) * 4 + 3]); for (let y = 0; y < d.h; y++) m = Math.max(m, d.data[(y * d.w) * 4 + 3], d.data[(y * d.w + d.w - 1) * 4 + 3]); return m; });
    if (sc === 1) ok(edge.every((m) => m < 40), `배율 1: 캔버스 가장자리 알파 최대 ${edge.join(',')} (< 40)`);
  }
  const a = renderShape({ shape: 'path', path: curvePreset('spiral', 0.3) }, (c) => pal.colors[c]).canvas.png();
  const b = renderShape({ shape: 'path', path: curvePreset('spiral', 0.3) }, (c) => pal.colors[c]).canvas.png();
  ok(a.length === b.length && a.every((x, i) => x === b[i]), '같은 입력 → 같은 PNG 바이트');
  ok(ribbonD(0, 100, 50, 10, 50, 2, 8).endsWith('Z') && polylineD([[0, 0], [1, 1]]) === 'M0 0 L1 1', '생성기 문자열'); }

// ---- CLI
{ const BIN = path.join(ED, 'tools', 'deco-gen.ts');
  const run = (...a: string[]) => spawnSync(process.execPath, [BIN, ...a], { encoding: 'utf8' });
  const lvl = path.join(TMP, 'lvl'); fs.mkdirSync(lvl, { recursive: true });
  const r = run('path', '--level', lvl, '--out', 'deco', '--d', 'M10 50 Q 50 0 90 50 T 170 50', '--size', '180x100', '--gradient', 'ff0000,0000ff', '--width', '6', '--dash', '12,6', '--taper', '0.3,1', '--glow', '6', '--name', 'qwave', '--json');
  let m: any = null; try { m = JSON.parse(r.stdout); } catch {}
  ok(r.status === 0 && m?.files?.[0]?.image === 'deco/qwave.png' && m.files[0].pixels.join() === '180,100', `CLI path --d: ${r.status} ${r.stderr.trim()}`);
  const f = run('path', '--level', lvl, '--out', 'deco', '--preset', 'heart-curve', '--base', '#ff6fa8', '--scale', '0.2', '--frames', '5', '--beats', '4', '--bpm', '150');
  ok(f.status === 0 && fs.existsSync(path.join(lvl, 'deco', 'heart-curve-f05.png')) && /imageSequence/.test(f.stdout) && /"gapMs":320/.test(f.stdout), `CLI --frames 5 → f01~f05 + imageSequence (gapMs 320) ${f.stderr.trim()}`);
  const fl = run('path', '--out', path.join(TMP, 'cli2'), '--d', 'M10 10 L90 10 L50 80 Z', '--size', '100', '--fill-gradient', 'ffffff,ff0000', '--fill-radial', '--no-stroke');
  ok(fl.status === 0 && fs.existsSync(path.join(TMP, 'cli2', 'path.png')), `CLI 채우기만 ${fl.stderr.trim()}`);
  const bad = run('path', '--out', lvl, '--preset', 'nope');
  ok(bad.status !== 0 && /프리셋/.test(bad.stderr), 'CLI: 모르는 프리셋 → 오류');
  const cv = run('curves', '--base', '#3fa9ff', '--out', path.join(TMP, 'cli3'), '--scale', '0.1');
  ok(cv.status === 0 && fs.readdirSync(path.join(TMP, 'cli3')).filter((x) => x.endsWith('.png')).length === CURVE_PRESETS.length, 'CLI curves'); }

fs.rmSync(TMP, { recursive: true, force: true });
console.log(fail ? `\n${fail} 개 실패` : '\n모두 통과');
process.exitCode = fail ? 1 : 0;
