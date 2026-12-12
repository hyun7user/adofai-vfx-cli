// vfx stage — snapshots of a level at each review step (copy → sections → plan → drafts → merge → polish).
//   vfx stage save    <레벨> <NN-이름> [--note 글] [--time ISO시각] [--json]
//   vfx stage list    <레벨> [--json]
//   vfx stage restore <레벨> <NN-이름|NN> [--dry-run] [--time ISO시각] [--json]
// A stage is work/<맵 폴더>/stages/NN-<이름>/ with the level file, <레벨 이름>.sections.json, plan.json, plan.md (when
// present) and note.json. Music and images are not copied (size). The map folder is the level's folder and must be under
// work/ (a work copy: originals are never written). NN must be new in that folder.
// restore puts the stage's level (and its sections/plan files) back in place of the current ones: the current files are
// first saved to stages/_before-restore-<n>/, the first overwrite keeps the original in _vfxedit_backup/, and the write
// is one entry of the level's edit history (vfx undo brings the current state back).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AdofaiDoc } from '../src/core/doc.ts';
import { suggest } from '../src/core/edit.ts';
import { History, sha1 } from './history.ts';
import { NodeFolder } from './nodefs.ts';
import { sectionsPath } from './comments.ts';

export type StageIO = { cwd: string; out: (s: string) => void; err: (s: string) => void };

class StageError extends Error { hint: string; constructor(m: string, hint = '') { super(m); this.hint = hint; } }
const fail = (m: string, hint = ''): never => { throw new StageError(m, hint); };

const HERE = path.dirname(fileURLToPath(import.meta.url));
/** the editor folder (src: editor/cli, dist: editor/dist/js/cli) */
function editorRoot() {
  for (let d = HERE, i = 0; i < 5; i++, d = path.dirname(d)) if (fs.existsSync(path.join(d, 'package.json')) && fs.existsSync(path.join(d, 'src', 'core'))) return d;
  return path.resolve(HERE, '..');
}
/** the study's work/ folder (git-ignored copies of maps) */
export const workRoot = () => path.join(path.dirname(editorRoot()), 'work');

export const STAGES_DIR = 'stages';
export const BEFORE_RESTORE = '_before-restore-';
/** NN-이름: two digits, a dash, a name usable as a folder name */
export const STAGE_RE = /^(\d{2})-([^\\/:*?"<>|\s.][^\\/:*?"<>|]*)$/;
const PLAN_FILES = ['plan.json', 'plan.md'];

const SUBS = ['save', 'list', 'restore'];
const BOOL = new Set(['json', 'dry-run', 'pretty']);
const VALUE = new Set(['note', 'time']);
const SUB_OPTS: Record<string, string[]> = { save: ['note', 'time'], list: [], restore: ['dry-run', 'time'] };

const HELP = `vfx stage — 단계 스냅숏 (work/<맵 폴더>/stages/NN-<이름>/)
  vfx stage save    <레벨> <NN-이름> [--note 글] [--time ISO시각]
                    레벨 파일·<레벨 이름>.sections.json·plan.json·plan.md(있는 것)·note.json 을 복사. 음악·이미지는 복사 안 함.
                    레벨은 work/ 아래 맵 폴더에 있어야 함(원본 말고 work/ 사본). NN 이 이미 있으면 거부.
                    note.json 의 시각은 --time, 없으면 레벨 파일 수정 시각
  vfx stage list    <레벨>                      단계 표 (= 는 지금 레벨과 같은 단계)
  vfx stage restore <레벨> <NN-이름|NN> [--dry-run]
                    그 단계의 레벨(과 구간·plan 파일)을 지금 자리에 되돌림. 되돌리기 전 지금 것을 stages/${BEFORE_RESTORE}<n>/ 에 자동 저장,
                    처음 덮어쓸 때 원본은 _vfxedit_backup/, 편집 기록 1개(vfx undo 로 지금 상태로 돌아감)`;

