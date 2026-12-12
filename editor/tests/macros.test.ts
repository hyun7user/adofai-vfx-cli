// Tests for the pattern macros (stagger, spinSteps, everyBeat, grid, ring), `size`, and the zoom defaults
// that follow settings.zoom — through the real CLI (`vfx batch --dry-run` previews and `vfx add`) on a
// throw-away copy of vfx16 with zoom 180 and a 64x32 test PNG, plus the no-level (storyboard) path.
//   node editor/tests/macros.test.ts      (src: cli/vfx.ts)   VFX=dist node … (built dist/vfx.mjs)
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { encodePng } from '../cli/png.ts';
import { Ctx, expand, particleColor } from '../src/core/macros.ts';
import { macroArgs } from '../src/core/edit.ts';
import { Chart } from '../src/core/timing.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ED = path.resolve(HERE, '..'), STUDY = path.resolve(ED, '..');
const VFX16 = path.join(STUDY, 'gen/out/vfx16');
const BIN = process.env.VFX === 'dist' ? path.join(ED, 'dist/vfx.mjs') : path.join(ED, 'cli/vfx.ts');
let fail = 0;
const ok = (c: boolean, msg: string) => { console.log((c ? 'ok   ' : 'FAIL ') + msg); if (!c) fail++; };
const near = (a: number, b: number, e = 0.01) => Math.abs(a - b) <= e;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vfxmacros-'));
const run = (...args: string[]) => spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8', maxBuffer: 1 << 26 });
const J = (...args: string[]) => { const r = run(...args, '--json'); try { return JSON.parse(r.stdout); } catch { throw new Error(`not JSON from ${args.join(' ')}: ${r.stdout}${r.stderr}`); } };
/** expand ops with `vfx batch --dry-run`; returns each op's preview events */
const preview = (lv: string, ops: any[]) => {
  const r = J('batch', lv, JSON.stringify(ops), '--dry-run');
  if (!r.ops) throw new Error('batch failed: ' + JSON.stringify(r).slice(0, 400));
  return r.ops.map((o: any) => o.preview as any[]);
};

