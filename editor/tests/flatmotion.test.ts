// Tests for the flat macros bgSplit · waveLayers (src/core/flatmotion.ts) through the real CLI: a fresh `vfx new`
// level in work/_flat_test (deleted at the end), real pieces/bands from `vfx deco_gen split|waveband --add`,
// `vfx batch --dry-run` previews (expanded ops, 정규화 박, validate 0 errors), state_at for the seamless loop.
//   node editor/tests/flatmotion.test.ts      (src: cli/vfx.ts)   VFX=dist node … (built dist/vfx.mjs)
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { macroArgs } from '../src/core/edit.ts';
import { NORM_TECH } from '../src/core/macros.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ED = path.resolve(HERE, '..'), STUDY = path.resolve(ED, '..');
const BIN = process.env.VFX === 'dist' ? path.join(ED, 'dist/vfx.mjs') : path.join(ED, 'cli/vfx.ts');
let fail = 0;
const ok = (c: boolean, msg: string) => { console.log((c ? 'ok   ' : 'FAIL ') + msg); if (!c) fail++; };
const near = (a: number, b: number, e = 0.01) => Math.abs(a - b) <= e;
const run = (...args: string[]) => spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8', maxBuffer: 1 << 26 });
const J = (...args: string[]) => { const r = run(...args, '--json'); try { return JSON.parse(r.stdout); } catch { throw new Error(`not JSON from ${args.join(' ')}: ${r.stdout}${r.stderr}`); } };
const batch = (lv: string, ops: any[], dry = true) => J('batch', lv, JSON.stringify(ops), ...(dry ? ['--dry-run'] : []));

