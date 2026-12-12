// Tests for the decoration PNG generator (tools/deco-gen.ts): determinism (seed), PNG validity (signature, IHDR size,
// alpha), colour derivation, palette rules (same as the look tool's derive), manifest output.
//   node editor/tests/decogen.test.ts
// Temp folder: work/_decogen_test/ (removed at the end).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { decodePng } from '../cli/png.ts';
import { hexHsv, hueRel } from '../src/core/looks.ts';
import { renderShape, makePalette, loadDerive, resolveColor, deriveHex, paletteSet, generate, SHAPES, previewSheet, type ShapeSpec } from '../tools/deco-gen.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ED = path.resolve(HERE, '..'), STUDY = path.resolve(ED, '..');
const TMP = path.join(STUDY, 'work', '_decogen_test');
let fail = 0;
const ok = (c: boolean, msg: string) => { console.log((c ? 'ok   ' : 'FAIL ') + msg); if (!c) fail++; };
const eqBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);
const SIG = [137, 80, 78, 71, 13, 10, 26, 10];

fs.rmSync(TMP, { recursive: true, force: true });

// ---- PNG 유효성: 모든 도형 (화면 도형은 작은 캔버스로)
for (const shape of SHAPES) {
  const spec: ShapeSpec = { shape, color: 'ff6fa8', color2: '2b0812', glowColor: 'ffd1e3', size: 96, screen: [240, 135], seed: 3 };
  const r = renderShape(spec);
  const png = r.canvas.png();
  const sigOk = SIG.every((b, i) => png[i] === b);
  const dv = new DataView(png.buffer, png.byteOffset);
  const ihdrOk = String.fromCharCode(...png.slice(12, 16)) === 'IHDR' && dv.getUint32(16) === r.canvas.w && dv.getUint32(20) === r.canvas.h && png[24] === 8 && png[25] === 6;
  const dec = decodePng(png);
  let transparent = 0, opaque = 0;
  for (let i = 3; i < dec.data.length; i += 4) { if (dec.data[i] === 0) transparent++; else if (dec.data[i] === 255) opaque++; }
  const n = dec.w * dec.h;
  ok(sigOk && ihdrOk && dec.w === r.canvas.w && dec.h === r.canvas.h, `${shape}: PNG 시그니처·IHDR(RGBA8 ${r.canvas.w}×${r.canvas.h})·디코드 크기`);
  if (shape === 'sunburst') ok(opaque === n, `sunburst: 화면 전체 불투명 (${opaque}/${n})`);
  else if (shape === 'stripes' || shape === 'grid') ok(transparent > n * 0.2 && transparent < n, `${shape}: 투명한 틈이 있음 (${(transparent / n * 100).toFixed(0)}%)`);
  else ok(transparent > 0 && transparent < n && dec.data.some((x, i) => i % 4 === 3 && x > 0), `${shape}: 알파가 있음(투명 ${(transparent / n * 100).toFixed(0)}%, 보이는 픽셀도 있음)`);
}
// 네 모서리가 투명(작은 도형): 글로우가 캔버스 밖으로 잘리지 않음
for (const shape of ['heart', 'star', 'sparkle', 'circle', 'ring', 'diamond', 'glow'] as const) {
  const d = decodePng(renderShape({ shape, color: 'ffffff', size: 128 }).canvas.png());
  const a = (x: number, y: number) => d.data[(y * d.w + x) * 4 + 3];
  ok([a(0, 0), a(d.w - 1, 0), a(0, d.h - 1), a(d.w - 1, d.h - 1)].every((x) => x === 0), `${shape}: 모서리 알파 0`);
}
// 비네트: 가운데 투명, 모서리 진함
{ const d = decodePng(renderShape({ shape: 'vignette', color: '000000', screen: [320, 180] }).canvas.png());
  const a = (x: number, y: number) => d.data[(y * d.w + x) * 4 + 3];
  ok(a(160, 90) === 0 && a(0, 0) > 150, `vignette: 가운데 ${a(160, 90)} · 모서리 ${a(0, 0)}`); }
