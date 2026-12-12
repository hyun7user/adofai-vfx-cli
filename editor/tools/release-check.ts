// 출시 전 검사 — 레벨 하나를 읽어 RELEASE-CHECK.md(사람용)와 release-check.json(기계용)을 쓴다. 레벨은 읽기만 한다.
//   node editor/tools/release-check.ts <레벨.adofai> [--out 폴더] [--original 원본.adofai] [--json] [--quiet]
// 판정은 src/core/releasecheck.ts. 여기서는 파일을 모은다:
//   - 원본: --original > <레벨 폴더>/_vfxedit_backup/<파일>(vfx 가 처음 덮어쓸 때 남긴 원본) > stages/00-이름 의 레벨
//   - 편집 기록: _vfxedit_backup/history/<파일>/ (vfx 가 쓴 걸음 = 도구). 걸음 사이에 파일이 바깥에서 바뀌었으면
//     (해시 사슬이 끊김) 그 차이 = 바깥 편집(사람이 게임 편집기 등에서 고친 것으로 추정)
//   - 단계 스냅숏: stages/NN-이름/ (vfx stage save)
//   - 장식 생성기 이미지: 레벨 폴더 아래 manifest.json 중 generator 가 deco-gen 인 것
//   - 사람 설계 흔적: plan.json · plan.md · interview-log.md · <레벨>.sections.json
// --out 이 없으면 레벨 폴더가 work/ 아래일 때만 <레벨 폴더>/release-check/ 에 쓴다(원본 폴더에는 아무것도 쓰지 않음).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { releaseCheck, renderMarkdown } from '../src/core/releasecheck.ts';
import type { Transition, StageSnap, By, ReleaseReport } from '../src/core/releasecheck.ts';
import { History, sha1 } from '../cli/history.ts';
import { apply, invert } from '../src/core/history.ts';
import { BACKUP_DIR } from '../src/io/folder.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const WORK = path.resolve(HERE, '..', '..', 'work');
const dec = new TextDecoder('utf-8', { ignoreBOM: true });
const readText = (f: string) => dec.decode(fs.readFileSync(f));

const real = (p: string) => { try { return fs.realpathSync.native(p); } catch { return path.resolve(p); } };
const norm = (p: string) => (process.platform === 'win32' ? p.toLowerCase() : p);
/** p 가 dir 안(dir 자신 제외)에 있는가 */
export function inside(p: string, dir: string) {
  const rel = path.relative(norm(real(dir)), norm(real(p)));
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
}

export type Chain = { transitions: Transition[]; notes: string[] };

/** 원본 → 현재 걸음을 편집 기록으로 잇는다. 앞에서(원본부터 패치 적용)와 뒤에서(현재부터 역패치) 둘 다 이어 붙여
 *  바깥 편집(해시 사슬이 끊긴 곳) 양쪽 텍스트를 되도록 얻는다. 못 얻은 구간은 'unknown' 한 걸음으로 묶는다. */
