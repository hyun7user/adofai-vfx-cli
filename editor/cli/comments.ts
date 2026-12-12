// vfx comments — stage notes as EditorComment events on each major section's first tile.
//   vfx comments <레벨> list [--json]
//   vfx comments <레벨> sync [--plan plan.json] [--dry-run] [--json]
//   vfx comments <레벨> clear [--dry-run] [--json]
// Our comments start with "[direct] " (src/core/comments.ts); a comment without it is a person's and is never touched.
// sync reads <레벨 이름>.sections.json next to the level (+ plan.json next to it, or --plan) and keeps/changes/adds/removes
// our comments; clear removes all of ours (for the final level). Writes go through `vfx batch` (validation, the original
// kept in _vfxedit_backup/, one history entry), never by editing the file here.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { AdofaiDoc } from '../src/core/doc.ts';
import { floorTimes, eventTime, secToBeat, beatToSec, timeToFloor } from '../src/core/timing.ts';
import type { FloorTimes } from '../src/core/timing.ts';
import { itemIds, suggest } from '../src/core/edit.ts';
import { DIRECT_PREFIX, isDirect, directId, checkSections, checkPlan, majorText, planSync, syncOps, clearOps } from '../src/core/comments.ts';
import type { Existing, Desired, Sections, Plan } from '../src/core/comments.ts';

export type InnerResult = { code: number; out: string; err: string };
export type CommentsIO = { cwd: string; out: (s: string) => void; err: (s: string) => void; vfx: (argv: string[]) => Promise<InnerResult> };

class CommentsError extends Error { hint: string; constructor(m: string, hint = '') { super(m); this.hint = hint; } }
const fail = (m: string, hint = ''): never => { throw new CommentsError(m, hint); };

const SUBS = ['list', 'sync', 'clear'];
const BOOL = new Set(['json', 'dry-run', 'pretty', 'force']);
const VALUE = new Set(['plan']);
const SUB_OPTS: Record<string, string[]> = { list: [], sync: ['plan', 'dry-run', 'force'], clear: ['dry-run', 'force'] };

const HELP = `vfx comments — 구간 표시 주석(EditorComment, 본문이 "${DIRECT_PREFIX}" 로 시작하는 것만 우리 것)
  vfx comments <레벨> list [--json]                         레벨의 모든 EditorComment (우리 것·사람 것 표시)
  vfx comments <레벨> sync [--plan plan.json] [--dry-run]   <레벨>.sections.json 의 대구간마다 첫 타일에
                                                           "[direct] M2 드롭 · 역할 폭발 · 룩 … · 전환 M1→M2 화이트아웃(강)"
                                                           (역할·룩·전환은 plan.json 이 있을 때; 기본은 레벨 옆 plan.json).
                                                           같은 문구는 두고, 다르면 바꾸고, 없어진 구간 것은 지움. 사람 주석은 안 건드림
  vfx comments <레벨> clear [--dry-run]                     우리 주석만 전부 지움 (최종본용)
쓰기는 vfx batch 로 (검증·_vfxedit_backup/ 원본·편집 기록 1개, vfx undo 로 되돌림).`;

function parse(argv: string[]) {
  const pos: string[] = [], opt: Record<string, any> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--') && a.length > 2) {
      const eq = a.indexOf('='), k = eq > 0 ? a.slice(2, eq) : a.slice(2);
      if (k === 'help') { opt.help = true; continue; }
      if (!BOOL.has(k) && !VALUE.has(k)) { const s = suggest(k, [...BOOL, ...VALUE]); fail(`알 수 없는 옵션 --${k}`, `${s ? `--${s}? ` : ''}vfx comments help`); }
      if (eq > 0) opt[k] = a.slice(eq + 1);
      else if (BOOL.has(k)) opt[k] = true;
      else { if (i + 1 >= argv.length) fail(`--${k} 뒤에 값이 필요합니다`, '예: --plan plan.json'); opt[k] = argv[++i]; }
    } else pos.push(a);
  }
  return { pos, opt };
}