try {
  const lv = path.join(tmp, 'level.adofai');
  fs.copyFileSync(path.join(VFX16, 'level.adofai'), lv);
  fs.writeFileSync(path.join(tmp, 'sq.png'), encodePng(64, 32, new Uint8Array(64 * 32 * 4).fill(255)));
  ok(J('settings', lv, 'zoom=180').saved, 'setup: settings zoom=180');
  for (const t of ['k0 grp', 'k1 grp', 'k2 grp', 'k3 grp']) ok(J('deco', 'add', lv, JSON.stringify({ image: 'sq.png', tag: t, u: 10 })).saved, `setup: deco ${t.split(' ')[0]} (64x32 PNG)`);

  // ---- size: scale = size * 1920 / 64 * 2.79 * 180/300; [w, h]: h * 1080 / 32 * 2.79 * 0.6
  const [md1, md2, md3] = preview(lv, [
    { op: 'add', beat: 4, what: 'md', params: { tag: 'k0', size: 10 } },
    { op: 'add', beat: 4, what: 'md', params: { tag: 'k0', size: [10, 20] } },
    { op: 'add', beat: 4, what: 'md', params: { tag: 'grp', u: 50, positionOffset: [3, -1.5], units: 'screen', color: 'PINK', visible: true } },
  ]);
  ok(md1.length === 1 && near(md1[0].scale[0], 502.2) && near(md1[0].scale[1], 502.2), `md size 10 on 64px image at zoom 180 -> scale ${md1[0].scale} (502.2)`);
  ok(near(md2[0].scale[0], 502.2) && near(md2[0].scale[1], 1129.95), `md size [10,20] -> scale ${md2[0].scale} (502.2, 1129.95)`);
  ok(md3[0].scale[0] === 139.5 && md3[0].positionOffset[0] === 2 && md3[0].positionOffset[1] === -1 && md3[0].color === 'ff2e63' && md3[0].visible === true,
    `md u keeps its meaning (u 50 -> ${md3[0].scale[0]}), units "screen" divides positionOffset by 1.5 -> ${md3[0].positionOffset}, palette colour, visible`);
  const bad = run('add', lv, '--beat', '4', 'md', '{"tag":"nope","size":10}', '--dry-run');
  ok(bad.status !== 0 && /nope/.test(bad.stdout + bad.stderr), 'md size on a tag with no decoration is refused');
  const both = run('add', lv, '--beat', '4', 'md', '{"tag":"k0","size":10,"scale":50}', '--dry-run');
  ok(both.status !== 0 && /하나만/.test(both.stdout + both.stderr), 'md with size and scale together is refused');

  // ---- md without a size argument keeps the size: the preset example u [100,100] must not become scale
  const [mdRot, mdMove, mdSize, mdScale] = preview(lv, [
    { op: 'add', beat: 4, what: 'md', params: { tag: 'k0', rotationOffset: 30 } },
    { op: 'add', beat: 4, what: 'md', params: { tag: 'k0', positionOffset: [1, 2] } },
    { op: 'add', beat: 4, what: 'md', params: { tag: 'k0', rotationOffset: 30, u: 50 } },
    { op: 'add', beat: 4, what: 'md', params: { tag: 'k0', scale: 80 } },
  ]);
  ok(mdRot.length === 1 && !('scale' in mdRot[0]) && mdRot[0].rotationOffset === 30 && mdRot[0].duration === 0.5 && mdRot[0].ease === 'OutExpo',
    `md rotation only: no scale field (${JSON.stringify(mdRot[0].scale)}), rotationOffset 30, preset beats/ease kept`);
  ok(!('scale' in mdMove[0]) && mdMove[0].positionOffset.join(',') === '1,2', `md move only: no scale field, positionOffset ${mdMove[0].positionOffset}`);
  ok(mdSize[0].scale.join(',') === '139.5,139.5' && mdSize[0].rotationOffset === 30, `md with u 50: scale ${mdSize[0].scale} (139.5)`);
  ok(mdScale[0].scale.join(',') === '80,80', `md with scale 80: scale ${mdScale[0].scale}`);
  const mdAdd = J('add', lv, '--beat', '4', 'md', '{"tag":"k0","rotationOffset":10}', '--dry-run');
  ok(!/"scale"/.test(JSON.stringify(mdAdd)), 'md rotation only through vfx add: no scale either');

  // ---- zoom defaults follow settings.zoom (180) when not given
  const [zp, zpu, zm] = preview(lv, [
    { op: 'add', beat: 4, what: 'zoomPulse' },
    { op: 'add', beat: 4, what: 'zoomPulse', params: { from: 100 } },
    { op: 'add', beat: 4, what: 'zoomPump', params: { peak: 200 } },
  ]);
  ok(zp[0].zoom === 162 && zp[1].zoom === 180, `zoomPulse defaults at zoom 180: ${zp[0].zoom} -> ${zp[1].zoom} (162 -> 180)`);
  ok(zpu[0].zoom === 100 && zpu[1].zoom === 180, `zoomPulse from given: ${zpu[0].zoom} kept, to default scaled ${zpu[1].zoom}`);
  ok(zm[0].zoom === 153 && zm[1].zoom === 200, `zoomPump: pre default scaled ${zm[0].zoom} (153), peak given ${zm[1].zoom} kept`);

  // ---- pattern macros
  const [st, stc, sp, eb, gr, rg] = preview(lv, [
    { op: 'add', beat: 4, what: 'stagger', params: { tags: ['k0', 'k1', 'k2'], gap: 0.25, order: 'reverse', init: { visible: true, size: 0 }, size: 5, rotationOffset: 90, beats: 0.5 } },
    { op: 'add', beat: 4, what: 'stagger', params: { tags: 'k0 k1 k2 k3 grp', order: 'center', opacity: 0 } },
    { op: 'add', beat: 4, what: 'spinSteps', params: { tag: 'k0', step: 45, count: 3, from: 10 } },
    { op: 'add', beat: 4, what: 'everyBeat', params: { tag: 'k1', count: 3, every: 2, flip: true, rotationOffset: 10, alternate: { opacity: [100, 50] }, beats: 0.5 } },
    { op: 'add', beat: 4, what: 'grid', params: { tags: ['k0', 'k1', 'k2', 'k3'], cols: 2, dx: 3, dy: 6, units: 'screen', stagger: 0.5 } },
    { op: 'add', beat: 4, what: 'ring', params: { tags: ['k0', 'k1', 'k2', 'k3'], radius: 3, start: 0, stagger: 0.25 } },
  ]);
  const a0 = st[4].angleOffset, fl = st[0].floor;
  ok(st.length === 6 && st.every((e: any) => e.floor === fl), `stagger 3 tags + init -> ${st.length} events on one floor`);
  ok(st[0].tag === 'k0' && st[0].angleOffset - a0 === 90 && st[2].angleOffset - a0 === 45 && st[4].tag === 'k2',
    `stagger reverse gap 0.25: k0 +${st[0].angleOffset - a0}°, k1 +${st[2].angleOffset - a0}°, k2 +0° (90/45/0)`);
  ok(st[0].duration === 0 && st[0].visible === true && st[0].scale[0] === 0 && st[1].duration === 0.5 && near(st[1].scale[0], 251.1) && st[1].rotationOffset === 90 && st[1].ease === 'OutExpo',
    'stagger: init is instant (visible, size 0), motion eased with size 5 -> 251.1');
  const cd = stc.map((e: any) => e.angleOffset - stc[2].angleOffset);
  ok(stc.length === 5 && cd.join(',') === '45,22.5,0,22.5,45', `stagger center order (5 tags, gap 0.125): delays ${cd} deg`);
  ok(sp.length === 3 && sp.map((e: any) => e.rotationOffset).join(',') === '55,100,145' && sp[1].angleOffset - sp[0].angleOffset === 180 && sp[0].ease === 'OutBack' && sp[0].duration === 0.5,
    `spinSteps: rotationOffset ${sp.map((e: any) => e.rotationOffset)}, 1 beat apart, OutBack 0.5`);
  ok(eb.length === 3 && eb.map((e: any) => e.rotationOffset).join(',') === '10,-10,10' && eb.map((e: any) => e.opacity).join(',') === '100,50,100' && eb[2].angleOffset - eb[0].angleOffset === 720,
    `everyBeat every 2: flip ${eb.map((e: any) => e.rotationOffset)}, alternate opacity ${eb.map((e: any) => e.opacity)}, last +720°`);
  // grid 2x2, dx 3 dy 6 screen units -> offsets (±1.5, ±3)/1.5 = (±1, ±2); every cell is sqrt(0.5) from the centre
  ok(gr.length === 4 && gr[0].positionOffset.join(',') === '-1,2' && gr[3].positionOffset.join(',') === '1,-2' && gr[0].duration === 1,
    `grid 2x2 screen units: ${gr.map((e: any) => '[' + e.positionOffset + ']').join(' ')}`);
  ok(gr.every((e: any) => near(e.angleOffset - (gr[0].angleOffset), 0)), 'grid stagger: equal distance from centre -> same delay');
  ok(rg.length === 4 && rg[0].positionOffset.join(',') === '3,0' && rg[1].positionOffset.join(',') === '0,3' && rg[2].positionOffset.join(',') === '-3,0'
    && rg[3].angleOffset - rg[0].angleOffset === 135, `ring start 0 (counter-clockwise): ${rg.map((e: any) => '[' + e.positionOffset + ']').join(' ')}, stagger 0.25 -> last +135°`);

  // ---- the same through vfx add (saved, shows up in show)
  const ad = J('add', lv, '--beat', '8', 'stagger', JSON.stringify({ tags: ['k0', 'k1'], gap: 0.5, size: 2, beats: 1 }));
  ok(ad.saved && ad.ids.length === 2, `vfx add stagger saved ${ad.ids.length} events`);
  const sh = J('show', lv, '--beats', '8-9', '--type', 'MoveDecorations');
  const mine = sh.events.filter((e: any) => ad.ids.includes(e.id)).map((e: any) => e.beat).sort();
  ok(mine.join(',') === '8,8.5', `show: the stagger events sit at beats ${mine} (8, 8.5)`);

  // ---- help: req/opt lists come from the code (helpers included), examples run
  const g = macroArgs('grid'), m = macroArgs('md');
  ok(g.required.join(',') === 'tags,cols,dx' && g.optional.includes('init') && g.optional.includes('size') && !g.optional.includes('positionOffset'), `macroArgs grid: required ${g.required}`);
  ok(['size', 'scale', 'units', 'color', 'visible'].every((k) => m.optional.includes(k)), 'macroArgs md lists size/scale/units/color/visible');
  for (const name of ['stagger', 'spinSteps', 'everyBeat', 'grid', 'ring']) {
    const h = J('macros', name);
    const ex = { ...h.example };
    if (ex.tags) ex.tags = ex.tags.map((_: any, i: number) => `k${i % 4}`); else ex.tag = 'k0';
    const r = run('add', lv, '--beat', '12', name, JSON.stringify(ex), '--dry-run');
    ok(h.desc && h.required.length && r.status === 0, `macros ${name}: desc, required [${h.required}], example runs (${r.status === 0 ? 'ok' : (r.stdout + r.stderr).slice(0, 120)})`);
  }

  // ---- technique macros (TECH_DEFAULTS): fresh 96-tile level, letterbox bars from tools/letterbox-bars.ts
  {
    const tdir = path.join(tmp, 'tech'); fs.mkdirSync(tdir);
    const tl = path.join(tdir, 't.adofai');
    ok(J('new', tl, '--floors', '96', '--bpm', '120').saved !== false, 'tech: vfx new 96 tiles');
    const bars = spawnSync(process.execPath, [path.join(ED, 'tools/letterbox-bars.ts'), tl], { encoding: 'utf8' });
    const barOps = JSON.parse(bars.stdout);
    ok(bars.status === 0 && fs.existsSync(path.join(tdir, 'lb_bar.png')) && barOps.length === 2 && barOps[0].deco.position.join(',') === '0,15' && barOps[1].deco.position.join(',') === '0,-15',
      'letterbox-bars: PNG in the level folder, 2 deco ops parked off-screen (y ±15)');
    fs.writeFileSync(path.join(tdir, 'pt.png'), encodePng(16, 16, new Uint8Array(16 * 16 * 4).fill(255)));
    const decoOps = [...barOps, ...[0, 1, 2, 3].map((i) => ({ op: 'deco', action: 'add', deco: { image: 'pt.png', tag: `p${i}`, size: 2, visible: false } })),
      { op: 'deco', action: 'add', deco: { image: 'pt.png', tag: 'z0', size: 30, visible: false } }];
    ok(J('batch', tl, JSON.stringify(decoOps)).saved, 'tech: bars, particles, z0 added');
    const tops = [
      { op: 'add', beat: 4, what: 'letterbox' },
      { op: 'add', beat: 6, what: 'letterbox', params: { mode: 'pulse', thickness: 25, from: 12, hold: 0.5, axis: 'h' } },
      { op: 'add', beat: 12, what: 'zoomPunch' },
      { op: 'add', beat: 14, what: 'tiltBounce', params: { count: 2 } },
      { op: 'add', beat: 16, what: 'shakeShort' },
      { op: 'add', beat: 18, what: 'deco3dPull', params: { tag: 'z0', fromOffset: [0, 3] } },
      { op: 'add', beat: 20, what: 'particleBurst', params: { tags: ['p0', 'p1', 'p2', 'p3'], colorMode: 'accent', seed: 3 } },
      { op: 'add', beat: 22, what: 'cameraTileFollow', params: { tiles: 8, every: 2 } },
      { op: 'add', beat: 32, what: 'offhandMark', params: { approved: true, range: [0, 15] } },
      { op: 'add', beat: 0, what: 'trackDefault' },
    ];
    const r = J('batch', tl, JSON.stringify(tops), '--dry-run');
    ok(r.ops && r.validate.errors === 0 && r.validate.warnings === 0, `tech batch dry-run: ${r.validate?.errors} errors, ${r.validate?.warnings} warnings`);
    const [lb, lp, zp, tb, sh, z3, pb, cf, oh, td] = r.ops.map((o: any) => o.preview);
    // 정규화 박: this level is 120 BPM -> 정규화 240, so 1 정규화 박 = 0.5 field beat (all lengths/delays below are halved)
    // thickness 15% = 3 position units, / 1.5 -> 2 (DB p50 16%), 2 정규화 박 OutCirc = 1 field beat
    ok(lb.length === 4 && lb[0].visible === true && lb[0].color === '000000' && lb[2].tag === 'lb_a' && lb[2].positionOffset.join(',') === '0,-2' && lb[3].positionOffset.join(',') === '0,2' && lb[2].ease === 'OutCirc' && lb[2].duration === 1,
      `letterbox in: instant visible black at 0, then lb_a ${lb[2]?.positionOffset} / lb_b ${lb[3]?.positionOffset} OutCirc 2 정규화 박 (= 1 beat at 120 BPM)`);
    ok(lp[0].duration === 0 && lp[0].positionOffset[1] === -3.3333 && lp[2].angleOffset - lp[0].angleOffset === 45 && lp[2].positionOffset[1] === -1.6, 'letterbox pulse: snap to 25%, back to 12% after hold 0.5 정규화 박 (45°)');
    ok(zp.length === 2 && zp[0].zoom === 210 && zp[0].position.join(',') === '0,-1' && zp[0].ease === 'InCubic' && zp[1].zoom === 300 && zp[1].ease === 'OutBack' && zp[0].duration === 0.5 && zp[1].duration === 0.75 && zp[1].angleOffset - zp[0].angleOffset === 90,
      'zoomPunch: InCubic 1 정규화 박 zoom-in (x0.7) + drop, OutBack 1.5 정규화 박 back after 1 (fields 0.5 / 0.75 / 90° at 120 BPM)');
    ok(tb.length === 4 && tb[0].rotation === 5 && tb[0].ease === 'OutCubic' && tb[0].duration === 0.25 && tb[1].ease === 'OutElastic' && tb[1].duration === 1 && tb[2].rotation === -5 && tb[2].angleOffset - tb[0].angleOffset === 225,
      'tiltBounce: ±5° OutCubic 0.5, OutElastic 2 back, repeats every 2.5 정규화 박 (fields 0.25 / 1 / 225° at 120 BPM)');
    ok(sh.length === 1 && sh[0].eventType === 'ShakeScreen' && sh[0].duration === 0.25 && sh[0].strength === 30 && sh[0].fadeOut === true, 'shakeShort: 0.5 정규화 박 = 0.25 field beat (0.125 s at 120 BPM), strength 30');
    ok(z3[0].opacity === 0 && z3[0].positionOffset[1] === 2 && z3[1].opacity === 100 && Math.abs(z3[1].scale[0] / z3[0].scale[0] - 30 / 7) < 0.05 && z3[1].duration === 2 && z3[1].ease === 'InExpo', `deco3dPull: 7% far transparent -> 30% (x${(z3[1]?.scale[0] / z3[0]?.scale[0]).toFixed(2)}), 4 정규화 박 InExpo (2 field beats)`);
    ok(pb.length === 8 && pb.every((e: any, i: number) => i % 2 || e.color === pb[0].color) && pb[0].color !== '0b0b0f' && pb[1].opacity === 0 && pb[1].duration === 1 && pb[1].ease === 'OutCirc', `particleBurst: 4 particles, accent colour ${pb[0]?.color}, fade out`);
    ok(cf.length === 5 && cf.slice(0, 4).every((e: any) => e.relativeTo === 'Tile' && e.duration === 2) && cf[4].relativeTo === 'Player' && cf[4].ease === 'OutCubic' && cf[4].duration === 0.5, 'cameraTileFollow: 4 Tile steps of 2 beats (real tile time, not normalized), back to Player OutCubic in 1 정규화 박 = 0.5');
    ok(oh.length === 1 && oh[0].gapLength === 1 && oh[0].startTile[0] === 1, 'offhandMark: RecolorTrack every other tile from the 2nd');
    ok(td.length === 0 && r.ops[9].info.settingsChanges.some((c: any) => c.key === 'beatsAhead' && c.b === 8), 'trackDefault: no events, beatsAhead -> 8');
    const slow = path.join(tdir, 'slow.adofai');
    ok(J('new', slow, '--floors', '16', '--bpm', '40').saved !== false, 'tech: slow 40 BPM level');
    // 40 BPM -> 정규화 160: 0.5 정규화 박 = 0.1875 s = 0.125 field beat, under maxSec; 4 정규화 박 = 1.5 s -> cut to 0.5 s = 0.333 beat
    const ss0 = J('batch', slow, JSON.stringify([{ op: 'add', beat: 2, what: 'shakeShort' }]), '--dry-run');
    ok(ss0.ops[0].preview[0].duration === 0.125, `shakeShort: 0.5 정규화 박 at 40 BPM = 0.125 field beat (0.1875 s), no cut (${ss0.ops[0].preview[0].duration})`);
    const ss = J('add', slow, '--beat', '2', 'shakeShort', '{"beats":4}', '--dry-run');
    const ssb = J('batch', slow, JSON.stringify([{ op: 'add', beat: 2, what: 'shakeShort', params: { beats: 4 } }]), '--dry-run');
    ok(ssb.ops[0].preview[0].duration === 0.333 && /줄였습니다/.test(JSON.stringify(ss)), 'shakeShort: 4 정규화 박 at 40 BPM (1.5 s) cut to 0.5 s = 0.333 beat, warned');
    const off = run('add', tl, '--beat', '0', 'offhandMark', '{"range":[0,7],"approved":false}', '--dry-run');
    ok(off.status !== 0 && /승인/.test(off.stdout + off.stderr), 'offhandMark refused without approval');
    ok(J('settings', tl, 'trackAnimation=Grow').saved, 'tech: custom trackAnimation');
    const keep = J('add', tl, '--beat', '0', 'trackDefault', '{}');
    ok(keep.saved === false && /덮어쓰지 않음/.test(JSON.stringify(keep)), 'trackDefault keeps a custom setting (warning, nothing saved)');
    const ow = J('add', tl, '--beat', '0', 'trackDefault', '{"overwrite":true}', '--dry-run');
    ok(JSON.stringify(ow).includes('Fade'), 'trackDefault overwrite:true changes it');

    // particleBurst colorMode similar on a background image: the image's main colour (hue histogram), the image
    // a CustomBackground switched to at that moment, imageColor tint, and a JPEG -> warning + background colour
    const fill = (w: number, h: number, f: (x: number, y: number) => number[]) => { const d = new Uint8Array(w * h * 4); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) d.set(f(x, y), (y * w + x) * 4); return encodePng(w, h, d); };
    // mostly red (with a blue minority that must not win), then mostly green
    fs.writeFileSync(path.join(tdir, 'bg_red.png'), fill(8, 8, (x) => (x < 6 ? [200, 20, 20, 255] : [20, 20, 220, 255])));
    fs.writeFileSync(path.join(tdir, 'bg_green.png'), fill(8, 8, (x, y) => (y < 7 ? [30, 180, 40, 255] : [255, 255, 255, 255])));
    fs.writeFileSync(path.join(tdir, 'bg.jpg'), new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, 0, 8, 0, 8, 3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xd9]));
    const pbl = path.join(tdir, 'pb.adofai');
    ok(J('new', pbl, '--floors', '32', '--bpm', '120').saved !== false, 'pb: vfx new');
    ok(J('batch', pbl, JSON.stringify([...[0, 1].map((i) => ({ op: 'deco', action: 'add', deco: { image: 'pt.png', tag: `q${i}`, size: 2, visible: false } })),
      { op: 'settings', set: { backgroundColor: '101010', bgImage: 'bg_red.png' } }])).saved, 'pb: particles, settings bgImage bg_red.png');
    fs.copyFileSync(path.join(tdir, 'pt.png'), path.join(tdir, 'pt2.png'));
    const pbOp = (beat: number, extra: any = {}) => ({ op: 'add', beat, what: 'particleBurst', params: { tags: ['q0', 'q1'], ...extra } });
    const [pRed] = preview(pbl, [pbOp(4)]);
    ok(pRed[0].color === particleColor('c81414', 'similar'), `similar on settings bgImage: main colour c81414 (red bin, not blue/avg) -> ${pRed[0].color} (${particleColor('c81414', 'similar')})`);
    ok(J('batch', pbl, JSON.stringify([{ op: 'add', beat: 8, what: 'CustomBackground', params: { color: '000000', bgImage: 'bg_green.png', imageColor: 'ffffff', parallax: [100, 100], bgDisplayMode: 'FitToScreen', imageSmoothing: true, lockRot: false, loopBG: false, scalingRatio: 100 } },
      { op: 'add', beat: 16, what: 'CustomBackground', params: { color: '000000', bgImage: 'bg_green.png', imageColor: '808080', parallax: [100, 100], bgDisplayMode: 'FitToScreen', imageSmoothing: true, lockRot: false, loopBG: false, scalingRatio: 100 } },
      { op: 'add', beat: 20, what: 'CustomBackground', params: { color: '203040', bgImage: 'bg.jpg', imageColor: 'ffffff', parallax: [100, 100], bgDisplayMode: 'FitToScreen', imageSmoothing: true, lockRot: false, loopBG: false, scalingRatio: 100 } }]), '--force').saved,
      'pb: CustomBackground -> bg_green @8, tinted 808080 @16, bg.jpg @20');
    const rr = J('batch', pbl, JSON.stringify([pbOp(4), pbOp(10), pbOp(18), pbOp(22), pbOp(10, { bg: 'ffffff' }), pbOp(10, { colorMode: 'accent' })]), '--dry-run');
    const [b4, b10, b18, b22, bGiven, bAcc] = rr.ops.map((o: any) => o.preview);
    ok(b4[0].color === particleColor('c81414', 'similar'), 'similar before the CustomBackground: still the settings image');
    ok(b10[0].color === particleColor('1eb428', 'similar'), `similar after CustomBackground bg_green: ${b10[0].color} (${particleColor('1eb428', 'similar')})`);
    ok(b18[0].color === particleColor('0f5a14', 'similar'), `imageColor 808080 tints the main colour (0f5a14): ${b18[0].color}`);
    ok(b22[0].color === particleColor('203040', 'similar') && /JPEG/.test(JSON.stringify(rr.ops[3])), `JPEG background: warning + background colour 203040 -> ${b22[0].color}`);
    ok(bGiven[0].color === particleColor('ffffff', 'similar'), 'bg argument still wins over the image');
    ok(bAcc[0].color === particleColor('1eb428', 'accent'), 'accent uses the same image base colour');
    for (const name of ['letterbox', 'zoomPunch', 'tiltBounce', 'shakeShort', 'deco3dPull', 'particleBurst', 'trackDefault', 'cameraTileFollow', 'offhandMark']) {
      const h = J('macros', name);
      ok(/기본값 출처/.test(h.desc), `macros ${name}: desc names the default source`);
    }
  }

  // ---- storyboard path (no level context): size refused with a hint, zoom defaults unchanged
  const meta = { bpm: 120, FS: 279, prefix: '', floors: 1 };
  const ctx = new Ctx({ meta, palette: {} }, new Chart(meta));
  let msg = '';
  try { expand(ctx, { do: 'md', at: [1, 0], tag: 'x', size: 10 }); } catch (e: any) { msg = e.message; }
  ok(/u\(/.test(msg), `no level: size refused, suggests u (${msg.slice(0, 40)}…)`);
  const zz = expand(ctx, { do: 'zoomPulse', at: [1, 0] });
  ok(zz[0].zoom === 270 && zz[1].zoom === 300, 'no level: zoomPulse defaults stay 270 -> 300 (gen parity)');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log(fail ? `\n${fail} FAILED` : '\nall ok');
process.exit(fail ? 1 : 0);