export function historyChain(level: string, finalText: string, original: string | null): Chain {
  const notes: string[] = [];
  const H = new History(level);
  const ix = H.load();
  const all = ix.entries.slice(0, ix.cursor);
  if (ix.entries.length > ix.cursor) notes.push(`되돌린(undo) 편집 기록 ${ix.entries.length - ix.cursor}개는 세지 않음`);
  // 원본 해시와 맞는 기록부터 잇는다 (원본 = 어떤 기록의 before, 또는 after: vfx new 직후 백업처럼)
  let s0 = 0;
  if (original !== null && all.length) {
    const oh = sha1(original), i = all.findIndex((e) => e.before === oh);
    if (i >= 0) s0 = i; else { const j = all.findIndex((e) => e.after === oh); if (j >= 0) s0 = j + 1; }
    if (s0 > 0) notes.push(`원본보다 앞선 편집 기록 ${s0}개는 셈에서 뺌`);
  }
  const E = all.slice(s0);
  if (!E.length) {
    if (original === null) return { transitions: [], notes };
    const by: By = all.length ? 'outside' : 'unknown';
    notes.push(all.length ? '원본 뒤로 vfx 편집 기록이 없음: 원본과 다르면 바깥 편집' : 'vfx 편집 기록이 없음: 원본과 현재의 차이를 누가 만들었는지 모름');
    return { transitions: original !== finalText ? [{ by, before: original, after: finalText, what: all.length ? '마지막 vfx 편집 뒤 바깥에서 바뀜' : '편집 기록 없음' }] : [], notes };
  }
  const text = new Map<string, string | null>();   // 해시 → 텍스트 (null 해시 키 '∅' = 레벨 없음)
  const K = (h: string | null) => h ?? '∅';
  text.set('∅', null);
  if (original !== null) text.set(sha1(original), original);
  text.set(sha1(finalText), finalText);
  const body = (e: any) => { try { return H.body(e); } catch { return null; } };
  // 앞에서
  let cur: string | null | undefined = original !== null ? original : E[0].before === null ? null : undefined;
  for (const e of E) {
    if (cur === undefined) break;
    if ((cur === null ? null : sha1(cur)) !== e.before) break;
    const b = body(e); if (!b) break;
    let next: string | null;
    if (b.level.kind === 'full') next = b.level.after;
    else { const r = apply(cur ?? '', b.level.patch, false); if (!r.ok) break; next = r.text; }
    if (next === null || sha1(next) !== e.after) break;
    text.set(e.after, next); cur = next;
  }
  // 뒤에서
  cur = finalText as string | null;
  for (let j = E.length - 1; j >= 0; j--) {
    const e = E[j];
    if (cur === null || sha1(cur) !== e.after) break;
    const b = body(e); if (!b) break;
    let prev: string | null;
    if (b.level.kind === 'full') prev = b.level.before;
    else { const r = apply(cur, invert(b.level.patch), false); if (!r.ok) break; prev = r.text; }
    if ((prev === null ? null : sha1(prev)) !== e.before) break;
    text.set(K(e.before), prev); cur = prev;
  }
  // 마디: 원본 → [바깥] e.before → [도구] e.after → … → [바깥] 현재
  type Node = { h: string; by: By; cmd?: string; time?: string; what?: string };
  const nodes: Node[] = [];
  const startH = original !== null ? sha1(original) : K(E[0].before);
  if (original !== null && E[0].before !== sha1(original)) notes.push(E[0].before === null ? '첫 편집 기록이 레벨을 새로 만든 것(vfx new 등)인데 원본이 따로 주어짐' : '원본과 첫 편집 기록 사이가 이어지지 않음(오래된 기록이 지워졌거나, 첫 vfx 편집 전에 바깥에서 고침): 그 차이는 "모름"');
  let prevH = startH;
  for (const e of E) {
    if (K(e.before) !== prevH) nodes.push({ h: K(e.before), by: e === E[0] ? 'unknown' : 'outside', what: e === E[0] ? '원본과 첫 vfx 편집 사이 (기록 없음)' : '바깥에서 바뀜 (vfx 편집 사이)' });
    nodes.push({ h: e.after, by: 'tool', cmd: e.cmd, time: e.time, what: e.what });
    prevH = e.after;
  }
  const finH = sha1(finalText);
  if (finH !== prevH) nodes.push({ h: finH, by: 'outside', what: '마지막 vfx 편집 뒤 바깥에서 바뀜' });
  const transitions: Transition[] = [];
  let lastH = startH, lastText = text.get(startH);
  if (lastText === undefined) { notes.push('출발점 텍스트를 만들지 못함'); return { transitions: [], notes }; }
  const pend: Node[] = [];
  let gaps = 0;
  for (const n of nodes) {
    pend.push(n);
    const t = text.get(n.h);
    if (t === undefined || t === null) continue;
    const bys = [...new Set(pend.map((p) => p.by))];
    const by: By = bys.length === 1 ? bys[0] : 'unknown';
    if (pend.length > 1) gaps++;
    const last = pend[pend.length - 1];
    transitions.push({ by, before: lastText, after: t, cmd: pend.length === 1 ? last.cmd : undefined, time: last.time,
      what: pend.length === 1 ? last.what : `기록을 잇지 못한 ${pend.length}걸음 묶음 (${bys.join('+')})` });
    lastH = n.h; lastText = t; pend.length = 0;
  }
  if (pend.length) notes.push(`마지막 ${pend.length}걸음의 텍스트를 만들지 못함`);
  if (gaps) notes.push(`편집 기록을 다 잇지 못해 ${gaps}곳을 묶어 셈(누가 했는지 섞이면 "모름")`);
  const outside = transitions.filter((t) => t.by === 'outside').length;
  notes.push(`vfx 편집 기록 ${E.length}개${outside ? `, 그 사이 바깥 편집 ${outside}곳` : ', 바깥 편집 없음'}`);
  void lastH;
  return { transitions, notes };
}