// 안티에일리어싱: 켜면 중간 알파가 있고, 끄면(글로우 0) 0/255 만
{ const on = decodePng(renderShape({ shape: 'circle', color: 'ffffff', size: 64, glow: 0 }).canvas.png());
  const off = decodePng(renderShape({ shape: 'circle', color: 'ffffff', size: 64, glow: 0, aa: false }).canvas.png());
  const mid = (d: any) => { let m = 0; for (let i = 3; i < d.data.length; i += 4) if (d.data[i] > 0 && d.data[i] < 255) m++; return m; };
  ok(mid(on) > 20 && mid(off) === 0, `aa: 켬 중간 알파 ${mid(on)}픽셀 · 끔 ${mid(off)}`); }
// 색이 그대로 나옴: 테두리 없는 원 가운데 = 지정 색(음영 0)
{ const d = decodePng(renderShape({ shape: 'circle', color: '3fa9ff', size: 64, glow: 0, shade: 0 }).canvas.png());
  const k = ((d.h >> 1) * d.w + (d.w >> 1)) * 4;
  ok(d.data[k] === 0x3f && d.data[k + 1] === 0xa9 && d.data[k + 2] === 0xff && d.data[k + 3] === 255, `circle 가운데 색 = #3fa9ff (${[...d.data.slice(k, k + 4)].join(',')})`); }
// 테두리 하트: 가운데가 비어 있음, 채운 하트는 차 있음
{ const f = decodePng(renderShape({ shape: 'heart', color: 'ff0000', size: 128, glow: 0 }).canvas.png());
  const o = decodePng(renderShape({ shape: 'heart', style: 'outline', color: 'ff0000', size: 128, stroke: 8, glow: 0 }).canvas.png());
  const c = (d: any) => d.data[((Math.round(d.h * 0.5)) * d.w + (d.w >> 1)) * 4 + 3];
  ok(c(f) === 255 && c(o) === 0, `heart: 채움 가운데 알파 ${c(f)} · 테두리 가운데 ${c(o)}`); }
// 크기: size 가 캔버스에 반영됨(글로우 여백 포함)
{ const a = renderShape({ shape: 'star', color: 'ffffff', size: 100, glow: 0 }).canvas, b = renderShape({ shape: 'star', color: 'ffffff', size: 200, glow: 0 }).canvas;
  ok(b.w - a.w === 100 && a.w >= 100, `star: size 100 → ${a.w}px, 200 → ${b.w}px`); }

// ---- 결정성: 같은 시드 = 같은 바이트, 다른 시드 = 다른 파티클
{ const p = (seed: any) => renderShape({ shape: 'particles', colors: ['ffffff', 'ff6fa8'], size: 128, count: 20, seed }).canvas.png();
  ok(eqBytes(p('a'), p('a')), '파티클: 같은 시드 → 같은 PNG 바이트');
  ok(!eqBytes(p('a'), p('b')), '파티클: 다른 시드 → 다른 PNG'); }
{ const p1 = makePalette('#ff6fa8', 'x'), p2 = makePalette('#ff6fa8', 'x'), p3 = makePalette('#ff6fa8', 'y');
  ok(JSON.stringify(p1) === JSON.stringify(p2), '팔레트: 같은 시드 → 같은 색');
  ok(p1.colors.bg !== p3.colors.bg || p1.colors.accent !== p3.colors.accent, '팔레트: 다른 시드 → 범위 안에서 다른 색'); }

