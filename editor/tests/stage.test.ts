// Tests for `vfx stage` (cli/stage.ts): save / list / restore of step snapshots under work/<맵>/stages/.
//   node editor/tests/stage.test.ts      (src: cli/vfx.ts)   VFX=dist node … (built dist/vfx.mjs)
// Temp folder: work/_stage_test/ (a `vfx new` level + hand-made sections/plan files and a fake song/image); removed at the end.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { STAGE_RE } from '../cli/stage.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ED = path.resolve(HERE, '..'), STUDY = path.resolve(ED, '..');
const BIN = process.env.VFX === 'dist' ? path.join(ED, 'dist/vfx.mjs') : path.join(ED, 'cli/vfx.ts');
const TMP = path.join(STUDY, 'work', '_stage_test');
let fail = 0;
const ok = (c: boolean, msg: string, detail = '') => { console.log((c ? 'ok   ' : 'FAIL ') + msg + (!c && detail ? ` — ${detail.slice(0, 300)}` : '')); if (!c) fail++; };
const run = (...args: string[]) => spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8', maxBuffer: 1 << 26 });
const J = (...args: string[]) => { const r = run(...args, '--json'); try { return { ...JSON.parse(r.stdout), _code: r.status }; } catch { throw new Error(`not JSON from ${args.join(' ')}: ${r.stdout}${r.stderr}`); } };

ok(STAGE_RE.test('01-구간') && STAGE_RE.test('12-draft a') && !STAGE_RE.test('1-x') && !STAGE_RE.test('01-') && !STAGE_RE.test('01-a/b') && !STAGE_RE.test('01-.x') && !STAGE_RE.test('_before-restore-1'), 'stage name pattern NN-이름');