function parse(argv: string[]) {
  const pos: string[] = [], opt: Record<string, any> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--') && a.length > 2) {
      const eq = a.indexOf('='), k = eq > 0 ? a.slice(2, eq) : a.slice(2);
      if (k === 'help') { opt.help = true; continue; }
      if (!BOOL.has(k) && !VALUE.has(k)) { const s = suggest(k, [...BOOL, ...VALUE]); fail(`알 수 없는 옵션 --${k}`, `${s ? `--${s}? ` : ''}vfx stage help`); }
      if (eq > 0) opt[k] = a.slice(eq + 1);
      else if (BOOL.has(k)) opt[k] = true;
      else { if (i + 1 >= argv.length) fail(`--${k} 뒤에 값이 필요합니다`, k === 'time' ? '예: --time 2026-12-11T10:00:00Z' : '예: --note "구간 승인"'); opt[k] = argv[++i]; }
    } else pos.push(a);
  }
  return { pos, opt };
}

const dw = (s: string) => { let n = 0; for (const ch of s) n += /[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦]/.test(ch) ? 2 : 1; return n; };
const clip = (s: string, n: number) => (dw(s) <= n ? s : [...s].slice(0, n - 1).join('') + '…');
function table(out: (s: string) => void, rows: string[][]) {
  if (!rows.length) return;
  const w = rows[0].map((_, c) => Math.max(...rows.map((r) => dw(r[c] ?? ''))));
  for (const r of rows) out(r.map((v, c) => (c === r.length - 1 ? v : v + ' '.repeat(w[c] - dw(v)))).join('  ').trimEnd());
}

const real = (p: string) => { try { return fs.realpathSync.native(p); } catch { return path.resolve(p); } };
const norm = (p: string) => (process.platform === 'win32' ? p.toLowerCase() : p);
/** the level's folder must be a folder under work/ (not work/ itself) */
export function checkInWork(level: string, work = workRoot()) {
  const rel = path.relative(norm(real(work)), norm(real(path.dirname(level))));
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    fail(rel ? `레벨이 work/ 밖에 있습니다: ${level}` : `레벨이 work/ 바로 아래에 있습니다: ${level}`,
      `원본은 건드리지 않습니다. 맵 폴더 전체를 ${path.join(work, '<맵 이름>')}/ 로 복사한 뒤 그 사본으로 하세요 (stages/ 는 맵 폴더 안에 만듦).`);
  }
}

function levelArg(io: StageIO, p: string | undefined, sub: string) {
  if (!p) fail(`stage ${sub}: 레벨 파일 경로가 필요합니다`, `예: vfx stage ${sub} work/맵/level.adofai${sub === 'list' ? '' : ' 01-구간'}`);
  const f = path.resolve(io.cwd, p!);
  if (!fs.existsSync(f)) fail(`레벨 파일이 없습니다: ${p}`, '레벨 폴더 안의 .adofai 파일을 가리키세요.');
  if (fs.statSync(f).isDirectory()) fail(`폴더가 아니라 .adofai 파일을 주세요: ${p}`);
  return f;
}
function timeArg(t: any, fallback: () => Date): { at: string; source: 'arg' | 'mtime' } {
  if (t == null) return { at: fallback().toISOString(), source: 'mtime' };
  const d = new Date(String(t));
  if (isNaN(d.getTime())) fail(`--time 이 시각이 아닙니다: ${t}`, '예: --time 2026-12-11T10:00:00Z');
  return { at: d.toISOString(), source: 'arg' };
}

/** the files that make up a stage for this level: [name in the stage folder / next to the level] */
function stageFiles(level: string): string[] {
  return [path.basename(level), path.basename(sectionsPath(level)), ...PLAN_FILES];
}

