// 플랫 기본기 매크로 (core/flatbasics.ts: shapePop · lineSplit · flatWipe): node tests/flatbasics.test.ts
//   펼친 op(이벤트 수·순서·값), 정규화 박(BPM 540 → 2배, 200 → 1배, beatUnit tile), 화면 밖 거리, 인자 오류, vfx macros 인자 목록,
//   그리고 work/_flat_test2/ 시험 레벨에 vfx batch --dry-run 오류 0 (끝나면 지움).
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Ctx, expand, MACROS, NORM_TECH } from '../src/core/macros.ts';
import type { LevelCtx } from '../src/core/macros.ts';
import { macroArgs } from '../src/core/edit.ts';
import { PRESETS } from '../src/core/presets.ts';
import { Chart, floorTimes, eventTime } from '../src/core/timing.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ED = path.resolve(HERE, '..'), ROOT = path.resolve(ED, '..');
const BIN = process.env.VFX === 'dist' ? path.join(ED, 'dist/vfx.mjs') : path.join(ED, 'cli/vfx.ts');
let fail = 0;
const ok = (c: boolean, msg: string) => { console.log((c ? 'ok   ' : 'FAIL ') + msg); if (!c) fail++; };
const near = (a: number, b: number, e = 1e-3) => Math.abs(a - b) <= e;

const DECOS = [
  ...['s0', 's1', 's2', 's3'].map((t) => ({ tag: t, decorationImage: 'c.png', relativeTo: 'Camera' })),
  { tag: 'cut', decorationImage: 'cut-f01.png', relativeTo: 'Camera' },
  { tag: 'ha', decorationImage: 'half.png', relativeTo: 'Camera' }, { tag: 'hb', decorationImage: 'half.png', relativeTo: 'Camera' },
  { tag: 'wipe', decorationImage: 'solid.png', relativeTo: 'Camera' },
  { tag: 'wipeA', decorationImage: 'solid.png', relativeTo: 'CameraAspect' },
];
const SIZES: Record<string, { w: number; h: number }> = { 'c.png': { w: 96, h: 96 }, 'cut-f01.png': { w: 1920, h: 24 }, 'half.png': { w: 1934, h: 550 }, 'solid.png': { w: 64, h: 64 } };
function level(bpm: number, n = 64) {
  const angleData = Array(n).fill(0), settings = { bpm, offset: 0, zoom: 100 };
  const ft = floorTimes(angleData, settings, []);
  const L: LevelCtx = { decorations: DECOS, settings, imageSize: (nm) => SIZES[nm] ?? null, actions: [],
    floorTime: (f) => (Number.isInteger(f) && f >= 0 && f < ft.n ? { sec: eventTime(ft, { floor: f, angleOffset: 0 }), bpm: ft.bpm[f] } : null) };
  return { ft, L };
}
function run(bpm: number, item: Record<string, any>, withLevel = true) {
  const lv = level(bpm);
  const meta = { bpm, FS: 279, prefix: '', floors: 1 };
  const ctx = new Ctx({ meta, palette: {} }, new Chart(meta));
  if (withLevel) ctx.level = lv.L;
  return { evs: expand(ctx, item), warnings: ctx.warnings };
}
const throws = (f: () => any, re: RegExp) => { try { f(); return false; } catch (e: any) { return re.test(String(e?.message)); } };

// ---- 등록
for (const n of ['shapePop', 'lineSplit', 'flatWipe']) {
  ok(!!MACROS[n] && NORM_TECH.has(n) && PRESETS.some((p) => p.name === n), `${n}: MACROS · NORM_TECH(정규화 박) · PRESETS 에 있음`);
}
ok(['tilePop', 'imageSequence', 'maskWipe', 'iris'].every((n) => !!MACROS[n]), '기존 tilePop · imageSequence · maskWipe · iris 그대로');
{
  const a = macroArgs('shapePop');
  ok(a.required.join() === 'tags' && ['gap', 'offsets', 'order', 'from', 'beats', 'ease', 'hold', 'outMode', 'outBeats', 'size', 'u', 'scale', 'spin', 'beatUnit'].every((k) => a.optional.includes(k)), `shapePop 인자: 필수 ${a.required} · 선택 ${a.optional.length}개`);
  const b = macroArgs('lineSplit'), c = macroArgs('flatWipe');
  ok(b.required.join() === 'tag' && ['images', 'prefix', 'frames', 'halves', 'angle', 'open', 'openBeats', 'hold', 'hideLine'].every((k) => b.optional.includes(k)), `lineSplit 인자: ${b.optional.join(',')}`);
  ok(c.required.join() === 'tag' && ['dir', 'angle', 'mode', 'beats', 'hold', 'bg', 'color', 'fit', 'dist', 'outEase'].every((k) => c.optional.includes(k)), `flatWipe 인자: ${c.optional.join(',')}`);
}

