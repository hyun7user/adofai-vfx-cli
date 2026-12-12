// 정규화 박 (core/normbeat.ts + macros.ts beatUnit): node tests/normbeat.test.ts
//   normBpm 경계, BPM 540 장면의 shakeShort 0.5박 ≈ 0.111초, SetSpeed 로 바뀐 타일, BPM 150·200·270, 일반 매크로 beatUnit 선택.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { normBpm, normBeatSec, normToFieldK } from '../src/core/normbeat.ts';
import { Ctx, expand } from '../src/core/macros.ts';
import type { LevelCtx } from '../src/core/macros.ts';
import { generateAccents } from '../src/core/accents.ts';
import { Chart, floorTimes, eventTime, durationSec } from '../src/core/timing.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ED = path.resolve(HERE, '..');
const BIN = process.env.VFX === 'dist' ? path.join(ED, 'dist/vfx.mjs') : path.join(ED, 'cli/vfx.ts');
let fail = 0;
const ok = (c: boolean, msg: string) => { console.log((c ? 'ok   ' : 'FAIL ') + msg); if (!c) fail++; };
const near = (a: number, b: number, e = 1e-3) => Math.abs(a - b) <= e;

// ---- normBpm: [150, 300), 2^n
const cases: [number, number][] = [[150, 150], [299.9, 299.9], [300, 150], [75, 150], [600, 150], [540, 270], [120, 240], [200, 200], [270, 270], [40, 160], [1200, 150], [149.99, 299.98]];
for (const [b, w] of cases) ok(near(normBpm(b), w, 1e-9), `normBpm(${b}) = ${normBpm(b)} (${w})`);
let thrown = 0;
for (const b of [0, -120, NaN, Infinity]) { try { normBpm(b); } catch { thrown++; } }
ok(thrown === 4, 'normBpm refuses 0 / negative / NaN / Infinity');
ok(near(normBeatSec(540), 60 / 270) && near(normBeatSec(540), 0.2222), `normBeatSec(540) = ${normBeatSec(540).toFixed(4)} s (60/270)`);
ok(normToFieldK(540) === 2 && normToFieldK(120) === 0.5 && normToFieldK(200) === 1 && normToFieldK(600) === 4, 'normToFieldK: 540 → 2, 120 → 0.5, 200 → 1, 600 → 4 (field beats per 정규화 박)');

// ---- a level context from real floor times (straight track; optional SetSpeed on floor `sf`)
function level(bpm: number, n: number, speed?: { floor: number; bpm: number }) {
  const angleData = Array(n).fill(0);
  const actions = speed ? [{ obj: { floor: speed.floor, eventType: 'SetSpeed', speedType: 'Bpm', beatsPerMinute: speed.bpm } }] : [];
  const settings = { bpm, offset: 0 };
  const ft = floorTimes(angleData, settings, actions);
  const L: LevelCtx = { decorations: [], settings, imageSize: () => null, actions: actions.map((a) => a.obj),
    floorTime: (f) => (Number.isInteger(f) && f >= 0 && f < ft.n ? { sec: eventTime(ft, { floor: f, angleOffset: 0 }), bpm: ft.bpm[f] } : null) };
  return { ft, L };
}
function run(lv: ReturnType<typeof level>, item: Record<string, any>) {
  const f = item.at[0];
  const meta = { bpm: lv.ft.bpm[f], FS: 279, prefix: '', floors: 1 };   // as edit.ts presetEvents builds it
  const ctx = new Ctx({ meta, palette: {} }, new Chart(meta));
  ctx.level = lv.L;
  return { evs: expand(ctx, item), warnings: ctx.warnings };
}
const secOf = (lv: ReturnType<typeof level>, e: any) => durationSec(lv.ft, e);

// ---- BPM 540: shakeShort 0.5 정규화 박 → 2 × 0.5 = 1 field beat = 0.111 s
{
  const lv = level(540, 32);
  const { evs } = run(lv, { do: 'shakeShort', at: [4, 0] });
  ok(evs[0].duration === 1 && near(secOf(lv, evs[0]), 0.1111), `BPM 540: shakeShort 0.5 정규화 박 → duration ${evs[0].duration} field beat = ${secOf(lv, evs[0]).toFixed(4)} s (≈ 0.111)`);
  const old = run(lv, { do: 'shakeShort', at: [4, 0], beatUnit: 'tile' }).evs;
  ok(old[0].duration === 0.5 && near(secOf(lv, old[0]), 0.0556), `BPM 540 beatUnit "tile": old meaning, 0.5 field beat = ${secOf(lv, old[0]).toFixed(4)} s`);
  const zp = run(lv, { do: 'zoomPunch', at: [4, 0] }).evs;
  ok(zp[0].duration === 2 && zp[1].duration === 3 && zp[1].angleOffset - zp[0].angleOffset === 360, `BPM 540 zoomPunch: in 1 → 2, ret 1.5 → 3 field beats, delay 180° → 360° (${zp.map((e: any) => e.duration)} / ${zp[1].angleOffset})`);
}