// ---- 색 파생
ok(resolveColor('#FF6FA8') === 'ff6fa8' && resolveColor('f0a') === 'ff00aa', 'resolveColor: #대문자·3자리 hex');
{ const [h0, s0, v0] = hexHsv('ff6fa8');
  const [hl, sl, vl] = hexHsv(resolveColor('base:light', { base: 'ff6fa8' }));
  const [hd, , vd] = hexHsv(resolveColor('base:dark', { base: 'ff6fa8' }));
  const [hc] = hexHsv(resolveColor('base:comp', { base: 'ff6fa8' }));
  const dh = (a: number, b: number) => Math.abs(((a - b) % 360 + 540) % 360 - 180);
  ok(dh(hl, h0) < 3 && sl < s0 && vl >= v0, `light: 같은 hue, 채도↓ (${s0.toFixed(2)}→${sl.toFixed(2)}), 명도 유지/↑`);
  ok(dh(hd, h0) < 3 && vd < v0 * 0.8, `dark: 같은 hue, 명도↓ (${v0.toFixed(2)}→${vd.toFixed(2)})`);
  ok(dh(hc, h0) > 175, `comp: hue +180° (${h0.toFixed(0)}→${hc.toFixed(0)})`);
  ok(resolveColor('base:comp:light', { base: 'ff6fa8' }) === deriveHex(deriveHex('ff6fa8', 'comp'), 'light'), '파생 연결: base:comp:light'); }
{ let threw = false; try { resolveColor('base'); } catch { threw = true; } ok(threw, '기준 색 없이 base → 오류'); }
{ let threw = false; try { resolveColor('zzz123'); } catch { threw = true; } ok(threw, '잘못된 hex → 오류'); }

// ---- 팔레트 규칙 = 룩 도구의 derive (배경 어둡게 같은 hue, 강조 = 보색)
{ const D = loadDerive();
  ok(D.from === '기본값' || D.from.includes('looks-stats.json'), `derive 출처: ${D.from}`);
  for (const base of ['ff6fa8', '3fa9ff', 'ffd400', '7a3cff']) for (const seed of [1, 2, 3]) {
    const P = makePalette(base, seed, D);
    const [, bs, bv] = hexHsv(P.colors.bg), [, , b2v] = hexHsv(P.colors.bg2), [, as, av] = hexHsv(P.colors.accent);
    const inR = (x: number, r: [number, number], e = 0.01) => x >= r[0] - e && x <= r[1] + e;
    const good = hueRel(P.colors.bg, base) === 'same' && inR(bv, D.bgValRange) && bv <= D.bgValMax + 0.01 && b2v <= D.bgValMax + 0.01 && inR(bs, D.bgSatRange)
      && hueRel(P.colors.accent, base) === 'complement' && inR(as, D.trackSatRange) && inR(av, D.trackValRange)
      && ['deep', 'main', 'soft', 'light'].every((k) => hueRel(P.colors[k], base) === 'same');
    if (!good || seed === 1) ok(good, `팔레트 #${base} 시드 ${seed}: bg #${P.colors.bg}(같은 hue, 명도 ${bv.toFixed(3)}) · accent #${P.colors.accent}(보색) · 같은 계열 4색`);
  }
  const gray = makePalette('808080', 1, D);
  ok(hexHsv(gray.colors.bg)[1] === 0 && hexHsv(gray.colors.accent)[1] === 0, '무채 기준 색 → 배경·강조도 무채'); }

