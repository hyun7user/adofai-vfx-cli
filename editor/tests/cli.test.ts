// Tests for the vfx command-line tool, run as a real subprocess on throw-away copies of vfx16.
//   node editor/tests/cli.test.ts            (src: cli/vfx.ts)   VFX=dist node … (built dist/vfx.mjs)
// 1) apply gen/storyboard.json to a new file == gen/out/vfx16/level.adofai (Python generator output)
// 2) add (macro + plain event) -> show -> set -> mv -> rm comes back byte for byte
// 3) guard rails: typo'd fields / names / options are refused with a suggestion; new validation errors
//    block the save unless --force; the first write leaves _vfxedit_backup/
// 3c/3d) settings and deco set: checked edits, timing warnings, unknown keys kept, diff, round trip
// 4) optimize --dry-run writes nothing; optimize for real gives the same numbers as the editor and a
//    level that still validates; the PNG codec round-trips every vfx16 image
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { decodePng, encodePng } from '../cli/png.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ED = path.resolve(HERE, '..'), STUDY = path.resolve(ED, '..');
const VFX16 = path.join(STUDY, 'gen/out/vfx16'), SB = path.join(STUDY, 'gen/storyboard.json');
const BIN = process.env.VFX === 'dist' ? path.join(ED, 'dist/vfx.mjs') : path.join(ED, 'cli/vfx.ts');
let fail = 0;
const ok = (c: boolean, msg: string) => { console.log((c ? 'ok   ' : 'FAIL ') + msg); if (!c) fail++; };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vfxcli-'));
const copy = (name: string) => {
  const d = path.join(tmp, name);
  fs.mkdirSync(d);
  for (const f of fs.readdirSync(VFX16)) if (f !== 'backup.adofai' && fs.statSync(path.join(VFX16, f)).isFile()) fs.copyFileSync(path.join(VFX16, f), path.join(d, f));
  return path.join(d, 'level.adofai');
};
const run = (...args: string[]) => spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8', maxBuffer: 1 << 26 });
const J = (...args: string[]) => { const r = run(...args, '--json'); try { return JSON.parse(r.stdout); } catch { throw new Error(`not JSON from ${args.join(' ')}: ${r.stdout}${r.stderr}`); } };
const same = (a: string, b: string) => Buffer.compare(fs.readFileSync(a), fs.readFileSync(b)) === 0;