type StageInfo = { name: string; dir: string; nn: number | null; auto: boolean; note: any | null; level: string | null };
function readStages(level: string): StageInfo[] {
  const root = path.join(path.dirname(level), STAGES_DIR);
  if (!fs.existsSync(root)) return [];
  const res: StageInfo[] = [];
  for (const e of fs.readdirSync(root, { withFileTypes: true })) {
    if (!e.isDirectory()) continue;
    const dir = path.join(root, e.name), m = STAGE_RE.exec(e.name);
    let note: any = null;
    try { note = JSON.parse(fs.readFileSync(path.join(dir, 'note.json'), 'utf8')); } catch { /* none */ }
    const lv = typeof note?.level === 'string' && fs.existsSync(path.join(dir, note.level)) ? note.level : fs.readdirSync(dir).find((n) => /\.adofai$/i.test(n)) ?? null;
    res.push({ name: e.name, dir, nn: m ? +m[1] : null, auto: e.name.startsWith(BEFORE_RESTORE), note, level: lv });
  }
  const autoN = (s: StageInfo) => Number(s.name.slice(BEFORE_RESTORE.length)) || 0;
  return res.sort((a, b) => (a.auto !== b.auto ? (a.auto ? 1 : -1) : a.auto ? autoN(a) - autoN(b) : (a.nn ?? 999) - (b.nn ?? 999) || a.name.localeCompare(b.name)));
}

/** copy the stage files that exist next to `level` into `dir` (created; must not exist) and write note.json */
function snapshot(level: string, dir: string, name: string, at: { at: string; source: string }, noteText: string, extra: Record<string, any> = {}) {
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  fs.mkdirSync(dir);   // fails if it exists: two saves never share a folder
  const files: { name: string; bytes: number; sha1: string }[] = [];
  const src = path.dirname(level), names = stageFiles(level);
  for (const n of names) {
    const f = path.join(src, n);
    if (!fs.existsSync(f)) continue;
    fs.copyFileSync(f, path.join(dir, n), fs.constants.COPYFILE_EXCL);
    const b = fs.readFileSync(f);
    files.push({ name: n, bytes: b.length, sha1: sha1(b) });
  }
  const note = { version: 1, stage: name, level: path.basename(level), savedAt: at.at, timeSource: at.source, note: noteText, files, levelSha1: files[0]?.sha1 ?? null, ...extra };
  fs.writeFileSync(path.join(dir, 'note.json'), JSON.stringify(note, null, 2) + '\n', { flag: 'wx' });
  return note;
}

