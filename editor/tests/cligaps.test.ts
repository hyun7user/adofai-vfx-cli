// Tests for the CLI gaps found by the kinetic-test demo (work/kinetic-test/REPORT.md), run through the real CLI.
//   node editor/tests/cligaps.test.ts            (src: cli/vfx.ts)   VFX=dist node … (built dist/vfx.mjs)
// G2  vfx new: a minimal straight level (create, dry run, refuse to overwrite, --force with backup + history, song, 0 errors)
// G10 vfx apply making a new level refuses validation errors unless --force (missing images / song are only listed)
// G9  new warnings are listed (validate.newWarnings with the op in a batch, a few text lines); deco add --dry-run preview
// G4  deco add: size (screen %) -> scale from the image size and settings.zoom; an explicit scale is kept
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
const readLevel = (f: string) => JSON.parse(fs.readFileSync(f, 'utf8').replace(/^﻿/, ''));

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vfxcligaps-'));
const png = (file: string, w: number, h: number) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, encodePng(w, h, new Uint8Array(w * h * 4).fill(255))); };
try {
  // ---- G2 vfx new
  const L = path.join(tmp, 'new', 'level.adofai');
  const dry = J('new', L, '--floors', '32', '--bpm', '140', '--dry-run');
  ok(dry.ok && dry.saved === false && !fs.existsSync(L), 'G2 new --dry-run: ok, nothing written');
  const mk = J('new', L, '--floors', '32', '--bpm', '140', '--zoom', '150');
  const lv = readLevel(L);
  ok(mk.ok && mk.saved && mk.created && lv.angleData.length === 32 && lv.angleData.every((a: number) => a === 0) && lv.settings.bpm === 140 && lv.settings.zoom === 150 &&
    lv.settings.songFilename === '' && lv.settings.version === 19 && lv.actions.length === 0 && lv.decorations.length === 0, 'G2 new: 32 x 0° angleData, v19 settings, bpm 140, zoom 150, no song, no events');
  const v = J('validate', L);
  ok(v.errors === 0 && v.warnings === 0, `G2 new: validates with 0 errors / 0 warnings (got ${v.errors}/${v.warnings})`);
  ok(fs.readFileSync(L)[0] === 0xef, 'G2 new: written with a UTF-8 BOM like the game');
  const before = fs.readFileSync(L);
  const again = run('new', L, '--floors', '8', '--bpm', '100');
  ok(again.status === 2 && /이미 있습니다/.test(again.stderr) && Buffer.compare(before, fs.readFileSync(L)) === 0, 'G2 new: refuses to overwrite an existing level');
  png(path.join(tmp, 'new', 'song.wav'), 1, 1);   // any file: validation only checks that the song file exists
  const forced = J('new', L, '--floors', '8', '--bpm', '100', '--angle', '90', '--song', 'song.wav', '--offset', '-50', '--force');
  const lv2 = readLevel(L), hist = J('history', L);
  ok(forced.ok && forced.saved && !forced.created && forced.backups.length === 1 && lv2.angleData.length === 8 && lv2.angleData[0] === 90 &&
    lv2.settings.songFilename === 'song.wav' && lv2.settings.offset === -50 && hist.entries.length === 2, 'G2 new --force: overwritten (angle 90, song, offset -50), backup kept, 2 history entries');
  ok(J('validate', L).errors === 0, 'G2 new with --song (file in the folder): 0 errors');
  J('undo', L);
  ok(readLevel(L).angleData.length === 32, 'G2 undo after new --force restores the first level');
  const missingSong = J('new', path.join(tmp, 'new2', 'level.adofai'), '--floors', '4', '--bpm', '120', '--song', 'nope.wav');
  ok(missingSong.saved && JSON.stringify(missingSong.validate.missingFiles) === '["nope.wav"]', 'G2 new: a song not in the folder yet is listed (missingFiles), not refused');
  ok(run('new', path.join(tmp, 'x', 'level.adofai'), '--floors', '4').status === 2 && run('new', path.join(tmp, 'x', 'level.txt'), '--floors', '4', '--bpm', '1').status === 2 &&
    run('new', path.join(tmp, 'x', 'level.adofai'), '--floors', '4', '--bpm', '120', '--song', '../out.wav').status === 2, 'G2 new: missing --bpm, a non-.adofai name, a song outside the folder are refused');
  ok(/new\?/.test(run('nwe', L).stderr), 'G2 a typo of "new" is suggested');

  // ---- G10 apply into a new level refuses validation errors
  const sb = path.join(tmp, 'bad-sb.json');
  fs.writeFileSync(sb, JSON.stringify({ schema: 'ai16-storyboard/1', meta: { bpm: 120, floors: 16, offsetMs: 0, reelBeatOfFloor1: 0, settings: { songFilename: '' } }, palette: {}, assets: [], decorations: [],
    timeline: [{ at: [40, 0], do: 'raw', event: { eventType: 'MoveCamera', duration: 1, zoom: 100, ease: 'Linear' } }] }));
  const AL = path.join(tmp, 'apply', 'level.adofai');
  const ad = run('apply', AL, sb, '--dry-run', '--json'), adj = JSON.parse(ad.stdout);
  ok(ad.status === 1 && adj.ok === false && adj.validate.blocking.some((x: any) => /out of range/.test(x.message)) && !fs.existsSync(AL), 'G10 apply --dry-run of a new level with an error: ok:false, code 1, validate.blocking');
  const ar = run('apply', AL, sb, '--json'), arj = JSON.parse(ar.stdout);
  ok(ar.status === 1 && arj.saved === false && !fs.existsSync(AL), 'G10 apply: the new level is not written');
  const af = J('apply', AL, sb, '--force');
  ok(af.saved && fs.existsSync(AL), 'G10 apply --force: written anyway');
  const an = run('apply', AL, sb, '--new', '--json');
  ok(an.status === 1 && JSON.parse(an.stdout).saved === false, 'G10 apply --new over an existing level: refused too');

  // ---- G4 deco add size / scale, G9 preview
  const D = path.join(tmp, 'deco', 'level.adofai');
  J('new', D, '--floors', '32', '--bpm', '120', '--zoom', '150');
  png(path.join(tmp, 'deco', 'sq.png'), 64, 32);
  const pv = J('deco', 'add', D, JSON.stringify({ image: 'sq.png', tag: 'a', size: 10 }), '--dry-run');
  // 10 × 1920/64 × 2.79 × 150/300 = 418.5
  ok(pv.ok && pv.saved === false && pv.preview?.[0]?.decorationImage === 'sq.png' && JSON.stringify(pv.preview[0].scale) === '[418.5,418.5]', `G4 size 10 on a 64 px image at zoom 150 -> scale 418.5 (got ${JSON.stringify(pv.preview?.[0]?.scale)}); G9 dry-run preview`);
  const pv2 = J('deco', 'add', D, JSON.stringify({ image: 'sq.png', tag: 'a', size: [10, 20] }), '--dry-run');
  ok(JSON.stringify(pv2.preview[0].scale) === '[418.5,941.625]', 'G4 size [10, 20]: height % of the screen height (20 × 1080/32 × 2.79 × 0.5)');
  const txt = run('deco', 'add', D, JSON.stringify({ image: 'sq.png', tag: 'a', u: 50 }), '--dry-run').stdout;
  ok(/^\{"floor":0,"eventType":"AddDecoration".*"scale":\[139\.5,139\.5\]/m.test(txt), 'G9 deco add --dry-run text: a compact JSON line of the final fields (u 50 -> 139.5)');
  const sc = J('deco', 'add', D, JSON.stringify({ image: 'sq.png', tag: 'b', scale: [40, 20] }));
  ok(sc.saved && JSON.stringify(readLevel(D).decorations[0].scale) === '[40,20]', 'G4 explicit scale (no u/size) is kept');
  ok(run('deco', 'add', D, JSON.stringify({ image: 'sq.png', u: 10, size: 5 })).status === 2, 'G4 u and size together are refused');
  ok(/size/.test(run('deco', 'add', D, JSON.stringify({ image: 'none.png', size: 5 }), '--force').stderr), 'G4 size with a missing image: Korean error');
  const bdry = J('batch', D, JSON.stringify([{ op: 'deco', action: 'add', deco: { image: 'sq.png', tag: 'c', size: 5 } }]), '--dry-run');
  ok(bdry.ok && bdry.ops[0].preview?.[0]?.tag === 'c' && bdry.ops[0].preview[0].scale[0] === 209.25, 'G9 batch deco add --dry-run: ops[0].preview with the final fields');

  // ---- G9 new warnings in batch output
  const ops = [{ op: 'add', beat: 2, what: 'MoveCamera', params: { zoom: 150, duration: 1, ease: 'Linear' } },
    ...['Grayscale', 'Sepia', 'Invert', 'Blur'].map((f, k) => ({ op: 'add', beat: 4 + k, what: 'SetFilter', params: { filter: f, enabled: true } }))];
  const bw = J('batch', D, JSON.stringify(ops), '--dry-run');
  const nw = bw.validate.newWarnings || [];
  ok(nw.length === 4 && nw.every((x: any, k: number) => /still on at the level end/.test(x.message) && x.op === k + 1 && /^e\w+ /.test(x.where)), `G9 batch: validate.newWarnings lists the 4 new warnings with their op (got ${JSON.stringify(nw.map((x: any) => x.op))})`);
  const bt = run('batch', D, JSON.stringify(ops), '--dry-run').stdout;
  ok(/새 경고 4개:/.test(bt) && /WARN e\w+ f5@0 SetFilter: SetFilter Grayscale still on .*\(op 1\)/.test(bt) && /… 외 1개/.test(bt), 'G9 batch text: "새 경고 4개" and the first 3 lines');
  const quiet = J('add', D, '--beat', '2', 'MoveCamera', JSON.stringify({ zoom: 150, duration: 1, ease: 'Linear' }), '--dry-run');
  ok(quiet.ok && !('newWarnings' in quiet.validate), 'G9 an edit without new warnings has no newWarnings field (output unchanged)');
  const one = J('add', D, '--beat', '4', 'SetFilter', JSON.stringify({ filter: 'Grayscale', enabled: true }), '--dry-run');
  ok(one.validate.newWarnings?.length === 1 && one.validate.newWarnings[0].op === undefined, 'G9 add: newWarnings without op (single command)');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log(fail ? `${fail} failed` : 'all passed');
process.exit(fail ? 1 : 0);