try {
  // 1) apply -> identical to the Python generator
  const fresh = path.join(tmp, 'fresh', 'level.adofai');
  fs.mkdirSync(path.dirname(fresh));
  const ap = J('apply', fresh, SB);
  ok(ap.ok && ap.saved && same(fresh, path.join(VFX16, 'level.adofai')), `apply storyboard.json to a new file == Python build (${ap.events} events)`);

  // 2) round trip
  const lv = copy('rt'), orig = lv + '.orig';
  fs.copyFileSync(lv, orig);
  const a1 = J('add', lv, '--beat', '18', 'glitchBurst');
  const a2 = J('add', lv, '--beat', '7.5', 'MoveCamera', '{"zoom":150,"duration":0.5,"ease":"OutCubic"}');
  ok(a1.saved && a1.ids.length === 13 && a2.saved && a2.ids.length === 1, `add: glitchBurst -> ${a1.ids.length} events, MoveCamera -> ${a2.ids.length}`);
  const sh = J('show', lv, '--beats', '7.5-8', '--type', 'MoveCamera');
  const mine = sh.events.find((e: any) => e.id === a2.ids[0]);
  ok(!!mine && mine.beat === 7.5 && mine.floor === 8 && mine.angleOffset === 90 && mine.event.zoom === 150, 'show: added event at beat 7.5 = floor 8 @ 90°, same id');
  const st = J('set', lv, a2.ids[0], 'zoom=160', 'ease=OutBack');
  const mv = J('mv', lv, st.ids[0], '--by', '0.25');
  const back = J('mv', lv, mv.ids[0], '--by', '-0.25');
  const st2 = J('set', lv, back.ids[0], 'zoom=150', 'ease=OutCubic');
  ok(st2.ids[0] === a2.ids[0], 'set + mv there and back + set back: the original id returns');
  const rm = J('rm', lv, st2.ids[0], ...a1.ids);
  ok(rm.saved && rm.events[1] === 320, `rm ${1 + a1.ids.length} ids -> 320 events`);
  ok(same(lv, orig), 'add -> show -> set -> mv -> rm: byte-identical to the original');
  ok(fs.existsSync(path.join(path.dirname(lv), '_vfxedit_backup', 'level.adofai')) && same(path.join(path.dirname(lv), '_vfxedit_backup', 'level.adofai'), orig), 'first write kept the original in _vfxedit_backup/');
  ok(/차이 없음/.test(run('diff', orig, lv).stdout), 'diff: no difference after the round trip');

  // 3) guard rails
  const g1 = run('add', lv, '--beat', '3', 'MoveCamera', '{"zom":150}');
  ok(g1.status === 2 && /zom → zoom\?/.test(g1.stderr) && same(lv, orig), 'unknown field zom -> refused with "zoom?"');
  const g2 = run('add', lv, '--beat', '3', 'glichBurst');
  ok(g2.status === 2 && /glitchBurst\?/.test(g2.stderr), 'unknown macro glichBurst -> "glitchBurst?"');
  const g3 = run('show', lv, '--beets', '3');
  ok(g3.status === 2 && /--beats\?/.test(g3.stderr), 'unknown option --beets -> "--beats?"');
  const g4 = run('add', lv, '--beat', '3', 'show', '{"tags":["no_such_tag"]}');
  ok(g4.status === 1 && /tag 'no_such_tag' matches no decoration/.test(g4.stdout) && same(lv, orig), 'a new validation error blocks the save');
  const g5 = J('add', lv, '--beat', '3', 'show', '{"tags":["no_such_tag"]}', '--force');
  ok(g5.saved && g5.validate.newErrors.length === 1, '--force saves anyway and reports the new error');
  // what the file already has never blocks: real levels keep leftovers (tags whose decorations are gone)
  const vv = J('validate', lv);
  ok(vv.errors === 0 && vv.items.some((x: any) => x.severity === 'WARN' && /no_such_tag/.test(x.message)), 'a tag matching no decoration is a WARN in validate (the game ignores it)');
  const g6 = J('add', lv, '--beat', '5', 'MoveCamera', '{"zoom":290}');
  ok(g6.saved && g6.validate.warningsBefore >= 1 && !g6.validate.newErrors.length, 'with that leftover in the file, a normal add saves without --force');
  J('rm', lv, ...g6.ids);
  const dd = J('diff', orig, lv);
  ok(dd.added.length === 1 && dd.added[0].beat === 3 && dd.removed.length === 0, 'diff: one added event at beat 3');

  // 3b) mod events (PACL2): "needs mod" instead of "unknown eventType", stable --json fields for the MCP wrapper
  const ml = copy('mods');
  ok(fs.readFileSync(ml, 'utf8').includes('"requiredMods": []'), 'vfx16 has an empty requiredMods');
  const m0 = run('add', ml, '--beat', '3', 'Program', '{"code":"a = 1;"}');
  ok(m0.status === 2 && /script\?/.test(m0.stderr), 'PACL2 Program with a wrong field name (code) is refused with "script?"');
  const m1 = J('add', ml, '--beat', '3', 'Program', '{"script":"a = 1;"}');
  ok(m1.saved && m1.validate.errors === 0 && !m1.validate.newErrors.length && JSON.stringify(m1.requiredModsAdded) === '["PACL2"]' && /"requiredMods": \[\n      "PACL2"\n    \]/.test(fs.readFileSync(ml, 'utf8')), 'add a PACL2 Program event: saved, settings.requiredMods gets PACL2 automatically');
  // a level that uses PACL2 events without declaring it (as some old files do)
  fs.writeFileSync(ml, fs.readFileSync(ml, 'utf8').replace(/"requiredMods": \[\n      "PACL2"\n    \]/, '"requiredMods": []'));
  const mv1 = J('validate', ml);
  ok(mv1.errors === 0 && mv1.items.some((x: any) => x.severity === 'WARN' && /PACL2 mod event but settings.requiredMods/.test(x.message)), 'mod event without requiredMods -> WARN that requiredMods does not list PACL2');
  ok(JSON.stringify(mv1.requiredMods) === '[]' && JSON.stringify(mv1.modEvents) === '[{"eventType":"Program","mods":["PACL2"],"count":1,"declared":false}]' && JSON.stringify(mv1.undeclaredMods) === '["PACL2"]', 'validate --json: requiredMods [], modEvents [Program x1 undeclared], undeclaredMods [PACL2]');
  const mtxt = fs.readFileSync(ml, 'utf8');
  fs.writeFileSync(ml, mtxt.replace('"requiredMods": []', '"requiredMods": ["PACL2"]'));
  const mv2 = J('validate', ml, '--info');
  ok(mv2.errors === 0 && mv2.warnings === 0 && mv2.items.some((x: any) => x.severity === 'INFO' && /PACL2 mod event 'Program'/.test(x.message)), 'with requiredMods ["PACL2"]: the Program event is INFO only');
  const ms = J('summary', ml);
  ok(JSON.stringify(ms.requiredMods) === '["PACL2"]' && ms.modEvents.length === 1 && ms.modEvents[0].declared === true && JSON.stringify(ms.undeclaredMods) === '[]', 'summary --json: requiredMods, modEvents (declared), undeclaredMods');
  // a made-up event type in a level that declares mods: WARN (probably a mod we have no list for); without mods: ERROR
  const withBogus = (t: string) => t.replace('"actions": [', '"actions": [\n\t\t{ "floor": 2, "eventType": "TotallyBogus", "angleOffset": 0 },');
  fs.writeFileSync(ml, withBogus(fs.readFileSync(ml, 'utf8')));
  const mv3 = J('validate', ml);
  ok(mv3.errors === 0 && mv3.items.some((x: any) => x.severity === 'WARN' && /unknown eventType 'TotallyBogus'; the level requires mods/.test(x.message)), 'unknown eventType in a level with requiredMods -> WARN');
  const bl = copy('bogus');
  fs.writeFileSync(bl, withBogus(fs.readFileSync(bl, 'utf8')));
  const mv4 = J('validate', bl);
  ok(mv4.errors === 1 && mv4.items.some((x: any) => x.severity === 'ERROR' && /unknown eventType 'TotallyBogus'/.test(x.message)) && JSON.stringify(mv4.requiredMods) === '[]' && JSON.stringify(mv4.modEvents) === '[]', 'unknown eventType without requiredMods stays an ERROR; empty mod fields');

  // 3b2) PACL2 events: dictionary, add with defaults (+ requiredMods), readable summaries, field / reference checks,
  //       Program script checks, set, unknown (newer-version) fields kept with a WARN
  const pl = copy('pacl2');
  const pd = J('pacl2');
  ok(pd.events.length === 10 && pd.events.some((e: any) => e.eventType === 'Program' && e.id === 33333342) && pd.functions.some((f: any) => f.name === 'MoveDecorations' && f.args.min === 19), 'pacl2 --json: 10 event types with ids, Program functions with argument counts');
  const pv = J('pacl2', 'SetVariable');
  ok(pv.template.name === 'sampleVariable' && pv.template.operandType === 'Value' && Object.keys(pv.template).slice(-2).join() === 'angleOffset,eventTag', 'pacl2 SetVariable: PACL2 defaults in its field order (angleOffset, eventTag last)');
  const p1 = J('add', pl, '--beat', '2', 'SetVariable', '{"name":"hits","operandValue":3,"eventTag":"sv"}');
  ok(p1.saved && JSON.stringify(p1.requiredModsAdded) === '["PACL2"]' && p1.validate.errors === 0, 'add SetVariable: saved with every PACL2 field, requiredMods gets PACL2');
  const pdry = J('add', pl, '--beat', '3', 'ExecuteEvent', '{"targetEventTag":"sv"}', '--dry-run');
  ok(!pdry.saved && !pdry.requiredModsAdded, 'add --dry-run works for PACL2 events; requiredMods already has PACL2');
  const psh = J('show', pl, '--type', 'pacl2');
  ok(psh.events.length === 1 && psh.events[0].summary === 'var hits = 3 over 0b', `show --type pacl2: readable summary "${psh.events[0]?.summary}"`);
  const p2 = run('add', pl, '--beat', '3', 'CompareVariable', '{"operandType1":"Variable","operandVariable1":"hitz","trueTag":"sv"}');
  ok(p2.status === 1 && /'hitz' is read but never set/.test(p2.stdout) && /only on floors \[3\]/.test(p2.stdout), 'CompareVariable reading an unset variable and a tag on another tile: blocked');
  const p3 = run('add', pl, '--beat', '4', 'FollowDecoration', '{"tag":"nope","targetTag":"ai16_tun"}');
  ok(p3.status === 1 && /tag 'nope' matches no decoration/.test(p3.stdout), 'FollowDecoration with a tag no decoration has: blocked');
  const p4 = run('add', pl, '--beat', '2.5', 'KeyLimiter');
  ok(p4.status === 2 && /angleOffset/.test(p4.stderr) && /--beat 2 /.test(p4.stderr), 'KeyLimiter (no angleOffset) off a tile start: refused, tile-start beats suggested');
  const p5 = J('add', pl, '--beat', '3', 'OperateVariable', '{"name":"hits","operandType1":"Variable","operandVariable1":"hits","operator":"Add","operandValue2":1}');
  const p5s = J('show', pl, '--type', 'OperateVariable').events[0];
  ok(p5.saved && p5s.summary === 'var hits = $hits + 1 over 0b', `OperateVariable reading a variable that is set: saved, "${p5s.summary}"`);
  const p6 = run('add', pl, '--beat', '3.5', 'Program', '{"script":"MoveCamra(1);"}');
  ok(p6.status === 1 && /MoveCamera\?/.test(p6.stdout) && /methodNotFound/.test(p6.stdout), 'Program with an unknown function: blocked, "MoveCamera?"');
  const p7 = J('add', pl, '--beat', '3', 'Program', '{"script":"x = hits * 2;\\nExecute(\\"sv\\");\\nMoveCamera(1, \\"OutCubic\\", null, null, null, 150);"}');
  ok(p7.saved && p7.program[0].errors.length === 0 && JSON.stringify(p7.program[0].writes) === '["x"]' && /Execute MoveCamera/.test(p7.program[0].summary), `Program: checked and summarised ("${p7.program[0]?.summary}")`);
  const p8 = run('set', pl, p1.ids[0], 'operandType=Foo');
  ok(p8.status === 1 && /operandType="Foo" is not one of Value, Variable, Random, Tag/.test(p8.stdout), 'set a PACL2 enum to an unknown name: blocked');
  const p9 = J('set', pl, p1.ids[0], 'operandValue=5', 'ease=OutCubic', 'duration=2');
  ok(p9.saved && p9.validate.errors === 0, 'set PACL2 fields (value, ease, duration)');
  const p10 = J('set', pl, p9.ids[0], 'newFieldFrom2_6=1', '--force');
  const pv10 = J('validate', pl);
  ok(p10.saved && pv10.errors === 0 && pv10.items.some((x: any) => x.severity === 'WARN' && /newFieldFrom2_6 not in PACL2 2\.5\.501/.test(x.message)) && fs.readFileSync(pl, 'utf8').includes('"newFieldFrom2_6":1'), 'a field from a newer PACL2: WARN, kept in the file');
  const pc1 = J('pacl2', 'check', 'MoveCamera(1, "InOutSin", null, [0,0,1], null);');
  ok(!pc1.ok && pc1.errors.length === 3, 'pacl2 check: argument count, enum name and array length errors');
  const pc2 = J('pacl2', 'check', 'mov _i 0\nloop:\npush _i\njge done\njmp loop\ndone:', '--type', 'Low');
  ok(pc2.ok && pc2.mode === 'Low', 'pacl2 check --type Low: low-level code with labels');
  const pc3 = J('pacl2', 'check', 'x = 1\ny = 2;');
  ok(!pc3.ok && pc3.warnings.some((w: string) => /붙습니다/.test(w)), 'pacl2 check: a missing ";" at a line end (PACL2 ignores newlines) is caught');

  // 3c) level settings: view, checked edits, timing warnings, unknown keys kept, round trip byte for byte
  const sl = copy('settings'), sorig = sl + '.orig';
  fs.copyFileSync(sl, sorig);
  const sv = J('settings', sl);
  ok(sv.settings.bpm === 128 && sv.fields.trackColor.kind === 'color' && sv.fields.trackStyle.values.includes('Neon') && sv.timing.tiles === 25, 'settings --json: values, field kinds/enum values, timing');
  ok(/\[트랙\]/.test(run('settings', sl).stdout) && /허용/.test(run('settings', sl, 'trackStyle').stdout), 'settings: grouped view; one key shows its allowed values');
  const s1 = J('settings', sl, 'trackColor=#FF8800', 'zoom+=20', 'trackStyle=neon', 'parallax=50');
  const t1 = fs.readFileSync(sl, 'utf8');
  ok(s1.saved && s1.changes.length === 4 && /"trackColor": "ff8800"/.test(t1) && /"zoom": 320/.test(t1) && /"trackStyle": "Neon"/.test(t1) && /"parallax": \[\n      50,\n      50\n    \]/.test(t1), 'settings: #FF8800 -> ff8800, zoom+=20, enum case fixed, parallax=50 -> [50,50] (pretty-printed like the game)');
  const lines = (x: string) => x.split('\n');
  const diffLines = lines(t1).filter((l, i) => l !== lines(fs.readFileSync(sorig, 'utf8'))[i]).length;
  ok(diffLines === 5, `settings: only the changed values are rewritten (${diffLines} lines)`);
  ok(fs.existsSync(path.join(path.dirname(sl), '_vfxedit_backup', 'level.adofai')), 'settings: first write kept the original in _vfxedit_backup/');
  const sd = J('diff', sorig, sl);
  ok(sd.settings.length === 4 && sd.settings.some((x: any) => x.key === 'trackColor' && x.a === 'f2f0e9' && x.b === 'ff8800' && x.label === '트랙 색'), 'diff: setting changes listed with labels');
  const e1 = run('settings', sl, 'trackStyle=Neonn');
  ok(e1.status === 2 && /Neon\?/.test(e1.stderr), 'settings: bad enum refused with a suggestion');
  const e2 = run('settings', sl, 'bpm=abc');
  const e3 = run('settings', sl, 'bpm=0');
  const e4 = run('settings', sl, 'trackColor=red');
  const e5 = run('settings', sl, 'songFilename=nope.ogg');
  const e6 = run('settings', sl, 'trackColr=ff0000');
  const e7 = run('settings', sl, 'volume=150');
  ok(e2.status === 2 && e3.status === 2 && /범위/.test(e3.stderr) && e4.status === 2 && /16진수/.test(e4.stderr) && e5.status === 2 && /레벨 폴더에 없는 파일/.test(e5.stderr) && e6.status === 2 && /trackColor\?/.test(e6.stderr) && e7.status === 2, 'settings: not a number / out of range / not hex / missing file / unknown key (trackColor?) / volume 150 refused');
  ok(fs.readFileSync(sl, 'utf8') === t1, 'refused settings edits change nothing');
  const s2 = J('settings', sl, 'bpm=150', 'offset-=100', 'pitch=120', '--dry-run');
  ok(!s2.saved && s2.timing.map((x: any) => x.key).join() === 'bpm,offset,pitch' && /모든 타일과 이벤트 320개의 곡 시간이 바뀜/.test(s2.timing[0].message) && fs.readFileSync(sl, 'utf8') === t1, 'settings: bpm/offset/pitch change -> timing warnings; --dry-run writes nothing');
  const s3 = J('settings', sl, 'requiredMods=PACL2', 'myModKey={"x":[1,2]}', '--force');
  const t3 = fs.readFileSync(sl, 'utf8');
  ok(s3.saved && /"requiredMods": \[\n      "PACL2"\n    \]/.test(t3) && /"myModKey": \{/.test(t3) && s3.warnings.some((w: string) => /알 수 없는 설정 키/.test(w)), 'settings: requiredMods list; an unknown key only with --force');
  J('settings', sl, 'trackColor=f2f0e9', 'zoom-=20', 'trackStyle=Standard', 'parallax=[100,100]');
  const s4 = J('settings', sl, 'hitsoundVolume=61');
  const t4 = fs.readFileSync(sl, 'utf8');
  ok(s4.saved && /"myModKey": \{\n      "x": \[/.test(t4) && /"requiredMods": \[\n      "PACL2"\n    \]/.test(t4), 'settings: later edits keep keys the editor does not know (myModKey, requiredMods)');
  J('settings', sl, '-myModKey', 'requiredMods=[]', 'hitsoundVolume=60');
  ok(same(sl, sorig), 'settings: edit and edit back -> byte-identical to the original');
  ok(run('settings', sl, '-bpm').status === 2, 'settings: removing a key the game uses needs --force');

  // 3d) decoration properties: show, set (ids / --tag, relative values), checks, ids, diff, round trip
  const dl = copy('decoset'), dorig = dl + '.orig';
  fs.copyFileSync(dl, dorig);
  const dlist = J('deco', 'list', dl).decorations;
  const d0 = dlist[0];
  const ds = J('deco', 'show', dl, d0.id);
  ok(ds.decorations[0].id === d0.id && ds.decorations[0].decoration.opacity === 100 && ds.decorations[0].usedBy.some((u: any) => u.eventType === 'MoveDecorations' && u.count > 0), 'deco show: fields + the events that move its tag');
  const dsTag = J('deco', 'show', dl, '--tag', 'ai16_gL');
  ok(dsTag.total === 6, 'deco show --tag: every decoration with that tag');
  const st1 = J('deco', 'set', dl, d0.id, 'opacity=50', 'position+=[1,-2]', 'color=#FF0000', 'hidden=false', 'scale=150', 'rotation+=45');
  const nd = J('deco', 'show', dl, st1.ids[0]).decorations[0].decoration;
  ok(st1.saved && st1.ids.length === 1 && st1.ids[0] !== d0.id && nd.opacity === 50 && JSON.stringify(nd.position) === '[1,-2]' && nd.color === 'ff0000' && nd.visible === true && JSON.stringify(nd.scale) === '[150,150]' && nd.rotation === 45, `deco set: opacity, position+=, color, hidden=false, scale=150 -> [150,150], rotation+=; new id ${st1.ids[0]}`);
  const dt2 = J('deco', 'set', dl, '--tag', 'ai16_got', 'depth+=1', 'opacity-=10');
  const after2 = J('deco', 'show', dl, '--tag', 'ai16_got').decorations;
  ok(dt2.saved && dt2.ids.length === 4 && after2.every((x: any) => x.decoration.opacity === 90 && x.decoration.depth === 21) && after2.every((x: any) => dt2.ids.includes(x.id)), 'deco set --tag: 4 decorations, each relative to its own value, new ids returned');
  const dd2 = J('diff', dorig, dl);
  ok(dd2.changed.filter((c: any) => c.kind === 'deco').length === 5 && !dd2.added.length && !dd2.removed.length && dd2.changed.some((c: any) => c.fields.some((f: any) => f.key === 'opacity' && f.a === 100 && f.b === 50)), 'diff: decoration property changes show as changed (not removed + added)');
  const x1 = run('deco', 'set', dl, st1.ids[0], 'opacty=5');
  const x2 = run('deco', 'set', dl, st1.ids[0], 'image=nope.png');
  const x3 = run('deco', 'set', dl, st1.ids[0], 'maskingType=Maskk');
  const x4 = run('deco', 'set', dl, st1.ids[0], 'decText=hi');
  const x5 = run('deco', 'set', dl, st1.ids[0], 'opacity=150');
  const x6 = run('deco', 'set', dl, st1.ids[0], 'position=abc');
  const x7 = run('deco', 'set', dl, st1.ids[0], 'floor=999');
  ok(x1.status === 2 && /opacity\?/.test(x1.stderr) && x2.status === 2 && /레벨 폴더에 없는 파일/.test(x2.stderr) && x3.status === 2 && /Mask\?/.test(x3.stderr) && x4.status === 2 && /AddText/.test(x4.stderr) && x5.status === 2 && x6.status === 2 && x7.status === 2, 'deco set: unknown field (opacity?) / missing image / bad enum / text field on an image / opacity 150 / bad vector / floor out of range refused');
  const x8 = run('deco', 'set', dl, '--tag', 'no_such', 'opacity=1');
  ok(x8.status === 2 && /태그 no_such/.test(x8.stderr), 'deco set --tag with an unknown tag is refused');
  const img2 = dlist.find((d: any) => d.decorationImage && d.decorationImage !== nd.decorationImage).decorationImage;
  const st3 = J('deco', 'set', dl, st1.ids[0], `image=${img2}`, '--dry-run');
  ok(!st3.saved && st3.changes[0].fields[0].key === 'decorationImage', 'deco set image=<file in the folder> (alias of decorationImage), --dry-run');
  // a tag change that leaves a MoveDecorations pointing at nothing is a new problem: refused
  const x9 = run('deco', 'set', dl, st1.ids[0], 'tag=renamed');
  ok(x9.status === 1 && /matches no decoration/.test(x9.stdout), 'deco set tag=… that orphans MoveDecorations events is blocked by validation');
  const back1 = J('deco', 'set', dl, st1.ids[0], 'opacity=100', 'position-=[1,-2]', 'color=ffffffff', 'visible=false', 'scale=[279,279]', 'rotation=0');
  ok(back1.ids[0] === d0.id, 'deco set back: the original id returns');
  J('deco', 'set', dl, '--tag', 'ai16_got', 'depth-=1', 'opacity+=10');
  ok(same(dl, dorig), 'deco set and back: byte-identical to the original');

  // 3e) edit history: every write is recorded as a patch; undo / redo / --to; outside changes detected by hash
  const hl = copy('history'), horig = hl + '.orig', hdir = path.join(path.dirname(hl), '_vfxedit_backup', 'history', 'level.adofai');
  fs.copyFileSync(hl, horig);
  const h1 = J('add', hl, '--beat', '7.5', 'MoveCamera', '{"zoom":150}');
  const v1 = fs.readFileSync(hl);
  const h2 = J('settings', hl, 'trackColor=ff0000');
  const h3 = J('deco', 'set', hl, '--tag', 'ai16_got', 'opacity=40');
  const h4 = J('rm', hl, h1.ids[0]);
  const hs = J('history', hl);
  ok(hs.entries.length === 4 && hs.cursor === 4 && hs.matches && [h1, h2, h3, h4].every((x: any, i: number) => x.history.id === hs.entries[i].id) && hs.entries.every((e: any) => e.kind === 'patch' && e.bytes < 2048) && /settings level\.adofai trackColor=ff0000/.test(hs.entries[1].cmd), 'history: add / settings / deco set / rm each leave one small patch entry with the command line');
  ok(/→\s+4\s+h/.test(run('history', hl).stdout), 'history: table marks the current state');
  const u1 = J('undo', hl, '3');
  ok(u1.saved && u1.cursor === 1 && Buffer.compare(fs.readFileSync(hl), v1) === 0, 'undo 3: back to the state right after the add, byte for byte');
  const r1 = J('redo', hl);
  ok(r1.cursor === 2 && /"trackColor": "ff0000"/.test(fs.readFileSync(hl, 'utf8')), 'redo: the settings edit comes back');
  const ud = J('undo', hl, '--to', hs.entries[0].id, '--dry-run');
  ok(!ud.saved && ud.steps.length === 1 && /"trackColor": "ff0000"/.test(fs.readFileSync(hl, 'utf8')), 'undo --to <id> --dry-run: shows the steps, writes nothing');
  J('undo', hl, '2');
  ok(same(hl, horig), 'undo to the start: byte-identical to the original');
  ok(run('undo', hl).status === 2, 'undo with nothing left is refused');
  J('redo', hl, '--to', hs.entries[2].id);
  const h5 = J('settings', hl, 'zoom=200');
  const hs2 = J('history', hl);
  ok(hs2.entries.length === 4 && hs2.entries[3].id === h5.history.id && !hs2.entries.some((e: any) => e.id === hs.entries[3].id) && !fs.existsSync(path.join(hdir, hs.entries[3].id + '.json.gz')), 'a new edit after undo drops the undone entry (and its patch file)');
  // outside change (as if the game saved the level): refused, --force keeps a copy and applies when lines do not overlap
  fs.writeFileSync(hl, fs.readFileSync(hl, 'utf8').replace('"hitsoundVolume": 60', '"hitsoundVolume": 61'));
  const xu = run('undo', hl);
  ok(xu.status === 2 && /바깥|게임이나 편집기/.test(xu.stderr) && /hitsoundVolume": 61/.test(fs.readFileSync(hl, 'utf8')), 'undo after an outside change is refused (hash differs), file untouched');
  const xh = J('history', hl);
  ok(xh.matches === false, 'history --json: matches=false after an outside change');
  const xf = J('undo', hl, '--force');
  const xt = fs.readFileSync(hl, 'utf8');
  ok(xf.saved && xf.kept && fs.existsSync(path.join(path.dirname(hl), xf.kept)) && /"zoom": 300/.test(xt) && /hitsoundVolume": 61/.test(xt), 'undo --force: keeps the changed file, undoes the zoom edit, keeps the outside change');
  const h6 = J('settings', hl, 'zoom=250');
  ok(h6.history.external === true, 'the next edit is marked as made after an outside change');
  // optimize: written PNGs come back / go away with undo and redo
  const ho = copy('histopt'), hodir = path.dirname(ho);
  const png0 = fs.readFileSync(path.join(hodir, 'ai16_ball_1.png'));
  J('optimize', ho, '--fix', 'images');
  const solid = fs.readdirSync(hodir).filter((f) => /_solid\d+\.png$/.test(f));
  const hu = J('undo', ho);
  ok(solid.length > 0 && hu.files.length > 0 && fs.readdirSync(hodir).filter((f) => /_solid\d+\.png$/.test(f)).length === 0 && Buffer.compare(fs.readFileSync(path.join(hodir, 'ai16_ball_1.png')), png0) === 0, `undo optimize: ${solid.length} new PNGs removed, cropped images restored`);
  J('redo', ho);
  ok(fs.readdirSync(hodir).filter((f) => /_solid\d+\.png$/.test(f)).length === solid.length && J('validate', ho).errors === 0, 'redo optimize: PNGs written again, level validates');
  // review fixes: --force must never write a broken level, drop outside edits silently, or overwrite changed images
  const hf = copy('histforce');
  const firstAct = J('show', hf, '--all').events.sort((a: any, b: any) => a.floor - b.floor)[0];
  J('rm', hf, firstAct.id);
  fs.writeFileSync(hf, fs.readFileSync(hf, 'utf8').replace('"version": 19,', '"version": 19,\n    "extA": 1,\n    "extB": 2,\n    "extC": 3,'));
  const fu = run('undo', hf, '--force');
  const fuT = fs.readFileSync(hf, 'utf8');
  let parses = true; try { JSON.parse(fuT.replace(/^\uFEFF/, '')); } catch { parses = false; }
  ok(parses && (fu.status !== 0 || (/"extA": 1/.test(fuT) && J('validate', hf).errors === 0)), `undo --force of an insertion after lines moved above it: ${fu.status === 0 ? 'placed between its own neighbours' : 'refused'}, level still valid JSON`);
  const hfull = copy('histfull');
  const many = J('show', hfull, '--all').events.slice(0, 250).map((e: any) => e.id);
  const big = J('rm', hfull, ...many);
  fs.writeFileSync(hfull, fs.readFileSync(hfull, 'utf8').replace('"artist": "hype-reel"', '"artist": "changed outside"'));
  const ff = run('undo', hfull, '--force');
  ok(J('history', hfull).entries[0].kind === 'full' && ff.status === 2 && /통째/.test(ff.stderr) && /changed outside/.test(fs.readFileSync(hfull, 'utf8')) && big.saved, 'undo --force of a whole-text entry after an outside edit: refused, the outside edit stays');
  const hsf = copy('histside'), hsd = path.dirname(hsf);
  J('optimize', hsf, '--fix', 'images');
  const solid1 = fs.readdirSync(hsd).find((f) => /_solid\d+\.png$/.test(f))!;
  fs.writeFileSync(path.join(hsd, solid1), Buffer.from('changed outside'));
  const sf1 = run('undo', hsf);
  ok(sf1.status === 2 && new RegExp(solid1.replace('.', '\\.')).test(sf1.stderr) && fs.existsSync(path.join(hsd, solid1)), 'undo after an image written by optimize was changed outside: refused, names the file');
  const sf2 = J('undo', hsf, '--force');
  ok(sf2.saved && sf2.keptFiles?.length === 1 && fs.existsSync(path.join(hsd, sf2.keptFiles[0])) && !fs.existsSync(path.join(hsd, solid1)), 'undo --force: the changed image is kept in history/ before it is removed');
  // limit: oldest entries are dropped
  const hlim = copy('histlim');
  for (let i = 0; i < 5; i++) spawnSync(process.execPath, [BIN, 'settings', hlim, `zoom=${301 + i}`], { env: { ...process.env, VFX_HISTORY_MAX: '3' } });
  const hl3 = J('history', hlim);
  ok(hl3.entries.length === 3 && /zoom=303/.test(hl3.entries[0].cmd) && fs.readdirSync(path.join(path.dirname(hlim), '_vfxedit_backup', 'history', 'level.adofai')).filter((f) => f.endsWith('.gz')).length === 3, 'history keeps only the newest VFX_HISTORY_MAX entries (patch files pruned too)');

  // 4) optimize
  const lo = copy('opt'), dir = path.dirname(lo);
  const before = Object.fromEntries(fs.readdirSync(dir).map((f) => [f, fs.statSync(path.join(dir, f)).size]));
  const dry = run('optimize', lo, '--fix', 'images,events', '--dry-run');
  const after = Object.fromEntries(fs.readdirSync(dir).map((f) => [f, fs.statSync(path.join(dir, f)).size]));
  ok(dry.status === 0 && JSON.stringify(before) === JSON.stringify(after), 'optimize --dry-run changes no file');
  const op = J('optimize', lo, '--fix', 'images,events');
  const lag = J('lag', lo);
  ok(op.saved && op.validate.errors === 0 && op.events[1] === 319, `optimize: saved, 0 validation errors, events 320 -> ${op.events[1]}`);
  ok(Math.abs(lag.mem / (1 << 20) - 122.2) < 0.05 && Math.abs(lag.maxOver - 2.17) < 0.01, `lag after optimize: ${(lag.mem / (1 << 20)).toFixed(1)} MB (editor: 122.2), overlap ${lag.maxOver.toFixed(2)} (editor: 2.17)`);
  ok(fs.existsSync(path.join(dir, 'ai16_iris_yellow_solid120.png')) && fs.readdirSync(path.join(dir, '_vfxedit_backup')).filter((f) => f !== 'history').length === 39, 'optimize: new solid PNGs written, 39 originals backed up');
  const v = J('validate', lo);
  ok(v.errors === 0, 'optimized level validates');

  // EPIPE: `vfx … | head` closes the pipe early; vfx must stop quietly with exit 0
  const piped = await new Promise<{ code: number | null; err: string }>((res) => {
    const c = spawn(process.execPath, [BIN, 'show', lv, '--all']);
    let err = '', got = false;
    c.stderr.on('data', (d) => (err += d));
    c.stdout.on('data', () => { if (!got) { got = true; c.stdout.destroy(); } });
    c.on('close', (code) => res({ code, err }));
  });
  ok(piped.code === 0 && !/EPIPE|Error/.test(piped.err), `output pipe closed early (| head): exit ${piped.code}, no stack trace`);

  // PNG codec
  let n = 0, bad = 0;
  for (const f of fs.readdirSync(VFX16)) if (f.endsWith('.png')) {
    const r = decodePng(new Uint8Array(fs.readFileSync(path.join(VFX16, f))));
    const r2 = decodePng(encodePng(r.w, r.h, r.data!));
    n++; if (Buffer.compare(Buffer.from(r.data!), Buffer.from(r2.data!))) bad++;
  }
  ok(n > 40 && !bad, `PNG decode -> encode -> decode identical for ${n} images`);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log(fail ? `CLI FAIL (${fail})` : 'CLI PASS');
process.exit(fail ? 1 : 0);