fs.rmSync(TMP, { recursive: true, force: true });
const M = path.join(TMP, 'map');
fs.mkdirSync(M, { recursive: true });
const LV = path.join(M, 'lv.adofai'), SEC = path.join(M, 'lv.sections.json'), PLAN = path.join(M, 'plan.json'), MD = path.join(M, 'plan.md');
const ST = path.join(M, 'stages');
try {
  ok(run('new', LV, '--floors', '32', '--bpm', '120').status === 0, 'vfx new test level');
  fs.writeFileSync(path.join(M, 'song.ogg'), 'not really a song');
  fs.writeFileSync(path.join(M, 'img.png'), 'not really an image');
  fs.writeFileSync(SEC, JSON.stringify({ version: 1, level: 'lv.adofai', beatsPerBar: 4, majors: [{ id: 'M1', kind: 'intro', from: 0, to: 30 }], minors: [], log: [] }));

  // ---- save
  const s1 = J('stage', 'save', LV, '01-구간', '--note', '구간 승인', '--time', '2026-12-11T01:00:00Z');
  ok(s1.ok && s1.files.map((f: any) => f.name).join() === 'lv.adofai,lv.sections.json' && s1.savedAt === '2026-12-11T01:00:00.000Z' && s1.timeSource === 'arg', 'save: level + sections, --time', JSON.stringify(s1).slice(0, 300));
  ok(fs.existsSync(path.join(ST, '01-구간', 'note.json')) && !fs.existsSync(path.join(ST, '01-구간', 'song.ogg')) && !fs.existsSync(path.join(ST, '01-구간', 'img.png')), 'save: note.json written, song and image not copied');
  const note = JSON.parse(fs.readFileSync(path.join(ST, '01-구간', 'note.json'), 'utf8'));
  ok(note.version === 1 && note.stage === '01-구간' && note.note === '구간 승인' && note.level === 'lv.adofai' && typeof note.levelSha1 === 'string', 'note.json fields');
  const dup = J('stage', 'save', LV, '01-다른');
  ok(dup._code === 2 && /이미 있습니다/.test(dup.error), 'same NN refused', JSON.stringify(dup));
  ok(J('stage', 'save', LV, '1-x')._code === 2 && J('stage', 'save', LV, '03-a:b')._code === 2, 'bad names refused');

  // step 2: plan written, a comment added through vfx
  fs.writeFileSync(PLAN, JSON.stringify({ version: 1, majors: { M1: { role: '억제' } } }));
  fs.writeFileSync(MD, '# 설계\n');
  ok(run('add', LV, '--beat', '4', 'Flash', '{"duration":1}').status === 0, 'edit the level (add Flash)');
  const s2 = J('stage', 'save', LV, '02-설계');
  ok(s2.ok && s2.files.length === 4 && s2.timeSource === 'mtime', 'save 02: level, sections, plan.json, plan.md; time = mtime', JSON.stringify(s2).slice(0, 300));
  const ls = J('stage', 'list', LV);
  ok(ls.stages.map((s: any) => s.name).join() === '01-구간,02-설계' && ls.stages[1].sameAsNow === true && ls.stages[0].sameAsNow === false, 'list: order and = now', JSON.stringify(ls.stages));
  ok(/01-구간/.test(run('stage', 'list', LV).stdout), 'list text table');

  // ---- restore
  const now = fs.readFileSync(LV);
  const dry = J('stage', 'restore', LV, '01', '--dry-run');
  ok(dry.ok && !dry.saved && dry.changed.join() === 'lv.adofai' && dry.same.join() === 'lv.sections.json' && dry.keptCurrent.join() === 'plan.json,plan.md' && dry.beforeRestore === '_before-restore-1', 'restore --dry-run (NN only): plan of changes', JSON.stringify(dry));
  ok(fs.readFileSync(LV).equals(now) && !fs.existsSync(path.join(ST, '_before-restore-1')), 'dry run writes nothing');
  const r1 = J('stage', 'restore', LV, '01-구간');
  ok(r1.ok && r1.saved && r1.history?.id, 'restore: saved with a history entry', JSON.stringify(r1));
  ok(fs.readFileSync(LV).equals(fs.readFileSync(path.join(ST, '01-구간', 'lv.adofai'))), 'level is the stage-01 level');
  ok(fs.readFileSync(path.join(ST, '_before-restore-1', 'lv.adofai')).equals(now) && fs.existsSync(path.join(ST, '_before-restore-1', 'plan.json')), 'current state saved to _before-restore-1 first');
  ok(fs.existsSync(path.join(M, '_vfxedit_backup', 'lv.adofai')), 'original backup kept');
  const h = J('history', LV);
  ok(h.entries.at(-1).cmd.startsWith('vfx stage restore') && h.matches, 'history entry for the restore', JSON.stringify(h.entries.at(-1)));
  ok(run('undo', LV).status === 0 && fs.readFileSync(LV).equals(now), 'vfx undo brings the pre-restore level back');
  ok(run('redo', LV).status === 0, 'vfx redo');
  // sections restored too (and undone with the level)
  fs.writeFileSync(SEC, JSON.stringify({ version: 1, level: 'lv.adofai', majors: [{ id: 'M1', from: 0 }, { id: 'M2', from: 16 }] }));
  const r2 = J('stage', 'restore', LV, '02-설계');
  ok(r2.saved && r2.changed.includes('lv.sections.json') && r2.changed.includes('lv.adofai') && r2.beforeRestore === '_before-restore-2', 'restore 02: level + sections, _before-restore-2', JSON.stringify(r2));
  ok(fs.readFileSync(SEC).equals(fs.readFileSync(path.join(ST, '02-설계', 'lv.sections.json'))), 'sections file is the stage-02 one');
  ok(run('undo', LV).status === 0 && /M2/.test(fs.readFileSync(SEC, 'utf8')), 'undo also restores the sections file');
  run('redo', LV);
  const same = J('stage', 'restore', LV, '02-설계');
  ok(same.ok && !same.saved && same.what === '바뀐 것 없음', 'restore when already equal: nothing to do');
  ok(J('stage', 'restore', LV, '09-없음')._code === 2, 'unknown stage refused');
  ok(J('stage', 'list', LV).stages.filter((s: any) => s.auto).length === 2, 'list shows the automatic _before-restore stages');

  // ---- outside work/
  const out = path.join(STUDY, 'gen', 'out', 'vfx16', 'level.adofai');
  if (fs.existsSync(out)) {
    const o = J('stage', 'save', out, '01-x');
    ok(o._code === 2 && /work\/ 밖/.test(o.error) && /복사/.test(o.hint) && !fs.existsSync(path.join(path.dirname(out), 'stages')), 'level outside work/ refused with a hint', JSON.stringify(o));
  }
  const direct = path.join(STUDY, 'work', '_stage_test_direct.adofai'), wbk = path.join(STUDY, 'work', '_vfxedit_backup'), hadBk = fs.existsSync(wbk);
  try {
    run('new', direct, '--floors', '4', '--bpm', '120');
    ok(J('stage', 'save', direct, '01-x')._code === 2, 'level directly in work/ refused (needs a map folder)');
  } finally {
    fs.rmSync(direct, { force: true });
    fs.rmSync(hadBk ? path.join(wbk, 'history', path.basename(direct)) : wbk, { recursive: true, force: true });
  }
  ok(run('stage').status === 0 && /stages/.test(run('stage').stdout), 'vfx stage (no args) -> help');
  ok(run('stage', 'sav', LV, '03-x').status === 2 && /save\?/.test(run('stage', 'sav', LV, '03-x').stderr), 'typo -> hint');
} finally {
  fs.rmSync(TMP, { recursive: true, force: true });
}
console.log(fail ? `\n${fail} FAILED` : '\nall ok');
process.exit(fail ? 1 : 0);
