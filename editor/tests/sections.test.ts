// Tests for the sections of a level (`vfx sections`, src/core/sections.ts, cli/sections.ts).
//   node editor/tests/sections.test.ts
//  1) grid: bar lines from beat-map segments (pickup before the first downbeat counts as a part bar, ×3 song = 12-beat
//     bars, a tempo change re-anchors), audio fallback, 4-beat fallback; snap / bars
//  2) suggest: song sections → majors on bar lines, 0..end, short merged (buildup into the one before), long split
//     (≤ 64 bars), minors 8 bars (4 under 16 bars), low confidence notes, the uncertain ×3 multiple note
//  3) pinned: suggest keeps pinned majors and minors as they are, neighbours move; overlapping pins are an error
//  4) edits: set (kind / name / range with neighbours following, new inside a major splits it), split (snap, --exact,
//     boundary error), minor --bars, unpin, rm (major into the one before, first into the next, minor), log by:"user",
//     checkSections after every edit; checkSections finds gaps / overlaps / bad minors
//  5) CLI: a straight level from `vfx new` (no song): suggest preview writes nothing, --write writes <name>.sections.json,
//     show table, set / split / rm / unpin through the CLI, --json shape (fromSec), errors (no file, unknown action /
//     option, bad id), the level bytes never change; on gen/out/vfx16 (with its song) suggest uses the song analysis
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildGrid, snapBeat, barsBetween, suggest, setSection, splitAt, setMinorBars, unpin, removeSection, checkSections, beatsPerBarOf, makeMinors,
} from '../src/core/sections.ts';
import type { SectionsFile, Grid } from '../src/core/sections.ts';
import { runVfx } from '../cli/vfx.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ED = path.resolve(HERE, '..'), STUDY = path.resolve(ED, '..');
const ROOT = path.join(STUDY, 'work', '_sectionstest');
let failN = 0;
const ok = (c: boolean, msg: string, detail?: any) => { console.log((c ? 'ok   ' : 'FAIL ') + msg + (!c && detail !== undefined ? ` — ${JSON.stringify(detail).slice(0, 400)}` : '')); if (!c) failN++; };
const throwsMsg = (f: () => any, re: RegExp) => { try { f(); return false; } catch (e: any) { return re.test(e.message); } };
const covers = (f: SectionsFile, end: number) => checkSections(f, end).length === 0;

// ---------------------------------------------------------------- 1. grid
{
  const g = buildGrid({ end: 64, segments: [{ from: 0, to: 64, barBeats: 4, downbeat: 1, levelBeats: 1, conf: 'high', barConf: 'high' }] });
  ok(g.lines[0] === 0 && g.lines[1] === 1 && g.lines[2] === 5 && g.lines.at(-1) === 61, '1 grid: downbeat 1 → lines 0,1,5,…,61', g.lines);
  ok(barsBetween(g, 0, 1) === 0.25, '1 pickup of 1 beat = 0.25 bar', barsBetween(g, 0, 1));
  ok(barsBetween(g, 1, 33) === 8 && barsBetween(g, 61, 64) === 0.75, '1 bars 1–33 = 8, last part bar 0.75');
  ok(snapBeat(g, 6.4) === 5 && snapBeat(g, 63.5) === 64, '1 snap to nearest bar line / level end');
  const g3 = buildGrid({ end: 240, segments: [{ from: 0, to: 240, barBeats: 12, downbeat: 0, levelBeats: 3, conf: 'high', barConf: 'mid' }] });
  ok(beatsPerBarOf(g3) === 12 && g3.lines[1] === 12, '1 song at ×3: bars of 12 level beats');
  const gt = buildGrid({ end: 100, segments: [{ from: 0, to: 50, barBeats: 4, downbeat: 0, levelBeats: 1, conf: 'high', barConf: 'high' }, { from: 50, to: 100, barBeats: 6, downbeat: 52, levelBeats: 1.5, conf: 'low', barConf: 'low' }] });
  ok(gt.lines.includes(48) && gt.lines.includes(52) && gt.lines.includes(58) && !gt.lines.includes(56), '1 tempo change: second segment re-anchors at its downbeat', gt.lines);
  ok(gt.spans.length === 2 && gt.spans[1].conf === 0.3 && /불확실|낮음/.test(gt.spans[1].note ?? ''), '1 low segment → low span with note', gt.spans);
  const ga = buildGrid({ end: 40, audio: { bar: 8, downbeat: 2 } });
  ok(ga.lines.join(',') === '0,2,10,18,26,34', '1 audio fallback: downbeat 2, bar 8', ga.lines);
  const g0 = buildGrid({ end: 18 });
  ok(g0.lines.join(',') === '0,4,8,12,16' && g0.spans[0].conf === 0.3, '1 nothing: 4-beat bars, conf 0.3');
}

