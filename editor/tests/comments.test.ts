// Tests for `vfx comments` (cli/comments.ts) and its pure part (src/core/comments.ts), on hand-made sections/plan files.
//   node editor/tests/comments.test.ts      (src: cli/vfx.ts)   VFX=dist node … (built dist/vfx.mjs)
// Temp folder: work/_comments_test/ (a `vfx new` level); removed at the end.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DIRECT_PREFIX, isDirect, directId, majorText, planSync, syncOps, clearOps, checkSections, checkPlan } from '../src/core/comments.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ED = path.resolve(HERE, '..'), STUDY = path.resolve(ED, '..');
const BIN = process.env.VFX === 'dist' ? path.join(ED, 'dist/vfx.mjs') : path.join(ED, 'cli/vfx.ts');
const TMP = path.join(STUDY, 'work', '_comments_test');
let fail = 0;
const ok = (c: boolean, msg: string, detail = '') => { console.log((c ? 'ok   ' : 'FAIL ') + msg + (!c && detail ? ` — ${detail.slice(0, 300)}` : '')); if (!c) fail++; };
const run = (...args: string[]) => spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8', maxBuffer: 1 << 26 });
const J = (...args: string[]) => { const r = run(...args, '--json'); try { return { ...JSON.parse(r.stdout), _code: r.status }; } catch { throw new Error(`not JSON from ${args.join(' ')}: ${r.stdout}${r.stderr}`); } };

// ---- pure part
ok(isDirect('[direct] M1 인트로') && !isDirect('M1 인트로') && !isDirect('[Direct] x') && !isDirect(null), 'isDirect: only the exact prefix');
ok(directId('[direct] M2 드롭 · 역할 폭발') === 'M2' && directId('[direct] ') === null && directId('사람') === null, 'directId');
const M2 = { id: 'M2', kind: 'drop', from: 16, to: 48 };
ok(majorText(M2) === '[direct] M2 드롭', 'majorText without plan', majorText(M2));
const plan = { version: 1, majors: { M2: { role: '폭발', look: 'dream-drop-01', camera: '강' } }, transitions: [{ from: 'M1', to: 'M2', kind: '화이트아웃', strength: '강' }] };
ok(majorText(M2, plan) === '[direct] M2 드롭 · 역할 폭발 · 룩 dream-drop-01 · 전환 M1→M2 화이트아웃(강)', 'majorText with plan = contract wording', majorText(M2, plan));
{ const pf = { majors: { M2: { role: '폭발', feel: ['글리치', '공격'], intensity: 5 } } }; ok(majorText(M2, pf) === '[direct] M2 드롭 · 역할 폭발 · 느낌 글리치·공격 5', 'majorText with feel + intensity', majorText(M2, pf)); }
ok(majorText({ id: 'M3', kind: 'break', name: '조용한\n부분', from: 0 }) === '[direct] M3 브레이크 "조용한 부분"', 'majorText: name on one line');
ok(majorText({ id: 'M4', kind: 'weird', from: 0 }) === '[direct] M4 weird', 'majorText: unknown kind kept');
ok(checkSections({ version: 1, majors: [{ id: 'M1', from: 0 }] }).length === 0, 'checkSections: minimal ok');
ok(checkSections({ version: 1, majors: [{ id: 'M1', from: 0 }, { id: 'M1', from: 'x' }] }).length === 2, 'checkSections: duplicate id + bad from');
ok(checkSections({ majors: {} }).length === 2 && checkSections([]).length === 1, 'checkSections: wrong shapes');
ok(checkPlan({ version: 1, majors: [] }).length === 1 && checkPlan({}).length === 0, 'checkPlan');
{
  const ex = [
    { id: 'a', floor: 1, comment: '[direct] M1 인트로' },          // same -> keep
    { id: 'b', floor: 17, comment: '[direct] M2 드롭' },            // text changes -> set
    { id: 'c', floor: 30, comment: '[direct] M3 아웃트로' },        // tile changes -> rm + add
    { id: 'd', floor: 40, comment: '[direct] M9 기타' },            // gone -> rm
    { id: 'e', floor: 41, comment: '[direct] M1 인트로' },          // duplicate -> rm
    { id: 'h', floor: 5, comment: '사람이 쓴 메모 [direct]' },      // human -> never
  ];
  const want = [{ major: 'M1', floor: 1, text: '[direct] M1 인트로' }, { major: 'M2', floor: 17, text: '[direct] M2 드롭 · 역할 폭발' },
    { major: 'M3', floor: 49, text: '[direct] M3 아웃트로' }, { major: 'M4', floor: 60, text: '[direct] M4 기타' }];
  const p = planSync(ex, want);
  ok(p.keep.map((x) => x.id).join() === 'a', 'planSync keep', JSON.stringify(p.keep));
  ok(p.change.length === 2 && p.change[0].id === 'b' && !p.change[0].moved && p.change[1].id === 'c' && p.change[1].moved && p.change[1].floor === 49, 'planSync change (text / moved)', JSON.stringify(p.change));
  ok(p.add.length === 1 && p.add[0].major === 'M4', 'planSync add');
  ok(p.remove.map((x) => x.id + ':' + x.reason).join() === 'd:없어진 구간,e:같은 구간 중복', 'planSync remove with reasons', JSON.stringify(p.remove));
  ok(p.human === 1, 'planSync counts human comments');
  const ops = syncOps(p);
  ok(ops.length === 4 && ops[3].op === 'add' && ops[3].floor === 60 && ops[0].op === 'set' && ops[0].id === 'b' && ops[1].op === 'rm' && ops[1].ids.join() === 'c,d,e' && ops[2].op === 'add' && ops[2].floor === 49, 'syncOps: set, rm, add…', JSON.stringify(ops));
  ok(!JSON.stringify(ops).includes('"h"'), 'syncOps never names a human comment');
  ok(JSON.stringify(clearOps(ex)) === JSON.stringify([{ op: 'rm', ids: ['a', 'b', 'c', 'd', 'e'] }]) && clearOps([ex[5]]).length === 0, 'clearOps: ours only');
  ok(syncOps(planSync([{ id: 'a', floor: 1, comment: '[direct] M1 인트로' }], [want[0]])).length === 0, 'syncOps: nothing to do -> no ops');
}