// ---- SetSpeed: the floor's own BPM decides (level base BPM 180, floor 10 → 540)
{
  const lv = level(180, 40, { floor: 10, bpm: 540 });
  const before = run(lv, { do: 'shakeShort', at: [6, 0] }).evs[0], after = run(lv, { do: 'shakeShort', at: [12, 0] }).evs[0];
  ok(before.duration === 0.5 && near(secOf(lv, before), 60 / 180 * 0.5), `SetSpeed: floor 6 (180 BPM) 0.5 정규화 박 = ${before.duration} field = ${secOf(lv, before).toFixed(4)} s`);
  ok(after.duration === 1 && near(secOf(lv, after), 0.1111), `SetSpeed: floor 12 (540 BPM) 0.5 정규화 박 = ${after.duration} field = ${secOf(lv, after).toFixed(4)} s (that moment's BPM)`);
  // an event placed on floor 9 (180 BPM) whose angleOffset reaches past floor 10 (540 BPM): the instant BPM is 540,
  // the field unit is still floor 9's 180 BPM beat → 0.5 × 180 / 270 = 0.333 field beat = 0.111 s
  const cross = run(lv, { do: 'shakeShort', at: [9, 360] }).evs[0];
  ok(near(cross.duration, 0.3333, 1e-4) && near(secOf(lv, cross), 0.1111), `SetSpeed: floor 9 + 360° (lands on the 540 BPM floors) → ${cross.duration} field beat of 180 BPM = ${secOf(lv, cross).toFixed(4)} s`);
}

// ---- BPM 150 · 200 · 270: inside [150, 300) the field value is the old one (k = 1); seconds follow the BPM
for (const b of [150, 200, 270]) {
  const lv = level(b, 32);
  const sh = run(lv, { do: 'shakeShort', at: [4, 0] }).evs[0];
  const tb = run(lv, { do: 'tiltBounce', at: [4, 0], count: 2 }).evs;
  const lb = run(lv, { do: 'letterbox', at: [4, 0] }).evs;
  ok(sh.duration === 0.5 && near(secOf(lv, sh), 30 / b) && tb[0].duration === 0.5 && tb[1].duration === 2 && tb[2].angleOffset === 450 && lb[2].duration === 2,
    `BPM ${b}: shakeShort 0.5 (${secOf(lv, sh).toFixed(3)} s), tiltBounce 0.5 / 2 / every 450°, letterbox 2 — unchanged field values`);
}

// ---- BPM 120: everything halves (정규화 240); cameraTileFollow keeps real tile time, only backBeats halves
{
  const lv = level(120, 40);
  const pb = run(lv, { do: 'particleBurst', at: [4, 0], tags: ['a', 'b'], color: 'ffffff' }).evs;
  ok(pb[1].duration === 1 && pb[3].duration === 1, `BPM 120: particleBurst 2 정규화 박 → ${pb[1].duration} field beat`);
  const cf = run(lv, { do: 'cameraTileFollow', at: [4, 0], tiles: 4, every: 2 }).evs;
  ok(cf[0].duration === 2 && cf[1].duration === 2 && cf[2].relativeTo === 'Player' && cf[2].duration === 0.5,
    `BPM 120: cameraTileFollow steps = real tile time (${cf[0].duration}, ${cf[1].duration}), back 1 정규화 박 → ${cf[2].duration}`);
  const lp = run(lv, { do: 'letterbox', at: [4, 30], mode: 'pulse', hold: 1, beats: 1 }).evs;
  ok(lp[0].angleOffset === 30 && lp[2].angleOffset === 120 && lp[2].duration === 0.5, `BPM 120: letterbox pulse at 30° keeps its place, hold 1 → +90°, beats 1 → 0.5 (${lp[2].angleOffset}°, ${lp[2].duration})`);
}

