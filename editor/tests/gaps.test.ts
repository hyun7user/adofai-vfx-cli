// Tests for the gaps found by the kinetic-test demo (work/kinetic-test/REPORT.md), run through the real CLI.
//   node editor/tests/gaps.test.ts            (src: cli/vfx.ts)   VFX=dist node … (built dist/vfx.mjs)
// G1  a level without a song validates (INFO, not ERROR)
// G6  a MoveDecorations with only some of its fields is INFO, not WARN
// G8  RecolorTrack / MoveTrack tile ranges outside the level are a WARN
// G14 Camera / CameraAspect decorations: MoveDecorations positionOffset moves 1.5x (state_at position)
// G15 lag: images in side folders (captures/, _vfxedit_backup/) are not "unused level images"
// G16 a SetFilter name the level DB never saw but the game has (NightVision …) is a WARN; an unknown name stays an ERROR
// G17 the same for the game event list (core/gameevents.ts): game-only events / fields / enum values are a WARN, the rest an ERROR
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { encodePng } from '../cli/png.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ED = path.resolve(HERE, '..');
const BIN = process.env.VFX === 'dist' ? path.join(ED, 'dist/vfx.mjs') : path.join(ED, 'cli/vfx.ts');
let fail = 0;
const ok = (c: boolean, msg: string) => { console.log((c ? 'ok   ' : 'FAIL ') + msg); if (!c) fail++; };
const run = (...args: string[]) => spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8', maxBuffer: 1 << 26 });
const J = (...args: string[]) => { const r = run(...args, '--json'); try { return JSON.parse(r.stdout); } catch { throw new Error(`not JSON from ${args.join(' ')}: ${r.stdout}${r.stderr}`); } };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vfxgaps-'));
const png = (file: string, w = 8, h = 8) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, encodePng(w, h, new Uint8Array(w * h * 4).fill(255))); };
try {
  // an empty straight level with no song, made the way the demo made it (vfx apply with an empty storyboard)
  const dir = path.join(tmp, 'lvl'); fs.mkdirSync(dir);
  const sb = path.join(tmp, 'sb.json');
  fs.writeFileSync(sb, JSON.stringify({ schema: 'ai16-storyboard/1', meta: { bpm: 120, floors: 16, offsetMs: 0, reelBeatOfFloor1: 0, settings: { songFilename: '' } }, palette: {}, assets: [], decorations: [], timeline: [] }));
  const L = path.join(dir, 'level.adofai');
  ok(J('apply', L, sb).saved, 'apply: empty 16-tile level without a song');
  png(path.join(dir, 'sq.png'));

  // G1
  const v0 = J('validate', L, '--info');
  ok(v0.errors === 0 && v0.items.some((x: any) => x.severity === 'INFO' && /no song file/.test(x.message)), 'G1: songFilename "" is INFO "no song file", 0 errors');
  const vs = J('settings', L, 'songFilename=missing.wav', '--force');
  ok(vs.validate.errors === 1, 'G1: a song file that is named but missing is still an ERROR');
  J('undo', L);

  // G6: a MoveDecorations with a subset of its fields
  const deco = J('deco', 'add', L, JSON.stringify({ image: 'sq.png', tag: 'c', u: 30, relativeTo: 'Camera', position: [1, 2], visible: true }));
  ok(deco.saved, 'deco add (Camera)');
  const md = J('add', L, '--beat', '2', 'MoveDecorations', JSON.stringify({ tag: 'c', duration: 0, ease: 'Linear', visible: true, scale: [50, 50], rotationOffset: 0 }));
  ok(md.saved && md.validate.warnings === 0, `G6: partial MoveDecorations adds no warning (warnings ${md.validate.warnings})`);
  const v1 = J('validate', L, '--info');
  ok(v1.warnings === 0 && !v1.items.some((x: any) => x.severity !== 'INFO' && /MoveDecorations/.test(x.where)), 'G6: no WARN for the partial MoveDecorations (at most INFO)');

  ok(J('add', L, '--beat', '2', 'MoveDecorations', JSON.stringify({ tag: 'c', duration: 0, positionOffset: [2, 0], ease: 'Linear' })).saved, 'positionOffset 2 on the Camera decoration');
  // G14: state_at reports the game position (offset 2 on a Camera decoration = 3 position units)
  const s1 = J('state_at', L, '--beat', '3', '--only', 'decorations');
  const c = (s1.decorations?.list || s1.decorations || []).find((d: any) => d.tag === 'c');
  ok(!!c && c.position[0] === 4 && c.position[1] === 2, `G14: Camera deco position 1 + 1.5 x offset 2 = 4 (got ${JSON.stringify(c?.position)})`);

  // G8: tile ranges
  const r1 = J('add', L, '--beat', '10', 'recolorRange', JSON.stringify({ range: [0, 20], color: 'ff0000', style: 'Standard' }));
  ok(r1.saved && r1.validate.warnings === 1, `G8: recolorRange past the last tile is a new WARN (warnings ${r1.validate.warnings})`);
  const v2 = J('validate', L);
  ok(v2.items.some((x: any) => x.severity === 'WARN' && /endTile \[20, 'ThisTile'\] = tile 31, outside the level 0\.\.16/.test(x.message)), 'G8: the warning names the tile the range resolves to');
  J('undo', L);
  const r2 = J('add', L, '--beat', '2', 'MoveTrack', JSON.stringify({ startTile: [1, 'ThisTile'], endTile: [4, 'ThisTile'], gapLength: 0, duration: 0, positionOffset: [0, 1], ease: 'Linear' }));
  ok(r2.saved && r2.validate.warnings === 0, 'G8: a range inside the level adds no warning');

  // G15: side-folder images are not unused level images
  png(path.join(dir, 'spare.png'));
  png(path.join(dir, 'captures', 'shot.png'));
  png(path.join(dir, '_vfxedit_backup', 'old.png'));
  png(path.join(dir, 'img', 'used.png')); png(path.join(dir, 'img', 'unused.png'));
  ok(J('deco', 'add', L, JSON.stringify({ image: 'img/used.png', tag: 'u', u: 10 })).saved, 'deco add with an image in img/');
  const lag = J('lag', L);
  ok(JSON.stringify([...lag.unusedFiles].sort()) === JSON.stringify(['img/unused.png', 'spare.png']), `G15: unused = top-level and asset-folder files only (got ${JSON.stringify(lag.unusedFiles)})`);
  { // G16 game filters the reference never saw
    const F = path.join(tmp, 'g16', 'level.adofai');
    J('new', F, '--floors', '20', '--bpm', '120');
    const try_ = (name: string) => {
      const o = path.join(tmp, 'g16', 'o.json');
      fs.writeFileSync(o, JSON.stringify([{ op: 'add', beat: 2, what: 'SetFilter', params: { filter: name, enabled: true, intensity: 50, duration: 0, ease: 'Linear', disableOthers: false } }]));
      return J('batch', F, '@' + o, '--dry-run');
    };
    const rare = ['NightVision', 'SuperDot', 'Handheld', 'Tunnel', 'Weird3D', 'Petals'].map((n) => [n, try_(n)] as const);
    ok(rare.every(([n, r]) => r.ok && !(r.validate?.newErrors ?? []).length && (r.validate?.newWarnings ?? []).some((w: any) => w.message.includes(n) && /game filter/.test(w.message))),
      'G16: NightVision · SuperDot · Handheld · Tunnel · Weird3D · Petals are accepted with a "game filter" warning');
    const bad = try_('Bogus');
    ok(!bad.ok && (bad.validate?.newErrors ?? []).some((e: any) => /Bogus/.test(e.message)), 'G16: an unknown filter name is still refused');
  }
  { // G17 the game's own event list (core/gameevents.ts): events / fields / enum values no reference level used
    const F = path.join(tmp, 'g17', 'level.adofai');
    J('new', F, '--floors', '20', '--bpm', '120');
    // events the writer cannot make (no defaults for them) go into the test level as plain JSON
    const put = (acts: any[]) => {
      const t = fs.readFileSync(F, 'utf8'), bom = t.charCodeAt(0) === 0xfeff, d = JSON.parse(bom ? t.slice(1) : t);
      d.actions = acts; fs.writeFileSync(F, (bom ? '﻿' : '') + JSON.stringify(d, null, 1));
    };
    const items = () => J('validate', F).items as any[];
    const game = /not seen in real levels.*but the game knows it \(game [\d.]+ event list\): check it in the game/;
    put([{ floor: 2, eventType: 'Checkpoint', tileOffset: 0 }, { floor: 3, eventType: 'KillPlayer', playAnimation: true, failMessage: '' }]);
    let it = items();
    ok(!it.some((x) => x.severity === 'ERROR') && it.filter((x) => x.severity === 'WARN' && game.test(x.message)).length === 2,
      'G17: Checkpoint · KillPlayer (game events no level used) are a WARN "the game knows it", not an ERROR');
    put([{ floor: 2, eventType: 'NoSuchEvent' }, { floor: 3, eventType: 'Checkpoint', tileOffset: 'x', bogus: 1 }]);
    it = items();
    ok(it.some((x) => x.severity === 'ERROR' && /unknown eventType 'NoSuchEvent'/.test(x.message)), 'G17: an event the game does not know is still an ERROR');
    ok(it.some((x) => x.severity === 'ERROR' && /bogus is not a field of Checkpoint in the game/.test(x.message))
      && it.some((x) => x.severity === 'ERROR' && /tileOffset has type str; the game's Checkpoint.tileOffset is Int/.test(x.message)),
      'G17: a game event is checked against the game list (unknown field, wrong type → ERROR)');
    put([]);
    const hs = J('add', F, '--beat', '2', 'SetHitsound', JSON.stringify({ hitsound: 'Hammer' }));
    ok(hs.saved && hs.validate.errors === 0 && (hs.validate.newWarnings ?? []).some((w: any) => /hitsound='Hammer'/.test(w.message) && game.test(w.message)),
      'G17: hitsound Hammer (an enum value only the game list has) is added with a WARN');
    const hb = J('add', F, '--beat', '3', 'SetHitsound', JSON.stringify({ hitsound: 'NotASound' }));
    ok(!hb.saved && (hb.validate?.newErrors ?? []).some((e: any) => /NotASound/.test(e.message)), 'G17: an enum value the game does not know is still refused');
    // a field only the game list has, on a full RecolorTrack (vfx add needs --force for such a field: it is not in the
    // reference key sets the writer fills from)
    put([{ floor: 4, eventType: 'RecolorTrack', startTile: [0, 'ThisTile'], endTile: [0, 'ThisTile'], gapLength: 0, duration: 0, trackColorType: 'Single',
      trackColor: 'ffffff', secondaryTrackColor: 'ffffff', trackColorAnimDuration: 2, trackColorPulse: 'None', trackPulseLength: 10, trackStyle: 'Standard',
      trackGlowIntensity: 100, angleOffset: 0, ease: 'Linear', eventTag: '', trackTextureScale: 2 }]);
    it = items();
    ok(!it.some((x) => x.severity === 'ERROR') && it.some((x) => x.severity === 'WARN' && /field 'trackTextureScale'/.test(x.message) && game.test(x.message)),
      'G17: a field only the game list has (RecolorTrack trackTextureScale) is a WARN, the rest of the key set checks as before');
    put([{ ...JSON.parse(JSON.stringify({ floor: 4, eventType: 'RecolorTrack', startTile: [0, 'ThisTile'], endTile: [0, 'ThisTile'], gapLength: 0, duration: 0, trackColorType: 'Single',
      trackColor: 'ffffff', secondaryTrackColor: 'ffffff', trackColorAnimDuration: 2, trackColorPulse: 'None', trackPulseLength: 10, trackStyle: 'Standard',
      trackGlowIntensity: 100, angleOffset: 0, ease: 'Linear', eventTag: '' })), trackTextureScale: 'big' }]);
    ok(items().some((x) => x.severity === 'ERROR' && /trackTextureScale has type str; the game's RecolorTrack.trackTextureScale is Float/.test(x.message)),
      'G17: a game-only field with the wrong type is an ERROR');
    const tf = run('add', F, '--beat', '4', 'RecolorTrack', JSON.stringify({ trackTextureScale: 2 }), '--dry-run');
    ok(tf.status !== 0 && /trackTextureScale/.test(tf.stdout + tf.stderr), 'G17: vfx add asks for --force before writing a game-only field');
    put([]);
    const cp = run('add', F, '--beat', '5', 'Checkpoint', '{}', '--force');
    ok(cp.status !== 0 && /Checkpoint/.test(cp.stdout + cp.stderr), 'G17: vfx add refuses a game-only event (no field defaults for it), even with --force');
  }
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log(fail ? `${fail} failed` : 'all passed');
process.exit(fail ? 1 : 0);