// ---------------------------------------------------------------- 2. suggest
const G = (end: number, bb = 4): Grid => buildGrid({ end, segments: [{ from: 0, to: end, barBeats: bb, downbeat: 0, levelBeats: 1, conf: 'high', barConf: 'high' }] });
{
  // 4-beat bars, 600 beats = 150 bars
  const g = G(600);
  const audio = [
    { name: 'intro', startBeat: -4, endBeat: 63, conf: 0.8 },     // → 0..64 (16 bars)
    { name: 'verse', startBeat: 63, endBeat: 192, conf: 0.7 },    // 64..192 (32)
    { name: 'buildup', startBeat: 192, endBeat: 208, conf: 0.6 }, // 4 bars: too short → into the verse
    { name: 'drop', startBeat: 208, endBeat: 560, conf: 0.9 },    // 88 bars → split
    { name: 'outro', startBeat: 560, endBeat: 590, conf: 0.4 },   // 7.5 bars → into the drop before, end stretched to 600
  ];
  const { file: f } = suggest({ level: 'x.adofai', grid: g, audioSections: audio }, null);
  ok(covers(f, 600), '2 suggest covers 0..600 without gaps', checkSections(f, 600));
  ok(f.majors[0].kind === 'intro' && f.majors[0].from === 0 && f.majors[0].to === 64, '2 intro snapped to 0..64', f.majors[0]);
  ok(f.majors[1].kind === 'verse' && f.majors[1].to === 208 && /빌드업 4마디를 합침/.test(f.majors[1].note), '2 4-bar buildup merged into the verse before it', f.majors[1]);
  const drops = f.majors.filter((m) => m.kind === 'drop');
  ok(drops.length >= 2 && drops.every((m) => m.bars <= 64) && drops.every((m) => /나눔/.test(m.note)), '2 long drop split into ≤ 64-bar parts', drops.map((m) => [m.from, m.to, m.bars]));
  ok(f.majors.at(-1)!.to === 600 && f.majors.every((m) => m.kind !== 'outro'), '2 short outro merged, last major ends at the level end', f.majors.map((m) => m.kind));
  ok(f.majors.every((m) => g.lines.includes(m.from)), '2 every major starts on a bar line');
  const m1 = f.majors[1], mins = f.minors.filter((x) => x.major === m1.id);
  ok(mins.map((x) => x.bars).join(',') === '8,8,8,8,4', '2 minors of the 36-bar verse: 8-bar phrases, a half-phrase remainder stays', mins.map((x) => x.bars));
  ok(f.minors.every((x) => /^M\d+\.\d+$/.test(x.id) && x.id.startsWith(x.major + '.')), '2 minor ids M<k>.<n>');
  ok(f.log.length === 1 && f.log[0].by === 'suggest' && f.version === 1 && f.beatsPerBar === 4 && f.level === 'x.adofai', '2 file fields: version, level, beatsPerBar, log');
  // short major → 4-bar minors; --minor-bars
  const mm = makeMinors({ from: 0, to: 48, bars: 12 }, g);
  ok(mm.length === 3 && mm.every((x) => x.bars === 4), '2 a 12-bar major gets 4-bar minors', mm.map((x) => x.bars));
  const { file: f4 } = suggest({ level: 'x', grid: g, audioSections: audio }, null, { minorBars: 4 });
  ok(f4.minors.filter((x) => x.major === 'M2').every((x) => x.bars === 4), '2 --minor-bars 4');
  ok(throwsMsg(() => suggest({ level: 'x', grid: g, audioSections: audio }, null, { minorBars: 3.5 }), /minor-bars/), '2 bad --minor-bars is an error');
  // low confidence, uncertain multiple
  const { file: fl } = suggest({ level: 'x', grid: g, audioSections: audio, multiple: { value: 2, conf: 'low' } }, null);
  ok(fl.majors.every((m) => m.lowConf && /배수 ×2 불확실/.test(m.note)), '2 uncertain ×2 multiple: lowConf + note');
  const gl = buildGrid({ end: 600, segments: [{ from: 0, to: 300, barBeats: 4, downbeat: 0, levelBeats: 1, conf: 'high', barConf: 'high' }, { from: 300, to: 600, barBeats: 4, downbeat: 300, levelBeats: 1, conf: 'low', barConf: 'low' }] });
  const { file: fg } = suggest({ level: 'x', grid: gl, audioSections: audio }, null);
  const late = fg.majors.filter((m) => m.from >= 300);
  ok(late.length > 0 && late.every((m) => m.lowConf && /박 신뢰도 낮음|불확실/.test(m.note)), '2 majors over a low-confidence beat segment: lowConf + note', late.map((m) => m.note));
  // no song: "other" cut into ≤ 64-bar pieces
  const { file: fn } = suggest({ level: 'x', grid: g, audioSections: null }, null);
  ok(fn.majors.length === 3 && fn.majors.every((m) => m.kind === 'other' && m.bars <= 64) && covers(fn, 600), '2 no song: other, ≤ 64 bars', fn.majors.map((m) => m.bars));
}