/** stages/NN-이름 폴더의 레벨 (이름 순, _before-restore 제외) */
export function readStages(level: string): StageSnap[] {
  const root = path.join(path.dirname(level), 'stages');
  if (!fs.existsSync(root)) return [];
  const out: StageSnap[] = [];
  for (const name of fs.readdirSync(root).sort()) {
    if (!/^\d{2}-/.test(name)) continue;
    const dir = path.join(root, name);
    if (!fs.statSync(dir).isDirectory()) continue;
    let lv: string | undefined;
    try { const n = JSON.parse(fs.readFileSync(path.join(dir, 'note.json'), 'utf8')); if (typeof n.level === 'string') lv = n.level; } catch { /* none */ }
    if (!lv || !fs.existsSync(path.join(dir, lv))) lv = fs.readdirSync(dir).find((f) => f === path.basename(level)) ?? fs.readdirSync(dir).find((f) => /\.adofai$/i.test(f));
    if (lv) out.push({ name, text: readText(path.join(dir, lv)) });
  }
  return out;
}

/** 레벨 폴더 아래(깊이 3, 백업·stages 제외) deco-gen manifest 의 이미지 → 레벨 폴더 기준 경로 */
export function decoGenImages(levelDir: string): string[] {
  const out = new Set<string>();
  const walk = (d: string, depth: number) => {
    let ents: fs.Dirent[] = [];
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { if (depth < 3 && e.name !== BACKUP_DIR && e.name !== 'stages' && !e.name.startsWith('.')) walk(p, depth + 1); continue; }
      if (e.name !== 'manifest.json') continue;
      try {
        const m = JSON.parse(fs.readFileSync(p, 'utf8'));
        if (!String(m.generator || '').includes('deco-gen') || !Array.isArray(m.files)) continue;
        for (const f of m.files) {
          const abs = path.resolve(d, String(f.file || path.basename(String(f.image || ''))));
          out.add(path.relative(levelDir, abs).split(path.sep).join('/'));
          if (typeof f.image === 'string') out.add(f.image.replace(/\\/g, '/'));
        }
      } catch { /* not ours */ }
    }
  };
  walk(levelDir, 0);
  return [...out];
}

export type GatherResult = { original: string | null; originalSource?: string; chain: Chain; stages: StageSnap[]; decoGen: string[]; humanDesign: string[] };
export function gather(level: string, finalText: string, originalArg?: string): GatherResult {
  const dir = path.dirname(level), base = path.basename(level);
  const stages = readStages(level);
  let original: string | null = null, originalSource: string | undefined;
  const bk = path.join(dir, BACKUP_DIR, base);
  const ix = new History(level).load();
  const created = ix.cursor > 0 && ix.entries[0].before === null;   // 첫 기록이 레벨을 새로 만듦(vfx new·apply)
  if (originalArg) { original = readText(originalArg); originalSource = originalArg; }
  else if (created) { original = null; originalSource = `없음 — 레벨을 도구가 새로 만듦(${ix.entries[0].cmd.split(' ').slice(0, 2).join(' ')}): 빈 레벨에서 출발`; }
  else if (fs.existsSync(bk)) { original = readText(bk); originalSource = `${BACKUP_DIR}/${base} (vfx 가 처음 덮어쓸 때 남긴 원본)`; }
  else if (stages.length && /^00-/.test(stages[0].name)) { original = stages[0].text; originalSource = `stages/${stages[0].name}`; }
  const chain = historyChain(level, finalText, original);
  const humanDesign = ['plan.json', 'plan.md', 'interview-log.md', base.replace(/\.adofai$/i, '.sections.json')].filter((f) => fs.existsSync(path.join(dir, f)));
  return { original, originalSource, chain, stages, decoGen: decoGenImages(dir), humanDesign };
}