const TMP = path.join(STUDY, 'work/_flat_test');
fs.rmSync(TMP, { recursive: true, force: true });
fs.mkdirSync(TMP, { recursive: true });
try {
  const lv = path.join(TMP, 'l.adofai');
  ok(J('new', lv, '--floors', '96', '--bpm', '120').saved !== false, 'setup: vfx new 96 tiles, 120 BPM (정규화 240: 1 정규화 박 = 0.5 field beat)');
  ok(J('deco_gen', 'split', lv, '--mode', 'radial', '--count', '8', '--base', '#ff6fa8', '--add').ok, 'setup: deco_gen split radial 8 --add');
  ok(J('deco_gen', 'split', lv, '--mode', 'stripes-h', '--count', '5', '--base', '#3fa9ff', '--add').ok, 'setup: deco_gen split stripes-h 5 --add (middle stripe has no outward)');
  ok(J('deco_gen', 'waveband', lv, '--layers', '4', '--base', '#3fa9ff', '--seed', 's1', '--add').ok, 'setup: deco_gen waveband --layers 4 --add');
  // 기본 배경이 켜진 새 레벨: 플랫 매크로가 경고로 안내
  const wb = batch(lv, [{ op: 'add', beat: 4, what: 'bgSplit', params: { tag: 'deco_split_radial' } }]);
  ok(wb.validate?.errors === 0 && JSON.stringify(wb).includes('showDefaultBGIfNoImage'), 'bgSplit warns while settings.showDefaultBGIfNoImage is on');
  ok(J('settings', lv, 'showDefaultBGIfNoImage=false').saved !== false, 'setup: vfx settings showDefaultBGIfNoImage=false');
  const man = JSON.parse(fs.readFileSync(path.join(TMP, 'deco/manifest.json'), 'utf8'));
  const radial = man.files.filter((f: any) => f.piece?.set === 'split-radial'), waves = man.files.filter((f: any) => f.layer);

  // ---- arguments, 정규화 박
  const bs = macroArgs('bgSplit'), wl = macroArgs('waveLayers');
  ok(['manifest', 'set', 'tag', 'delay', 'distance', 'beats', 'ease', 'rotate', 'stagger', 'fade', 'hide', 'bg', 'revealTag', 'direction', 'show', 'center', 'beatUnit'].every((k) => bs.optional.includes(k)), `macroArgs bgSplit: ${bs.optional.join(',')}`);
  ok(['manifest', 'tag', 'beats', 'pace', 'dir', 'loop', 'bob', 'bobEvery', 'bobLag', 'enter', 'exit', 'enterBeats', 'exitBeats', 'stagger', 'repeatTag'].every((k) => wl.optional.includes(k)), `macroArgs waveLayers: ${wl.optional.join(',')}`);
  ok(NORM_TECH.has('bgSplit') && NORM_TECH.has('waveLayers'), 'both read beats as 정규화 박 (NORM_TECH)');

  // ---- bgSplit radial (tag, manifest found next to the images), rotate 20 around the split centre
  const r = batch(lv, [{ op: 'add', beat: 4, what: 'bgSplit', params: { gap: 0, beats: 1.5, ease: 'InOutQuart', stagger: 0, tag: 'deco_split_radial', bg: 'ffffff', rotate: 20 } }]);
  ok(r.ops && r.validate.errors === 0 && r.validate.warnings === 0, `bgSplit radial dry-run: ${r.validate?.errors} errors, ${r.validate?.warnings} warnings`);
  const p = r.ops[0].preview;
  ok(p.length === 11 && p[0].visible === true && p[0].positionOffset.join(',') === '0,0' && p[1].eventType === 'CustomBackground' && p[1].color === 'ffffff' && p[10].visible === false,
    `bgSplit: 11 events (show, CustomBackground, 8 moves, hide): ${p.length}`);
  // delay 4 정규화 박 = 2 beats = 360°, beats 1.5 = 0.75 field beat; hide after the move
  ok(p[1].angleOffset === 360 && p[2].angleOffset === 360 && p[2].duration === 0.75 && p[2].ease === 'InOutQuart' && p[10].angleOffset === 495, 'bgSplit: split after 4 정규화 박 (360°), 1.5 정규화 박 = 0.75 beat, hide at 495°');
  // distance 1.1 x outwardCam, plus the pivot shift of a 20° turn about the split centre, / 1.5
  const f0 = radial[0].piece, t = 20 * Math.PI / 180;
  const vx = (f0.center[0] - f0.pivot[0]) * 96, vy = (f0.center[1] - f0.pivot[1]) * 54;
  const sx = (vx * Math.cos(t) - vy * Math.sin(t) - vx) / 96, sy = (vx * Math.sin(t) + vy * Math.cos(t) - vy) / 54;
  ok(near(p[2].positionOffset[0], (f0.outwardCam[0] * 1.1 + sx) / 1.5) && near(p[2].positionOffset[1], (f0.outwardCam[1] * 1.1 + sy) / 1.5) && p[2].rotationOffset === 20,
    `bgSplit: piece 1 offset ${p[2].positionOffset} = (outwardCam x1.1 + pivot shift) / 1.5, rotationOffset 20`);
  ok(p.slice(2, 10).every((e: any, i: number) => e.tag === `deco_split_radial_${i + 1}`), 'bgSplit: one move per piece tag');

  // manifest + set, direction in, stagger, stripes with a still middle piece
  const r2 = batch(lv, [
    { op: 'add', beat: 20, what: 'bgSplit', params: { gap: 0, beats: 1.5, ease: 'InOutQuart', order: 'index', manifest: 'deco/manifest.json', set: 'split-stripes-h', stagger: 0.5 } },
    { op: 'add', beat: 30, what: 'bgSplit', params: { gap: 0, beats: 1.5, ease: 'InOutQuart', stagger: 0, tag: 'deco_split_radial', direction: 'in', bg: '222222' } },
  ]);
  ok(r2.ops && r2.validate.errors === 0, `bgSplit stripes / in dry-run: ${r2.validate?.errors} errors`);
  const [st, inn] = r2.ops.map((o: any) => o.preview);
  const mid = st.find((e: any) => e.tag === 'deco_split_stripes_h_3');
  ok(st.length === 7 && mid.opacity === 0 && mid.positionOffset.join(',') === '0,0' && st[2].angleOffset - st[1].angleOffset === 45, 'bgSplit stripes: middle stripe fades in place, 0.5 정규화 박 stagger (45°)');
  ok(inn.length === 17 && inn[0].visible === true && inn[0].positionOffset[1] > 10 && inn[8].positionOffset.join(',') === '0,0' && inn[8].angleOffset === 0 && inn[16].eventType === 'CustomBackground',
    'bgSplit in: parked outside at the beat, slide in, CustomBackground when assembled');
  const bad = batch(lv, [{ op: 'add', beat: 4, what: 'bgSplit', params: { manifest: 'deco/manifest.json' } }]);
  ok(!bad.ok && /set/.test(bad.error), `bgSplit: manifest with two sets asks for set (${String(bad.error).slice(0, 60)})`);

  // ---- waveLayers: RepeatEvents loop, bob, enter, exit
  const w = batch(lv, [{ op: 'add', beat: 40, what: 'waveLayers', params: { tag: 'deco_waves', bob: 1.5, enter: true, exit: true, stagger: 0.25 } }]);
  ok(w.ops && w.validate.errors === 0 && w.validate.warnings === 0, `waveLayers dry-run: ${w.validate?.errors} errors, ${w.validate?.warnings} warnings`);
  const q = w.ops[0].preview;
  const reps = q.filter((e: any) => e.eventType === 'RepeatEvents');
  ok(q.length === 34 && reps.length === 5, `waveLayers repeat: 34 events (4 show, 4x(2+repeat), 4 enter, 8 bob + repeat, 4 exit, hide), ${reps.length} RepeatEvents: ${q.length}`);
  // loop: pace 8 정규화 박 per screen width at speed 1: T = loopCam * 8 / (20 * speed) 정규화 박, field = x0.5
  waves.forEach((f: any, i: number) => {
    const T = f.layer.loopCam * 8 / (20 * f.layer.speed) * 0.5, slide = q.find((e: any) => e.eventTag === `wl_${i + 1}` && e.duration > 0), rp = reps.find((e: any) => e.tag === `wl_${i + 1}`);
    ok(near(slide.duration, T, 1e-3) && near(rp.interval, slide.duration, 1e-9) && near(slide.positionOffset[0], -f.layer.loopCam / 2 / 1.5, 1e-3) && rp.repetitions === Math.ceil((8 + 1 + 0.375) / T - 1e-9) - 1,
      `layer ${i + 1} (${f.layer.order}, speed ${f.layer.speed}): +half → -half loopCam in ${slide.duration} beats, RepeatEvents every ${rp.interval} x${rp.repetitions}`);
  });
  const bobs = q.filter((e: any) => e.eventTag === 'wl_bob');
  ok(bobs.length === 8 && near(bobs[6].positionOffset[1], -0.2) && bobs[6].ease === 'OutSine' && reps.find((e: any) => e.tag === 'wl_bob').interval === 0.5, 'bob: front layer dips 1.5% of the screen height (0.3 cam / 1.5), every 1 정규화 박 (0.5 beat)');
  ok(q.filter((e: any) => e.ease === 'OutCubic').length === 4 && q.filter((e: any) => e.ease === 'InCubic').length === 4 && q[q.length - 1].visible === false, 'enter OutCubic x4, exit InCubic x4, then hidden');

  // explicit events (no RepeatEvents), and eventTag guard
  const we = batch(lv, [{ op: 'add', beat: 40, what: 'waveLayers', params: { tag: 'deco_waves', loop: 'events', beats: 8, enter: false } }]);
  const qe = we.ops[0].preview;
  ok(we.validate.errors === 0 && !qe.some((e: any) => e.eventType === 'RepeatEvents') && qe.length === 20, `waveLayers events, beats 8: ${qe.length} events (4 show + 4 layers x 2 loops x 2), no RepeatEvents`);
  const wt = batch(lv, [{ op: 'add', beat: 40, what: 'waveLayers', params: { tag: 'deco_waves', eventTag: 'x' } }]);
  ok(!wt.ok && /repeatTag/.test(wt.error), 'waveLayers repeat refuses eventTag (RepeatEvents tags)');

  // ---- slash split ("/" 띠 4장, 사용자 느낌): 왼쪽 띠는 왼쪽 아래, 오른쪽 띠는 오른쪽 위로, 바깥 띠가 더 멀리, distance 1 이면 화면 밖
  ok(J('deco_gen', 'split', lv, '--mode', 'slash', '--base', '#5b7cfa', '--add').ok, 'deco_gen split --mode slash (기본 4장) --add');
  const man2 = JSON.parse(fs.readFileSync(path.join(TMP, 'deco/manifest.json'), 'utf8'));
  const sl = man2.files.filter((f: any) => f.piece?.set === 'split-slash').map((f: any) => f.piece);
  const lr = sl.map((pc: any) => Math.sign(pc.centroid[0]));
  ok(sl.length === 4 && lr.filter((x: number) => x < 0).length === 2 && sl.every((pc: any) => Math.sign(pc.outward[0]) === Math.sign(pc.centroid[0]) && Math.sign(pc.outward[1]) === Math.sign(pc.centroid[0]) && Math.abs(pc.outward[0]) > Math.abs(pc.outward[1])),
    `slash: 4 pieces, left go left-down / right go right-up (mostly sideways): ${sl.map((pc: any) => pc.outward.join(',')).join(' | ')}`);
  const exits = sl.every((pc: any) => { const [x0, , w] = pc.boxPx, dx = pc.outwardCam[0] * 96; return dx > 0 ? x0 + dx >= 1920 - 0.5 : x0 + w + dx <= 0.5; });
  const outer = sl.filter((pc: any) => pc.slash.rank === 1), inner = sl.filter((pc: any) => pc.slash.rank === 0);
  ok(exits && outer.length === 2 && inner.length === 2 && near(Math.hypot(...outer[0].outwardCam.map((v: number, k: number) => v * (k ? 54 : 96))) / Math.hypot(...inner[0].outwardCam.map((v: number, k: number) => v * (k ? 54 : 96))), 1.35, 0.02),
    'slash: distance 1 puts every band off screen, outer bands go 1.35x further');
  const rs = batch(lv, [{ op: 'add', beat: 4, what: 'bgSplit', params: { tag: 'deco_split_slash', bg: '12174d' } }]);
  // 중립 기본: 한 단계(InOutQuart 1.5 박, stagger 0)
  const n0 = rs.ops?.[0].preview ?? [];
  ok(rs.ops && rs.validate.errors === 0 && n0.length === 7 && n0[2].ease === 'InOutQuart' && near(n0[2].duration, 0.75) && n0[2].angleOffset === n0[5].angleOffset,
    `bgSplit neutral default: show + bg + 4 moves + hide, InOutQuart, no stagger (${n0.length})`);
  const rsP = batch(lv, [{ op: 'add', beat: 4, what: 'bgSplit', params: { preset: 'slash', tag: 'deco_split_slash', bg: '12174d' } },
    { op: 'add', beat: 20, what: 'bgSplit', params: { preset: 'slash', beats: 3, ease: 'Linear', tag: 'deco_split_slash' } }]);
  const rp = rsP.ops?.[0].preview ?? [], rq = rsP.ops?.[1].preview ?? [];
  ok(rsP.ops && rsP.validate.errors === 0 && rp.length === 11, `bgSplit preset slash: show + bg + 4 gap + 4 out + hide (${rp.length})`);
  ok(rq.some((e: any) => e.ease === 'OutCubic') && rq.filter((e: any) => e.ease === 'Linear' && near(e.duration, 1.5)).length === 4, 'bgSplit preset slash + beats 3 · ease Linear: given args win over the preset');
  const badP = batch(lv, [{ op: 'add', beat: 4, what: 'bgSplit', params: { preset: 'nope', tag: 'deco_split_slash' } }]);
  ok(!badP.ok && /preset/.test(badP.error), 'bgSplit unknown preset refused');
  // preset slash: 틈(0.5 정규화 박 OutCubic) → hold 0.25 → 2 박 InQuart, 가운데 띠부터 0.15 박 늦게; 바깥 띠의 틈이 2배
  const g2 = rp.find((e: any) => e.tag === 'deco_split_slash_2' && e.ease === 'OutCubic'), g1 = rp.find((e: any) => e.tag === 'deco_split_slash_1' && e.ease === 'OutCubic');
  const o2 = rp.find((e: any) => e.tag === 'deco_split_slash_2' && e.ease === 'InQuart'), o1 = rp.find((e: any) => e.tag === 'deco_split_slash_1' && e.ease === 'InQuart');
  ok(g2 && g1 && o2 && o1 && near(g2.duration, 0.25) && near(o2.angleOffset - g2.angleOffset, 67.5) && near(o2.duration, 1) && near(o1.angleOffset - o2.angleOffset, 13.5)
    && near(g1.positionOffset[0] / g2.positionOffset[0], 2, 0.05) && Math.sign(g2.positionOffset[0]) < 0,
    'bgSplit preset slash: gap first (OutCubic), hold, then InQuart out; centre bands start first, outer gap 2x');
  // waveband depth: haze 로 뒤층 연하고 채도 낮게, 그림 폭 2048 이하
  ok(J('deco_gen', 'waveband', lv, '--layers', '3', '--base', '#5b7cfa', '--haze', '0.6', '--name', 'wd', '--add').ok, 'deco_gen waveband --layers 3 --haze 0.6 --add');
  const wd = JSON.parse(fs.readFileSync(path.join(TMP, 'deco/manifest.json'), 'utf8')).files.filter((f: any) => f.layer?.set === 'wd');
  ok(wd.length === 3 && wd.every((f: any) => f.pixels[0] <= 2048 && f.layer.tileWidthPx % f.layer.loopPx === 0) && wd[0].layer.haze > wd[1].layer.haze && !wd[2].layer.haze,
    `waveband: widths ${wd.map((f: any) => f.pixels[0]).join(',')} ≤ 2048 (whole periods), haze back > mid, front none`);
  const wdl = batch(lv, [{ op: 'add', beat: 60, what: 'waveLayers', params: { tag: 'deco_wd', beats: 8 } },
    { op: 'add', beat: 70, what: 'waveLayers', params: { preset: 'depth', tag: 'deco_wd', beats: 8, repeatTag: 'w2' } },
    { op: 'add', beat: 80, what: 'waveLayers', params: { preset: 'depth', tag: 'deco_wd', beats: 8, repeatTag: 'w3', stagger: 0 } }]);
  const ent0 = wdl.ops?.[0].preview.filter((e: any) => e.ease === 'OutCubic') ?? [], ent = wdl.ops?.[1].preview.filter((e: any) => e.ease === 'OutCubic') ?? [], ent3 = wdl.ops?.[2].preview.filter((e: any) => e.ease === 'OutCubic') ?? [];
  ok(wdl.validate?.errors === 0 && ent0.length === 0, 'waveLayers neutral default: no enter');
  ok(ent.length === 3 && ent[0].tag === 'deco_wd_1' && ent[1].angleOffset - ent[0].angleOffset === 45, 'waveLayers preset depth: enter, back layer first, 0.5 정규화 박 stagger (45°)');
  ok(ent3.length === 3 && ent3.every((e: any) => e.angleOffset === 0), 'waveLayers preset depth + stagger 0: given arg wins');

  // ---- saved: state_at follows the loop (x returns to +half after one loop), pieces off-screen after the split
  const sv = batch(lv, [{ op: 'add', beat: 4, what: 'bgSplit', params: { gap: 0, beats: 1.5, ease: 'InOutQuart', stagger: 0, tag: 'deco_split_radial', bg: 'ffffff' } },
    { op: 'add', beat: 40, what: 'waveLayers', params: { tag: 'deco_waves', beats: 16 } }], false);
  ok(sv.saved, 'saved bgSplit + waveLayers');
  const at = (b: number) => J('state_at', lv, '--beat', String(b));
  const deco = (s: any, tag: string) => (s.decorations?.list || []).find((d: any) => String(d.tag).split(' ').includes(tag));
  const s0 = at(3), s1 = at(6.7);   // split at 6 (4 정규화 박 = 2 beats), hidden from 6.75
  const p0 = deco(s0, 'deco_split_radial_1'), p1 = deco(s1, 'deco_split_radial_1');
  ok(p0 && p1 && near(p0.position[0], radial[0].piece.center[0]) && Math.hypot(p1.position[0] - p0.position[0], p1.position[1] - p0.position[1]) > 15 && s1.background?.color?.startsWith('ffffff'),
    `state_at: piece 1 in place at beat 3, pushed ${p1 ? Math.hypot(p1.position[0] - p0.position[0], p1.position[1] - p0.position[1]).toFixed(1) : '?'} units by beat 6.7, background white`);
  const front = waves[3], T = front.layer.loopCam * 8 / (20 * front.layer.speed) * 0.5;
  const a = deco(at(40 + 0.001), 'deco_waves_4'), b = deco(at(40 + T + 0.001), 'deco_waves_4'), c = deco(at(40 + T / 2), 'deco_waves_4');
  ok(a && b && c && near(a.position[0], b.position[0], 0.02) && near(c.position[0], front.layer.center[0], 0.02) && near(a.position[0] - front.layer.center[0], front.layer.loopCam / 2, 0.02),
    `state_at: front layer x ${a?.position[0]} → ${c?.position[0]} (half loop) → ${b?.position[0]} after one loop (seamless)`);
  const lag = J('lag', lv);
  console.log(`     lag (both saved): ${JSON.stringify(lag).slice(0, 300)}`);
} finally {
  if (!process.env.KEEP) fs.rmSync(TMP, { recursive: true, force: true });   // KEEP=1: leave work/_flat_test for a look
}
console.log(fail ? `\n${fail} FAIL` : '\nall ok');
process.exitCode = fail ? 1 : 0;