// ---- shapePop
{
  const { evs } = run(200, { do: 'shapePop', at: [4, 0], tags: ['s0', 's1', 's2', 's3'], u: 5, gap: 0.5 });
  ok(evs.length === 8 && evs.every((e) => e.eventType === 'MoveDecorations'), `shapePop 4개, 사라지기 없음 → 이벤트 8 (${evs.length})`);
  ok(evs[0].visible === true && evs[0].scale[0] === 0 && evs[1].duration === 0.5 && evs[1].ease === 'OutBack' && near(evs[1].scale[0], 5 * 2.79), `처음 크기 0 · 보임 → 0.5박 OutBack 으로 u 5 (${JSON.stringify(evs[1].scale)})`);
  ok(evs.map((e) => e.angleOffset).join() === '0,0,90,90,180,180,270,270', `gap 0.5박 = 90° 간격 (BPM 200 = 정규화 1배): ${evs.map((e) => e.angleOffset)}`);
  const c = run(200, { do: 'shapePop', at: [4, 0], tags: ['s0', 's1', 's2', 's3'], u: 5, order: 'center' }).evs;
  ok(c.filter((e) => e.visible).map((e) => e.angleOffset).join() === '180,0,0,180', `order center: 가운데 둘 먼저 (${c.filter((e) => e.visible).map((e) => e.angleOffset)})`);
  const o = run(200, { do: 'shapePop', at: [4, 0], tags: ['s0', 's1'], u: 5, offsets: [0, 1.5] }).evs;
  ok(o[2].angleOffset === 270, 'offsets [0, 1.5] → 두 번째 270°');
  // 정규화 박: BPM 540 → 2 배
  const f = run(540, { do: 'shapePop', at: [4, 0], tags: ['s0', 's1'], u: 5, gap: 0.5, hold: 1 }).evs;
  ok(f.length === 8 && f[1].duration === 1 && f[4].angleOffset === 180 && f[2].angleOffset === 360 * 1.5 / 1 * 1 && f[2].duration === 0.5 && f[3].angleOffset === 630,
    `BPM 540: pop 0.5→1 필드박, gap 0.5→180°, hold 1 → 사라짐 ${f[2].angleOffset}° (0.5+1 정규화 박 × 2), 숨김 ${f[3].angleOffset}°`);
  const t = run(540, { do: 'shapePop', at: [4, 0], tags: ['s0'], u: 5, beatUnit: 'tile' }).evs;
  ok(t[1].duration === 0.5, 'beatUnit tile: 예전 뜻(0.5 필드박)');
  const s = run(200, { do: 'shapePop', at: [4, 0], tags: ['s0'], size: 6, spin: 30, hold: 0, outMode: 'fade' }).evs;
  ok(s[0].rotationOffset === -30 && s[1].rotationOffset === 0 && s[0].opacity === 100 && s[2].opacity === 0 && s[3].visible === false, 'spin -30→0, fade: 불투명 100 → 0 → 숨김');
  ok(near(s[1].scale[0], 6 * 1920 / 96 * 2.79 * (100 / 300), 0.01), `size 6 → sizeScale ${s[1].scale[0]} (zoom 100)`);
  const cut = run(200, { do: 'shapePop', at: [4, 0], tags: ['s0'], u: 5, hold: 1, outMode: 'cut' }).evs;
  ok(cut.length === 3 && cut[2].visible === false && cut[2].angleOffset === 270, 'outMode cut: 바로 숨김 1개');
  ok(throws(() => run(200, { do: 'shapePop', at: [4, 0], tags: ['s0'] }), /하나만/), '크기 인자 없으면 오류');
  ok(throws(() => run(200, { do: 'shapePop', at: [4, 0], tags: ['s0'], u: 5, offsets: [0, 1] }), /offsets/), 'offsets 개수 틀리면 오류');
  ok(throws(() => run(200, { do: 'shapePop', at: [4, 0], tags: ['s0'], u: 5, outMode: 'boom' }), /outMode/), 'outMode 모르는 값 오류');
  ok(run(200, { do: 'shapePop', at: [4, 0], tags: ['zz'], u: 5 }).warnings.some((w) => w.includes("'zz'")), '없는 태그 경고');
}