// ---------------------------------------------------------------- 3. pinned
{
  const g = G(600);
  const audio = [{ name: 'verse', startBeat: 0, endBeat: 256, conf: 0.7 }, { name: 'drop', startBeat: 256, endBeat: 600, conf: 0.9 }];
  const { file: f0 } = suggest({ level: 'x', grid: g, audioSections: audio }, null);
  // a person pins a drop at 240..400
  const { file: f1 } = setSection(f0, 'new', { kind: 'drop', from: 240, to: 400, name: '진짜 드롭' }, 600);
  const pin = f1.majors.find((m) => m.pinned)!;
  ok(pin.from === 240 && pin.to === 400 && pin.name === '진짜 드롭' && covers(f1, 600), '3 set new: pinned major placed, neighbours trimmed', f1.majors.map((m) => [m.id, m.from, m.to]));
  const { file: f1b } = setMinorBars(f1, pin.id, 4, 600);
  const { file: f2 } = suggest({ level: 'x', grid: g, audioSections: audio }, f1b);
  const p2 = f2.majors.find((m) => m.pinned)!;
  ok(p2 && p2.from === 240 && p2.to === 400 && p2.kind === 'drop' && p2.name === '진짜 드롭', '3 suggest again: the pinned major is unchanged', f2.majors.map((m) => [m.from, m.to, m.pinned]));
  ok(f2.minors.filter((x) => x.major === p2.id).every((x) => x.bars === 4 && x.pinned), '3 its pinned 4-bar minors are kept');
  ok(covers(f2, 600) && f2.majors.some((m) => m.to === 240) && f2.majors.some((m) => m.from === 400), '3 the draft is clipped around it');
  ok(f2.log.map((l) => l.op).join(',') === 'suggest,set,minor,suggest' && f2.log[1].by === 'user', '3 log keeps user ops', f2.log);
  // overlapping pins
  const bad: SectionsFile = JSON.parse(JSON.stringify(f2));
  bad.majors[0].pinned = true; bad.majors[0].to = 300;
  ok(throwsMsg(() => suggest({ level: 'x', grid: g, audioSections: audio }, bad), /겹칩니다/), '3 overlapping pinned majors: error');
  // a short free gap between two pins stays as its own section
  const { file: a1 } = setSection(f0, 'new', { kind: 'drop', from: 0, to: 200 }, 600);
  const { file: a2 } = setSection(a1, 'new', { kind: 'drop', from: 216, to: 600 }, 600);
  const { file: a3 } = suggest({ level: 'x', grid: g, audioSections: audio }, a2);
  const mid = a3.majors.find((m) => m.from === 200);
  ok(mid && mid.to === 216 && mid.lowConf && /남은 짧은 구간/.test(mid.note) && covers(a3, 600), '3 a 4-bar gap between pins stays (lowConf, note)', a3.majors.map((m) => [m.from, m.to, m.note]));
}