export function runReleaseCheck(level: string, opt: { original?: string; generatedAt?: string } = {}): ReleaseReport {
  const finalText = readText(level);
  const g = gather(level, finalText, opt.original);
  const rel = inside(level, WORK) ? 'work/' + path.relative(WORK, level).split(path.sep).join('/') : level;
  return releaseCheck(finalText, {
    original: g.original, originalSource: g.originalSource, transitions: g.chain.transitions, historyNotes: g.chain.notes,
    stages: g.stages, decoGenImages: g.decoGen, humanDesign: g.humanDesign,
  }, { level: rel, generatedAt: opt.generatedAt });
}

/** JSON 에서 큰 값(임계값 사본 등)은 그대로 두되 레벨 텍스트는 넣지 않는다 */
export function writeReport(R: ReleaseReport, outDir: string) {
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'RELEASE-CHECK.md'), renderMarkdown(R));
  fs.writeFileSync(path.join(outDir, 'release-check.json'), JSON.stringify(R, null, 1));
}

const HELP = `출시 전 검사 (레벨은 읽기만 함)
  node editor/tools/release-check.ts <레벨.adofai> [--out 폴더] [--original 원본.adofai] [--json] [--quiet]
    --out       보고서 폴더. 없으면 레벨이 work/ 아래일 때만 <레벨 폴더>/release-check/
    --original  원본 레벨(기본: _vfxedit_backup/<파일> → stages/00-*)
    --json      보고서 JSON 을 표준 출력으로
  쓰는 파일: RELEASE-CHECK.md, release-check.json`;

function main(argv: string[]) {
  const pos: string[] = [], o: Record<string, any> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') { console.log(HELP); return 0; }
    if (a === '--json' || a === '--quiet') { o[a.slice(2)] = true; continue; }
    if (a === '--out' || a === '--original') { if (i + 1 >= argv.length) { console.error(`${a} 뒤에 경로가 필요합니다`); return 2; } o[a.slice(2)] = argv[++i]; continue; }
    if (a.startsWith('--')) { console.error(`알 수 없는 옵션 ${a}\n${HELP}`); return 2; }
    pos.push(a);
  }
  if (pos.length !== 1) { console.error(HELP); return 2; }
  const level = path.resolve(pos[0]);
  if (!fs.existsSync(level) || fs.statSync(level).isDirectory()) { console.error(`레벨 파일이 없습니다: ${pos[0]}`); return 2; }
  let out: string;
  if (o.out) out = path.resolve(o.out);
  else if (inside(level, WORK)) out = path.join(path.dirname(level), 'release-check');
  else { console.error(`레벨이 work/ 밖에 있습니다. 원본 폴더에는 쓰지 않으니 --out 으로 보고서 폴더를 주세요.`); return 2; }
  const ldir = path.dirname(level);
  if (!inside(level, WORK) && (norm(real(out)) === norm(real(ldir)) || inside(out, ldir))) { console.error('work/ 밖(원본일 수 있는) 레벨 폴더 안에는 쓰지 않습니다. 다른 --out 을 주세요.'); return 2; }
  const R = runReleaseCheck(level, { original: o.original ? path.resolve(o.original) : undefined });
  writeReport(R, out);
  if (o.json) console.log(JSON.stringify(R, null, 1));
  else if (!o.quiet) {
    console.log(`순정 플레이: ${R.vanilla.label}`);
    console.log(`광과민성:   ${R.photo.gradeLabel} (1초 최대 ${R.photo.stats.maxPerSec}회, 구간 ${R.photo.segments.length}개)${R.photo.warnRecommended ? ' — 경고 권장' : ''}`);
    console.log(`AI 사용:    태그 제안 ${R.ai.overall.tag}${R.ai.overall.question ? ' (질문 칸 있음)' : ''}`);
    console.log(`→ ${path.join(out, 'RELEASE-CHECK.md')}`);
  }
  return 0;
}

const isMain = (() => { try { return real(process.argv[1] || '') === real(fileURLToPath(import.meta.url)); } catch { return false; } })();
if (isMain) process.exitCode = main(process.argv.slice(2));