// ---- lineSplit
{
  const { evs } = run(200, { do: 'lineSplit', at: [8, 0], tag: 'cut', prefix: 'deco/cut', frames: 12, beats: 1, halves: ['ha', 'hb'], hold: 0.5 });
  const imgs = evs.filter((e) => e.decorationImage);
  ok(imgs.length === 12 && imgs[0].decorationImage === 'deco/cut-f01.png' && imgs[11].decorationImage === 'deco/cut-f12.png' && imgs[0].visible === true, 'prefix+frames → cut-f01 … f12, 첫 프레임에 보임');
  ok(imgs[11].angleOffset === 180 && near(imgs[1].angleOffset, 180 / 11, 1e-3), `마지막 프레임이 beats(1박=180°)에: ${imgs[11].angleOffset}, 간격 ${imgs[1].angleOffset}`);
  const ha = evs.filter((e) => e.tag === 'ha'), hb = evs.filter((e) => e.tag === 'hb');
  const L = 540 * 1.04 + 8;
  ok(ha.length === 2 && ha[1].angleOffset === 270 && ha[1].ease === 'OutExpo' && ha[1].duration === 1 && near(ha[1].positionOffset[1], L / 54 / 1.5) && ha[1].positionOffset[0] === 0 && near(hb[1].positionOffset[1], -L / 54 / 1.5),
    `가로 선: 조각 A 위로 ${ha[1].positionOffset[1]} · B 아래로 (화면 반 + 여유, /1.5), 1.5박 뒤 OutExpo`);
  ok(evs[evs.length - 1].tag === 'cut' && evs[evs.length - 1].visible === false && evs[evs.length - 1].angleOffset === 270, '벌어질 때 선 숨김(hideLine 기본)');
  const v = run(200, { do: 'lineSplit', at: [8, 0], tag: 'cut', images: ['a.png', 'b.png'], angle: 90, halves: ['ha', 'hb'], open: 0.5 }).evs;
  const va = v.find((e) => e.tag === 'ha' && e.duration)!;
  ok(near(va.positionOffset[0], -(960 * 1.04 + 8) * 0.5 / 96 / 1.5) && near(va.positionOffset[1], 0), `세로 선 90°: 조각 A 왼쪽으로 반만(open 0.5) ${JSON.stringify(va.positionOffset)}`);
  const n = run(200, { do: 'lineSplit', at: [8, 0], tag: 'cut', images: ['a.png', 'b.png', 'c.png'] }).evs;
  ok(n.length === 3 && !n.some((e) => e.visible === false), 'halves 없으면 선만(숨기지 않음)');
  const f = run(540, { do: 'lineSplit', at: [8, 0], tag: 'cut', images: ['a.png', 'b.png'], beats: 1, halves: ['ha', 'hb'] }).evs;
  ok(f[1].angleOffset === 360 && f.find((e) => e.tag === 'ha' && e.duration)!.duration === 2, 'BPM 540: 그리기 1 정규화 박 = 360°, 벌림 1 → 2 필드박');
  ok(throws(() => run(200, { do: 'lineSplit', at: [8, 0], tag: 'cut' }), /images/), 'images·prefix 없으면 오류');
  ok(throws(() => run(200, { do: 'lineSplit', at: [8, 0], tag: 'cut', images: ['a.png', 'b.png'], halves: ['ha'] }), /halves/), 'halves 2개 아니면 오류');
}