const r3 = (x: number) => Math.round(x * 1000) / 1000;
const dw = (s: string) => { let n = 0; for (const ch of s) n += /[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦]/.test(ch) ? 2 : 1; return n; };
const clip = (s: string, n: number) => (dw(s) <= n ? s : [...s].slice(0, n - 1).join('') + '…');
function table(out: (s: string) => void, rows: string[][]) {
  if (!rows.length) return;
  const w = rows[0].map((_, c) => Math.max(...rows.map((r) => dw(r[c] ?? ''))));
  for (const r of rows) out(r.map((v, c) => (c === r.length - 1 ? v : v + ' '.repeat(w[c] - dw(v)))).join('  ').trimEnd());
}

/** the sections file next to a level: <name without .adofai>.sections.json */
export const sectionsPath = (level: string) => path.join(path.dirname(level), path.basename(level).replace(/\.adofai$/i, '') + '.sections.json');

type Lv = { file: string; doc: AdofaiDoc; ft: FloorTimes; comments: (Existing & { beat: number })[] };
function readLevel(file: string): Lv {
  if (!fs.existsSync(file)) fail(`레벨 파일이 없습니다: ${file}`, '레벨 폴더 안의 .adofai 파일을 가리키세요.');
  if (fs.statSync(file).isDirectory()) fail(`폴더가 아니라 .adofai 파일을 주세요: ${file}`);
  let doc: AdofaiDoc;
  try { doc = new AdofaiDoc(new TextDecoder('utf-8', { ignoreBOM: true }).decode(fs.readFileSync(file))); }
  catch (e: any) { return fail(`레벨을 읽지 못했습니다: ${e?.message || e}`, 'vfx summary 로 레벨이 읽히는지 먼저 보세요.'); }
  const ft = floorTimes(doc.angleData, doc.settings, doc.actions), ids = itemIds(doc.actions, 'e');
  const comments = doc.actions.map((it, i) => ({ it, id: ids[i] })).filter(({ it }) => it.obj?.eventType === 'EditorComment')
    .map(({ it, id }) => ({ id, floor: it.obj.floor | 0, comment: String(it.obj.comment ?? ''), beat: secToBeat(ft, eventTime(ft, it.obj)) }))
    .sort((a, b) => a.floor - b.floor);
  return { file, doc, ft, comments };
}

/** first tile at or after a beat (EditorComment has no angleOffset: it sits on a tile) */
export function firstTile(ft: FloorTimes, beat: number): number {
  const [f, d] = timeToFloor(ft, beatToSec(ft, beat));
  const g = Math.abs(d) > 1e-6 ? f + 1 : f;
  return Math.max(0, Math.min(ft.n - 1, g));
}

function readJson(file: string, what: string) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, '')); }
  catch (e: any) { return fail(`${what} 를 읽지 못했습니다: ${file} (${e?.message || e})`, '계약 형식의 JSON 인지 확인하세요.'); }
}