export async function runStage(argv: string[], io: StageIO): Promise<number> {
  let json = false, pretty = false;
  const out = (s = '') => io.out(s + '\n');
  try {
    const { pos, opt } = parse(argv);
    json = !!opt.json; pretty = !!opt.pretty;
    const J = (v: any) => out(JSON.stringify(v, null, pretty ? 2 : undefined));
    if (opt.help || !pos.length || pos[0] === 'help') { out(HELP); return 0; }
    const sub = pos[0];
    if (!SUBS.includes(sub)) { const s = suggest(sub, SUBS); fail(`알 수 없는 할 일: ${sub}`, `${s ? `${s}? ` : ''}save | list | restore (vfx stage help)`); }
    for (const k of Object.keys(opt)) if (!['json', 'pretty'].includes(k) && !SUB_OPTS[sub].includes(k)) fail(`stage ${sub} 에는 --${k} 옵션이 없습니다`, `옵션: ${SUB_OPTS[sub].map((x) => '--' + x).join(' ') || '없음'}`);
    const want = sub === 'list' ? 2 : 3;
    if (pos.length > want) fail(`남는 인자: ${pos.slice(want).join(' ')}`, '이름에 빈칸이 있으면 따옴표로 묶으세요 (vfx stage help)');
    const level = levelArg(io, pos[1], sub), rel = path.basename(level);
    const cur = new Uint8Array(fs.readFileSync(level)), curSha = sha1(cur);

    if (sub === 'list') {
      const st = readStages(level);
      const rows = st.map((s) => ({ name: s.name, auto: s.auto, savedAt: s.note?.savedAt ?? null, note: s.note?.note ?? '', files: (s.note?.files ?? []).map((f: any) => f.name), level: s.level,
        sameAsNow: s.note?.levelSha1 ? s.note.levelSha1 === curSha : null }));
      if (json) { J({ ok: true, level: rel, stagesDir: path.join(path.dirname(level), STAGES_DIR), stages: rows }); return 0; }
      if (!rows.length) { out(`${rel}: 단계 없음 (vfx stage save ${rel} 01-원본 처럼 저장)`); return 0; }
      const has = (r: any, n: string) => (r.files.includes(n) ? 'O' : '·');
      table(out, [['', '단계', '저장 시각', '레벨', '구간', 'plan', 'md', '메모'], ...rows.map((r) => [r.sameAsNow ? '=' : '', r.name, (r.savedAt ?? '-').replace('T', ' ').slice(0, 19),
        r.level ? 'O' : '없음', has(r, path.basename(sectionsPath(level))), has(r, 'plan.json'), has(r, 'plan.md'), clip(String(r.note).replace(/\s+/g, ' '), 50)])]);
      out(`= 지금 레벨과 같은 단계 · 되돌리기: vfx stage restore ${rel} <단계> --dry-run`);
      return 0;
    }

    checkInWork(level);
    if (sub === 'save') {
      const name = String(pos[2] ?? '');
      if (!name) fail('stage save: 단계 이름(NN-이름)이 필요합니다', `예: vfx stage save ${rel} 01-구간`);
      const m = STAGE_RE.exec(name);
      if (!m || /[. ]$/.test(name)) fail(`단계 이름이 NN-이름 꼴이 아닙니다: ${name}`, '두 자리 번호, -, 이름 (폴더 이름에 못 쓰는 \\ / : * ? " < > | 와 맨 앞 빈칸·점, 맨 끝 빈칸·점은 안 됨). 예: 01-구간, 02-설계');
      const dup = readStages(level).filter((s) => s.nn === +m![1] && !s.auto);
      if (dup.length) fail(`단계 번호 ${m![1]} 이 이미 있습니다: ${dup.map((s) => s.name).join(', ')}`, `다른 번호를 쓰세요. 목록: vfx stage list ${rel}`);
      const dir = path.join(path.dirname(level), STAGES_DIR, name);
      const note = snapshot(level, dir, name, timeArg(opt.time, () => fs.statSync(level).mtime), String(opt.note ?? ''));
      if (json) { J({ ok: true, level: rel, stage: name, dir, ...note }); return 0; }
      out(`저장함: ${STAGES_DIR}/${name}/ · ${note.files.map((f) => f.name).join(', ')} · ${note.savedAt.replace('T', ' ').slice(0, 19)} (${note.timeSource === 'arg' ? '--time' : '레벨 수정 시각'})`);
      const miss = stageFiles(level).filter((n) => !note.files.some((f) => f.name === n));
      if (miss.length) out(`없어서 뺀 파일: ${miss.join(', ')}`);
      out('음악·이미지는 복사하지 않았습니다 (맵 폴더의 것을 그대로 씀).');
      return 0;
    }

    // restore
    const want2 = String(pos[2] ?? '');
    if (!want2) fail('stage restore: 단계 이름(NN-이름 또는 NN)이 필요합니다', `목록: vfx stage list ${rel}`);
    const all = readStages(level);
    let S = all.find((s) => s.name === want2);
    if (!S && /^\d{2}$/.test(want2)) { const c = all.filter((s) => s.nn === +want2 && !s.auto); if (c.length === 1) S = c[0]; }
    if (!S) { const g = suggest(want2, all.map((s) => s.name)); fail(`단계가 없습니다: ${want2}`, `${g ? `${g}? ` : ''}목록: vfx stage list ${rel}`); }
    if (!S!.level) fail(`단계 ${S!.name} 에 레벨 파일이 없습니다`, `${S!.dir} 를 확인하세요.`);
    const stLevel = path.join(S!.dir, S!.level!);
    const newLevel = new Uint8Array(fs.readFileSync(stLevel));
    try { new AdofaiDoc(new TextDecoder('utf-8', { ignoreBOM: true }).decode(newLevel)); }
    catch (e: any) { fail(`단계 ${S!.name} 의 레벨을 읽지 못했습니다: ${e?.message || e}`, '그 단계 파일이 망가졌습니다. 다른 단계를 쓰세요.'); }
    // stage file -> where it goes next to the current level
    const stSections = S!.level!.replace(/\.adofai$/i, '') + '.sections.json';
    const pairs: [string, string][] = [[S!.level!, rel], [stSections, path.basename(sectionsPath(level))], ...PLAN_FILES.map((n) => [n, n] as [string, string])];
    const folder = new NodeFolder(path.dirname(level));
    const changes: { from: string; to: string; before: Uint8Array | null; after: Uint8Array }[] = [], same: string[] = [], keptCurrent: string[] = [];
    for (const [from, to] of pairs) {
      const src = path.join(S!.dir, from);
      if (!fs.existsSync(src)) { if (folder.exists(to)) keptCurrent.push(to); continue; }
      const after = new Uint8Array(fs.readFileSync(src)), before = folder.read(to);
      if (before && sha1(before) === sha1(after)) same.push(to); else changes.push({ from, to, before, after });
    }
    const res: any = { ok: true, level: rel, stage: S!.name, dryRun: !!opt['dry-run'], saved: false, changed: changes.map((c) => c.to), same, keptCurrent, backups: [] as string[] };
    if (!changes.length) {
      if (json) { J({ ...res, what: '바뀐 것 없음' }); return 0; }
      out(`바뀐 것 없음: 지금 파일이 단계 ${S!.name} 와 같습니다`); return 0;
    }
    const n = 1 + all.filter((s) => s.auto).reduce((m, s) => Math.max(m, Number(s.name.slice(BEFORE_RESTORE.length)) || 0), 0);
    res.beforeRestore = BEFORE_RESTORE + n;
    if (!opt['dry-run']) {
      snapshot(level, path.join(path.dirname(level), STAGES_DIR, res.beforeRestore), res.beforeRestore, timeArg(opt.time, () => new Date()), `restore ${S!.name} 전 자동 저장`, { restoring: S!.name });
      const lv = changes.find((c) => c.to === rel), side = changes.filter((c) => c.to !== rel);
      for (const c of side) { const bk = folder.write(c.to, c.after); if (bk) res.backups.push(bk); }
      if (lv) { const bk = folder.write(rel, lv.after); if (bk) res.backups.push(bk); }
      res.saved = true;
      try {
        const e = new History(level).record(`vfx stage restore ${rel} ${S!.name}`, `단계 ${S!.name} 로 되돌림 (${changes.map((c) => c.to).join(', ')})`, cur, lv ? lv.after : cur,
          side.map((c) => ({ path: c.to, before: c.before, after: c.after })));
        res.history = { id: e.id, external: !!e.external };
      } catch (err: any) { res.history = { id: null, error: String(err?.message || err) }; }
    }
    if (json) { J(res); return 0; }
    out(`${res.dryRun ? '미리보기(저장 안 함)' : '되돌림'}: ${rel} ← ${STAGES_DIR}/${S!.name}/ · 바뀜 ${changes.map((c) => c.to).join(', ')}${same.length ? ` · 같음 ${same.join(', ')}` : ''}`);
    if (keptCurrent.length) out(`단계에 없어 지금 것을 그대로 둔 파일: ${keptCurrent.join(', ')}`);
    out(`${res.dryRun ? '되돌리기 전에 지금 것을 저장할 곳' : '지금 것을 먼저 저장함'}: ${STAGES_DIR}/${res.beforeRestore}/`);
    if (res.backups.length) out(`원본 백업: ${res.backups.join(', ')}`);
    if (res.history?.id) out(`기록: ${res.history.id} (되돌리기: vfx undo · 목록: vfx history)`);
    else if (res.history?.error) out(`주의: 편집 기록을 남기지 못했습니다 (${res.history.error}). 되돌리기는 됐고, 이전 상태는 ${res.beforeRestore}/ 에 있습니다.`);
    return 0;
  } catch (e: any) {
    if (!(e instanceof StageError)) throw e;
    if (json) io.out(JSON.stringify({ ok: false, error: e.message, hint: e.hint }, null, pretty ? 2 : undefined) + '\n');
    else { io.err(`오류: ${e.message}\n`); if (e.hint) io.err(`고치는 법: ${e.hint}\n`); }
    return 2;
  }
}