// ---- CLI on a test level
fs.rmSync(TMP, { recursive: true, force: true });
fs.mkdirSync(path.join(TMP, 'm'), { recursive: true });
const LV = path.join(TMP, 'm', 'lv.adofai'), SEC = path.join(TMP, 'm', 'lv.sections.json'), PLAN = path.join(TMP, 'm', 'plan.json');
const comments = () => J('comments', LV, 'list').comments as any[];
try {
  ok(run('new', LV, '--floors', '64', '--bpm', '120').status === 0, 'vfx new test level');
  ok(run('add', LV, '--beat', '2', 'EditorComment', '{"comment":"사람 메모"}').status === 0, 'a human comment on tile 3');
  const noSec = J('comments', LV, 'sync');
  ok(noSec._code === 2 && /구간 파일이 없습니다/.test(noSec.error) && /vfx sections/.test(noSec.hint), 'sync without sections file -> error with hint', JSON.stringify(noSec));
  fs.writeFileSync(SEC, JSON.stringify({ version: 1, level: 'lv.adofai', beatsPerBar: 4, source: {}, majors: [
    { id: 'M1', kind: 'intro', name: '', from: 0, to: 16, bars: 4, conf: 0.9, lowConf: false, pinned: false, note: '' },
    { id: 'M2', kind: 'drop', name: '', from: 16.5, to: 48, bars: 8, conf: 0.8, lowConf: false, pinned: true, note: '' },
    { id: 'M3', kind: 'outro', name: '', from: 48, to: 63, bars: 4, conf: 0.5, lowConf: true, pinned: false, note: '' }], minors: [], log: [] }));
  const before = fs.readFileSync(LV);
  const dry = J('comments', LV, 'sync', '--dry-run');
  ok(dry.ok && !dry.saved && dry.add.length === 3 && fs.readFileSync(LV).equals(before), 'sync --dry-run: 3 to add, file unchanged', JSON.stringify(dry).slice(0, 300));
  ok(dry.add.map((a: any) => a.floor).join() === '1,18,49', 'first tile of each major (beat 0 = tile 1, 16.5 -> tile 18)', JSON.stringify(dry.add));
  const s1 = J('comments', LV, 'sync');
  ok(s1.ok && s1.saved && s1.batch?.history?.id, 'sync writes through vfx batch (history entry)', JSON.stringify(s1).slice(0, 300));
  ok(fs.existsSync(path.join(TMP, 'm', '_vfxedit_backup', 'lv.adofai')), 'original kept in _vfxedit_backup/');
  let cs = comments();
  ok(cs.length === 4 && cs.filter((c) => c.ours).length === 3 && cs.some((c) => c.comment === '사람 메모'), 'list: 3 ours + the human one', JSON.stringify(cs));
  const again = J('comments', LV, 'sync');
  ok(again.ok && !again.saved && again.keep.length === 3 && again.what === '바뀐 것 없음', 'sync again: nothing to do');
  fs.writeFileSync(PLAN, JSON.stringify(plan));
  const s2 = J('comments', LV, 'sync');
  ok(s2.saved && s2.change.length === 1 && s2.keep.length === 2 && s2.plan === 'plan.json', 'plan.json next to the level -> M2 text changes', JSON.stringify(s2).slice(0, 300));
  cs = comments();
  ok(cs.some((c) => c.floor === 18 && c.comment === '[direct] M2 드롭 · 역할 폭발 · 룩 dream-drop-01 · 전환 M1→M2 화이트아웃(강)'), 'contract wording on the first tile of M2');
  // a section disappears, another one moves
  const sec2 = JSON.parse(fs.readFileSync(SEC, 'utf8'));
  sec2.majors = [sec2.majors[0], { ...sec2.majors[1], from: 20 }];
  fs.writeFileSync(SEC, JSON.stringify(sec2));
  const s3 = J('comments', LV, 'sync');
  ok(s3.saved && s3.remove.length === 1 && s3.remove[0].reason === '없어진 구간' && s3.change.length === 1 && s3.change[0].moved && s3.change[0].floor === 21, 'removed section -> its comment goes; moved section -> moved comment', JSON.stringify(s3).slice(0, 400));
  cs = comments();
  ok(cs.length === 3 && cs.some((c) => c.comment === '사람 메모' && c.floor === 3), 'human comment untouched after sync');
  // --plan elsewhere / bad files
  const altPlan = path.join(TMP, 'alt-plan.json');
  fs.writeFileSync(altPlan, JSON.stringify({ version: 1, majors: { M1: { role: '억제' } } }));
  const s4 = J('comments', LV, 'sync', '--plan', altPlan, '--dry-run');
  ok(s4.ok && s4.change.some((c: any) => c.text === '[direct] M1 인트로 · 역할 억제'), '--plan uses that file', JSON.stringify(s4).slice(0, 300));
  fs.writeFileSync(SEC, '{"version":1,"majors":[{"id":"M1"}]}');
  const badSec = J('comments', LV, 'sync');
  ok(badSec._code === 2 && /형식/.test(badSec.error), 'bad sections file -> error, nothing written');
  // clear
  const cl = J('comments', LV, 'clear');
  ok(cl.saved && cl.removed.length === 2 && cl.human === 1, 'clear removes ours only', JSON.stringify(cl).slice(0, 300));
  cs = comments();
  ok(cs.length === 1 && cs[0].comment === '사람 메모', 'after clear: only the human comment');
  const cl2 = J('comments', LV, 'clear');
  ok(cl2.ok && !cl2.saved, 'clear again: nothing to do');
  // undo brings ours back (history)
  ok(run('undo', LV).status === 0 && comments().length === 3, 'vfx undo restores the cleared comments');
  // input errors
  ok(run('comments', LV, 'sinc').status === 2 && /sync\?/.test(run('comments', LV, 'sinc').stderr), 'typo in action -> hint');
  ok(run('comments', LV, 'list', '--dry-run').status === 2, 'list has no --dry-run');
  ok(run('comments').status === 0 && /\[direct\]/.test(run('comments').stdout), 'vfx comments (no args) -> help');
  ok(/vfx comments/.test(run('help').stdout), 'vfx help lists comments');
} finally {
  fs.rmSync(TMP, { recursive: true, force: true });
}
console.log(fail ? `\n${fail} FAILED` : '\nall ok');
process.exit(fail ? 1 : 0);