// ---------------------------------------------------------------- 4. edits
{
  const g = G(400);
  const audio = [{ name: 'intro', startBeat: 0, endBeat: 64, conf: 0.8 }, { name: 'verse', startBeat: 64, endBeat: 192, conf: 0.7 }, { name: 'drop', startBeat: 192, endBeat: 400, conf: 0.9 }];
  const { file: f } = suggest({ level: 'x', grid: g, audioSections: audio }, null);
  ok(f.majors.map((m) => `${m.kind}:${m.from}-${m.to}`).join(' ') === 'intro:0-64 verse:64-192 drop:192-400', '4 base', f.majors.map((m) => [m.kind, m.from, m.to]));
  // set kind/name
  const s1 = setSection(f, 'M2', { kind: '빌드업', name: '상승' }, 400).file;
  ok(s1.majors[1].kind === 'buildup' && s1.majors[1].name === '상승' && s1.majors[1].pinned && s1.log.at(-1)!.by === 'user', '4 set kind (Korean alias) / name → pinned, log by user');
  // set range: neighbours follow
  const s2 = setSection(f, 'M2', { from: 48, to: 224 }, 400).file;
  ok(s2.majors[0].to === 48 && s2.majors[1].from === 48 && s2.majors[1].to === 224 && s2.majors[2].from === 224 && covers(s2, 400), '4 set range: neighbours move', s2.majors.map((m) => [m.from, m.to]));
  const s3 = setSection(f, 'M2', { from: 80, to: 160 }, 400).file;
  ok(s3.majors[0].to === 80 && s3.majors[2].from === 160 && covers(s3, 400), '4 shrinking: the gaps go to the neighbours', s3.majors.map((m) => [m.from, m.to]));
  // new inside one major splits it
  const s4 = setSection(f, 'new', { kind: 'break', from: 256, to: 320 }, 400).file;
  ok(s4.majors.length === 5 && s4.majors[3].kind === 'break' && s4.majors[2].to === 256 && s4.majors[4].from === 320 && s4.majors[4].kind === 'drop' && covers(s4, 400), '4 set new inside a major splits it', s4.majors.map((m) => [m.kind, m.from, m.to]));
  ok(throwsMsg(() => setSection(f, 'new', { from: 10 }, 400), /--from 과 --to/), '4 set new without --to: error');
  ok(throwsMsg(() => setSection(f, 'M9', { kind: 'drop' }, 400), /없습니다/), '4 unknown id: error');
  ok(throwsMsg(() => setSection(f, 'M2', { kind: 'chorus' }, 400), /모릅니다/), '4 unknown kind: error');
  // minor set
  const s5 = setSection(f, 'M2.1', { to: 100 }, 400).file;
  const m2 = s5.minors.filter((x) => x.major === 'M2');
  ok(m2[0].to === 100 && m2[0].pinned && m2[1].from === 100 && covers(s5, 400), '4 set minor range: sibling follows', m2.map((x) => [x.from, x.to]));
  ok(throwsMsg(() => setSection(f, 'M2.1', { to: 300 }, 400), /대구간/), '4 minor beyond its major: error');
  // split
  const p1 = splitAt(f, 129.5, 400);
  ok(p1.beat === 128 && p1.snappedFrom === 129.5 && p1.file.majors.length === 4 && p1.file.majors[1].to === 128 && p1.file.majors[2].from === 128 && p1.file.majors[1].pinned && p1.file.majors[2].pinned && covers(p1.file, 400), '4 split 129.5 → snapped to 128, both halves pinned', p1.file.majors.map((m) => [m.from, m.to]));
  ok(p1.warnings.some((w) => /마디선 128/.test(w)), '4 split: warning names the snap');
  const p2 = splitAt(f, 130.5, 400, { exact: true });
  ok(p2.beat === 130.5 && p2.file.majors[2].from === 130.5 && covers(p2.file, 400), '4 split --exact keeps the beat');
  ok(throwsMsg(() => splitAt(f, 64, 400), /경계/), '4 split on a boundary: error');
  ok(throwsMsg(() => splitAt(f, 500, 400), /경계이거나 범위/), '4 split out of range: error');
  // minor bars
  const n1 = setMinorBars(f, 'M3', 4, 400).file;
  ok(n1.minors.filter((x) => x.major === 'M3').every((x) => x.bars === 4 && x.pinned) && n1.minors.filter((x) => x.major === 'M3').length === 13, '4 minor M3 --bars 4: 13 pinned phrases', n1.minors.filter((x) => x.major === 'M3').map((x) => x.bars));
  ok(throwsMsg(() => setMinorBars(f, 'M3', 0, 400), /--bars/), '4 minor --bars 0: error');
  // unpin
  const u1 = unpin(s1, 'M2', 400).file;
  ok(!u1.majors[1].pinned && u1.log.at(-1)!.op === 'unpin', '4 unpin');
  const u2 = unpin(n1, 'all', 400);
  ok(u2.file.minors.every((x) => !x.pinned) && u2.changed.length === 13, '4 unpin all');
  // rm
  const r1 = removeSection(f, 'M2', 400).file;
  ok(r1.majors.length === 2 && r1.majors[0].to === 192 && r1.majors[0].kind === 'intro' && covers(r1, 400), '4 rm M2 → joins M1', r1.majors.map((m) => [m.from, m.to]));
  const r2 = removeSection(f, 'M1', 400).file;
  ok(r2.majors[0].from === 0 && r2.majors[0].kind === 'verse' && covers(r2, 400), '4 rm the first → joins the next');
  const r3 = removeSection(f, 'M2.2', 400).file;
  ok(r3.minors.filter((x) => x.major === 'M2').length === f.minors.filter((x) => x.major === 'M2').length - 1 && r3.minors.find((x) => x.id === 'M2.1')!.to === f.minors.find((x) => x.id === 'M2.2')!.to && covers(r3, 400), '4 rm minor → joins the one before');
  // checkSections finds problems
  const bad: SectionsFile = JSON.parse(JSON.stringify(f));
  bad.majors[1].from = 70;
  ok(checkSections(bad, 400).some((p) => /빈틈/.test(p)), '4 check: gap');
  bad.majors[1].from = 60;
  ok(checkSections(bad, 400).some((p) => /겹침/.test(p)), '4 check: overlap');
  const bad2: SectionsFile = JSON.parse(JSON.stringify(f)); bad2.minors = bad2.minors.filter((x) => x.id !== 'M2.2');
  ok(checkSections(bad2, 400).some((p) => /M2: 소구간/.test(p)), '4 check: minors not covering their major');
  ok(checkSections(f, 401).some((p) => /레벨 끝/.test(p)), '4 check: not reaching the level end');
}