// ---- flatWipe
{
  const { evs } = run(200, { do: 'flatWipe', at: [8, 0], tag: 'wipe', bg: '#2D5BFF', hold: 0.5 });
  ok(evs.map((e) => e.eventType).join() === 'MoveDecorations,MoveDecorations,CustomBackground,MoveDecorations,MoveDecorations', `through: 밖→덮음, 배경, 밖으로, 숨김 (${evs.length})`);
  const D = ((1920 * 1.04 + 16) + 1920) / 2 + 8;
  ok(near(evs[0].positionOffset[0], -D / 96 / 1.5) && evs[0].positionOffset[1] === 0 && evs[0].visible === true && evs[0].rotationOffset === 0, `lr: 왼쪽 밖 ${evs[0].positionOffset[0]} 에서 시작`);
  ok(evs[1].duration === 1 && evs[1].ease === 'InOutQuart' && evs[2].color === '2d5bff' && evs[2].angleOffset === 180 && evs[3].angleOffset === 270 && near(evs[3].positionOffset[0], D / 96 / 1.5) && evs[4].angleOffset === 450 && evs[4].visible === false,
    '1박 덮고 그 순간 배경 2d5bff, hold 0.5 뒤 오른쪽 밖으로 1박, 숨김');
  ok(near(evs[0].scale[0], (1920 * 1.04 + 16) / 1920 * 100 * 1920 / 64 * 2.79 / 3, 0.01) && near(evs[0].scale[1], (1080 * 1.04 + 16) / 1080 * 100 * 1080 / 64 * 2.79 / 3, 0.01), `fit: 화면 덮는 크기 ${JSON.stringify(evs[0].scale)}`);
  const tb = run(200, { do: 'flatWipe', at: [8, 0], tag: 'wipe', dir: 'tb', mode: 'in' }).evs;
  ok(tb.length === 2 && tb[0].positionOffset[0] === 0 && tb[0].positionOffset[1] > 0 && near(tb[0].positionOffset[1], (((1080 * 1.04 + 16) + 1080) / 2 + 8) / 54 / 1.5), `tb in: 위쪽 밖 ${tb[0].positionOffset[1]} → 덮고 멈춤`);
  const out = run(200, { do: 'flatWipe', at: [8, 0], tag: 'wipe', dir: 'rl', mode: 'out', bg: 'ffd400' }).evs;
  ok(out[0].positionOffset.join() === '0,0' && out[1].eventType === 'CustomBackground' && out[1].angleOffset === 0 && out[2].positionOffset[0] < 0 && out[3].visible === false, 'out rl: 덮은 채 시작 + 배경 즉시, 왼쪽 밖으로');
  const dg = run(200, { do: 'flatWipe', at: [8, 0], tag: 'wipe', dir: 'tl-br' }).evs;
  ok(dg[0].rotationOffset === 315 && dg[0].positionOffset[0] < 0 && dg[0].positionOffset[1] > 0 && dg[2].positionOffset[0] > 0 && dg[2].positionOffset[1] < 0, `대각 tl-br: 면을 315° 돌리고 왼쪽 위 밖 ${JSON.stringify(dg[0].positionOffset)} → 오른쪽 아래 밖`);
  const asp = run(200, { do: 'flatWipe', at: [8, 0], tag: 'wipeA', dir: 'lr' }).evs;
  ok(near(asp[0].positionOffset[0], -D / 54 / 1.5), 'CameraAspect 장식: x 도 54px/칸');
  const nf = run(200, { do: 'flatWipe', at: [8, 0], tag: 'wipe', angle: 30, fit: false, dist: 25 }).evs;
  ok(!('scale' in nf[0]) && !('rotationOffset' in nf[0]) && near(nf[0].positionOffset[0], -25 * Math.cos(Math.PI / 6) / 1.5) && near(nf[0].positionOffset[1], -25 * 0.5 / 1.5), 'fit:false + dist: 크기·회전 그대로, dist 만큼');
  const f = run(540, { do: 'flatWipe', at: [8, 0], tag: 'wipe', hold: 0.5 }).evs;
  ok(f[1].duration === 2 && f[2].angleOffset === 540 && f[3].angleOffset === 900, 'BPM 540: 1 정규화 박 → 2 필드박, hold 0.5 → 180°');
  const nl = run(200, { do: 'flatWipe', at: [8, 0], tag: 'wipe' }, false);
  ok(!('scale' in nl.evs[0]) && nl.warnings.some((w) => w.includes('fit')), '레벨 정보 없음: 크기 안 맞추고 경고');
  ok(throws(() => run(200, { do: 'flatWipe', at: [8, 0], tag: 'wipe', dir: 'up' }), /dir/), 'dir 모르는 값 오류');
  ok(throws(() => run(200, { do: 'flatWipe', at: [8, 0], tag: 'wipe', mode: 'x' }), /mode/), 'mode 모르는 값 오류');
}

