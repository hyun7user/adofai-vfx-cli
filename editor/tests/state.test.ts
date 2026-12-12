// Tests for the shared level state (src/core/state.ts, LevelState) and `vfx state_at` (src/core/stateat.ts, cli/vfx.ts).
//   node editor/tests/state.test.ts
// 1) core LevelState (no DOM at all) gives the frame-state digests recorded from the original web preview
//    (synthetic level and vfx16; tests/previewsnap.ts samples the frames)
// 2) synthetic level (tests/statelevel.ts): filter on / off, Flash running / ended, camera relativeTo Tile and the
//    value halfway through an ease, decorations hidden and shown again, source ids == vfx show ids, time forms, errors
// 3) optional, VFX_REAL_LEVEL_DIR set: a copy of that level folder (removed at the end): SetFilter / Bloom / CustomBackground
//    switch on at their event, with that event's id
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { AdofaiDoc } from '../src/core/doc.ts';
import { floorTimes, beatToSec } from '../src/core/timing.ts';
import { LevelState } from '../src/core/state.ts';
import { stateLevel, stateLevelText } from './statelevel.ts';
import { runVfx } from '../cli/vfx.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ED = path.resolve(HERE, '..'), STUDY = path.resolve(ED, '..');
const VFX16 = path.join(STUDY, 'gen/out/vfx16/level.adofai');
const ROOT = path.join(STUDY, 'work', '_s2test');
let failN = 0;
const ok = (c: boolean, msg: string, detail?: any) => { console.log((c ? 'ok   ' : 'FAIL ') + msg + (!c && detail !== undefined ? ` — ${JSON.stringify(detail).slice(0, 300)}` : '')); if (!c) failN++; };
const near = (a: number, b: number, e = 1e-3) => Math.abs(a - b) <= e;
const J = async (...args: string[]) => {
  const r = await runVfx([...args, '--json'], { cwd: ED });
  try { return { code: r.code, ...JSON.parse(r.out) }; } catch { throw new Error(`not JSON from ${args.join(' ')}: ${r.out}${r.err}`); }
};