// ---------------------------------------------------------------- 5. CLI
fs.rmSync(ROOT, { recursive: true, force: true });
fs.mkdirSync(ROOT, { recursive: true });
{
  const lv = path.join(ROOT, 'plain', 'my level.adofai'), sf = path.join(ROOT, 'plain', 'my level.sections.json');
  const mk = await runVfx(['new', lv, '--floors', '321', '--bpm', '120'], { cwd: ROOT });
  ok(mk.code === 0 && fs.existsSync(lv), '5 vfx new: straight level', mk.err);
  const before = fs.readFileSync(lv);
  const run = (...a: string[]) => runVfx(['sections', lv, ...a], { cwd: ROOT });
  const s0 = await run('show');
  ok(s0.code === 2 && /구간 파일이 없습니다/.test(s0.err) && /suggest/.test(s0.err), '5 show without a file: error with hint', s0.err);
  const p = await run('suggest');
  ok(p.code === 0 && /미리보기\(저장 안 함\)/.test(p.out) && !fs.existsSync(sf), '5 suggest without --write writes nothing', p.out.slice(0, 300));
  ok(/곡 분석 없이/.test(p.out), '5 no song: says so', p.out.slice(0, 200));
  const w = await run('suggest', '--write', '--generated-at', '2026-12-11T00:00:00Z', '--json');
  const j = JSON.parse(w.out);
  ok(w.code === 0 && j.ok && j.written && fs.existsSync(sf), '5 suggest --write → my level.sections.json', w.out.slice(0, 200));
  const disk = JSON.parse(fs.readFileSync(sf, 'utf8'));
  ok(disk.version === 1 && disk.level === 'my level.adofai' && disk.source.generatedAt === '2026-12-11T00:00:00Z' && disk.majors.length && Array.isArray(disk.grid?.lines), '5 file contract fields (+ grid)', Object.keys(disk));
  ok(j.end === 320 && disk.majors.at(-1).to === 320 && j.sections.majors[0].fromSec != null, '5 covers 0..320 (last tile), JSON has seconds', j.end);
  const sh = await run('show');
  ok(sh.code === 0 && /구간 +종류/.test(sh.out) && /M1\.1/.test(sh.out) && /마디/.test(sh.out), '5 show table', sh.out.slice(0, 300));
  const sp = await run('split', '130', '--json');
  const jsp = JSON.parse(sp.out);
  const dsp = JSON.parse(fs.readFileSync(sf, 'utf8'));
  ok(sp.code === 0 && jsp.snappedFrom === 130 && jsp.beat !== 130 && dsp.grid.lines.includes(jsp.beat) && dsp.majors.some((m: any) => m.from === jsp.beat && m.pinned), '5 split 130 → nearest bar line, saved', sp.out.slice(0, 300));
  const bytesBefore = fs.readFileSync(sf);
  const dry = await run('set', 'M1', '--kind', 'intro', '--dry-run');
  ok(dry.code === 0 && /미리보기/.test(dry.out) && Buffer.compare(bytesBefore, fs.readFileSync(sf)) === 0, '5 set --dry-run writes nothing', dry.err);
  const st = await run('set', 'M1', '--kind', 'intro', '--name', '시작');
  const d2 = JSON.parse(fs.readFileSync(sf, 'utf8'));
  ok(st.code === 0 && d2.majors[0].kind === 'intro' && d2.majors[0].name === '시작' && d2.log.at(-1).by === 'user', '5 set saved, log by user', st.err);
  const rm = await run('rm', 'M2');
  ok(rm.code === 0 && checkSections(JSON.parse(fs.readFileSync(sf, 'utf8')), 320).length === 0, '5 rm keeps coverage', rm.err);
  const un = await run('unpin', 'all', '--json');
  ok(un.code === 0 && JSON.parse(fs.readFileSync(sf, 'utf8')).majors.every((m: any) => !m.pinned), '5 unpin all', un.out.slice(0, 200));
  const e1 = await run('frobnicate');
  ok(e1.code === 2 && /알 수 없는 sections 명령/.test(e1.err), '5 unknown action: error');
  const e2 = await run('show', '--write');
  ok(e2.code === 2 && /--write 옵션이 없습니다/.test(e2.err), '5 option of another action: error', e2.err);
  const e3 = await run('set', 'M42', '--kind', 'drop', '--json');
  ok(e3.code === 2 && JSON.parse(e3.out).ok === false && /없습니다/.test(JSON.parse(e3.out).error), '5 bad id: JSON error', e3.out);
  const e4 = await run('minor', 'M1');
  ok(e4.code === 2 && /--bars/.test(e4.err), '5 minor without --bars: error');
  const h = await runVfx(['help'], { cwd: ROOT });
  ok(/vfx sections <레벨> show\|suggest/.test(h.out), '5 vfx help lists sections');
  ok(Buffer.compare(before, fs.readFileSync(lv)) === 0, '5 the level file never changed');
}
{
  const src = path.join(STUDY, 'gen', 'out', 'vfx16', 'level.adofai');
  if (fs.existsSync(src)) {
    const dir = path.join(ROOT, 'vfx16'); fs.mkdirSync(dir, { recursive: true });
    for (const f of ['level.adofai', 'song.wav']) fs.copyFileSync(path.join(STUDY, 'gen', 'out', 'vfx16', f), path.join(dir, f));
    const r = await runVfx(['sections', path.join(dir, 'level.adofai'), 'suggest', '--json'], { cwd: ROOT });
    const j = JSON.parse(r.out);
    ok(r.code === 0 && j.sections.source.audio.ok && j.sections.source.beatmap.used && checkSections(j.sections, j.end).length === 0, '5 vfx16 (with song): song analysis used, coverage ok', r.out.slice(0, 300));
  } else console.log('note 5 gen/out/vfx16 missing: song case skipped');
}
fs.rmSync(ROOT, { recursive: true, force: true });
console.log(failN ? `\n${failN} FAILED` : '\nall ok');
process.exitCode = failN ? 1 : 0;