/** run `vfx batch` (inside this vfx call) and give back its JSON */
async function batch(io: CommentsIO, level: string, ops: any[], o: Record<string, any>) {
  // the ops go through a temp file (@file): the history entry then reads "vfx batch <레벨> @params", not the whole JSON
  const tmp = path.join(os.tmpdir(), `vfx-comments-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
  fs.writeFileSync(tmp, JSON.stringify(ops));
  let r: InnerResult;
  try { r = await io.vfx(['batch', level, '@' + tmp, ...(o['dry-run'] ? ['--dry-run'] : []), ...(o.force ? ['--force'] : []), '--json']); }
  finally { fs.rmSync(tmp, { force: true }); }
  let j: any = null;
  try { j = JSON.parse(r.out); } catch { /* below */ }
  if (!j) fail(`vfx batch 결과를 읽지 못했습니다 (코드 ${r.code})`, (r.out + r.err).trim().slice(0, 300));
  return { code: r.code, j };
}

export async function runComments(argv: string[], io: CommentsIO): Promise<number> {
  let json = false, pretty = false;
  const out = (s = '') => io.out(s + '\n');
  try {
    const { pos, opt } = parse(argv);
    json = !!opt.json; pretty = !!opt.pretty;
    const J = (v: any) => out(JSON.stringify(v, null, pretty ? 2 : undefined));
    if (opt.help || !pos.length || pos[0] === 'help') { out(HELP); return 0; }
    const levelArg = pos[0], sub = pos[1];
    if (SUBS.includes(levelArg)) fail(`레벨을 먼저 주세요: vfx comments <레벨> ${levelArg}`, `예: vfx comments work/맵/level.adofai ${levelArg}`);
    if (!sub) fail('할 일이 필요합니다: list | sync | clear', `예: vfx comments ${levelArg} list`);
    if (!SUBS.includes(sub)) { const s = suggest(sub, SUBS); fail(`알 수 없는 할 일: ${sub}`, `${s ? `${s}? ` : ''}list | sync | clear`); }
    if (pos.length > 2) fail(`남는 인자: ${pos.slice(2).join(' ')}`, HELP.split('\n').find((l) => l.includes(` ${sub} `))?.trim() ?? '');
    for (const k of Object.keys(opt)) if (!['json', 'pretty'].includes(k) && !SUB_OPTS[sub].includes(k)) fail(`comments ${sub} 에는 --${k} 옵션이 없습니다`, `옵션: ${SUB_OPTS[sub].map((x) => '--' + x).join(' ') || '없음'}`);
    const file = path.resolve(io.cwd, levelArg);
    const L = readLevel(file);
    const rel = path.basename(file);

    if (sub === 'list') {
      const rows = L.comments.map((c) => ({ id: c.id, floor: c.floor, beat: r3(c.beat), ours: isDirect(c.comment), section: directId(c.comment), comment: c.comment }));
      if (json) { J({ ok: true, level: rel, comments: rows, ours: rows.filter((r) => r.ours).length, human: rows.filter((r) => !r.ours).length }); return 0; }
      if (!rows.length) { out(`${rel}: EditorComment 없음`); return 0; }
      table(out, [['id', '타일', '박', '누구', '본문'], ...rows.map((r) => [r.id, String(r.floor), String(r.beat), r.ours ? '우리' : '사람', clip(r.comment.replace(/\s+/g, ' '), 80)])]);
      out(`우리 주석 ${rows.filter((r) => r.ours).length}개 · 사람 주석 ${rows.filter((r) => !r.ours).length}개 (사람 것은 sync·clear 가 건드리지 않음)`);
      return 0;
    }

    if (sub === 'clear') {
      const ops = clearOps(L.comments);
      const n = ops[0]?.ids.length ?? 0, human = L.comments.length - n;
      if (!ops.length) {
        if (json) J({ ok: true, level: rel, removed: [], human, saved: false, what: '바뀐 것 없음' });
        else out(`지울 우리 주석이 없습니다 (사람 주석 ${human}개는 그대로)`);
        return 0;
      }
      const { code, j } = await batch(io, file, ops, opt);
      const removed = L.comments.filter((c) => isDirect(c.comment)).map((c) => ({ id: c.id, floor: c.floor, comment: c.comment }));
      if (json) { J({ ok: j.ok !== false, level: rel, removed, human, saved: !!j.saved, dryRun: !!opt['dry-run'], batch: j }); return code; }
      out(`${opt['dry-run'] ? '미리보기(저장 안 함)' : j.saved ? '저장함' : '저장하지 않음'}: 우리 주석 ${removed.length}개 지움 · 사람 주석 ${human}개 그대로`);
      for (const r of removed) out(`  - 타일 ${r.floor}  ${clip(r.comment, 70)}`);
      tail(out, j);
      return code;
    }

    // sync
    const sp = sectionsPath(file);
    if (!fs.existsSync(sp)) fail(`구간 파일이 없습니다: ${path.basename(sp)}`, `vfx sections ${rel} suggest --write 로 먼저 만드세요 (레벨 옆 <레벨 이름>.sections.json).`);
    const S = readJson(sp, '구간 파일') as Sections;
    const bad = checkSections(S);
    if (bad.length) fail(`구간 파일 형식이 맞지 않습니다: ${path.basename(sp)}\n  ${bad.slice(0, 8).join('\n  ')}`, '계약(version 1, majors[{id, kind, from, to …}])대로 고치거나 vfx sections 로 다시 만드세요.');
    const notes: string[] = [];
    if (S.level && S.level !== rel) notes.push(`구간 파일의 level 이 "${S.level}" 입니다 (이 레벨은 "${rel}")`);
    let plan: Plan | null = null, planFile: string | null = null;
    if (opt.plan) { planFile = path.resolve(io.cwd, String(opt.plan)); if (!fs.existsSync(planFile)) fail(`plan 파일이 없습니다: ${opt.plan}`, '경로를 확인하거나 --plan 없이 (레벨 옆 plan.json 이 있으면 그것을 씀).'); }
    else if (fs.existsSync(path.join(path.dirname(file), 'plan.json'))) planFile = path.join(path.dirname(file), 'plan.json');
    if (planFile) {
      plan = readJson(planFile, 'plan 파일');
      const pb = checkPlan(plan);
      if (pb.length) fail(`plan 파일 형식이 맞지 않습니다: ${path.basename(planFile)}\n  ${pb.join('\n  ')}`, 'plan.json 계약(version 1, majors{M1:{role, look …}}, transitions[…])대로 고치세요.');
      for (const id of Object.keys(plan!.majors ?? {})) if (!S.majors.some((m) => m.id === id)) notes.push(`plan.json 의 ${id} 는 구간 파일에 없습니다 (주석 안 씀)`);
    }
    const desired: Desired[] = S.majors.map((m) => ({ major: m.id, floor: firstTile(L.ft, m.from), text: majorText(m, plan) }));
    const p = planSync(L.comments, desired);
    const ops = syncOps(p);
    const summary = { keep: p.keep, add: p.add, change: p.change, remove: p.remove, human: p.human };
    if (!ops.length) {
      if (json) { J({ ok: true, level: rel, sections: path.basename(sp), plan: planFile ? path.basename(planFile) : null, ...summary, saved: false, what: '바뀐 것 없음', notes }); return 0; }
      out(`바뀐 것 없음: 우리 주석 ${p.keep.length}개가 이미 구간 파일과 같습니다 (사람 주석 ${p.human}개 그대로)`);
      for (const n of notes) out(`주의: ${n}`);
      return 0;
    }
    const { code, j } = await batch(io, file, ops, opt);
    if (json) { J({ ok: j.ok !== false, level: rel, sections: path.basename(sp), plan: planFile ? path.basename(planFile) : null, ...summary, saved: !!j.saved, dryRun: !!opt['dry-run'], notes, batch: j }); return code; }
    out(`${opt['dry-run'] ? '미리보기(저장 안 함)' : j.saved ? '저장함' : '저장하지 않음'}: 구간 ${S.majors.length}개 · 그대로 ${p.keep.length} · 새로 ${p.add.length} · 바꿈 ${p.change.length} · 지움 ${p.remove.length} · 사람 주석 ${p.human}개 그대로${planFile ? ` · plan ${path.basename(planFile)}` : ' · plan 없음(구간 이름만)'}`);
    for (const a of p.add) out(`  + 타일 ${a.floor}  ${clip(a.text, 80)}`);
    for (const c of p.change) out(`  ~ 타일 ${c.moved ? `${c.fromFloor}→${c.floor}` : c.floor}  ${clip(c.text, 80)}`);
    for (const r of p.remove) out(`  - 타일 ${r.floor}  ${clip(r.comment, 60)} (${r.reason})`);
    for (const n of notes) out(`주의: ${n}`);
    tail(out, j);
    return code;
  } catch (e: any) {
    if (!(e instanceof CommentsError)) throw e;
    if (json) io.out(JSON.stringify({ ok: false, error: e.message, hint: e.hint }, null, pretty ? 2 : undefined) + '\n');
    else { io.err(`오류: ${e.message}\n`); if (e.hint) io.err(`고치는 법: ${e.hint}\n`); }
    return 2;
  }
}

/** the batch result's last lines (validation, backup, history) in text mode */
function tail(out: (s?: string) => void, j: any) {
  if (j.ok === false) {
    out(`저장하지 않음: ${j.error || '검증 오류'}${j.failed?.error ? ` — ${j.failed.error}` : ''}`);
    if (j.failed?.hint || j.hint) out(`고치는 법: ${j.failed?.hint || j.hint}`);
    return;
  }
  const v = j.validate;
  if (v) out(`검증: 오류 ${v.errors} · 경고 ${v.warnings}${v.errorsBefore + v.warningsBefore ? ` (편집 전 ${v.errorsBefore} · ${v.warningsBefore})` : ''}`);
  if (j.backups?.length) out(`원본 백업: ${j.backups.join(', ')}`);
  if (j.history?.id) out(`기록: ${j.history.id} (되돌리기: vfx undo · 목록: vfx history)`);
}