fs.rmSync(ROOT, { recursive: true, force: true });
fs.mkdirSync(ROOT, { recursive: true });
try {
  // ---------------------------------------------------------------- 1. preview unchanged by the move to core
  {
    // core first, before anything defines `document`: LevelState must not need the DOM
    const levelOf = (text: string) => { const doc = new AdofaiDoc(text); return { doc, ft: floorTimes(doc.angleData, doc.settings, doc.actions) }; };
    const snap = await import('./previewsnap.ts');
    ok(typeof (globalThis as any).document === 'undefined', '1 no DOM loaded before the core check');
    const coreFrames = (text: string) => { const S = new LevelState(levelOf(text)); S.rebuild(); return snap.sampleTimes(S.app.ft).map((t: number) => snap.frameState(S, t)); };
    const c16 = coreFrames(fs.readFileSync(VFX16, 'utf8')), cSyn = coreFrames(stateLevelText());
    ok(typeof (globalThis as any).document === 'undefined', '1 core LevelState ran without a DOM');
    // digests of the old preview's frames (recorded with src/ui/preview.ts before the refactor, same sample times);
    // if the preview is changed on purpose, re-record with: node tests/previewsnap.ts LEVEL out.json && sha1sum out.json
    const GOLD: Record<string, string> = { synth: '5eb209cb7ec23e6924bc877afa951375a8517605', vfx16: 'b45eb1ad5ad633c0bf49b0db1dbc0e7efcde28f3' };
    const sha = (x: any) => crypto.createHash('sha1').update(JSON.stringify(x)).digest('hex');
    // the web preview (src/ui) is not in this repository: core frames must still give the recorded digests
    ok(sha(cSyn) === GOLD.synth, `1 core frames of the synthetic level == recorded digest (${cSyn.length} frames)`, sha(cSyn));
    ok(sha(c16) === GOLD.vfx16, `1 core frames of vfx16 == recorded digest (${c16.length} frames)`, sha(c16));
  }

  // ---------------------------------------------------------------- 2. synthetic level
  {
    const dir = path.join(ROOT, 'synth'); fs.mkdirSync(dir);
    const lv = path.join(dir, 'level.adofai');
    fs.writeFileSync(lv, stateLevelText());
    const show = (await J('show', lv, '--all')).events as any[];
    const idOf = (type: string, k = 0) => show.filter((e) => e.eventType === type)[k]?.id;
    const at = (b: number, ...more: string[]) => J('state_at', lv, '--beat', String(b), ...more);
    // 120 BPM, one beat per tile: beat b = floor b + 1
    const s15 = await at(1.5), s45 = await at(4.5), s50 = await at(5), s65 = await at(6.5), s100 = await at(10);
    const gray = (s: any) => s.filters.find((f: any) => f.name === 'Grayscale');
    ok(gray(s15)?.intensity === 100 && gray(s15).ids[0] === idOf('SetFilter', 0), '2 Grayscale on at beat 1.5, id = the SetFilter that turned it on', s15.filters);
    ok(!gray(s50) && !gray(await at(0.5)), '2 Grayscale off before its event and after the SetFilter enabled=false');
    ok(s15.bloom.on && s15.bloom.threshold === 50 && s15.bloom.ids[0] === idOf('Bloom'), '2 Bloom on with threshold 50, its id');
    const s30 = await at(3);
    const fl = (s: any) => s.flash.find((f: any) => f.plane === 'Foreground');
    ok(fl(s30)?.running && near(fl(s30).opacity, 50) && fl(s30).ids[0] === idOf('Flash'), '2 Flash running halfway (opacity 50%) at beat 3', fl(s30));
    ok(fl(s50) && !fl(s50).running && fl(s50).opacity === 0, '2 Flash ended (opacity 0) at beat 5');
    ok(s30.active.some((a: any) => a.eventType === 'Flash' && near(a.progress, 0.5)) && !s50.active.some((a: any) => a.eventType === 'Flash'), '2 Flash in the running events at beat 3, not at 5');
    // MoveCamera beat 3 -> 5: relativeTo Tile (floor 4 = x 4) + [2, 0], zoom 100 -> 200, Linear
    const c40 = (await at(4)).camera;
    ok(c40.relativeTo === 'Tile' && !c40.following && near(c40.zoom, 150) && c40.moving.includes('zoom') && c40.ids.zoom[0] === idOf('MoveCamera', 0), '2 camera halfway: relativeTo Tile, zoom 150 (Linear 100 -> 200), moving', c40);
    ok(near(s50.camera.x, 6) && near(s50.camera.y, 0) && s50.camera.zoom === 200 && !s50.camera.moving.length, '2 camera at the end: tile 4 + 2 = x 6, zoom 200, not moving', s50.camera);
    ok(s100.camera.relativeTo === 'Player' && s100.camera.following && s100.camera.ids.position.at(-1) === idOf('MoveCamera', 1), '2 camera back to Player (follows the planet) after beat 8');
    // decorations: tag a hidden at beat 4 (floor 5), shown again at beat 6 moving +2 x and to 50% opacity over 2 beats
    const deco = (s: any) => s.decorations.list.find((d: any) => d.tag === 'a');
    const decoIds = (await J('deco', 'list', lv)).decorations.map((d: any) => d.id);
    ok(!deco(s45) && s45.decorations.visible === 1 && s45.decorations.hidden === 1, '2 deco a hidden at beat 4.5 (visible=false)');
    const h45 = await at(4.5, '--all');
    ok(deco(h45)?.visible === false && deco(h45).why === 'visible=false', '2 --all lists the hidden deco with the reason');
    const d65 = deco(s65);
    ok(d65 && d65.moving && near(d65.position[0], 0.5) && near(d65.opacity, 87.5) && d65.id === decoIds[0], '2 deco a shown again at beat 6.5, a quarter of the way: x 0.5, opacity 87.5, deco id', d65);
    ok(JSON.stringify(d65.ids) === JSON.stringify([idOf('MoveDecorations', 0), idOf('MoveDecorations', 1)]), '2 deco source ids: hide then show event, newest last', d65.ids);
    ok(s50.background.color === 'ff0000' && s50.background.ids.color[0] === idOf('CustomBackground'), '2 background colour and its id');
    ok(s65.track.color === '00ff00' && s65.track.ids.recolorMove[0] === idOf('RecolorTrack') && s15.track.color === 'debb7b', '2 track colour before / after RecolorTrack');
    // every id in the reports is a vfx show id
    const all = new Set(show.map((e) => e.id));
    const used = [s15, s30, s45, s50, s65, s100].flatMap((s) => [...s.filters.flatMap((f: any) => f.ids), ...s.bloom.ids, ...s.flash.flatMap((f: any) => f.ids), ...Object.values(s.camera.ids).flat(), ...s.active.map((a: any) => a.id), ...s.decorations.list.flatMap((d: any) => d.ids)]);
    ok(used.length > 10 && used.every((x) => all.has(x)), `2 all ${used.length} source ids are vfx show ids`);
    // an ease: OutQuad halfway = 0.75 of the way (zoom 175)
    const L2 = stateLevel(); (L2.actions.find((a: any) => a.eventType === 'MoveCamera') as any).ease = 'OutQuad';
    const lv2 = path.join(dir, 'ease.adofai'); fs.writeFileSync(lv2, JSON.stringify(L2));
    const e40 = (await J('state_at', lv2, '--beat', '4', '--only', 'camera')).camera;
    ok(near(e40.zoom, 175), '2 OutQuad halfway: zoom 175', e40);
    // time forms: tile 5 @ 0 = beat 4 = editor second 2.0 (offset 0, 120 BPM)
    const t1 = await J('state_at', lv, '--tile', '5', '--only', 'camera'), t2 = await J('state_at', lv, '--sec', '2', '--only', 'cam'), t3 = await J('state_at', lv, '--tile', '4', '--angle', '180', '--only', 'camera');
    ok(t1.time.beat === 4 && t2.time.beat === 4 && t3.time.beat === 4 && near(t1.camera.zoom, t2.camera.zoom) && near(t1.camera.zoom, t3.camera.zoom), '2 --tile 5 = --sec 2 = --tile 4 --angle 180 = beat 4');
    ok(!t1.filters && !t1.decorations && t1.camera, '2 --only camera leaves the other sections out');
    const bad1 = await runVfx(['state_at', lv], { cwd: ED }), bad2 = await runVfx(['state_at', lv, '--beat', '1', '--sec', '1'], { cwd: ED }), bad3 = await runVfx(['state_at', lv, '--beat', '1', '--only', 'camra'], { cwd: ED });
    ok(bad1.code === 2 && /시점이 필요/.test(bad1.err) && bad2.code === 2 && bad3.code === 2 && /camera\?/.test(bad3.err), '2 errors: no time, two times, unknown --only (with a suggestion)', [bad1.err, bad3.err]);
    const txt = await runVfx(['state_at', lv, '--beat', '3'], { cwd: ED });
    ok(txt.code === 0 && /^시점: 박 3 /.test(txt.out) && /카메라: .*relativeTo Tile/.test(txt.out) && /Flash Foreground: 진행 중 50%/.test(txt.out) && /진행 중 이벤트 2:/.test(txt.out), '2 text output', txt.out);
    const al = await runVfx(['state-at', lv, '--beat', '3', '--json'], { cwd: ED });
    ok(al.code === 0 && JSON.parse(al.out).time.beat === 3, '2 state-at alias');
  }

  // ---------------------------------------------------------------- 2b. odd BPM / offset, rounded beats, track ranges
  {
    // bpm 137, offset 123 ms: beat -> seconds (offset + b * 60/bpm) and the summed tile table differ in the last bits.
    // A CustomBackground on every tile (beat b = floor b + 1) plus triplets (angleOffset 60 / 120 = beat + 1/3, 2/3) on
    // floors 3 and 300; every one of them must be in the report when asked by the beat or second vfx show prints
    // (rounded to 3 decimals: 2.333). RecolorTrack on tiles 0-2 (Start-relative) and 20-23 (ThisTile-relative).
    const N = 600, hex = (k: number) => k.toString(16).padStart(6, '0');
    const acts: any[] = [];
    for (let f = 1; f < N; f++) acts.push({ floor: f, eventType: 'CustomBackground', color: hex(f), bgImage: '', angleOffset: 0 });
    for (const f of [3, 300]) for (const ang of [60, 120]) acts.push({ floor: f, eventType: 'CustomBackground', color: hex(0x100000 + f * 1000 + ang), bgImage: '', angleOffset: ang });
    acts.push({ floor: 1, eventType: 'RecolorTrack', startTile: [0, 'Start'], endTile: [2, 'Start'], trackColorType: 'Single', trackColor: 'ff0000', duration: 0, angleOffset: 0 });
    acts.push({ floor: 20, eventType: 'RecolorTrack', startTile: [0, 'ThisTile'], endTile: [3, 'ThisTile'], trackColorType: 'Single', trackColor: '0000ff', duration: 0, angleOffset: 0 });
    const lv = path.join(ROOT, 'odd', 'level.adofai'); fs.mkdirSync(path.dirname(lv));
    fs.writeFileSync(lv, JSON.stringify({ angleData: Array(N).fill(0), settings: { version: 15, bpm: 137, offset: 123, pitch: 100, zoom: 100, relativeTo: 'Player', backgroundColor: '000000', trackColor: 'debb7b', songFilename: '' }, actions: acts, decorations: [] }));
    const show = ((await J('show', lv, '--all')).events as any[]);
    const bgs = show.filter((e) => e.eventType === 'CustomBackground');
    const miss: string[] = [];
    for (const e of bgs) for (const [k, v] of [['--beat', e.beat], ['--sec', e.sec]] as [string, number][]) {
      const s = await J('state_at', lv, k, String(v), '--only', 'background');
      if (s.background?.ids.color.at(-1) !== e.id || s.background.color !== e.event.color) miss.push(`${k} ${v} (${e.id})`);
    }
    ok(bgs.length === N - 1 + 4 && !miss.length, `2b bpm 137 / offset 123: all ${bgs.length} CustomBackgrounds found by vfx show's beat and second (triplets 2.333 included)`, miss.slice(0, 5));
    const b39 = await J('state_at', lv, '--beat', '39', '--only', 'background');
    ok(b39.time.floor === 40 && b39.time.angle === 0 && b39.background.color === hex(40), '2b --beat 39 = tile 40@0 with the beat-39 event applied', b39);
    const tri = bgs.find((e) => e.event.floor === 3 && e.event.angleOffset === 60);
    ok(tri && tri.beat === 2.333 && (await J('state_at', lv, '--beat', '2.333', '--only', 'background')).background.ids.color.at(-1) === tri.id, '2b triplet at beat 2.333 (as vfx show prints it)');
    const just = await J('state_at', lv, '--beat', '2.33', '--only', 'background');
    ok(just.background.color === hex(3), '2b 2.33 (0.003 beat before the triplet) does not snap to it');
    const rc = show.filter((e) => e.eventType === 'RecolorTrack');
    const t21 = await J('state_at', lv, '--tile', '21', '--only', 'track'), t1 = await J('state_at', lv, '--tile', '1', '--only', 'track'), t10 = await J('state_at', lv, '--tile', '22', '--angle', '10', '--only', 'track');
    ok(JSON.stringify(t21.track.ids.recolorMove) === JSON.stringify([rc[1].id]) && t21.track.color === '0000ff', '2b tile 21: only the RecolorTrack whose range (20-23, ThisTile) holds it', t21.track);
    ok(JSON.stringify(t1.track.ids.recolorMove) === JSON.stringify([rc[0].id]) && t1.track.color === 'ff0000', '2b tile 1: the Start-relative 0-2 RecolorTrack', t1.track);
    ok(t10.track.ids.recolorMove.length === 1 && (await J('state_at', lv, '--tile', '30', '--only', 'track')).track.ids.recolorMove.length === 0, '2b tile 30: no RecolorTrack source');
    const e1 = await runVfx(['state_at', lv, '--beat', '3', '--angle', '90'], { cwd: ED }), e2 = await runVfx(['state_at', lv, '--beat', '3', '--limit', 'x'], { cwd: ED }), e3 = await runVfx(['state_at', lv, '--beat', '3', '--limit', '-1'], { cwd: ED });
    ok(e1.code === 2 && /--angle/.test(e1.err) && e2.code === 2 && /--limit/.test(e2.err) && e3.code === 2, '2b errors: --angle without --tile, --limit not a number / negative', [e1.err, e2.err]);
  }

  // ---------------------------------------------------------------- 3. optional: a real level folder (VFX_REAL_LEVEL_DIR, copied; at least 1001 tiles)
  const SS = process.env.VFX_REAL_LEVEL_DIR || '';
  if (!SS || !fs.existsSync(SS)) console.log('note 3 no VFX_REAL_LEVEL_DIR: skipped');
  else {
    const dst = path.join(ROOT, 'real-level');
    fs.mkdirSync(dst);
    for (const f of fs.readdirSync(SS)) if (f.endsWith('.adofai') && f !== 'backup.adofai') fs.copyFileSync(path.join(SS, f), path.join(dst, f));
    const lv = path.join(dst, fs.readdirSync(dst).find((f) => f.endsWith('.adofai'))!);
    const ev = (await J('show', lv, '--all')).events as any[];
    for (const [type, test] of [
      ['SetFilter', (s: any, e: any) => s.filters.find((f: any) => f.name === e.event.filter)?.ids.includes(e.id)],
      ['Bloom', (s: any, e: any) => s.bloom.on === (e.event.enabled !== false) && s.bloom.ids.includes(e.id)],
      ['CustomBackground', (s: any, e: any) => s.background.ids.color.includes(e.id) || s.background.ids.image.includes(e.id)],
    ] as [string, (s: any, e: any) => boolean][]) {
      const e = ev.find((x) => x.eventType === type);
      if (!e) { console.log(`note 3 no ${type} in real level`); continue; }
      const after = await J('state_at', lv, '--beat', String(e.beat + 0.01)), before = await J('state_at', lv, '--beat', String(e.beat - 0.5));
      ok(test(after, e) && !test(before, e), `3 real level ${type} ${e.id} at beat ${e.beat}: on just after, not before`, { after: after.filters ?? after.bloom, before: before.filters ?? before.bloom });
    }
    const end = await J('state_at', lv, '--tile', '1000');
    ok(end.code === 0 && end.camera.following && end.decorations.total === 0 && /^[0-9a-f]{6}$/.test(end.track.color) && end.track.ids.colorTrack.length === 1, '3 real level tile 1000: camera follows the planet, track colour from a ColorTrack id', end.track);
    const ft = (() => { const d = new AdofaiDoc(fs.readFileSync(lv, 'utf8')); return floorTimes(d.angleData, d.settings, d.actions); })();
    ok(near(end.time.sec, ft.t[1000]) && near(beatToSec(ft, end.time.beat), ft.t[1000], 2e-3), '3 tile 1000 time = the tile table');
  }
} finally {
  fs.rmSync(ROOT, { recursive: true, force: true });
}
console.log(failN ? `${failN} FAILED` : 'all passed');
process.exit(failN ? 1 : 0);