// ---- 시험 레벨: vfx new → 재료 deco_gen --add → vfx batch --dry-run 검증 오류 0 (work/_flat_test2, 끝나면 지움)
{
  const DIR = path.join(ROOT, 'work', '_flat_test2'), LV = path.join(DIR, 'level.adofai');
  fs.rmSync(DIR, { recursive: true, force: true });
  const vfx = (...a: string[]) => spawnSync(process.execPath, [BIN, ...a], { encoding: 'utf8', cwd: ROOT });
  try {
    let r = vfx('new', LV, '--floors', '48', '--bpm', '540');
    ok(r.status === 0, 'vfx new 시험 레벨 (BPM 540)');
    r = vfx('deco_gen', 'shape', LV, 'circle', '--base', '#ff6fa8', '--size', '96', '--name', 'c0', '--add', '--tag', 's0', '--deco', '{"visible":false}');
    const r2 = vfx('deco_gen', 'path', LV, '--name', 'cut', '--size', '1920x24', '--d', 'M0 12 L1920 12', '--width', '8', '--color', '#ffffff', '--cap', 'butt', '--frames', '6', '--add', '--tag', 'cut', '--deco', '{"size":100,"visible":false}');
    const r3 = vfx('deco_gen', 'split', LV, '--mode', 'stripes-h', '--count', '2', '--base', '#ff6fa8', '--add');
    const r4 = vfx('deco_gen', 'split', LV, '--mode', 'stripes-h', '--count', '1', '--name', 'panel', '--base', '#3fa9ff', '--add', '--tag', 'wipe', '--deco', '{"visible":false,"depth":-50}');
    ok([r, r2, r3, r4].every((x) => x.status === 0), `deco_gen 재료 4가지 --add (${[r, r2, r3, r4].map((x) => x.status)})`);
    const ops = [
      { op: 'add', what: 'shapePop', beat: 4, params: { tags: ['s0'], size: 6, hold: 1 } },
      { op: 'add', what: 'lineSplit', beat: 10, params: { tag: 'cut', prefix: 'deco/cut', frames: 6, halves: ['deco_split_stripes_h_1', 'deco_split_stripes_h_2'] } },
      { op: 'add', what: 'flatWipe', beat: 20, params: { tag: 'wipe', dir: 'lr', bg: '2d5bff' } },
      { op: 'add', what: 'flatWipe', beat: 30, params: { tag: 'wipe', dir: 'tl-br', mode: 'in' } },
    ];
    const opsFile = path.join(DIR, 'ops.json');
    fs.writeFileSync(opsFile, JSON.stringify(ops));
    r = vfx('batch', LV, '@' + opsFile, '--dry-run');
    const evN = (r.stdout.match(/이벤트 0→(\d+)/) || [])[1];
    ok(r.status === 0 && /검증: 오류 0/.test(r.stdout) && evN === String(4 + (6 + 4 + 1) + 5 + 2), `vfx batch --dry-run: 오류 0, 이벤트 0→${evN}`);
  } finally { fs.rmSync(DIR, { recursive: true, force: true }); }
  ok(!fs.existsSync(DIR), '시험 폴더 지움');
}

console.log(fail ? `\n${fail}개 실패` : '\n모두 통과');
process.exitCode = fail ? 1 : 0;