// ---- 세트 출력: 레벨 폴더 아래 폴더, manifest
{ const lvl = path.join(TMP, 'lvl'); fs.mkdirSync(lvl, { recursive: true });
  const out = path.join(lvl, 'deco');
  const P = makePalette('ff6fa8', 's');
  const items = paletteSet('s', { screen: [192, 108] }).map((it) => ({ ...it, spec: { ...it.spec, size: it.spec.size ? Math.min(it.spec.size, 96) : undefined } }));
  const man = generate(items, { outDir: out, levelDir: lvl, palette: P, prefix: 'pk', seed: 's' });
  const onDisk = JSON.parse(fs.readFileSync(path.join(out, 'manifest.json'), 'utf8'));
  ok(man.files.length === items.length && onDisk.files.length === items.length, `세트: ${items.length}장 + manifest.json`);
  ok(man.files.every((f) => fs.existsSync(path.join(out, f.file)) && f.image === 'deco/' + f.file), 'manifest image = 레벨 폴더 기준 경로(deco/…)');
  ok(man.files.every((f) => f.pixels[0] > 0 && f.colors.length > 0 && f.recommend.size > 0 && typeof f.recommend.use === 'string' && f.decoAdd.size === f.recommend.size && f.decoAdd.visible === true),
    'manifest 항목: 픽셀 크기·색·권장 size·용도·deco add 값');
  ok(man.files.every((f) => { const d = decodePng(new Uint8Array(fs.readFileSync(path.join(out, f.file)))); return d.w === f.pixels[0] && d.h === f.pixels[1]; }), 'manifest 픽셀 크기 = 파일 크기');
  ok(onDisk.palette?.main === 'ff6fa8' && onDisk.paletteWhy?.bg?.includes('bgValRange'), 'manifest 에 팔레트와 근거');
  // 다시 쓰면 같은 바이트, 같은 이름 항목만 바뀜
  const before = fs.readFileSync(path.join(out, 'pk-particles.png'));
  generate(items, { outDir: out, levelDir: lvl, palette: P, prefix: 'pk', seed: 's' });
  ok(eqBytes(before, fs.readFileSync(path.join(out, 'pk-particles.png'))), '세트 다시 생성: 같은 시드 → 같은 파일');
  generate([{ name: 'extra', spec: { shape: 'circle', color: 'main', size: 32 } }], { outDir: out, levelDir: lvl, palette: P });
  const m2 = JSON.parse(fs.readFileSync(path.join(out, 'manifest.json'), 'utf8'));
  ok(m2.files.length === items.length + 1 && m2.palette?.main === 'ff6fa8', 'manifest 합치기: 새 파일 추가, 옛 항목 유지');
  let threw = false; try { generate(items.slice(0, 1), { outDir: path.join(TMP, 'outside'), levelDir: lvl, palette: P, write: false }); } catch { threw = true; }
  ok(threw, '레벨 폴더 밖 출력 → 거부');
  ok(!fs.readdirSync(lvl).some((f) => f.endsWith('.adofai')), '레벨 파일은 만들거나 건드리지 않음');
  const sheet = previewSheet([out]);
  ok(sheet.w > 0 && sheet.h > 0, `미리보기 격자 ${sheet.w}×${sheet.h}`); }

// ---- CLI
{ const BIN = path.join(ED, 'tools', 'deco-gen.ts');
  const run = (...a: string[]) => spawnSync(process.execPath, [BIN, ...a], { encoding: 'utf8' });
  const lvl = path.join(TMP, 'cli'); fs.mkdirSync(lvl, { recursive: true });
  const r = run('shape', 'heart', '--level', lvl, '--out', 'deco', '--base', '#3fa9ff', '--color', 'base:light', '--size', '64', '--json');
  let m: any = null; try { m = JSON.parse(r.stdout); } catch {}
  ok(r.status === 0 && m?.files?.[0]?.image === 'deco/heart.png' && fs.existsSync(path.join(lvl, 'deco', 'heart.png')), `CLI shape: ${r.status} ${r.stderr.trim()}`);
  const bad = run('shape', 'blob', '--out', lvl);
  ok(bad.status !== 0 && /도형/.test(bad.stderr), 'CLI: 모르는 도형 → 오류');
  const pal = run('palette', '--base', '#3fa9ff', '--json');
  ok(pal.status === 0 && JSON.parse(pal.stdout).colors.main === '3fa9ff', 'CLI palette'); }

fs.rmSync(TMP, { recursive: true, force: true });
console.log(fail ? `\n${fail} 개 실패` : '\n모두 통과');
process.exitCode = fail ? 1 : 0;