// ---- general macros: default unchanged, beatUnit "norm" opt-in, refused where there is no beat length
{
  const lv = level(540, 32);
  const fp = (x: any) => run(lv, { do: 'flashPulse', at: [4, 0], plane: 'Foreground', startColor: 'ffffff', start: 60, endColor: 'ffffff', end: 0, beats: 1, ...x }).evs[0];
  ok(fp({}).duration === 1 && fp({ beatUnit: 'norm' }).duration === 2 && fp({ beatUnit: 'tile' }).duration === 1, 'flashPulse: default 1 field beat (unchanged), beatUnit "norm" → 2 at 540 BPM');
  const st = run(lv, { do: 'stagger', at: [4, 0], tags: ['a', 'b', 'c'], gap: 0.25, beats: 0.5, beatUnit: 'norm' }).evs;
  ok(st[2].angleOffset === 180 && st[2].duration === 1, `stagger beatUnit "norm": gap 0.25 → 90° per step at 540 BPM, length 0.5 → 1 (${st[2].angleOffset}°, ${st[2].duration})`);
  let msg = '';
  try { run(lv, { do: 'glitchBurst', at: [4, 0], beatUnit: 'norm' }); } catch (e: any) { msg = e.message; }
  ok(/지원하지 않습니다/.test(msg), 'glitchBurst (ms-based) refuses beatUnit "norm"');
  msg = '';
  try { run(lv, { do: 'shakeShort', at: [4, 0], beatUnit: 'beat' }); } catch (e: any) { msg = e.message; }
  ok(/beatUnit/.test(msg), 'unknown beatUnit is refused');
}

// ---- accents: len (강조 길이) in 정규화 박, period / offset stay level beats
{
  const pat = { name: 'p', items: [{ kind: 'flash' as const, period: 1, len: 0.5 }, { kind: 'filter' as const, what: 'Glitch', period: 2, offset: 0.5, len: 0.25 }] };
  const A = (bpm: number) => generateAccents({ seed: 1, n: 1, from: 0, to: 8, bpm, pattern: pat, intensity: 3 }).candidates[0].pattern.items;
  const [a200, a120, a540, a600] = [200, 120, 540, 600].map(A);
  ok(a200[0].len === 0.5 && a200[1].len === 0.25 && a120[0].len === 0.25 && a120[1].len === 0.125 && a120[1].period === 2 && a120[1].offset === 0.5,
    'accents: len 0.5 / 0.25 at 200 BPM unchanged, halved at 120 BPM; period · offset unchanged');
  ok(a540[0].len === 0.5 && a540[1].len === 0.5 && a600[0].len === 0.5 && a600[1].len === 1,
    `accents ≥ 300 BPM: len grows (×2 / ×4) but stays ≤ period / 2 (540: ${a540.map((x) => x.len)}, 600: ${a600.map((x) => x.len)})`);
}

// ---- CLI end to end: vfx new --bpm 540 → batch add shakeShort (dry run), beatUnit listed by vfx macros
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vfxnormbeat-'));
  try {
    const J = (...a: string[]) => { const r = spawnSync(process.execPath, [BIN, ...a, '--json'], { encoding: 'utf8', maxBuffer: 1 << 26 }); return JSON.parse(r.stdout); };
    const lv = path.join(tmp, 'l.adofai');
    ok(J('new', lv, '--floors', '32', '--bpm', '540').saved !== false, 'cli: vfx new 540 BPM');
    const r = J('batch', lv, JSON.stringify([{ op: 'add', beat: 8, what: 'shakeShort' }, { op: 'add', beat: 8, what: 'shakeShort', params: { beatUnit: 'tile' } }]), '--dry-run');
    const d = r.ops.map((o: any) => o.preview[0].duration);
    ok(d[0] === 1 && d[1] === 0.5, `cli 540 BPM: shakeShort → duration ${d[0]} field beat (0.111 s); beatUnit "tile" → ${d[1]}`);
    const h = J('macros', 'shakeShort'), g = J('macros', 'flashPulse'), x = J('macros', 'glitchBurst');
    ok(h.optional.includes('beatUnit') && g.optional.includes('beatUnit') && !x.optional.includes('beatUnit') && /정규화 박/.test(h.desc), 'vfx macros: beatUnit listed for technique / opt-in macros, not glitchBurst; desc names 정규화 박');
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

console.log(fail ? `\n${fail} FAILED` : '\nall ok');
process.exit(fail ? 1 : 0);
