#!/usr/bin/env node
// vfx — command-line tool for ADOFAI effect editing, built on the editor's own core
// (src/core: loader with byte-preserving save, timing, 28 macros, validate, lag analysis, optimizer).
// Made so an AI agent (or a person) edits .adofai files through checked commands instead of by hand.
//
//   node editor/cli/vfx.ts help            (Node 22.18+ / 23.6+, no npm packages)
//   node editor/dist/vfx.mjs help          (built copy)
import fs from 'node:fs';
import path from 'node:path';
import { AdofaiDoc, Item, loads, dumps } from '../src/core/doc.ts';
import { settings as v19Settings, angleData } from '../src/core/chart.ts';
import { floorTimes, eventTime, durationSec, timeToFloor, secToBeat, beatToSec } from '../src/core/timing.ts';
import type { FloorTimes } from '../src/core/timing.ts';
import { validate } from '../src/core/validate.ts';
import type { Report } from '../src/core/validate.ts';
import { isModEvent, modEventTypes } from '../src/core/mods.ts';
import { build, buildText } from '../src/core/build.ts';
import { Ctx, decoration, NORM_TECH, NORM_OPT } from '../src/core/macros.ts';
import type { LevelCtx } from '../src/core/macros.ts';
import { Chart } from '../src/core/timing.ts';
import { PRESETS, PALETTE, DECO_DEFAULTS } from '../src/core/presets.ts';
import * as perf from '../src/core/perf.ts';
import { insertActs, presetEvents, templateEvent, fillToRealKeyset, knownFields, renameTag, itemIds, suggest, unknownFields, eventTypes, macroNames, macroArgs } from '../src/core/edit.ts';
import { LANES, laneOf, summary as describe } from '../src/core/describe.ts';
import { canon } from '../src/core/util.ts';
import { applySettings, timingImpact, settingsGroups, SETTINGS, SETTING_ALIASES } from '../src/core/settings.ts';
import { applyDecoProps, decoFields, decoSpec, DECO_LABELS } from '../src/core/decoprops.ts';
import { problemLines, show as showV } from '../src/core/fields.ts';
import { isPacl2, pacl2Def, pacl2Template, pacl2Types, PACL2, enumValues, judgeTags, codeField } from '../src/core/pacl2.ts';
import { checkProgram, programFunctions } from '../src/core/pacl2program.ts';
import { requiredMods, modsFor } from '../src/core/mods.ts';
import type { Problem } from '../src/core/fields.ts';
import { nodeCodec, jpegSize, imageMainColor } from './png.ts';
import { History, StepError, sha1, MAX_ENTRIES, MAX_BYTES } from './history.ts';
import { NodeFolder } from './nodefs.ts';
import { loadFeatures, writePng, AudioError } from './audio.ts';
import { analyzeLevel, BAND_NAMES, isVisualFx, lateText } from '../src/core/audio.ts';
import type { AudioReport } from '../src/core/audio.ts';
import { renderAudio } from '../src/core/audioplot.ts';
import { mean } from '../src/core/dsp.ts';
import { StateAt, STATE_SECTIONS, SECTION_ALIASES } from '../src/core/stateat.ts';
import { chartProfile, compactProfile } from '../src/core/chartprofile.ts';
import { beatMap, CONF_KO, leanSegment } from '../src/core/beatmap.ts';
import type { BeatMap } from '../src/core/beatmap.ts';
import { copyInto, checkCopy } from '../src/core/merge.ts';

// ------------------------------------------------------------------ errors & output

// `vfx … | head` closes the pipe early: stop quietly instead of dying on EPIPE with a stack trace (CLI entry only)
function installEpipe() {
  for (const s of [process.stdout, process.stderr]) s.on('error', (e: any) => { if (e?.code === 'EPIPE') process.exit(process.exitCode ?? CTX.code); throw e; });
}

/** a user-facing failure. `data` replaces the --json error object, `tail` is one more stderr line in text mode */
class CliError extends Error {
  hint: string; data?: any; tail?: string;
  constructor(msg: string, hint = '') { super(msg); this.hint = hint; }
}
const fail = (msg: string, hint = ''): never => { throw new CliError(msg, hint); };

type Opts = Record<string, any>;
/** everything one call needs that used to be process-global: options, command line, working folder, output sinks, exit code */
type RunCtx = { opt: Opts; cmdline: string; cwd: string; readStdin?: () => string; write: (s: string) => void; writeErr: (s: string) => void; code: number };
let CTX: RunCtx = { opt: {}, cmdline: 'vfx', cwd: process.cwd(), write: (s) => { process.stdout.write(s); }, writeErr: (s) => { process.stderr.write(s); }, code: 0 };
const setCode = (n: number) => { CTX.code = Math.max(CTX.code, n); };
/** user-given path -> absolute, against the call's working folder */
const abs = (p: string) => path.resolve(CTX.cwd, p);
const out = (s = '') => CTX.write(s + '\n');
const json = (v: any) => out(JSON.stringify(v, null, CTX.opt.pretty ? 2 : undefined));

const r3 = (x: number) => Math.round(x * 1000) / 1000;
const fmtB = (b: number) => String(r3(b));
function fmtT(s: number) {
  const neg = s < 0; s = Math.abs(s);
  const m = Math.floor(s / 60), r = s - m * 60;
  return (neg ? '-' : '') + m + ':' + (r < 10 ? '0' : '') + r.toFixed(2);
}
/** display width (CJK = 2) */
const dw = (s: string) => { let n = 0; for (const ch of s) n += /[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦]/.test(ch) ? 2 : 1; return n; };
function table(rows: string[][], right: number[] = []) {
  if (!rows.length) return;
  const w = rows[0].map((_, c) => Math.max(...rows.map((r) => dw(r[c] ?? ''))));
  for (const r of rows) out(r.map((v, c) => (c === r.length - 1 ? v : right.includes(c) ? ' '.repeat(w[c] - dw(v)) + v : v + ' '.repeat(w[c] - dw(v)))).join('  ').trimEnd());
}
const clip = (s: string, n: number) => (dw(s) <= n ? s : [...s].slice(0, n - 1).join('') + '…');

// ------------------------------------------------------------------ arguments

const BOOL = new Set(['json', 'force', 'dry-run', 'info', 'all', 'help', 'new', 'pretty', 'calib', 'full', 'settings', 'section', 'energy', 'bands', 'onsets', 'sync', 'no-cache', 'with-audio', 'no-camera', 'beatmap', 'detail', 'events']);
const VALUE = new Set(['to', 'beats', 'beat', 'sec', 'tile', 'only', 'type', 'tag', 'limit', 'fix', 'by', 'floor', 'angle', 'add', 'rm', 'out', 'image', 'png', 'zoom', 'step', 'min', 'width', 'fast', 'min-run', 'dup', 'turn', 'floors', 'bpm', 'song', 'offset']);
function parseArgs(argv: string[]) {
  const pos: string[] = [], opt: Opts = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') { pos.push(...argv.slice(i + 1)); break; }
    if (a.startsWith('--') && a.length > 2) {
      const eq = a.indexOf('='), k = eq > 0 ? a.slice(2, eq) : a.slice(2);
      if (!BOOL.has(k) && !VALUE.has(k)) fail(`알 수 없는 옵션 --${k}`, `${(() => { const s = suggest(k, [...BOOL, ...VALUE]); return s ? `--${s}? ` : ''; })()}vfx help 로 옵션 목록을 보세요.`);
      if (eq > 0) opt[k] = a.slice(eq + 1);
      else if (BOOL.has(k)) opt[k] = true;
      else { if (i + 1 >= argv.length) fail(`--${k} 뒤에 값이 필요합니다`, `예: --${k} ${k === 'beats' ? '16-24' : k === 'fix' ? 'images,events' : '20'}`); opt[k] = argv[++i]; }
    } else pos.push(a);
  }
  return { pos, opt };
}
/** what "-" reads: the process's stdin on the command line; library callers without readStdin get an error */
function stdin(): string {
  if (!CTX.readStdin) return fail('표준 입력(-)은 명령줄에서만 쓸 수 있습니다', '@파일.json 이나 JSON을 직접 주세요');
  return CTX.readStdin();
}
/** JSON argument: inline, or @file.json (handy on Windows shells), or - for stdin */
function jsonArg(s: string | undefined, what: string): any {
  if (s === undefined) return {};
  let src = s;
  if (s === '-') src = stdin();
  else if (s.startsWith('@')) { try { src = fs.readFileSync(abs(s.slice(1)), 'utf8'); } catch { fail(`${what} 파일을 읽을 수 없습니다: ${s.slice(1)}`); } }
  try { return JSON.parse(src); } catch (e: any) {
    return fail(`${what}가 JSON이 아닙니다: ${clip(src, 60)} (${e.message})`,
      `bash/zsh는 '{"zoom":150}' 처럼 작은따옴표로, Windows cmd는 "{\\"zoom\\":150}" 처럼 쓰거나 @params.json 파일로 넘기세요.`);
  }
}
function beatsRange(s: string | undefined, ft: FloorTimes): [number, number] {
  if (!s) return [-Infinity, Infinity];
  const m = /^(-?[\d.]+)?\s*(?:-|\.\.|:)\s*(-?[\d.]+)?$/.exec(s) || /^(-?[\d.]+)$/.exec(s);
  if (!m) fail(`--beats 형식이 아닙니다: ${s}`, '예: --beats 16-24 (16 ≤ 박 < 24), --beats 16- (16박부터), --beats -8 (8박 전까지), --beats 20 (20박 한 박)');
  // a bare number is that one beat; a leading '-' is the open start of a range (-8 = up to beat 8), as the hint says
  if (/^[\d.]+$/.test(s)) { const b = +s; return [b, b + 1 - 1e-9]; }
  return [m![1] != null ? +m![1] : -Infinity, m![2] != null ? +m![2] - 1e-6 : Infinity];   // end beat excluded: 16-24 then 24-32
}
function beatOpt(o: Opts, key = 'beat', required = true): number | null {
  if (o[key] == null) return required ? fail(`--${key} 가 필요합니다 (박 단위, 박 0 = 타일 1)`, `예: --${key} 20 또는 --${key} 20.5`) : null;
  const b = Number(o[key]);
  if (!isFinite(b)) fail(`--${key} 값이 숫자가 아닙니다: ${o[key]}`, '박은 숫자입니다. 예: 20, 20.5, 19.75');
  return b;
}

/** relative to the working folder when that is short, else absolute */
function shortPath(p: string) { const r = path.relative(CTX.cwd, p); return !r ? '.' : r.startsWith('..' + path.sep + '..') || path.isAbsolute(r) ? p : r; }

// ------------------------------------------------------------------ level

type EvRow = { id: string; i: number; item: Item; t: number; beat: number; f: number; deg: number; lane: string; label: string };

class Level {
  file: string; folder: NodeFolder; rel: string; text: string; doc: AdofaiDoc; ft!: FloorTimes;
  files: Map<string, number>; actIds: string[] = []; decoIds: string[] = [];
  constructor(file: string) {
    this.file = abs(file);
    if (!fs.existsSync(this.file)) fail(`레벨 파일이 없습니다: ${file}`, '경로를 확인하세요. 레벨 폴더 안의 .adofai 파일을 가리켜야 합니다 (예: mylevel/level.adofai).');
    if (fs.statSync(this.file).isDirectory()) {
      const cand = fs.readdirSync(this.file).filter((n) => n.endsWith('.adofai'));
      fail(`폴더가 아니라 .adofai 파일을 주세요: ${file}`, cand.length ? `이 폴더의 레벨: ${cand.map((c) => path.join(file, c)).join(', ')}` : '이 폴더에 .adofai 파일이 없습니다.');
    }
    this.folder = new NodeFolder(path.dirname(this.file));
    this.rel = path.basename(this.file);
    const buf = fs.readFileSync(this.file);
    try { this.text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buf); }
    catch { this.text = ''; fail(`UTF-8 텍스트가 아닙니다: ${file}`, '.adofai는 UTF-8(보통 BOM 포함) JSON입니다. 다른 파일을 가리키고 있지 않은지 확인하세요.'); }
    try { this.doc = new AdofaiDoc(this.text); }
    catch (e: any) { this.doc = null as any; fail(`레벨을 읽지 못했습니다: ${e.message}`, '게임이나 편집기에서 다시 저장해 보세요.'); }
    this.files = this.folder.list();
    this.reindex();
  }
  reindex() {
    this.ft = floorTimes(this.doc.angleData, this.doc.settings, this.doc.actions);
    this.actIds = itemIds(this.doc.actions, 'e');
    this.decoIds = itemIds(this.doc.decorations, 'd');
  }
  rows(): EvRow[] {
    const ft = this.ft;
    return this.doc.actions.map((item, i) => {
      const a = item.obj, t = eventTime(ft, a);
      return { id: this.actIds[i], i, item, t, beat: secToBeat(ft, t), f: a.floor | 0, deg: Number(a.angleOffset || 0), lane: laneOf(a.eventType), label: describe(a) };
    }).sort((p, q) => p.t - q.t || p.i - q.i);
  }
  /** id -> where it is; unknown ids fail with a hint */
  resolve(ids: string[]) {
    const A = new Map(this.actIds.map((id, i) => [id, i])), D = new Map(this.decoIds.map((id, i) => [id, i]));
    return ids.map((id) => {
      if (A.has(id)) return { kind: 'act' as const, i: A.get(id)!, id };
      if (D.has(id)) return { kind: 'deco' as const, i: D.get(id)!, id };
      const near = suggest(id, [...A.keys(), ...D.keys()]);
      return fail(`id ${id} 가 이 레벨에 없습니다`, `${near ? `${near}? ` : ''}이벤트를 고치면 id가 바뀝니다. vfx show ${this.relArg()} --beats … 로 지금 id를 확인하세요.`);
    });
  }
  relArg() { return shortPath(this.file); }
  /** where a beat lands: [floor, angleOffset] */
  at(beat: number): [number, number] {
    const t = beatToSec(this.ft, beat), [f, d] = timeToFloor(this.ft, t);
    return [f, d];
  }
  /** perf host over the real folder; `overlay` collects writes (dry run / before commit) */
  host(overlay: Map<string, Uint8Array>): perf.PerfHost {
    const L = this;
    return {
      doc: this.doc, ft: this.ft, files: new Map(this.files), pixelCache: new Map(), codec: nodeCodec,
      async readFile(n) { return overlay.get(n) ?? L.folder.read(n); },
      async writeFile(n, data) { const b = data instanceof Uint8Array ? data : new Uint8Array(await data.arrayBuffer()); overlay.set(n, b); this.files.set(n, b.length); this.pixelCache.delete(n); },
    };
  }
}

// ------------------------------------------------------------------ saving

type Checked = { report: Report; before: Report; newErrors: { where: string; message: string }[]; newWarnings: { where: string; message: string }[] };
const errKey = (x: { where: string; message: string }) => x.message + ' | ' + x.where.replace(/^\w+#\d+ /, '');
/** problems that stop a save when an edit introduces them: errors, and tags that match no decoration
 *  (only a WARN in a finished level, where the game ignores it, but a new one is almost always a typo) */
const blocking = (x: { severity: string; message: string }) => x.severity === 'ERROR' || /matches no (decoration|event)$|is read but never set/.test(x.message);
/** Validate the would-be text. Only problems this edit adds block the save; what the file already had
 *  is left alone (and reported), so real levels with old leftovers can still be edited. */
function check(L: Level, text: string, extraFiles: string[] = []): Checked {
  const files = new Set([...L.files.keys(), ...extraFiles]);
  const before = validate(L.text, { files }), after = validate(text, { files });
  const had = new Map<string, number>();
  for (const x of before.items) if (blocking(x)) had.set(errKey(x), (had.get(errKey(x)) || 0) + 1);
  const newErrors: { where: string; message: string }[] = [];
  for (const x of after.items) if (blocking(x)) { const k = errKey(x), n = had.get(k) || 0; if (n) had.set(k, n - 1); else newErrors.push(x); }
  // warnings this edit adds (same count-by-message rule): listed briefly in the result, they never block
  const isWarn = (x: { severity: string; message: string }) => x.severity === 'WARN' && !blocking(x);
  const hadW = new Map<string, number>();
  for (const x of before.items) if (isWarn(x)) hadW.set(errKey(x), (hadW.get(errKey(x)) || 0) + 1);
  const newWarnings: { where: string; message: string }[] = [];
  for (const x of after.items) if (isWarn(x)) { const k = errKey(x), n = hadW.get(k) || 0; if (n) hadW.set(k, n - 1); else newWarnings.push(x); }
  return { report: after, before, newErrors, newWarnings };
}
function withIds(L: Level, where: string) {
  const m = /^(act|deco)#(\d+)/.exec(where); if (!m) return where;
  const id = (m[1] === 'act' ? L.actIds : L.decoIds)[+m[2]];
  return id ? where.replace(m[0], id) : where;
}

/** batch: per new problem, the op that introduced it (null = unknown) and whether that op had "force": true */
type Judged = { op: (number | null)[]; forced: boolean[] };
type CommitExtra = { files?: Map<string, Uint8Array>; changedIds?: (L: Level) => string[]; info?: Record<string, any>; old?: [number, number]; judge?: (c: Checked) => Judged;
  /** batch: the op that last touched the item a validation `where` (act#N / deco#N of the edited level) names */
  warnOp?: (where: string) => number | null };
/** how many new warnings the JSON lists (validate.newWarnings) and the text output shows */
const NEW_WARN_JSON = 10, NEW_WARN_TEXT = 3;
type Finalized = { res: any; blocked: boolean; c: Checked; what: string; old: [number, number]; now: [number, number] };
/** Validate, then write (unless --dry-run) and record one history entry. Prints nothing (see report()).
 *  `old` = [events, decorations] before the edit when L.doc already holds the edited arrays (batch). */
function finalize(L: Level, acts: Item[], decos: Item[], what: string, extra: CommitExtra = {}): Finalized {
  const d = L.doc, old = extra.old ?? [d.actions.length, d.decorations.length];
  d.actions = acts; d.decorations = decos;
  const text = d.serialize();
  const c = check(L, text, [...(extra.files?.keys() || [])]);
  L.reindex();
  const ids = extra.changedIds?.(L) || [];
  const j = extra.judge && c.newErrors.length ? extra.judge(c) : null;
  const newErrors = c.newErrors.map((x, k) => ({ where: withIds(L, x.where), message: x.message, ...(j ? { op: j.op[k], ...(j.forced[k] ? { forced: true } : {}) } : {}) }));
  const res: any = { ok: true, file: L.relArg(), what, events: [old[0], acts.length], decorations: [old[1], decos.length], ids,
    validate: { errors: c.report.errors, warnings: c.report.warnings, errorsBefore: c.before.errors, warningsBefore: c.before.warnings, newErrors }, saved: false, backups: [] as string[], ...(extra.info || {}) };
  // only when there are some, so the output of an edit that adds no warning stays as it was
  if (c.newWarnings.length) {
    res.validate.newWarnings = c.newWarnings.slice(0, NEW_WARN_JSON).map((x) => {
      const op = extra.warnOp?.(x.where);
      return { where: withIds(L, x.where), message: x.message, ...(op != null ? { op } : {}) };
    });
    if (c.newWarnings.length > NEW_WARN_JSON) res.validate.newWarningsMore = c.newWarnings.length - NEW_WARN_JSON;
  }
  // a problem made by a batch op with "force": true does not block (like --force on the single command)
  const blocked = c.newErrors.some((_, k) => !j?.forced[k]) && !CTX.opt.force;
  if (blocked) { res.ok = false; setCode(1); }
  else if (!CTX.opt['dry-run']) {
    const prev = L.folder.read(L.rel), side: { path: string; before: Uint8Array | null; after: Uint8Array }[] = [];
    for (const [n, b] of extra.files || []) { side.push({ path: n, before: L.folder.read(n), after: b }); const bk = L.folder.write(n, b); if (bk) res.backups.push(bk); }
    const bk = L.folder.write(L.rel, text); if (bk) res.backups.push(bk);
    res.saved = true;
    res.history = remember(L.file, what, prev, text, side);
  }
  return { res, blocked, c, what, old, now: [acts.length, decos.length] };
}
/** print what finalize() did: the --json object, or the human lines */
function report(L: Level, f: Finalized) {
  const { res, c, what } = f, [oldActs, oldDecos] = f.old, [nActs, nDecos] = f.now;
  if (f.blocked) {
    if (CTX.opt.json) { json({ ...res, error: '검증 오류가 생겨 저장하지 않았습니다', hint: res.failed?.hint ?? '오류를 고치거나 --force 로 그래도 저장하세요.' }); return res; }
    out(`저장하지 않음: 이 변경으로 새 문제 ${c.newErrors.length}개가 생깁니다 (원래 있던 오류 ${c.before.errors}개는 상관없음).`);
    c.newErrors.slice(0, 10).forEach((x, k) => {
      const n = res.validate.newErrors[k], by = n.op != null ? ` (op ${n.op}${n.forced ? ', force' : ''})` : '';
      out(`  ${(x as any).severity ?? 'ERROR'} ${withIds(L, x.where)}: ${x.message}${by}`);
    });
    if (c.newErrors.length > 10) out(`  … 외 ${c.newErrors.length - 10}개`);
    out(res.failed?.hint ? `고치는 법: ${res.failed.hint}` : '고치는 법: 위 필드를 고쳐 다시 실행하거나, 의도한 것이면 --force 를 붙이세요.');
    return res;
  }
  if (CTX.opt.json) { json(res); return res; }
  out(`${CTX.opt['dry-run'] ? '미리보기(저장 안 함)' : '저장함'}: ${L.relArg()} · ${what} · 이벤트 ${oldActs}→${nActs}${nDecos !== oldDecos ? ` · 장식 ${oldDecos}→${nDecos}` : ''}`);
  out(`검증: 오류 ${c.report.errors} · 경고 ${c.report.warnings}${c.before.errors + c.before.warnings ? ` (편집 전 ${c.before.errors} · ${c.before.warnings}, 원래 있던 것은 그대로 둠)` : ''}${c.newErrors.length ? ` · 새 문제 ${c.newErrors.length}개 (--force 로 저장)` : ''}`);
  if (c.newWarnings.length) {
    out(`새 경고 ${c.newWarnings.length}개:`);
    res.validate.newWarnings.slice(0, NEW_WARN_TEXT).forEach((x: any) => out(`  WARN ${x.where}: ${x.message}${x.op != null ? ` (op ${x.op})` : ''}`));
    if (c.newWarnings.length > NEW_WARN_TEXT) out(`  … 외 ${c.newWarnings.length - NEW_WARN_TEXT}개 (--json 의 validate.newWarnings, 또는 vfx validate)`);
  }
  if (res.backups.length) out(`원본 백업: ${res.backups.join(', ')}`);
  if (res.ids.length) out(`id: ${res.ids.join(' ')}`);
  if (res.history) rememberOut(res.history);
  return res;
}
/** Validate, then write (unless --dry-run). Returns what a --json caller needs. */
function commit(L: Level, acts: Item[], decos: Item[], what: string, extra: CommitExtra = {}) {
  return report(L, finalize(L, acts, decos, what, extra));
}

// ------------------------------------------------------------------ edit plans
// Each write command is a planner (computes the new arrays, prints and writes nothing, never touches L.doc)
// plus a thin wrapper that prints and commits. `vfx batch` runs many planners against one in-memory level.

type Plan = {
  acts: Item[]; decos: Item[]; settings?: any;   // settings only when the op changes them
  what: string;
  changedIds?: (L: Level) => string[];           // ids for single-command output (by content)
  info?: Record<string, any>;                    // extra fields commit puts into the JSON
  pre: string[];                                 // human lines before commit's lines (text mode)
  post?: (res: any) => string[];                 // human lines after commit
  noop?: true;                                   // nothing to change
  preview?: any[];                               // add: the expanded event objects
  order?: number[];                              // batch: the changed items (Item.id) in result order, when not file order
};
/** print a plan's lines, then commit it (single commands) */
function runPlan(L: Level, p: Plan) {
  if (p.noop) {
    const w = p.info?.warnings?.length ? { warnings: p.info.warnings } : {};   // e.g. trackDefault left the settings alone
    if (CTX.opt.json) return json({ ok: true, file: L.relArg(), saved: false, changes: [], what: '바뀐 것 없음', ...w });
    for (const s of p.pre) out(s);
    out('바뀐 것 없음 (이미 그 값입니다)'); return;
  }
  if (!CTX.opt.json) for (const s of p.pre) out(s);
  if (p.settings) L.doc.settings = p.settings;
  const res = commit(L, p.acts, p.decos, p.what, { changedIds: p.changedIds, info: p.info });
  if (p.post && !CTX.opt.json) for (const s of p.post(res)) out(s);
  return res;
}

// ------------------------------------------------------------------ commands

function cmdSummary(L: Level) {
  const d = L.doc, ft = L.ft, s = d.settings, rows = L.rows();
  const endT = ft.t[ft.n - 1], endB = secToBeat(ft, endT);
  // BPM segments
  const seg: [number, number, number][] = [];
  for (let f = 0; f < ft.n; f++) { const b = Math.round(ft.bpm[f] * 1000) / 1000; if (!seg.length || seg[seg.length - 1][0] !== b) seg.push([b, f, f]); else seg[seg.length - 1][2] = f; }
  const types = new Map<string, number>(); for (const it of d.actions) types.set(it.obj.eventType, (types.get(it.obj.eventType) || 0) + 1);
  const lanes = new Map<string, number>(); for (const r of rows) lanes.set(r.lane, (lanes.get(r.lane) || 0) + 1);
  const tags = new Map<string, number>(); for (const it of d.decorations) for (const t of String(it.obj.tag || '').split(/\s+/)) if (t) tags.set(t, (tags.get(t) || 0) + 1);
  const imgs = new Set<string>(); for (const it of [...d.decorations, ...d.actions]) if (it.obj.decorationImage) imgs.add(it.obj.decorationImage);
  const missing = [...imgs].filter((n) => !L.files.has(n));
  const rep = validate(L.text, { files: new Set(L.files.keys()) });
  const sorted = [...types].sort((a, b) => b[1] - a[1]);
  const bpmTxt = seg.length <= 4 ? seg.map(([b, a, z]) => `${b} (타일 ${a}–${z})`).join(', ') : `${seg.length}구간, ${Math.min(...seg.map((x) => x[0]))}–${Math.max(...seg.map((x) => x[0]))} (시작 ${seg[0][0]})`;
  const info = {
    file: L.relArg(), bytes: fs.statSync(L.file).size, song: s.songFilename || null, artist: s.artist || '', title: s.song || '',
    tiles: ft.n, lengthSec: r3(endT), lengthBeats: r3(endB), bpm: seg.map(([b, a, z]) => ({ bpm: b, from: a, to: z })),
    events: d.actions.length, byType: Object.fromEntries(sorted), byLane: Object.fromEntries(lanes),
    decorations: d.decorations.length, images: imgs.size, missingImages: missing, tagGroups: [...tags].filter(([, n]) => n > 1).sort((a, b) => b[1] - a[1]).slice(0, 20).map(([tag, n]) => ({ tag, decorations: n })),
    validate: { errors: rep.errors, warnings: rep.warnings, info: rep.info },
    requiredMods: rep.mods.requiredMods, modEvents: rep.mods.modEvents, undeclaredMods: rep.mods.undeclared,
  };
  if (CTX.opt.json) return json(info);
  const strip = (x: string) => x.replace(/<[^>]+>/g, '');
  out(`${info.file}  ${(info.bytes / 1e6).toFixed(2)} MB${info.title ? `  ·  ${strip(info.artist)} - ${strip(info.title)}` : ''}`);
  out(`곡 ${info.song || '(없음)'} · 오프셋 ${s.offset ?? 0} ms · 타일 ${ft.n} · 길이 ${fmtT(endT)} (${fmtB(endB)}박 @ 기본 BPM ${ft.bpm0}, 박 0 = 타일 1)`);
  out(`BPM ${bpmTxt}`);
  out(`이벤트 ${d.actions.length}: ${sorted.slice(0, 8).map(([k, n]) => `${k} ${n}`).join(', ')}${sorted.length > 8 ? ` 외 ${sorted.length - 8}종 ${sorted.slice(8).reduce((a, [, n]) => a + n, 0)}개` : ''}`);
  out(`종류별: ${LANES.filter(([k]) => lanes.has(k)).map(([k, name]) => `${name} ${lanes.get(k)}`).join(' · ')}`);
  const tg = info.tagGroups.map((x) => [x.tag, x.decorations]);
  out(`장식 ${d.decorations.length} · 이미지 ${imgs.size}${missing.length ? ` · 폴더에 없는 이미지 ${missing.length} (${missing.slice(0, 3).join(', ')}${missing.length > 3 ? ' …' : ''})` : ''}`);
  if (tg.length) out(`태그 그룹: ${tg.slice(0, 8).map(([t, n]) => `${t}(${n})`).join(' ')}${tg.length > 8 ? ' …' : ''}`);
  const mo = modLine(rep); if (mo) out(mo);
  out(`검증: 오류 ${rep.errors} · 경고 ${rep.warnings} · 정보 ${rep.info}${rep.errors + rep.warnings ? `  → vfx validate ${info.file}` : ''}`);
  out(`다음: vfx show ${info.file} --beats 0-16   (구간 이벤트와 id)`);
}

function filterRows(L: Level, o: Opts) {
  const [b0, b1] = beatsRange(o.beats, L.ft);
  const types = o.type ? String(o.type).split(',').map((s) => s.trim().toLowerCase()).filter(Boolean) : null;
  if (types) {
    const known = new Set([...eventTypes(), ...pacl2Types(), 'pacl2', ...L.doc.actions.map((it) => it.obj.eventType)].map((x) => x.toLowerCase()));
    const laneKeys = LANES.map(([k]) => k);
    for (const t of types) if (!known.has(t) && !laneKeys.includes(t)) {
      const s = suggest(t, [...eventTypes(), ...pacl2Types(), 'pacl2', ...laneKeys]);
      fail(`--type ${t} 은(는) 알 수 없는 이벤트 종류입니다`, `${s ? `${s}? ` : ''}종류 이름(MoveCamera) 또는 묶음(${laneKeys.join(', ')})을 쓰세요. 여러 개는 쉼표로.`);
    }
  }
  const tag = o.tag ? String(o.tag) : null;
  return L.rows().filter((r) => {
    if (r.beat < b0 - 1e-6 || r.beat > b1) return false;
    const a = r.item.obj;
    if (types && !types.includes(String(a.eventType).toLowerCase()) && !types.includes(r.lane) && !(types.includes('pacl2') && isPacl2(String(a.eventType)))) return false;
    if (tag && !String(a.tag ?? '').split(/\s+/).includes(tag) && !String(a.eventTag ?? '').split(/\s+/).includes(tag) && !String(a.targetTag ?? '').split(/\s+/).includes(tag)) return false;
    return true;
  });
}

function cmdShow(L: Level, o: Opts) {
  const rows = filterRows(L, o), limit = o.all ? Infinity : Number(o.limit ?? 80);
  const shown = rows.slice(0, limit);
  if (CTX.opt.json) return json({ file: L.relArg(), total: rows.length, events: shown.map((r) => ({ id: r.id, beat: r3(r.beat), sec: r3(r.t), floor: r.f, angleOffset: r.deg, eventType: r.item.obj.eventType, duration: r.item.obj.duration ?? null, summary: r.label, event: r.item.obj })) });
  if (!rows.length) { out(`이벤트 없음${o.beats ? ` (박 ${o.beats})` : ''}. 레벨 길이는 vfx summary 로 확인하세요.`); return; }
  const tab: string[][] = [['id', '박', '시간', '타일@각도', '종류', '길이(박)', '요약']];
  for (const r of shown) tab.push([r.id, fmtB(r.beat), fmtT(r.t), `${r.f}@${r3(r.deg)}`, r.item.obj.eventType, r.item.obj.duration != null ? String(r3(Number(r.item.obj.duration))) : '', clip(r.label, 48)]);
  table(tab, [1, 5]);
  if (o.full) for (const r of shown) out(`${r.id} ${JSON.stringify(r.item.obj)}`);
  if (rows.length > shown.length) out(`… ${rows.length}개 중 ${shown.length}개 (--limit N, --all, 또는 --beats/--type 으로 좁히기)`);
}

/** vfx state_at: what is on at one moment (camera, filters, Bloom, Flash, background, track, decorations, running
 *  events) and the ids of the events that set it; the same state code as the web preview (src/core/state.ts) */
function cmdStateAt(L: Level, o: Opts) {
  const given = ['beat', 'sec', 'tile'].filter((k) => o[k] != null);
  if (given.length !== 1) fail(given.length ? `--${given.join(', --')} 중 하나만 주세요` : '시점이 필요합니다: --beat B, --sec S(편집기 초), --tile N 중 하나',
    '예: vfx state_at lvl.adofai --beat 32   ·   --sec 15.5 (vfx show 시간 열과 같은 편집기 초)   ·   --tile 120 [--angle 90]');
  const num = (k: string) => { const v = Number(o[k]); if (!isFinite(v)) fail(`--${k} 값이 숫자가 아닙니다: ${o[k]}`, `예: --${k} 32`); return v; };
  const ft = L.ft;
  if (o.angle != null && o.tile == null) fail('--angle 은 --tile 과 함께만 씁니다', '예: --tile 120 --angle 90 (타일 120을 치고 90도 뒤). 박이나 초로 주려면 --beat / --sec 만 쓰세요.');
  if (o.limit != null && !(Number.isInteger(Number(o.limit)) && Number(o.limit) >= 0)) fail(`--limit 값이 0 이상의 정수가 아닙니다: ${o.limit}`, '예: --limit 20 (전부는 --all)');
  // snap tolerance: an event this close counts as on the asked moment (vfx show prints beats and seconds to 3 decimals)
  let t: number, tol: number;
  if (o.beat != null) { t = beatToSec(ft, num('beat')); tol = 0.0006 * 60 / ft.bpm0; }
  else if (o.sec != null) { t = num('sec'); tol = 0.0006; }
  else {
    const f = num('tile');
    if (f < 0 || f >= ft.n || f !== Math.floor(f)) fail(`--tile ${o.tile} 이 레벨 범위(0–${ft.n - 1})의 정수가 아닙니다`, 'vfx summary 로 타일 수를 보세요.');
    t = ft.t[f] + (o.angle != null ? num('angle') : 0) / 180 * 60 / ft.bpm[f];
    tol = 1e-6;
  }
  let only: Set<string> | undefined;
  if (o.only) {
    only = new Set();
    for (const w of String(o.only).split(',').map((x) => x.trim().toLowerCase()).filter(Boolean)) {
      const k = SECTION_ALIASES[w] ?? w;
      if (!(STATE_SECTIONS as readonly string[]).includes(k)) fail(`--only ${w} 은(는) 모르는 항목입니다`, `${suggest(w, [...STATE_SECTIONS, ...Object.keys(SECTION_ALIASES)]) ?? STATE_SECTIONS[0]}? 쓸 수 있는 것: ${STATE_SECTIONS.join(', ')} (쉼표로 여럿)`);
      only.add(k);
    }
  }
  const ids = new Map<any, string>(L.doc.actions.map((it, i) => [it.obj, L.actIds[i]]));
  const S = new StateAt(L.doc, ft, { actId: (a) => ids.get(a), decoId: (i) => L.decoIds[i], only, limit: o.all ? Infinity : Number(o.limit ?? 40), hidden: !!o.all });
  const r = S.at(t, tol);
  if (CTX.opt.json) return json({ file: L.relArg(), ...r });
  // text shows the latest event only (--json has up to 3, newest last)
  const br = (x: string[]) => (x.length ? ` [${x[x.length - 1]}]` : '');
  const n = (x: number) => String(r3(x));
  out(`시점: 박 ${n(r.time.beat)} · 편집기 ${fmtT(r.time.sec)} (${n(r.time.sec)}초) · 타일 ${r.time.floor}@${n(r.time.angle)}`);
  if (r.camera) {
    const c = r.camera, mv = c.moving.length ? ` · 움직이는 중: ${c.moving.map((k: string) => ({ position: '위치', zoom: '줌', rotation: '회전' } as any)[k]).join('·')}` : '';
    out(`카메라: (${n(c.x)}, ${n(c.y)}) 줌 ${n(c.zoom)}% 회전 ${n(c.rotation)}° · relativeTo ${c.relativeTo}${c.following ? ' (행성 따라감)' : ''}${mv}` +
      `${br(c.ids.position.map((x: string) => '위치 ' + x))}${br(c.ids.zoom.map((x: string) => '줌 ' + x))}${br(c.ids.rotation.map((x: string) => '회전 ' + x))}`.replace(/\] \[/g, ' · '));
  }
  if (r.filters) {
    if (!r.filters.length) out('필터: 없음');
    else {
      out(`필터 ${r.filters.length}:`);
      for (const f of r.filters) {
        const what = f.kind === 'SetFilter' ? `세기 ${n(f.intensity)}%` : f.target ? `대상 ${f.target}` : `${f.plane === 'Background' ? '배경 카메라 · ' : ''}${Object.entries(f.props).map(([k, v]) => `${k}=${v}`).join(' ') || '(속성 없음)'}`;
        out(`  ${f.name} (${f.kind}) ${clip(what, 90)}${f.tweening ? ' · 바뀌는 중' : ''}${br(f.ids)}`);
      }
    }
  }
  if (r.bloom) { const b = r.bloom; out(b.on ? `Bloom: 켬 threshold ${n(b.threshold)} · intensity ${n(b.intensity)} · ${b.color}${b.tweening ? ' · 바뀌는 중' : ''}${br(b.ids)}` : `Bloom: 꺼짐${br(b.ids)}`); }
  if (r.flash) {
    if (!r.flash.length) out('Flash: 없음');
    for (const f of r.flash) out(`Flash ${f.plane}: ${f.running ? `진행 중 ${Math.round(f.progress * 100)}% · ` : f.opacity <= 0.1 ? '끝남 · ' : '끝남(끝 색이 남음) · '}${f.color} 불투명도 ${n(f.opacity)}%${br(f.ids)}`);
  }
  if (r.screen) {
    const s = r.screen, parts: string[] = [];
    if (s.hallOfMirrors) parts.push(`HallOfMirrors${br(s.hallOfMirrorsIds)}`);
    if (s.scroll) parts.push(`ScreenScroll ${s.scroll.speed.join(',')}${br(s.scroll.ids)}`);
    if (s.tile) parts.push(`ScreenTile ${s.tile.x}x${s.tile.y}${br(s.tile.ids)}`);
    if (s.shake) parts.push(`ShakeScreen ${s.shake.strength}% (${fmtT(s.shake.endsSec)}까지)${br(s.shake.ids)}`);
    if (s.frameRate) parts.push(`SetFrameRate ${s.frameRate}fps${br(s.frameRateIds)}`);
    if (parts.length) out(`화면: ${parts.join(' · ')}`);
  }
  if (r.background) { const b = r.background; out(`배경: ${b.color}${br(b.ids.color)}${b.image ? ` · 이미지 ${b.image}${br(b.ids.image)}` : ''}`); }
  if (r.track) {
    const k = r.track;
    out(`트랙(타일 ${k.floor}): ${k.color} (${k.style.type}${k.style.type !== 'Single' ? ` ${k.style.color}/${k.style.secondary}` : ''}, ${k.style.trackStyle}) 투명도 ${n(k.opacity)}%` +
      `${br(k.ids.colorTrack.map((x: string) => 'ColorTrack ' + x))}${br(k.ids.recolorMove)}` +
      `${k.planetScale.fire !== 100 || k.planetScale.ice !== 100 ? ` · 행성 크기 ${k.planetScale.fire}/${k.planetScale.ice}%${br(k.ids.planets)}` : ''}`);
  }
  if (r.decorations) {
    const d = r.decorations;
    out(`장식: 보임 ${d.visible} / ${d.total}${d.hidden ? ` (숨김 ${d.hidden}${o.all ? '' : ', --all 로 숨긴 것도'})` : ''}`);
    for (const x of d.list) {
      const what = x.text != null ? `"${clip(x.text, 20)}"` : x.image != null ? (x.image || '(이미지 없음)') : x.object ?? '';
      out(`  ${x.id ?? '?'} ${x.tag ? `#${x.tag.split(/\s+/)[0]} ` : ''}${clip(what, 28)}${x.visible ? '' : ` (숨김: ${x.why})`} · ${x.relativeTo} (${x.position.join(', ')}) 회전 ${x.rotation} 크기 ${x.scale.join('x')} 투명도 ${x.opacity}% 깊이 ${x.depth}${x.moving ? ' · 움직이는 중' : ''}${br(x.ids)}`);
    }
    if (d.list.length < (o.all ? d.total : d.visible)) out(`  … ${o.all ? d.total : d.visible}개 중 ${d.list.length}개 (--limit N 또는 --all)`);
  }
  if (r.active) {
    if (!r.active.length) out('진행 중 이벤트: 없음');
    else {
      out(`진행 중 이벤트 ${r.active.length}:`);
      for (const a of r.active.slice(0, o.all ? Infinity : 30)) out(`  ${a.id} ${a.eventType}${a.tag ? ` #${a.tag}` : ''}${a.filter ? ` ${String(a.filter).replace('CameraFilterPack_', '')}` : ''} 박 ${a.beat}–${a.endBeat} (${Math.round(a.progress * 100)}%)`);
      if (!o.all && r.active.length > 30) out(`  … ${r.active.length}개 중 30개 (--all)`);
    }
  }
}

function resolveName(name: string | undefined) {
  if (!name) return fail('넣을 매크로나 이벤트 종류를 주세요', '예: vfx add lvl.adofai --beat 18 glitchBurst \'{"beats":1}\'  ·  목록: vfx macros');
  if (macroNames().includes(name)) return { kind: 'macro' as const, name };
  if (eventTypes().includes(name) || isModEvent(name)) return { kind: 'event' as const, name };
  const all = [...macroNames(), ...eventTypes(), ...modEventTypes()];
  const ci = all.find((x) => x.toLowerCase() === name.toLowerCase());
  if (ci) return resolveName(ci);
  const s = suggest(name, all);
  return fail(`알 수 없는 매크로·이벤트 종류: ${name}`, `${s ? `${s}? ` : ''}매크로는 vfx macros, 이벤트 종류는 게임 이름 그대로(MoveCamera, SetFilter …).`);
}

function checkMacroParams(name: string, params: Opts) {
  const { required, optional } = macroArgs(name);
  const okKeys = new Set([...required, ...optional]);
  const bad = Object.keys(params).filter((k) => !okKeys.has(k) && k !== 'until' && k !== 'offAt');
  const missing = required.filter((k) => !(k in params));
  return { bad: bad.map((k) => ({ key: k, guess: suggest(k, okKeys) })), missing };
}

/** width/height of a PNG (IHDR) or JPEG in the level folder */
function imageSize(L: Level, name: string): { w: number; h: number } | null {
  const b = L.folder.read(name);
  if (!b || b.length < 24) return null;
  if (b[0] === 137 && b[1] === 80 && b[2] === 78 && b[3] === 71) {
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    return { w: dv.getUint32(16), h: dv.getUint32(20) };
  }
  return jpegSize(b);
}
/** what a macro may read from the level: decorations (current batch state), settings, image sizes, and the
 *  argument names the caller wrote (so zoom defaults can follow settings.zoom only when not given) */
function macroLevel(L: Level, given: Opts): LevelCtx {
  return { decorations: L.doc.decorations.map((it) => it.obj), settings: L.doc.settings,
    imageSize: (n) => imageSize(L, n), given: new Set(Object.keys(given)),
    actions: L.doc.actions.map((it) => it.obj),
    floorTime: (f) => (Number.isInteger(f) && f >= 0 && f < L.ft.n ? { sec: eventTime(L.ft, { floor: f, angleOffset: 0 }), bpm: L.ft.bpm[f] } : null),
    background: (at) => macroBackground(L, at),
    readFile: (n) => L.folder.read(n) };   // bgSplit · waveLayers: deco_gen manifest.json
}
/** the background on screen at [floor, deg] (state_at's LevelState: settings + CustomBackground events up to then) and,
 *  when it is an image, the image's main colour (cli/png.ts imageMainColor) multiplied by its imageColor tint */
function macroBackground(L: Level, at: [number, number]) {
  const t = eventTime(L.ft, { floor: at[0], angleOffset: at[1] });
  const S = new StateAt(L.doc, L.ft, { only: new Set(['background']) });
  S.at(t, 1e-6);
  const color = String(S.P.bg || '000000').replace(/^#/, '').slice(0, 6), img = S.P.bgImg;
  if (!img?.img) return { color, image: null, imageMain: null };
  const b = L.folder.read(img.img);
  const m = b ? imageMainColor(b) : { error: '파일이 레벨 폴더에 없습니다' };
  if ('error' in m) return { color, image: img.img, imageMain: null, warn: `배경 그림 ${img.img} 의 색을 읽지 못해 배경색 #${color} 을 기준으로 씁니다 (${m.error})` };
  const tint = String(img.color || 'ffffff').replace(/^#/, '');
  const mul = [0, 2, 4].map((i) => Math.round(parseInt(m.hex.slice(i, i + 2), 16) * parseInt(tint.slice(i, i + 2) || 'ff', 16) / 255).toString(16).padStart(2, '0')).join('');
  return { color, image: img.img, imageMain: mul };
}

function cmdAdd(L: Level, pos: string[], o: Opts) {
  const p = planAdd(L, pos[0], () => jsonArg(pos[1], '인자'), o, !!CTX.opt.force);
  if (CTX.opt['dry-run']) for (const x of p.preview!) p.pre.push(JSON.stringify(x));
  runPlan(L, p);
}
/** `params` may be a thunk so a bad name is reported before bad JSON, as the command always did */
function planAdd(L: Level, name: string, paramsIn: Opts | (() => Opts), o: Opts, force: boolean): Plan {
  const nm = resolveName(name), params = typeof paramsIn === 'function' ? paramsIn() : paramsIn;
  const beat = o.floor != null ? null : beatOpt(o);
  const [f, d] = beat != null ? L.at(beat) : [Number(o.floor), Number(o.angle ?? 0)];
  const t = eventTime(L.ft, { floor: f, angleOffset: d });
  let objs: any[], warn: string[] = [], macroSettings: Record<string, any> | null = null;
  if (nm.kind === 'macro') {
    const pre = PRESETS.find((p) => p.name === nm.name);
    const merged = { ...(pre?.params || {}), ...params };
    const ck = checkMacroParams(nm.name, merged);
    if (ck.bad.length && !force) fail(`${nm.name}에 없는 인자: ${ck.bad.map((b) => b.key + (b.guess ? ` → ${b.guess}?` : '')).join(', ')}`, `인자 목록: vfx macros ${nm.name}. 일부러 넣는 것이면 --force.`);
    if (ck.missing.length) fail(`${nm.name}에 필요한 인자가 없습니다: ${ck.missing.join(', ')}`, `vfx macros ${nm.name} 에서 예시를 보세요.`);
    try { const r = presetEvents(L.ft, nm.name, merged, t, macroLevel(L, params)); objs = r.events; warn = r.warnings; macroSettings = r.settings; }
    catch (e: any) { return fail(`${nm.name} 펼치기 실패: ${e.message}`, `인자 형식은 vfx macros ${nm.name} 를 보세요.`); }
  } else if (isPacl2(nm.name)) {
    // PACL2 event: every field PACL2 writes, in its order, defaults from PACL2 2.5.501, params on top
    const def = pacl2Def(nm.name)!;
    const unk = unknownFields({ eventType: nm.name, ...params });
    if (unk.length && !force) fail(`PACL2 ${nm.name}에 없는 필드: ${unk.map((u) => u.key + (u.guess ? ` → ${u.guess}?` : '')).join(', ')}`, `필드 목록: vfx pacl2 ${nm.name}. 새 PACL2 버전의 필드면 --force (그대로 보존).`);
    if (!('angleOffset' in def.fields) && Math.abs(d) > 1e-6) {
      const b0 = secToBeat(L.ft, eventTime(L.ft, { floor: f, angleOffset: 0 })), b1 = f + 1 < L.ft.n ? secToBeat(L.ft, eventTime(L.ft, { floor: f + 1, angleOffset: 0 })) : null;
      fail(`PACL2 ${nm.name}에는 angleOffset이 없어 타일을 치는 순간에만 놓입니다 (박 ${beat != null ? fmtB(beat) : '-'}은 타일 ${f}의 ${r3(d)}°)`, `--beat ${fmtB(b0)} (타일 ${f})${b1 != null ? ` 또는 --beat ${fmtB(b1)} (타일 ${f + 1})` : ''}, 또는 --floor ${f}`);
    }
    objs = [pacl2Template(nm.name, params, f, d)];
  } else {
    // only the fields given (like the generator's `raw` macro: game field order, angleOffset/eventTag tail);
    // if real levels never use that field set, the missing fields are filled with defaults and listed
    const unk = unknownFields({ eventType: nm.name, ...params });
    if (unk.length && !force) fail(`${nm.name}에 없는 필드: ${unk.map((u) => u.key + (u.guess ? ` → ${u.guess}?` : '')).join(', ')}`, `필드 이름은 게임과 같아야 합니다(vfx macros ${nm.name} 에 기본 구성). 일부러 넣는 것이면 --force.`);
    const raw = (ev: any) => presetEvents(L.ft, 'raw', { event: { ...ev, eventType: nm.name } }, t).events[0];
    let obj = raw(params);
    const fill = fillToRealKeyset(obj);
    if (fill.filled.length) { obj = raw(Object.fromEntries(Object.entries(fill.obj).filter(([k]) => !['floor', 'eventType', 'angleOffset'].includes(k)))); warn.push(`안 준 필드를 기본값으로 채움: ${fill.filled.map((k) => `${k}=${JSON.stringify(fill.obj[k])}`).join(', ')}`); }
    objs = [obj];
  }
  const items = objs.map((x) => new Item(x));
  const keys = new Set(items.map((it) => canon(it.obj)));
  const acts = insertActs(L.doc.actions, items);
  const what = `${nm.name} @ 박 ${beat != null ? fmtB(beat) : '-'} (타일 ${f}@${r3(d)}) 이벤트 ${items.length}개`;
  // mod events: declare the mod in settings.requiredMods so players without it are told (PACL2 does the same)
  const info: Record<string, any> = {}, pre: string[] = [];
  let settings: any;
  // a macro that changes level settings (trackDefault): checked like vfx settings, listed before the events
  if (macroSettings) {
    const sr = applySettings(L.doc.settings, Object.entries(macroSettings).map(([k, v]) => `${k}=${typeof v === 'string' ? v : JSON.stringify(v)}`), { files: L.files, force });
    gate(sr.problems, sr.formatErrors, 'trackAnimation=Fade', force);
    if (sr.changes.length) {
      settings = sr.next;
      info.settingsChanges = sr.changes.map((c) => ({ key: c.key, a: c.a ?? null, b: c.b ?? null }));
      for (const c of sr.changes) pre.push(`  설정 ${c.key}: ${clip(showV(c.a), 40)} → ${clip(showV(c.b), 40)}`);
    }
  }
  const need = [...new Set(objs.flatMap((x) => modsFor(x.eventType)))];
  const req = requiredMods(L.doc.settings);
  if (need.length && !objs.every((x) => modsFor(x.eventType).some((m) => req.includes(m)))) {
    const add = need.includes('PACL2') ? 'PACL2' : need[0];
    settings = { ...(settings ?? L.doc.settings), requiredMods: [...(Array.isArray(L.doc.settings.requiredMods) ? L.doc.settings.requiredMods : []), add] };
    info.requiredModsAdded = [add];
    warn.push(`settings.requiredMods 에 ${add} 를 넣음 (모드 없는 사람은 이 레벨을 열 때 안내를 받음)`);
  }
  if (objs.some((x) => x.eventType === 'Program')) {
    const pr = objs.filter((x) => x.eventType === 'Program').map((x) => checkProgram(String(x[codeField('Program')] ?? ''), x.programType));
    info.program = pr.map((r) => ({ summary: r.summary, errors: r.errors, warnings: r.warnings, reads: r.reads, writes: r.writes }));
    for (const r of pr) { pre.push(`프로그램: ${r.summary}`); for (const e of r.errors) pre.push(`  오류: ${e}`); for (const w of r.warnings) pre.push(`  주의: ${w}`); }
  }
  if (warn.length) pre.push('주의: ' + warn.join('; '));
  return { acts, decos: L.doc.decorations, settings, what, pre, preview: objs, noop: !items.length && !settings,
    changedIds: (L2) => L2.actIds.filter((_, i) => keys.has(canon(L2.doc.actions[i].obj))), info: { ...info, warnings: warn } };
}

function parseValue(v: string) { if (v === '') return ''; try { return JSON.parse(v); } catch { return v; } }

function cmdSet(L: Level, pos: string[]) { runPlan(L, planSet(L, pos[0], pos.slice(1), !!CTX.opt.force)); }
function planSet(L: Level, id: string, pairs: string[], force: boolean): Plan {
  if (!id) fail('id를 주세요', '예: vfx set lvl.adofai e1a2b3c4 zoom=150 ease=OutCubic  (id는 vfx show 로)');
  const [r] = L.resolve([id]);
  if (!pairs.length) fail('바꿀 값을 key=value 로 주세요', '예: zoom=150 position=[0,2] ease=OutCubic  ·  필드 지우기: -key');
  const arr = r.kind === 'act' ? L.doc.actions : L.doc.decorations, it = arr[r.i], o = structuredClone(it.obj);
  for (const p of pairs) {
    if (p.startsWith('-') && !p.includes('=')) { delete o[p.slice(1)]; continue; }
    const eq = p.indexOf('='); if (eq <= 0) fail(`key=value 형식이 아닙니다: ${p}`, '예: zoom=150, ease=OutCubic, position=[0,2], 지우기: -zoom');
    const k = p.slice(0, eq);
    if (k === 'floor' || k === 'angleOffset') fail(`${k}는 set으로 바꾸지 않습니다`, `시간 이동은 vfx mv ${L.relArg()} ${id} --beat B`);
    if (k === 'eventType') fail('eventType은 바꿀 수 없습니다', '지우고(vfx rm) 새로 넣으세요(vfx add).');
    o[k] = parseValue(p.slice(eq + 1));
    if (typeof it.obj[k] === 'string' && typeof o[k] !== 'string') o[k] = p.slice(eq + 1);   // keep strings strings ("123" tags)
  }
  const unk = unknownFields(o).filter((u) => !(u.key in it.obj));
  if (unk.length && !force) fail(`${o.eventType}에 없는 필드: ${unk.map((u) => u.key + (u.guess ? ` → ${u.guess}?` : '')).join(', ')}`, '필드 이름은 게임과 같아야 합니다. 일부러 넣는 것이면 --force.');
  const nu = it.edited(o), key = canon(o);
  const acts = r.kind === 'act' ? L.doc.actions.map((x, i) => (i === r.i ? nu : x)) : L.doc.actions;
  const decos = r.kind === 'deco' ? L.doc.decorations.map((x, i) => (i === r.i ? nu : x)) : L.doc.decorations;
  return { acts, decos, what: `${id} ${pairs.join(' ')}`, pre: [], changedIds: (L2) => (r.kind === 'act' ? L2.actIds.filter((_, i) => canon(L2.doc.actions[i].obj) === key) : L2.decoIds.filter((_, i) => canon(L2.doc.decorations[i].obj) === key)) };
}

function cmdRm(L: Level, pos: string[]) { runPlan(L, planRm(L, pos, false)); }
/** decoOnly: `deco rm` (only d… ids) */
function planRm(L: Level, pos: string[], decoOnly: boolean): Plan {
  if (decoOnly) {
    if (!pos.length) fail('지울 장식 id를 주세요', `예: vfx deco rm ${L.relArg()} d1a2b3c4`);
    if (L.resolve(pos).some((r) => r.kind !== 'deco')) fail('deco rm 은 장식 id(d…)에만 씁니다', '이벤트는 vfx rm');
  }
  if (!pos.length) fail('지울 id를 주세요', '예: vfx rm lvl.adofai e1a2b3c4 e9z8y7x6');
  const R = L.resolve(pos);
  const A = new Set(R.filter((r) => r.kind === 'act').map((r) => r.i)), D = new Set(R.filter((r) => r.kind === 'deco').map((r) => r.i));
  return { acts: L.doc.actions.filter((_, i) => !A.has(i)), decos: L.doc.decorations.filter((_, i) => !D.has(i)), what: `삭제 ${pos.join(' ')}`, pre: [] };
}

function cmdMv(L: Level, pos: string[], o: Opts) { runPlan(L, planMv(L, pos, o)); }
function planMv(L: Level, pos: string[], o: Opts): Plan {
  if (!pos.length) fail('옮길 id를 주세요', '예: vfx mv lvl.adofai e1a2b3c4 --beat 21  또는 --by 0.5 (여러 id 함께)');
  const R = L.resolve(pos);
  if (R.some((r) => r.kind !== 'act')) fail('장식은 시간이 없습니다', '장식 위치는 vfx set … position=[x,y] 로 바꾸세요.');
  if (o.beat == null && o.by == null) fail('--beat B 또는 --by ±N 이 필요합니다', '예: --beat 21 (그 박으로), --by -0.5 (반 박 앞으로)');
  if (o.beat != null && R.length > 1) fail('--beat 는 id 하나에만 씁니다', '여러 개를 같이 옮길 때는 --by ±N');
  const idx = new Set(R.map((r) => r.i)), keys: string[] = [];
  const moved: Item[] = [];
  for (const r of R) {
    const it = L.doc.actions[r.i], b = secToBeat(L.ft, eventTime(L.ft, it.obj));
    const nb = o.beat != null ? beatOpt(o)! : b + Number(o.by);
    if (!isFinite(nb)) fail(`--by 값이 숫자가 아닙니다: ${o.by}`);
    const [f, d] = L.at(nb), nu = it.edited({ ...it.obj, floor: f, angleOffset: d });
    moved.push(nu); keys.push(canon(nu.obj));
  }
  const acts = insertActs(L.doc.actions.filter((_, i) => !idx.has(i)), moved);
  return { acts, decos: L.doc.decorations, what: `이동 ${pos.join(' ')} ${o.beat != null ? '→ 박 ' + o.beat : (Number(o.by) >= 0 ? '+' : '') + o.by + '박'}`, pre: [], changedIds: (L2) => L2.actIds.filter((_, i) => keys.includes(canon(L2.doc.actions[i].obj))) };
}

function cmdMacros(pos: string[]) {
  const name = pos[0];
  if (name) {
    const nm = resolveName(name);
    if (nm.kind === 'event' && isPacl2(nm.name)) return cmdPacl2([nm.name], {});
    if (nm.kind === 'event') {
      const E = eventTypes().includes(nm.name) ? templateEvent(nm.name, {}, 0, 0) : {};
      if (CTX.opt.json) return json({ eventType: nm.name, template: E });
      out(`${nm.name}: 게임 이벤트 (매크로 아님). 실제 v19 레벨에서 가장 흔한 필드 구성:`);
      out(JSON.stringify(E));
      out(`넣기: vfx add <레벨> --beat B ${nm.name} '{"필드":값}'  (안 준 필드는 위 값)`);
      return;
    }
    const p = PRESETS.find((x) => x.name === nm.name), args = macroArgs(nm.name);
    if (CTX.opt.json) return json({ name: nm.name, label: p?.label, category: p?.category, desc: p?.desc, required: args.required, optional: args.optional, defaults: p?.params ?? {}, example: p?.example ?? p?.params ?? {} });
    out(`${nm.name}${p ? ` — ${p.label} (${p.category})` : ''}`);
    if (p) out(p.desc);
    out(`필수 인자: ${args.required.join(', ') || '없음'}`);
    out(`선택 인자: ${args.optional.join(', ')}`);
    if (p) out(p.example ? `기본값: ${JSON.stringify(p.params)}` : `실측 기본값 (gen/storyboard.json): ${JSON.stringify(p.params)}`);
    const beatU = NORM_TECH.has(nm.name) ? '정규화 박(BPM 을 2^n 배로 [150, 300)에 넣은 BPM 의 180° 한 타일; beatUnit:"tile" 이면 그 타일 BPM의 박)'
      : NORM_OPT.has(nm.name) ? '그 타일 BPM의 박(beatUnit:"norm" 이면 정규화 박)' : '그 타일 BPM의 박';
    out('단위: beats·duration·ret·gap·every·stagger = ' + beatU + ', *Ms = ms, u = 1920px 화면 대비 %, size = 화면 가로 대비 %(장식 이미지·settings.zoom으로 환산, vfx add·batch 전용), until/offAt = "+2b"(2박 뒤). 색: hex 또는 ' + Object.keys(PALETTE).join('·'));
    out(`예: vfx add <레벨> --beat 18 ${nm.name} '${JSON.stringify(p?.example ?? p?.params ?? {})}' --dry-run`);
    return;
  }
  const list = PRESETS.map((p) => ({ name: p.name, category: p.category, label: p.label, required: macroArgs(p.name).required }));
  if (CTX.opt.json) return json(list);
  const tab = [['이름', '분류', '설명', '필수 인자']];
  for (const x of list) tab.push([x.name, x.category, x.label, x.required.join(',')]);
  table(tab);
  out(`자세히: vfx macros <이름>  ·  게임 이벤트도 이름 그대로 넣을 수 있음 (vfx macros MoveCamera)`);
}

function cmdDeco(L: Level, pos: string[], o: Opts) {
  const sub = pos[0], rest = pos.slice(1);
  const D = L.doc.decorations;
  if (!sub || sub === 'list') {
    const tag = o.tag ? String(o.tag) : null;
    const rows = D.map((it, i) => ({ id: L.decoIds[i], it })).filter((r) => !tag || String(r.it.obj.tag || '').split(/\s+/).includes(tag) || r.it.obj.decorationImage === tag);
    const limit = o.all ? Infinity : Number(o.limit ?? 80), shown = rows.slice(0, limit);
    if (CTX.opt.json) return json({ total: rows.length, decorations: shown.map((r) => ({ id: r.id, ...r.it.obj, imageExists: r.it.obj.decorationImage ? L.files.has(r.it.obj.decorationImage) : null })) });
    const tab = [['id', '종류', '태그', '이미지/글', '깊이', '보임', 'scale']];
    for (const { id, it } of shown) {
      const d = it.obj, img = d.decorationImage ? d.decorationImage + (L.files.has(d.decorationImage) ? '' : ' (없음!)') : d.decText ?? '';
      tab.push([id, String(d.eventType).replace('Add', ''), clip(String(d.tag || ''), 30), clip(String(img), 36), String(d.depth ?? ''), d.visible === false ? '숨김' : '보임', Array.isArray(d.scale) ? d.scale.join(',') : '']);
    }
    table(tab);
    if (rows.length > shown.length) out(`… ${rows.length}개 중 ${shown.length}개 (--limit, --all, --tag)`);
    return;
  }
  if (sub === 'add') {
    const p = planDecoAdd(L, jsonArg(rest[0], '장식'), !!CTX.opt.force);
    // dry run: the final decoration fields (text: one JSON line, --json: preview), like add's preview
    if (CTX.opt['dry-run']) { for (const x of p.preview!) p.pre.push(JSON.stringify(x)); p.info = { ...(p.info || {}), preview: p.preview }; }
    return runPlan(L, p);
  }
  if (sub === 'tag') return runPlan(L, planDecoTag(L, rest, o.add ? String(o.add) : null, o.rm ? String(o.rm) : null));
  if (sub === 'rename-tag') return runPlan(L, planDecoRenameTag(L, rest[0], rest[1]));
  if (sub === 'rm') return runPlan(L, planRm(L, rest, true));
  if (sub === 'show') return cmdDecoShow(L, rest, o);
  if (sub === 'set') return cmdDecoSet(L, rest, o);
  fail(`알 수 없는 deco 명령: ${sub}`, `${suggest(sub, ['list', 'add', 'set', 'show', 'tag', 'rename-tag', 'rm']) ?? 'list'}? (list | show | set | add | tag | rename-tag | rm)`);
}

/** what the deco add shorthands mean (help, hints) */
const U_NOTE = 'u = 이미지 원래 픽셀 크기의 %(1920 폭 화면·settings.zoom 300 기준, u=100 → 원래 픽셀), size = 화면 너비 %([가로%, 세로%] 가능, 이미지 크기와 settings.zoom으로 환산)';
const FS_DECO = 279;   // scale for u=100 (the generator's FS)
/** `size` (% of screen width, or [width % of screen width, height % of screen height]) -> AddDecoration scale for
 *  `img`: size × 1920/imageWidth × 2.79 × settings.zoom/300 (Camera-locked decorations are drawn 300/zoom times
 *  bigger; the zoom factor cancels that). Same formula as the macros' size (MoveDecorations). */
function decoSizeScale(L: Level, img: string, size: any): [number, number] {
  const wh = imageSize(L, img);
  if (!wh || !(wh.w > 0) || !(wh.h > 0)) fail(`size: 이미지 크기를 읽지 못했습니다: ${img}`, '이미지(PNG/JPEG)가 레벨 폴더에 있어야 size(화면 대비 %)를 환산합니다. 파일 없이 넣으려면 u 나 scale 을 쓰세요.');
  const [sw, sh] = Array.isArray(size) && size.length === 2 ? [Number(size[0]), Number(size[1])] : [Number(size), null];
  if (!isFinite(sw) || sw <= 0 || (sh !== null && (!isFinite(sh) || sh <= 0))) fail(`size 는 양수 또는 [가로%, 세로%] 입니다: ${JSON.stringify(size)}`, '예: "size":10 (화면 너비의 10%) · "size":[10,20] (가로 10%, 세로 20%)');
  const z = Number(L.doc.settings.zoom), k = FS_DECO / 100 * (isFinite(z) && z > 0 ? z / 300 : 1);
  const x = r3(sw * 1920 / wh!.w * k);
  return [x, sh === null ? x : r3(sh! * 1080 / wh!.h * k)];
}
function planDecoAdd(L: Level, d: Opts, force: boolean): Plan {
  if (!d.image && !d.decorationImage) fail('image 가 필요합니다', `예: vfx deco add ${L.relArg()} '{"image":"star.png","tag":"st1","size":10,"depth":-1,"visible":false}'  (${U_NOTE})`);
  const img = d.image ?? d.decorationImage; delete d.decorationImage; d.image = img;
  if (!L.files.has(img) && !force) {
    const near = suggest(img, [...L.files.keys()].filter((n) => /\.(png|jpe?g)$/i.test(n)));
    fail(`이미지 파일이 레벨 폴더에 없습니다: ${img}`, `${near ? `${near}? ` : ''}먼저 이미지를 레벨 폴더(${shortPath(L.folder.root)})에 넣으세요. 파일 없이 넣으려면 --force.`);
  }
  // size: screen %; scale: kept as given when neither u nor size is given (decoration() always sets scale from u)
  const size = d.size; delete d.size;
  const given = [d.u != null && 'u', size != null && 'size', d.scale != null && 'scale'].filter(Boolean);
  if (given.length > 1) fail(`크기는 하나만 주세요: ${given.join(', ')}`, U_NOTE + ', scale = 게임 값 그대로');
  let scale: [number, number] | null = null;
  if (d.scale != null) {
    const s = d.scale, v = Array.isArray(s) ? s.map(Number) : [Number(s), Number(s)];
    if (v.length !== 2 || !v.every((x) => isFinite(x))) fail(`scale 은 숫자나 [x, y] 입니다: ${JSON.stringify(s)}`, '예: "scale":[50,50]');
    scale = [v[0], v[1]];
  }
  const pre: string[] = [];
  if (size != null) {
    scale = decoSizeScale(L, img, size);
    const rel = d.relativeTo ?? DECO_DEFAULTS.relativeTo;
    if (!['Camera', 'CameraAspect'].includes(rel)) pre.push(`주의: size(화면 대비 %)는 Camera/CameraAspect 장식 기준입니다 (이 장식은 relativeTo ${rel})`);
  }
  const meta = { bpm: L.ft.bpm0, FS: FS_DECO, prefix: '', floors: 1 };
  let obj: any;
  try { obj = decoration(new Ctx({ meta, palette: PALETTE }, new Chart(meta)), DECO_DEFAULTS, d); }
  catch (e: any) {
    const m = /unexpected fields (.*)$/.exec(e.message);
    const okKeys = [...knownFields('AddDecoration'), 'image', 'u', 'size'];
    return fail(m ? `AddDecoration에 없는 필드: ${m[1].split(',').map((k) => k + (suggest(k, okKeys) ? ` → ${suggest(k, okKeys)}?` : '')).join(', ')}` : `장식을 만들지 못했습니다: ${e.message}`, `장식 필드 이름은 게임과 같아야 합니다. image(파일 이름)·u·size 는 이 도구의 줄임말입니다 (${U_NOTE}).`);
  }
  if (scale) obj.scale = scale;
  const it = new Item(obj), key = canon(obj);
  return { acts: L.doc.actions, decos: [...L.doc.decorations, it], what: `장식 추가 ${obj.tag || img}`, pre, preview: [obj], changedIds: (L2) => L2.decoIds.filter((_, i) => canon(L2.doc.decorations[i].obj) === key) };
}
/** add / rm: one tag each (like --add / --rm) */
function planDecoTag(L: Level, rest: string[], add: string | null, rm: string | null): Plan {
  if (!add && !rm) fail('--add 태그 또는 --rm 태그 가 필요합니다', `예: vfx deco tag ${L.relArg()} d1a2b3c4 d5e6f7g8 --add stars`);
  if (!rest.length) fail('태그를 바꿀 장식 id를 주세요', `예: vfx deco tag ${L.relArg()} d1a2b3c4 --add stars  (id는 vfx deco list)`);
  const R = L.resolve(rest); if (R.some((r) => r.kind !== 'deco')) fail('deco tag 는 장식 id(d…)에만 씁니다');
  const idx = new Set(R.map((r) => r.i));
  if (add && /\s/.test(add)) fail('태그에는 공백을 쓸 수 없습니다', '공백은 태그 구분자입니다. 태그 하나씩 --add 하세요.');
  const decos = L.doc.decorations.map((it, i) => {
    if (!idx.has(i)) return it;
    let ts = String(it.obj.tag || '').split(/\s+/).filter(Boolean);
    if (add && !ts.includes(add)) ts.push(add);
    if (rm) ts = ts.filter((t) => t !== rm);
    return it.edited({ ...it.obj, tag: ts.join(' ') });
  });
  return { acts: L.doc.actions, decos, what: `장식 ${R.length}개 태그 ${add ? '+' + add : ''}${rm ? ' -' + rm : ''}`, pre: [],
    changedIds: (L2) => L2.decoIds.filter((_, i) => idx.has(i)) };
}
function planDecoRenameTag(L: Level, from: string, to: string): Plan {
  if (!from || !to) fail('바꿀 태그와 새 이름을 주세요', `예: vfx deco rename-tag ${L.relArg()} old_tag new_tag`);
  if (/\s/.test(to)) fail('태그에는 공백을 쓸 수 없습니다');
  const r = renameTag(L.doc.actions, L.doc.decorations, from, to);
  if (!r.changed) fail(`태그 ${from} 를 쓰는 장식·이벤트가 없습니다`, `vfx deco list ${L.relArg()} 로 태그를 확인하세요.`);
  // positions do not move: the edited items are the ones whose Item object changed
  const ai = new Set(r.acts.flatMap((it, i) => (it !== L.doc.actions[i] ? [i] : []))), di = new Set(r.decos.flatMap((it, i) => (it !== L.doc.decorations[i] ? [i] : [])));
  return { acts: r.acts, decos: r.decos, what: `태그 ${from} → ${to} (${r.changed}곳)`, pre: [],
    changedIds: (L2) => [...L2.actIds.filter((_, i) => ai.has(i)), ...L2.decoIds.filter((_, i) => di.has(i))] };
}

// ------------------------------------------------------------------ batch: many edits, one read / validate / save / history entry

const BATCH_OPS = ['add', 'set', 'mv', 'rm', 'deco', 'settings', 'copy'];
const DECO_ACTIONS = ['add', 'set', 'tag', 'rename_tag', 'rm'];
const OP_FIELDS: Record<string, string[]> = {
  add: ['what', 'params', 'beat', 'floor', 'angle'], set: ['id', 'set', 'unset'], mv: ['ids', 'beat', 'by'], rm: ['ids'],
  settings: ['set', 'add', 'unset'],
  copy: ['events', 'decorations', 'first'],   // exact copies of event / decoration objects (vfx merge)
  'deco.add': ['deco'], 'deco.set': ['ids', 'tag', 'set', 'add', 'unset'], 'deco.tag': ['ids', 'add', 'rm'],
  'deco.rename_tag': ['from', 'to'], 'deco.rm': ['ids'],
};
const OP_EXAMPLE: Record<string, string> = {
  add: '{"op":"add","beat":16,"what":"MoveCamera","params":{"zoom":150}}  (또는 "floor":12,"angle":90)',
  set: '{"op":"set","id":"e1a2b3c4","set":{"zoom":160},"unset":["ease"]}',
  mv: '{"op":"mv","ids":["e1a2b3c4"],"by":0.5}  (또는 "beat":21, id 하나일 때)',
  rm: '{"op":"rm","ids":["e1a2b3c4","$0"]}',
  copy: '{"op":"copy","events":[{"floor":12,"eventType":"Flash", …}],"decorations":[…],"first":false}  (객체 그대로 복사; first=true 면 그 타일의 기존 이벤트보다 앞)',
  settings: '{"op":"settings","set":{"trackColor":"ff8800"},"add":{"zoom":20},"unset":["myKey"]}',
  'deco.add': '{"op":"deco","action":"add","deco":{"image":"star.png","tag":"st1","u":50,"visible":false}}',
  'deco.set': '{"op":"deco","action":"set","tag":"st1","set":{"opacity":50},"add":{"position":[1,0]}}',
  'deco.tag': '{"op":"deco","action":"tag","ids":["d1a2b3c4"],"add":"glow"}',
  'deco.rename_tag': '{"op":"deco","action":"rename_tag","from":"old","to":"new"}',
  'deco.rm': '{"op":"deco","action":"rm","ids":["d1a2b3c4"]}',
};
const isObj = (v: any) => v != null && typeof v === 'object' && !Array.isArray(v);
const valStr = (v: any) => (typeof v === 'string' ? v : JSON.stringify(v));
/** {set, add, unset} -> key=value, key+=d (key-=|d| for negative numbers), -key — the same as the MCP server's pairs() */
function toPairs(a: { set?: any; add?: any; unset?: any }) {
  const r = Object.entries(a.set || {}).map(([k, v]) => `${k}=${valStr(v)}`);
  for (const [k, v] of Object.entries(a.add || {})) r.push(typeof v === 'number' && v < 0 ? `${k}-=${-v}` : `${k}+=${valStr(v)}`);
  for (const k of a.unset || []) r.push('-' + k);
  return r;
}
/** "add", "deco.set" …; "?" when the op is not even an object */
const opLabel = (op: any) => (isObj(op) && typeof op.op === 'string' ? op.op + (op.op === 'deco' && typeof op.action === 'string' ? '.' + op.action.replace('-', '_') : '') : '?');

function cmdBatch(L: Level, pos: string[]) {
  const ex = `[{"op":"add","beat":16,"what":"MoveCamera","params":{"zoom":150}},{"op":"set","id":"$0","set":{"ease":"OutCubic"}}]`;
  if (pos[0] === undefined) fail('ops(JSON 배열)를 주세요', `예: vfx batch ${L.relArg()} '${ex}' --dry-run  또는 @ops.json`);
  if (pos.length > 1) fail(`batch 인자가 너무 많습니다: ${pos.slice(1).join(' ')}`, 'ops 는 JSON 배열 하나(또는 @ops.json)로 주세요. 셸에서 따옴표가 어려우면 @ops.json.');
  const raw = jsonArg(pos[0], 'ops');
  const ops: any[] | null = Array.isArray(raw) ? raw : isObj(raw) && Array.isArray(raw.ops) ? raw.ops : null;
  if (!ops || !ops.length) fail('ops 는 배열이어야 합니다 (예: [{"op":"add",…}])', `예: ${ex}  또는 {"ops":[…]}. op: ${BATCH_OPS.join(' · ')}`);
  const dry = !!CTX.opt['dry-run'], d = L.doc;
  const old: [number, number] = [d.actions.length, d.decorations.length];
  /** internal item number (kept by Item.edited) -> current id */
  const uidIds = () => { const m = new Map<number, string>(); d.actions.forEach((it, i) => m.set(it.id, L.actIds[i])); d.decorations.forEach((it, i) => m.set(it.id, L.decoIds[i])); return m; };
  const origIds = uidIds();
  // a pre-batch id names the item (Item.id, kept by Item.edited) it named before the batch, wherever earlier ops
  // moved it and whatever id its content (or a shifted -2/-3 duplicate suffix) gives it now
  const origUid = new Map<string, number>(); for (const [u, id] of origIds) origUid.set(id, u);
  let cur = origIds;   // Item.id -> id now (after the ops so far)
  const touched = new Set<number>(), removedBy = new Map<number, number>();
  const opUids: number[][] = [], recs: { lab: string; what: string; ids: string[]; info?: any; preview?: any[]; noop?: true; pre: string[] }[] = [];
  // the level after each op (for finding which op introduced a validation problem)
  const states: { acts: Item[]; decos: Item[]; settings: any }[] = [];
  const gone = (x: string, u: number) => fail(`id ${x} 는 op ${removedBy.get(u)} 에서 지워졌습니다`, '지운 뒤에는 쓸 수 없습니다. op 순서를 바꾸거나 그 op를 빼세요.');

  /** an id as an op gives it -> current id(s): "$N" / "$N.k" back-references, pre-batch ids followed through earlier edits */
  const resolveRef = (x: string, i: number): string[] => {
    const m = /^\$(\d+)(?:\.(\d+))?$/.exec(x);
    if (m) {
      const n = +m[1];
      if (n >= i) fail(`"${x}" 은 앞의 op만 가리킬 수 있습니다`, i ? `"$0"~"$${i - 1}" 처럼 이 op보다 앞 번호를 쓰세요 (0부터 셈).` : '첫 op는 앞 op가 없습니다. 편집 전 id(vfx show)를 쓰세요.');
      let uids = opUids[n];
      if (m[2] != null) { const k = +m[2]; if (k >= uids.length) fail(`"${x}": op ${n} 이 만든 id는 ${uids.length}개입니다`, uids.length ? `"$${n}.0" ~ "$${n}.${uids.length - 1}"` : `op ${n} 은 id를 만들지 않았습니다(지우기·바뀐 것 없음).`); uids = [uids[k]]; }
      return uids.map((u) => cur.get(u) ?? gone(x, u));
    }
    const u = origUid.get(x);
    if (u != null) return [cur.get(u) ?? gone(x, u)];
    return [x];   // not an id from before the batch: taken as it is (the planner reports an unknown id)
  };

  for (let i = 0; i < ops.length; i++) {
    const given = ops[i], lab = opLabel(given);
    try {
      const plan = planOp(L, structuredClone(given), i, resolveRef);
      if (plan.noop) { recs.push({ lab, what: '바뀐 것 없음', ids: [], noop: true, pre: plan.pre ?? [], info: plan.info?.warnings?.length ? { warnings: plan.info.warnings } : undefined }); opUids.push([]); states.push({ acts: d.actions, decos: d.decorations, settings: d.settings }); continue; }
      const before = cur, beforeItem = new Map<number, Item>();
      for (const it of [...d.actions, ...d.decorations]) beforeItem.set(it.id, it);
      d.actions = plan.acts; d.decorations = plan.decos; if (plan.settings) d.settings = plan.settings;
      L.reindex();   // later ops convert beats with this state (SetSpeed, bpm …)
      const after = (cur = uidIds());
      let mine: number[] = [];
      for (const it of [...d.actions, ...d.decorations]) if (beforeItem.get(it.id) !== it) { mine.push(it.id); touched.add(it.id); }
      if (plan.order) {   // the planner's order (deco set: the ids as given), the rest after it in file order
        const at = new Map(plan.order.map((u, k) => [u, k]));
        mine = mine.map((u, k) => [u, at.get(u) ?? plan.order!.length + k] as const).sort((p, q) => p[1] - q[1]).map(([u]) => u);
      }
      for (const u of before.keys()) if (!after.has(u)) removedBy.set(u, i);
      opUids.push(mine);
      states.push({ acts: d.actions, decos: d.decorations, settings: d.settings });
      recs.push({ lab, what: plan.what, ids: mine.map((u) => after.get(u)!), info: plan.info, preview: dry ? plan.preview : undefined, pre: plan.pre });
    } catch (e: any) {
      if (!(e instanceof CliError)) throw e;
      const err = new CliError(`op ${i} (${lab}): ${e.message}`, e.hint);
      err.data = { ok: false, saved: false, error: err.message, hint: e.hint, failed: { index: i, op: given, error: e.message, hint: e.hint }, done: i };
      err.tail = `아무것도 저장하지 않았습니다${i === 1 ? ' (op 0 은 문제없었음)' : i > 1 ? ` (op 0–${i - 1} 는 문제없었음)` : ''}.`;
      throw err;
    }
  }

  const opsOut = (final: Map<number, string> | null) => recs.map((r, i) => {
    const o: any = { index: i, op: r.lab, what: r.what, ids: r.ids };
    if (final) o.finalIds = opUids[i].map((u) => final.get(u) ?? null);
    if (r.noop) o.noop = true;
    if (r.info) o.info = r.info;
    if (r.preview) o.preview = r.preview;
    return o;
  });
  const opLines = () => recs.forEach((r, i) => {
    out(`op ${i} ${r.lab}: ${r.what}${r.ids.length ? ` → ${r.ids.slice(0, 8).join(' ')}${r.ids.length > 8 ? ` … (${r.ids.length}개)` : ''}` : ''}`);
    for (const s of r.pre) out(/^(주의|경고)/.test(s) ? s.replace(/^(주의|경고)(\([^)]*\))?: /, (_, w, f) => `${w}(op ${i}${f ? ' ' + f.slice(1, -1) : ''}): `) : '  ' + s.trimStart());
    for (const x of r.preview || []) out('  ' + JSON.stringify(x));
  });

  if (d.serialize() === L.text) {   // e.g. a value set to what it already was, or an add undone by a later rm
    L.reindex();
    if (CTX.opt.json) return json({ ok: true, file: L.relArg(), saved: false, what: '바뀐 것 없음', dryRun: dry, ops: opsOut(uidIds()) });
    opLines(); out('바뀐 것 없음 (이미 그 값입니다)'); return;
  }
  let what = `batch ${ops.length}개: ${recs.map((r) => r.what).join(' · ')}`;
  if ([...what].length > 200) what = [...what].slice(0, 199).join('') + '…';
  const liveTouched = (L2: Level) => [...L2.doc.actions.map((it, k) => [it.id, L2.actIds[k]] as const), ...L2.doc.decorations.map((it, k) => [it.id, L2.decoIds[k]] as const)].filter(([u]) => touched.has(u)).map(([, id]) => id);
  const forcedOp = ops.map((o) => isObj(o) && o.force === true);
  /** which op introduced each new problem: replay the states after each op and find where the count of that
   *  problem first reached its final number (validation runs again only when there are new problems) */
  const judge = (c: Checked): Judged => {
    const files = new Set(L.files.keys()), keys = new Set(c.newErrors.map(errKey));
    const count = (r: Report) => { const m = new Map<string, number>(); for (const x of r.items) if (blocking(x) && keys.has(errKey(x))) m.set(errKey(x), (m.get(errKey(x)) || 0) + 1); return m; };
    const base = count(c.before), keep = { acts: d.actions, decos: d.decorations, settings: d.settings };
    const counts: Map<string, number>[] = [];
    try {
      for (let i = 0; i < states.length; i++) {
        const st = states[i], prev = states[i - 1];
        if (prev && st.acts === prev.acts && st.decos === prev.decos && st.settings === prev.settings) { counts.push(counts[i - 1]); continue; }
        if (st.acts === keep.acts && st.decos === keep.decos && st.settings === keep.settings) { counts.push(count(c.report)); continue; }
        d.actions = st.acts; d.decorations = st.decos; d.settings = st.settings;
        counts.push(count(validate(d.serialize(), { files })));
      }
    } finally { d.actions = keep.acts; d.decorations = keep.decos; d.settings = keep.settings; }
    const seen = new Map<string, number>();
    const op = c.newErrors.map((x) => {
      const k = errKey(x), n = (seen.get(k) || 0) + 1; seen.set(k, n);
      const i = counts.findIndex((m) => (m.get(k) || 0) >= (base.get(k) || 0) + n);
      return i < 0 ? null : i;
    });
    return { op, forced: op.map((i) => i != null && forcedOp[i]) };
  };
  // a new warning's op: the last op that touched the item it names (cheap, no replay like judge)
  const lastOp = new Map<number, number>(); opUids.forEach((us, i) => us.forEach((u) => lastOp.set(u, i)));
  const warnOp = (where: string) => {
    const m = /^(act|deco)#(\d+)/.exec(where); if (!m) return null;
    const it = (m[1] === 'act' ? d.actions : d.decorations)[+m[2]];
    return it ? lastOp.get(it.id) ?? null : null;
  };
  const f = finalize(L, d.actions, d.decorations, what, { old, changedIds: liveTouched, judge, warnOp });
  const final = uidIds();
  const ops2 = opsOut(final);
  const idMap: Record<string, string | null> = {};
  for (const [u, id] of origIds) if (touched.has(u) || removedBy.has(u)) idMap[id] = final.get(u) ?? null;
  Object.assign(f.res, { dryRun: dry, ops: ops2, idMap });
  if (f.blocked) {   // the same shape as an op that fails while applying: failed.index = the op that made the first blocking problem
    const e = f.res.validate.newErrors.find((x: any) => !x.forced), k = e?.op ?? null;
    f.res.failed = { index: k, op: k != null ? ops[k] : null, stage: 'validate', error: e ? `검증 오류: ${e.where}: ${e.message}` : '검증 오류',
      hint: k != null ? `op ${k} 의 값을 고치거나, 의도한 것이면 그 op에 "force": true 를 주세요(또는 --force 로 batch 전체).` : '오류를 고치거나 --force 로 그래도 저장하세요.' };
  }
  if (!CTX.opt.json) opLines();
  report(L, f);
}

/** one batch op (already copied) -> a plan, through the same planners as the single commands */
function planOp(L: Level, op: any, i: number, ref: (x: string, i: number) => string[]): Plan {
  if (!isObj(op)) fail(`op 는 {"op": …} 객체여야 합니다: ${clip(JSON.stringify(op) ?? String(op), 60)}`, `예: ${OP_EXAMPLE.add}`);
  if (typeof op.op !== 'string' || !BATCH_OPS.includes(op.op)) {
    const s = typeof op.op === 'string' ? suggest(op.op, BATCH_OPS) : null;
    fail(op.op == null ? 'op 이름이 없습니다' : `알 수 없는 op: ${valStr(op.op)}${s ? ` → ${s}?` : ''}`, `op: ${BATCH_OPS.join(' · ')} (deco 는 action: ${DECO_ACTIONS.join(' · ')})`);
  }
  let kind: string = op.op;
  if (kind === 'deco') {
    const a = typeof op.action === 'string' ? (op.action === 'rename-tag' ? 'rename_tag' : op.action) : null;
    if (!a || !DECO_ACTIONS.includes(a)) {
      const s = a ? suggest(a, DECO_ACTIONS) : null;
      fail(a ? `알 수 없는 deco action: ${a}${s ? ` → ${s}?` : ''}` : 'deco op 에는 action 이 필요합니다', `action: ${DECO_ACTIONS.join(' · ')}. 예: ${OP_EXAMPLE['deco.set']}`);
    }
    kind = 'deco.' + a;
  }
  const ex = `예: ${OP_EXAMPLE[kind]}`;
  if (kind === 'set' && 'add' in op) fail('set 에는 add 가 없습니다 (상대값은 deco set·settings 에서만)', `값을 직접 주세요. ${ex}`);
  const allowed = ['op', 'force', ...(op.op === 'deco' ? ['action'] : []), ...OP_FIELDS[kind]];
  const unk = Object.keys(op).filter((k) => !allowed.includes(k));
  if (unk.length) fail(`${kind} 에 없는 필드: ${unk.map((k) => { const s = suggest(k, allowed); return k + (s ? ` → ${s}?` : ''); }).join(', ')}`, `${kind} 필드: ${OP_FIELDS[kind].join(', ')} (+ force). ${ex}`);
  if ('force' in op && typeof op.force !== 'boolean') fail(`force 는 true/false 입니다: ${valStr(op.force)}`);
  const force = !!CTX.opt.force || op.force === true;
  const has = (k: string) => op[k] !== undefined && op[k] !== null;
  const str = (k: string, req: boolean): string | null => {
    if (!has(k)) return req ? fail(`${k} 가 필요합니다`, ex) : null;
    if (typeof op[k] !== 'string' || !op[k]) fail(`${k} 는 글자여야 합니다: ${valStr(op[k])}`, ex);
    return op[k];
  };
  const num = (k: string): number | null => {
    if (!has(k)) return null;
    if (typeof op[k] !== 'number' || !isFinite(op[k])) fail(`${k} 는 숫자여야 합니다: ${valStr(op[k])}`, ex);
    return op[k];
  };
  const obj = (k: string, req: boolean): Opts | null => {
    if (!has(k)) return req ? fail(`${k} 가 필요합니다`, ex) : null;
    if (!isObj(op[k])) fail(`${k} 는 {키: 값} 객체여야 합니다: ${clip(valStr(op[k]), 60)}`, ex);
    return op[k];
  };
  const ids = (req = true): string[] => {
    if (!has('ids')) return req ? fail('ids 가 필요합니다 (id 배열)', ex) : [];
    const v = typeof op.ids === 'string' ? [op.ids] : op.ids;
    if (!Array.isArray(v) || !v.length || v.some((x: any) => typeof x !== 'string' || !x)) fail(`ids 는 id 글자 배열이어야 합니다: ${clip(valStr(op.ids), 60)}`, `${ex}  ("$N" = op N 이 만든 id)`);
    return [...new Set(v.flatMap((x: string) => ref(x, i)))];
  };
  const pairs = (): string[] => {
    const set = obj('set', false), add = kind === 'set' ? null : obj('add', false);
    if (has('unset') && (!Array.isArray(op.unset) || op.unset.some((x: any) => typeof x !== 'string' || !x))) fail(`unset 은 필드 이름 배열이어야 합니다: ${clip(valStr(op.unset), 60)}`, ex);
    const p = toPairs({ set, add, unset: op.unset });
    if (!p.length) fail(kind === 'set' ? 'set 또는 unset 이 필요합니다' : 'set · add · unset 중 하나가 필요합니다', ex);
    return p;
  };
  switch (kind) {
    case 'add': {
      const what = str('what', true)!, params = obj('params', false) ?? {}, beat = num('beat');
      if (has('floor') && (!Number.isInteger(op.floor) || op.floor < 0)) fail(`floor 는 0 이상의 정수(타일 번호)입니다: ${valStr(op.floor)}`, ex);
      const angle = num('angle');
      if (beat != null && has('floor')) fail('beat 와 floor 중 하나만 주세요', ex);
      if (beat == null && !has('floor')) fail('beat(박) 또는 floor(타일)가 필요합니다 (박 0 = 타일 1)', ex);
      if (angle != null && !has('floor')) fail('angle 은 floor 와 함께 씁니다', ex);
      return planAdd(L, what, params, beat != null ? { beat } : { floor: op.floor, angle: angle ?? 0 }, force);
    }
    case 'set': {
      const x = str('id', true)!, r = ref(x, i);
      if (r.length !== 1) fail(`"${x}" 은 id ${r.length}개입니다 — "${x}.0" … 처럼 하나를 고르세요`, ex);
      return planSet(L, r[0], pairs(), force);
    }
    case 'mv': {
      const list = ids(), beat = num('beat'), by = num('by');
      if (beat != null && by != null) fail('beat 와 by 중 하나만 주세요', ex);
      if (beat == null && by == null) fail('beat(그 박으로) 또는 by(±박)가 필요합니다', ex);
      return planMv(L, list, beat != null ? { beat } : { by });
    }
    case 'rm': return planRm(L, ids(), false);
    case 'settings': return planSettings(L, pairs(), force);
    case 'deco.add': return planDecoAdd(L, obj('deco', true)!, force);
    case 'deco.set': return planDecoSet(L, ids(false), str('tag', false), pairs(), force);
    case 'deco.tag': {
      const list = ids(), add = str('add', false), rm = str('rm', false);
      if (!add && !rm) fail('add(붙일 태그) 또는 rm(뗄 태그)이 필요합니다', ex);
      return planDecoTag(L, list, add, rm);
    }
    case 'deco.rename_tag': return planDecoRenameTag(L, str('from', true)!, str('to', true)!);
    case 'deco.rm': return planRm(L, ids(), true);
    case 'copy': return planCopy(L, op.events, op.decorations, op.first);
  }
  return fail(`알 수 없는 op: ${kind}`);
}

/** batch "copy": exact copies of event / decoration objects (vfx merge); first = before the events already on that floor */
function planCopy(L: Level, events: any, decorations: any, first: any): Plan {
  const bad = checkCopy(events, decorations, L.ft.n); if (bad) fail(bad, `예: ${OP_EXAMPLE.copy}`);
  if (first != null && typeof first !== 'boolean') fail(`first 는 true/false 입니다: ${valStr(first)}`);
  const r = copyInto(L.doc.actions, L.doc.decorations, L.doc.settings, events || [], decorations || [], first === true);
  const pre = r.modsAdded.length ? [`주의: settings.requiredMods 에 ${r.modsAdded.join(', ')} 를 넣음`] : [];
  return { acts: r.acts, decos: r.decos, ...(r.settings ? { settings: r.settings } : {}), what: `복사 이벤트 ${events?.length || 0}개${decorations?.length ? ` · 장식 ${decorations.length}개` : ''}${first ? ' (타일 앞)' : ''}`, pre,
    preview: [...(events || []), ...(decorations || [])], info: r.modsAdded.length ? { requiredModsAdded: r.modsAdded } : undefined };
}

// ------------------------------------------------------------------ level settings & decoration properties

/** pairs (key=value, key+=n, -key) vs bare words, for commands that take both */
const isPair = (s: string) => /^[A-Za-z_][\w.]*(\+=|-=|=)/.test(s) || /^-[A-Za-z_]\w*$/.test(s);

/** stop on format errors and hard problems; soft ones need --force (then they are listed as 주의) */
function gate(P: Problem[], bad: string[], example: string, force: boolean): string[] {
  if (bad.length) fail(`key=value 형식이 아닙니다: ${bad.join(' ')}`, `예: ${example}  (상대값: key+=N, key-=N · 지우기: -key)`);
  const hard = P.filter((p) => p.hard), soft = P.filter((p) => !p.hard);
  if (hard.length) fail(problemLines(P).join('\n  '), `값을 고쳐 다시 실행하세요.${soft.length ? ' (--force 로 넘길 수 있는 것은 뒤쪽 줄뿐입니다)' : ''}`);
  if (soft.length && !force) fail(problemLines(soft).join('\n  '), '값을 고치거나, 의도한 것이면 --force 를 붙이세요.');
  return soft.map((p) => p.message);
}

function settingInfo(k: string) {
  const sp = SETTINGS[k];
  if (!sp) return { kind: 'unknown' };
  const r: any = { kind: sp.kind, label: sp.label, group: sp.group };
  if (sp.values) r.values = sp.values;
  if (sp.min != null) r.min = sp.min;
  if (sp.max != null) r.max = sp.max;
  if (sp.minEx) r.minExclusive = true;
  if (sp.kind === 'file') r.optional = !!sp.optional;
  return r;
}
function specTxt(k: string) {
  const sp = SETTINGS[k]; if (!sp) return '(모르는 키 · 그대로 보존)';
  const kind: Record<string, string> = { str: '글자', int: '정수', num: '숫자', bool: 'true/false', color: '색 hex', enum: '고르기', vec2: '[x,y]', file: '레벨 폴더의 파일', list: '목록', sound: '히트음 이름 또는 소리 파일' };
  let t = kind[sp.kind] || sp.kind;
  if (sp.min != null || sp.max != null) t += ` ${sp.min ?? ''}${sp.minEx ? '<' : '…'}${sp.max ?? ''}`;
  if (sp.kind === 'file' && sp.optional) t += ' ("" = 없음)';
  if (sp.values) t += ': ' + sp.values.join(' ');
  return t;
}

function cmdSettings(L: Level, pos: string[]) {
  const pairs = pos.filter(isPair), keys = pos.filter((p) => !isPair(p)).map((k) => SETTING_ALIASES[k] ?? k);
  const st = L.doc.settings;
  if (!pairs.length) {
    for (const k of keys) if (!(k in st) && !SETTINGS[k]) { const g = suggestKey(k, Object.keys({ ...SETTINGS, ...st })); fail(`설정 키 ${k} 가 없습니다`, `${g ? `${g}? ` : ''}vfx settings ${L.relArg()} 로 전체 목록을 보세요.`); }
    const ft = L.ft, endT = ft.t[ft.n - 1];
    if (CTX.opt.json) {
      const pick = keys.length ? Object.fromEntries(keys.map((k) => [k, st[k]])) : st;
      return json({ file: L.relArg(), settings: pick, fields: Object.fromEntries(Object.keys(pick).map((k) => [k, settingInfo(k)])), unknownKeys: Object.keys(st).filter((k) => !SETTINGS[k]),
        timing: { bpm: Number(st.bpm), offsetMs: Number(st.offset || 0), pitch: Number(st.pitch ?? 100), tiles: ft.n, lengthSec: r3(endT) } });
    }
    if (keys.length) {
      table([['키', '이름', '값', '허용'], ...keys.map((k) => [k, SETTINGS[k]?.label ?? '', clip(showV(st[k]), 40), clip(specTxt(k), 90)])]);
      return;
    }
    out(`${L.relArg()} 설정 ${Object.keys(st).length}개 · 길이 ${fmtT(endT)} (타일 ${ft.n})`);
    for (const [g, rows] of settingsGroups(st)) {
      out(`[${g}]`);
      table(rows.map(([k, label, v]) => ['  ' + k, label, clip(showV(v).replace(/\r?\n/g, '⏎'), 60)]));
    }
    out(`바꾸기: vfx settings ${L.relArg()} trackColor=ff8800 zoom+=20 --dry-run   ·   허용 값: vfx settings ${L.relArg()} <키>`);
    return;
  }
  if (keys.length) fail(`key=value 형식이 아닙니다: ${keys.join(' ')}`, `예: vfx settings ${L.relArg()} bpm=180 trackColor=ff8800  (보기만: 키 이름만)`);
  runPlan(L, planSettings(L, pairs, !!CTX.opt.force));
}
/** settings changes (pairs non-empty; viewing stays in cmdSettings) */
function planSettings(L: Level, pairs: string[], force: boolean): Plan {
  const st = L.doc.settings;
  const r = applySettings(st, pairs, { files: L.files, force });
  const warned = gate(r.problems, r.formatErrors, 'bpm=180 trackColor=ff8800', force);
  if (!r.changes.length) return { acts: L.doc.actions, decos: L.doc.decorations, what: '바뀐 것 없음', pre: [], noop: true, info: { changes: [] } };
  const impact = timingImpact(L.doc.angleData, L.doc.actions, st, r.next);
  const warnings = [...warned.map((w) => `--force: ${w}`), ...impact.map((x) => x.message), ...r.notes];
  const pre: string[] = [];
  for (const c of r.changes) pre.push(`  ${c.key}${c.label ? ` (${c.label})` : ''}: ${clip(showV(c.a), 40)} → ${clip(showV(c.b), 40)}`);
  for (const w of warnings) pre.push(`경고: ${w}`);
  return { acts: L.doc.actions, decos: L.doc.decorations, settings: r.next, what: `설정 ${r.changes.map((c) => c.key).join(', ')}`, pre,
    info: { changes: r.changes.map((c) => ({ key: c.key, label: c.label, a: c.a ?? null, b: c.b ?? null })), timing: impact, warnings } };
}
const suggestKey = (k: string, ks: string[]) => suggest(k, ks);

/** decorations named by id (d…) and/or --tag; the rest of `args` are returned as pairs */
function pickDecos(L: Level, args: string[], o: Opts, cmd: string) {
  const ids = args.filter((a) => !isPair(a)), pairs = args.filter(isPair);
  return { idx: decoIndexes(L, ids, o.tag ? String(o.tag) : null, cmd), pairs };
}
/** decoration indexes named by ids and/or a tag (in that order, no repeats) */
function decoIndexes(L: Level, ids: string[], tag: string | null, cmd: string) {
  const idx: number[] = [];
  if (ids.length) {
    const R = L.resolve(ids);
    if (R.some((r) => r.kind !== 'deco')) fail(`deco ${cmd} 은 장식 id(d…)에만 씁니다`, '이벤트 필드는 vfx set');
    for (const r of R) if (!idx.includes(r.i)) idx.push(r.i);
  }
  if (tag) {
    const t = tag;
    const hit = L.doc.decorations.map((it, i) => [it, i] as const).filter(([it]) => String(it.obj.tag || '').split(/\s+/).includes(t)).map(([, i]) => i);
    if (!hit.length) { const all = new Set<string>(); for (const it of L.doc.decorations) for (const x of String(it.obj.tag || '').split(/\s+/)) if (x) all.add(x); const g = suggest(t, all); fail(`태그 ${t} 를 가진 장식이 없습니다`, `${g ? `${g}? ` : ''}vfx deco list ${L.relArg()} 로 태그를 확인하세요.`); }
    for (const i of hit) if (!idx.includes(i)) idx.push(i);
  }
  if (!idx.length) fail('장식 id 또는 --tag 가 필요합니다', `예: vfx deco ${cmd} ${L.relArg()} d1a2b3c4${cmd === 'set' ? ' opacity=50' : ''}  또는 --tag stars  (id는 vfx deco list)`);
  return idx;
}

/** events that point at a decoration's tags (MoveDecorations, SetText, SetObject …) */
function tagUsers(L: Level, tags: string[]) {
  const res: { tag: string; eventType: string; count: number; firstBeat: number; lastBeat: number }[] = [];
  const by = new Map<string, { tag: string; eventType: string; beats: number[] }>();
  for (const it of L.doc.actions) {
    const a = it.obj, ts = String(a.tag ?? '').split(/\s+/).filter(Boolean);
    for (const t of tags) if (ts.includes(t)) {
      const k = t + '|' + a.eventType; if (!by.has(k)) by.set(k, { tag: t, eventType: a.eventType, beats: [] });
      by.get(k)!.beats.push(secToBeat(L.ft, eventTime(L.ft, a)));
    }
  }
  for (const v of by.values()) res.push({ tag: v.tag, eventType: v.eventType, count: v.beats.length, firstBeat: r3(Math.min(...v.beats)), lastBeat: r3(Math.max(...v.beats)) });
  return res;
}

function cmdDecoShow(L: Level, rest: string[], o: Opts) {
  const { idx, pairs } = pickDecos(L, rest, o, 'show');
  if (pairs.length) fail('deco show 는 보기만 합니다', `바꾸려면 vfx deco set ${L.relArg()} <id> ${pairs.join(' ')}`);
  const items = idx.map((i) => {
    const d = L.doc.decorations[i].obj, tags = String(d.tag || '').split(/\s+/).filter(Boolean);
    const unset = [...decoFields(d.eventType)].filter((k) => !(k in d));
    return { id: L.decoIds[i], index: i, eventType: d.eventType, decoration: d, imageExists: d.decorationImage ? L.files.has(d.decorationImage) : null, unsetFields: unset, usedBy: tagUsers(L, tags) };
  });
  if (CTX.opt.json) return json({ file: L.relArg(), total: items.length, decorations: items });
  const lim = o.all ? Infinity : 20;
  for (const x of items.slice(0, lim)) {
    const d = x.decoration;
    out(`${x.id}  ${d.eventType}  #${x.index}${d.tag ? `  태그 ${d.tag}` : ''}`);
    table(Object.keys(d).filter((k) => k !== 'eventType').map((k) => {
      let v = showV(d[k]).replace(/\r?\n/g, '⏎');
      if (k === 'decorationImage' && d[k]) v += x.imageExists ? '' : '  (폴더에 없음!)';
      return ['  ' + k, DECO_LABELS[k] ?? '', clip(v, 70)];
    }));
    if (x.unsetFields.length) out(`  안 넣은 필드: ${x.unsetFields.join(', ')}`);
    if (x.usedBy.length) out(`  이 태그를 쓰는 이벤트: ${x.usedBy.map((u) => `${u.eventType} ${u.count}개 (${u.tag}, 박 ${fmtB(u.firstBeat)}${u.count > 1 ? `–${fmtB(u.lastBeat)}` : ''})`).join(', ')}`);
  }
  if (items.length > lim) out(`… ${items.length}개 중 ${lim}개 (--all, --json)`);
  out(`바꾸기: vfx deco set ${L.relArg()} ${items[0].id} opacity=50 position+=[1,0] --dry-run`);
}

function cmdDecoSet(L: Level, rest: string[], o: Opts) {
  const ids = rest.filter((a) => !isPair(a)), pairs = rest.filter(isPair);
  runPlan(L, planDecoSet(L, ids, o.tag ? String(o.tag) : null, pairs, !!CTX.opt.force));
}
function planDecoSet(L: Level, ids: string[], tag: string | null, pairs: string[], force: boolean): Plan {
  const idx = decoIndexes(L, ids, tag, 'set');
  if (!pairs.length) fail('바꿀 값을 key=value 로 주세요', `예: vfx deco set ${L.relArg()} ${L.decoIds[idx[0]]} opacity=50 position+=[1,0] -tile  (지금 값: vfx deco show)`);
  const D = L.doc.decorations;
  const r = applyDecoProps(idx.map((i) => D[i].obj), pairs, { files: L.files, floors: L.ft.n });
  const warned = gate(r.problems, r.formatErrors, 'opacity=50 position=[0,2] color=ff8800', force);
  const changed = r.edits.map((e, n) => ({ ...e, i: idx[n], oldId: L.decoIds[idx[n]] })).filter((e) => e.changes.length);
  if (!changed.length) return { acts: L.doc.actions, decos: D, what: '바뀐 것 없음', pre: [], noop: true, info: { changes: [] } };
  const at = new Map(changed.map((e) => [e.i, e]));
  const decos = D.map((it, i) => (at.has(i) ? it.edited(at.get(i)!.obj) : it));
  const pre: string[] = [];
  for (const e of changed.slice(0, 20)) pre.push(`  ${e.oldId}${D[e.i].obj.tag ? ` (${clip(String(D[e.i].obj.tag), 24)})` : ''}: ${e.changes.map((c) => `${c.key} ${clip(showV(c.a), 24)}→${clip(showV(c.b), 24)}`).join(', ')}`);
  if (changed.length > 20) pre.push(`  … 외 ${changed.length - 20}개`);
  for (const w of warned) pre.push(`주의(--force): ${w}`);
  return {
    acts: L.doc.actions, decos, what: `장식 ${changed.length}개 ${pairs.join(' ')}`, pre,
    changedIds: (L2) => changed.map((e) => L2.decoIds[e.i]),
    order: changed.map((e) => D[e.i].id),   // ids in the given order (then tag hits), like changedIds
    info: { changes: changed.map((e) => ({ id: e.oldId, fields: e.changes.map((c) => ({ key: c.key, a: c.a ?? null, b: c.b ?? null })) })), warnings: warned.map((w) => `--force: ${w}`) },
    // old id -> new id, so the next command can use the new one
    post: (res) => (res?.ok && res.ids?.length && changed.length <= 20 ? [`새 id: ${changed.map((e, n) => `${e.oldId}→${res.ids[n]}`).join(' ')}`] : []),
  };
}

/** one line on mods the level needs (empty when none) */
function modLine(r: Report) {
  const m = r.mods; if (!m.requiredMods.length && !m.modEvents.length) return '';
  return `모드 필요: ${m.requiredMods.length ? m.requiredMods.join(', ') : '(requiredMods 없음)'}${m.modEvents.length ? ` · 모드 이벤트 ${m.modEvents.map((e) => `${e.eventType} ${e.count}`).join(', ')}` : ''}${m.undeclared.length ? ` · requiredMods에 없는 모드: ${m.undeclared.join(', ')}` : ''}`;
}

function cmdValidate(L: Level, o: Opts) {
  const t0 = performance.now(), r = validate(L.text, { files: new Set(L.files.keys()) }), ms = performance.now() - t0;
  const ord: Record<string, number> = { ERROR: 0, WARN: 1, INFO: 2 };
  const items = r.items.filter((x) => o.info || x.severity !== 'INFO').sort((a, b) => ord[a.severity] - ord[b.severity]).map((x) => ({ ...x, where: withIds(L, x.where) }));
  // the same problem repeated over many events reads better as one line with a count
  const kinds = new Map<string, { severity: string; n: number }>();
  for (const x of items) { const k = x.severity + ' ' + x.message.replace(/'[^']*'/g, "'…'").replace(/(?<![A-Za-z])-?\d+(\.\d+)?/g, 'N'); const v = kinds.get(k) || { severity: x.severity, n: 0 }; v.n++; kinds.set(k, v); }
  const kindList = [...kinds].sort((a, b) => b[1].n - a[1].n).map(([k, v]) => ({ kind: k.slice(v.severity.length + 1), severity: v.severity, count: v.n }));
  if (CTX.opt.json) return json({ errors: r.errors, warnings: r.warnings, info: r.info, kinds: kindList, items: o.all ? items : items.slice(0, 200),
    requiredMods: r.mods.requiredMods, modEvents: r.mods.modEvents, undeclaredMods: r.mods.undeclared });
  out(`검증: 오류 ${r.errors} · 경고 ${r.warnings} · 정보 ${r.info} (${ms.toFixed(0)} ms)`);
  const mo = modLine(r); if (mo) out(mo);
  if (items.length > 10 && kindList.length < items.length) out('종류별: ' + kindList.slice(0, 6).map((k) => `${k.severity} ${clip(k.kind, 50)} ×${k.count}`).join(' · '));
  const lim = o.all ? Infinity : 30;
  for (const x of items.slice(0, lim)) out(`${x.severity.padEnd(5)} ${x.where}: ${x.message}`);
  if (items.length > lim) out(`… 외 ${items.length - lim}개 (--all)`);
  if (!o.info && r.info) out(`정보 ${r.info}개는 --info 로`);
  if (r.errors) setCode(1);
}

const MB = 1 << 20;
async function cmdLag(L: Level) {
  const t0 = performance.now();
  const m = await perf.analyze(L.host(new Map()));
  const top = m.imgs.filter((x: any) => !x.missing).sort((a: any, b: any) => b.mem - a.mem).slice(0, 5);
  if (CTX.opt.json) { const { imgs, ...rest } = m; return json({ ...rest, topImages: top.map((x: any) => ({ name: x.name, w: x.w, h: x.h, mb: r3(x.mem / MB) })) }); }
  out(`렉 분석 (${((performance.now() - t0) / 1000).toFixed(1)} s)`);
  for (const [k, s] of m.warn) out(`${k === 'e' ? '✖' : k === 'w' ? '▲' : k === 'ok' ? '✔' : '·'} ${s}`);
  table(perf.metricRows(m).map(([a, b]) => [a, String(b)]), [1]);
  if (top.length) out('메모리 큰 이미지: ' + top.map((x: any) => `${x.name} ${x.w}×${x.h} ${(x.mem / MB).toFixed(1)} MB`).join(', '));
  out(`줄이기: vfx optimize ${L.relArg()} --fix images,events --dry-run`);
}

const FIXES = ['events', 'unused', 'dedupe', 'solid', 'crop', 'images'];
async function cmdOptimize(L: Level, o: Opts) {
  if (!o.fix) fail('--fix 가 필요합니다', `고를 수 있는 것: events(중복·무효·같은 순간 합치기), unused(안 보이는 장식), images(=dedupe,solid,crop). 예: --fix images,events --dry-run`);
  const want = new Set<string>();
  for (const x of String(o.fix).split(',').map((s) => s.trim()).filter(Boolean)) {
    if (!FIXES.includes(x)) fail(`--fix ${x} 은(는) 없습니다`, `${suggest(x, FIXES) ? suggest(x, FIXES) + '? ' : ''}${FIXES.join(', ')}`);
    if (x === 'images') ['dedupe', 'solid', 'crop'].forEach((k) => want.add(k)); else want.add(x);
  }
  const overlay = new Map<string, Uint8Array>(), host = L.host(overlay), log: string[] = [];
  const before = await perf.analyze(L.host(new Map()));
  let acts = L.doc.actions, decos = L.doc.decorations;
  if (want.has('unused')) { const r = perf.fixUnusedDecos(acts, decos); decos = r.decos; log.push(`안 보이는 장식 ${r.removed.length}개 삭제`); }
  if (want.has('events')) { const r = perf.fixEvents({ ft: L.ft }, acts, decos); acts = r.acts; const s = r.st; log.push(`이벤트: 중복 ${s.dup}, 범위 밖 ${s.range}, 없는 태그 ${s.tag}, 합침 ${s.merged}`); }
  if (want.has('dedupe')) { const r = await perf.fixDedupe(host, acts, decos); acts = r.acts; decos = r.decos; log.push(`같은 이미지 ${r.merged.length}개 합침${r.merged.length ? ': ' + r.merged.slice(0, 3).join(', ') : ''}`); }
  if (want.has('solid')) { const r = await perf.fixSolid(host, acts, decos); acts = r.acts; decos = r.decos; for (const x of r.done) log.push(`단색 ${x.name} ${x.from} → ${x.file} ${x.to} (scale ×${x.k})`); if (!r.done.length) log.push('단색 축소할 이미지 없음'); }
  if (want.has('crop')) { const r = await perf.fixCrop(host, acts, decos); const mem = r.reduce((s: number, x: any) => s + x.memSaved, 0); log.push(`크롭 ${r.length}장, 메모리 −${(mem / MB).toFixed(1)} MB`); }
  // metrics after, on the edited level + rewritten images
  const after = await perf.analyze({ ...host, doc: { actions: acts, decorations: decos }, pixelCache: new Map() });
  const rb = perf.metricRows(before), ra = perf.metricRows(after);
  if (!CTX.opt.json) {
    for (const s of log) out('· ' + s);
    table([['', '전', '후'], ...rb.map(([k, b], i) => [k, String(b), String(ra[i][1])])], [1, 2]);
    if (overlay.size) out(`바뀌는 이미지 파일 ${overlay.size}개${CTX.opt['dry-run'] ? '' : ' (원본은 _vfxedit_backup/)'}`);
  }
  const res = commit(L, acts, decos, `최적화 ${[...want].join(',')}`, { files: overlay });
  if (CTX.opt.json) return;
  if (CTX.opt['dry-run']) out('실제로 하려면 --dry-run 을 빼고 다시 실행하세요.');
  return res;
}

/** a file the new level names but its folder does not have yet (images, song): copied in afterwards, so only reported */
const missingFile = (x: { message: string }) => / not in the level folder \(yet\)$/.test(x.message);
/** Write a whole new level text (apply on a missing file or --new, vfx new). Validation errors refuse the write
 *  (code 1) unless --force, like the edit commands; files not in the folder yet are listed, not refused.
 *  --dry-run writes nothing. The first overwrite keeps the old file in _vfxedit_backup/; one history entry. */
function saveNewLevel(lvl: string, text: string, what: (prev: boolean) => string, info: Record<string, any>, line: (prev: boolean) => string, notes: string[] = []) {
  const lvlAbs = abs(lvl), F = new NodeFolder(path.dirname(lvlAbs)), name = path.basename(lvlAbs);
  const rep = validate(text, { files: new Set(F.list().keys()) });
  const errs = rep.items.filter((x) => x.severity === 'ERROR' && !missingFile(x)).map((x) => ({ where: x.where, message: x.message }));
  const missing = [...new Set(rep.items.filter(missingFile).map((x) => /'([^']*)'/.exec(x.message)?.[1] ?? x.message))];
  const v: any = { errors: rep.errors, warnings: rep.warnings };
  if (errs.length) v.blocking = errs.slice(0, 10);
  if (missing.length) v.missingFiles = missing;
  const blocked = errs.length > 0 && !CTX.opt.force, dry = !!CTX.opt['dry-run'];
  const hint = '오류를 고쳐 다시 실행하거나, 의도한 것이면 --force 로 그래도 만드세요.';
  const missLine = () => { if (missing.length) out(`레벨 폴더에 아직 없는 파일 ${missing.length}개 (레벨을 열기 전에 넣으세요): ${clip(missing.join(', '), 160)}`); };
  if (blocked) setCode(1);
  if (blocked || dry) {
    if (CTX.opt.json) return json({ ok: !blocked, saved: false, file: lvl, ...info, bytes: text.length, validate: v, ...(blocked ? { error: `새 레벨에 검증 오류 ${errs.length}개가 있어 저장하지 않았습니다`, hint } : {}) });
    if (blocked) {
      out(`저장하지 않음: 새 레벨 ${lvl} 에 검증 오류 ${errs.length}개가 있습니다${dry ? ' (미리보기)' : ''}.`);
      for (const x of errs.slice(0, 10)) out(`  ERROR ${x.where}: ${x.message}`);
      if (errs.length > 10) out(`  … 외 ${errs.length - 10}개`);
      missLine();
      out(`고치는 법: ${hint}`);
      return;
    }
    out(`미리보기: 새 레벨 ${lvl} (${text.length} 글자), 검증 오류 ${rep.errors} · 경고 ${rep.warnings}${missing.length ? ` (아직 없는 파일 ${missing.length}개)` : ''}`);
    missLine();
    for (const w of notes) out('주의: ' + w);
    return;
  }
  const prev = F.read(name);
  const bk = F.write(name, text);
  const hist = remember(lvlAbs, what(!!prev), prev, text);
  if (CTX.opt.json) return json({ ok: true, saved: true, created: !prev, file: lvl, ...info, validate: v, backups: bk ? [bk] : [], history: hist });
  rememberOut(hist);
  out(`${line(!!prev)} · 검증 오류 ${rep.errors} · 경고 ${rep.warnings}${bk ? ` · 원본 백업 ${bk}` : ''}${errs.length ? ' (--force 로 저장)' : ''}`);
  missLine();
  for (const w of notes) out('주의: ' + w);
}

/** vfx new: a minimal straight level (N floors of one angle, version-19 settings, no events or decorations) */
function cmdNew(pos: string[], o: Opts) {
  const ex = 'vfx new work/test/level.adofai --floors 64 --bpm 120';
  const lvl = pos[0];
  if (!lvl) fail('만들 레벨 파일 경로를 주세요', `예: ${ex} [--angle 0] [--song song.wav] [--zoom 300] [--offset 0]`);
  if (pos.length > 1) fail(`new 인자가 너무 많습니다: ${pos.slice(1).join(' ')}`, `예: ${ex}`);
  if (!/\.adofai$/i.test(lvl)) fail(`레벨 파일 이름은 .adofai 로 끝나야 합니다: ${lvl}`, `예: ${ex}`);
  const lvlAbs = abs(lvl);
  if (fs.existsSync(lvlAbs)) {
    if (fs.statSync(lvlAbs).isDirectory()) fail(`같은 이름의 폴더가 있습니다: ${lvl}`);
    if (!CTX.opt.force) fail(`레벨 파일이 이미 있습니다: ${lvl}`, '다른 경로를 주거나, 덮어쓰려면 --force (이전 내용은 _vfxedit_backup/ 과 편집 기록에 남음).');
  }
  const num = (k: string, req: boolean, ok: (x: number) => boolean, what: string): number | null => {
    if (o[k] == null) return req ? fail(`--${k} 가 필요합니다 (${what})`, `예: ${ex}`) : null;
    const x = Number(o[k]);
    if (!isFinite(x) || !ok(x)) fail(`--${k} 값이 맞지 않습니다: ${o[k]} (${what})`, `예: ${ex}`);
    return x;
  };
  const floors = num('floors', true, (x) => Number.isInteger(x) && x >= 1 && x <= 100000, '타일 수 = angleData 개수, 1 이상 정수')!;
  const bpm = num('bpm', true, (x) => x > 0 && x <= 100000, '양수')!;
  const angle = num('angle', false, () => true, '타일 각도(도), 기본 0 = 오른쪽 일자') ?? 0;
  const zoom = num('zoom', false, (x) => x > 0, '카메라 줌 %, 기본 300');
  const offset = num('offset', false, () => true, '곡 오프셋 ms, 기본 0');
  let song = '';
  if (o.song != null && o.song !== '') {
    // the song is a file in the level folder: a path is accepted only when it points inside that folder
    const dir = path.dirname(lvlAbs), rel = path.relative(dir, path.resolve(dir, String(o.song)));
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) fail(`곡 파일은 레벨 폴더 안에 있어야 합니다: ${o.song}`, `곡을 ${shortPath(dir)} 에 복사하고 파일 이름만 주세요 (예: --song song.wav).`);
    song = rel.split(path.sep).join('/');
  }
  const s = v19Settings({ bpm, offsetMs: offset ?? 0 });
  s.songFilename = song;
  if (zoom != null) s.zoom = zoom;
  const text = dumps({ angleData: angleData(floors, angle), settings: s, actions: [], decorations: [] });
  const desc = `타일 ${floors}개 · ${angle}° · BPM ${bpm}${song ? ` · 곡 ${song}` : ' · 곡 없음'}${zoom != null ? ` · 줌 ${zoom}` : ''}${offset ? ` · offset ${offset}ms` : ''}`;
  return saveNewLevel(lvl, text, (prev) => `새 레벨 (${desc})${prev ? ' — 덮어씀' : ''}`,
    { floors, bpm, angle, songFilename: song, zoom: s.zoom, offset: s.offset },
    (prev) => `${prev ? '다시 만듦' : '새로 만듦'}: ${lvl} · ${desc}`);
}

function cmdApply(pos: string[], o: Opts) {
  const [lvl, sbPath] = pos;
  if (!lvl || !sbPath) fail('레벨과 storyboard.json 을 주세요', '예: vfx apply out/level.adofai gen/storyboard.json  (레벨 파일이 없으면 새로 만듦)');
  let sb: any;
  // @file / - (stdin): content handed over like @params (the MCP's storyboard_json), so the history names no temp file
  const direct = sbPath.startsWith('@') || sbPath === '-', sbName = direct ? '(직접 준 내용)' : path.basename(sbPath);
  if (direct) sb = jsonArg(sbPath, 'storyboard');
  else try { sb = JSON.parse(fs.readFileSync(abs(sbPath), 'utf8')); } catch (e: any) { return fail(`storyboard를 읽지 못했습니다: ${e.message}`, '형식은 gen/storyboard.json (schema ai16-storyboard/1) 과 같습니다.'); }
  const lvlAbs = abs(lvl);
  if (!fs.existsSync(lvlAbs) || o.new) {
    let text: string, warn: string[] = [];
    try { const b = build(sb, !!o.calib); warn = b.ctx.warnings; text = buildText(sb, !!o.calib); } catch (e: any) { return fail(`storyboard 빌드 실패: ${e.message}`, '틀린 매크로 인자는 vfx macros <이름> 으로 확인하세요.'); }
    return saveNewLevel(lvl, text, (prev) => `storyboard ${sbName} → ${prev ? '레벨 다시 만듦' : '새 레벨'}`,
      { events: JSON.parse(text.replace(/^﻿/, '')).actions.length, warnings: warn },
      (prev) => `${prev ? '다시 만듦' : '새로 만듦'}: ${lvl} · 타임라인 ${sb.timeline?.length ?? 0}개 → 레벨`, warn);
  }
  // into an existing level: add the storyboard's events and decorations, keep its chart
  const L = new Level(lvl);
  let b: any; try { b = build(sb, !!o.calib); } catch (e: any) { return fail(`storyboard 빌드 실패: ${e.message}`); }
  const lv = b.level, floors = (lv.angleData || []).length + 1;
  // notes: printed in text mode; under --json they go into "warnings" (printing them broke the JSON)
  const notes: string[] = [], note = (s: string) => { if (CTX.opt.json) notes.push(s.replace(/^주의: /, '')); else out(s); };
  if (floors > L.ft.n) note(`주의: storyboard는 타일 ${floors}개를 가정하지만 레벨은 ${L.ft.n}개입니다. 범위 밖 이벤트는 검증에서 오류가 납니다.`);
  if (Number(lv.settings?.bpm) !== Number(L.doc.settings.bpm)) note(`주의: storyboard BPM ${lv.settings?.bpm}, 레벨 BPM ${L.doc.settings.bpm}. 위치는 storyboard의 타일·각도를 그대로 씁니다.`);
  const have = new Set(L.doc.decorations.map((it) => String(it.obj.tag || '')));
  const newDecos = (lv.decorations || []).filter((d: any) => !have.has(String(d.tag || ''))).map((d: any) => new Item(d));
  const skipped = (lv.decorations || []).length - newDecos.length;
  if (skipped) note(`같은 태그 장식 ${skipped}개는 이미 있어 건너뜀`);
  const acts = insertActs(L.doc.actions, (lv.actions || []).map((a: any) => new Item(a)));
  commit(L, acts, [...L.doc.decorations, ...newDecos], `storyboard ${sbName}: 이벤트 ${(lv.actions || []).length}, 장식 ${newDecos.length}`, CTX.opt.json ? { info: { warnings: notes } } : {});
}

function cmdDiff(pos: string[]) {
  const [pa, pb] = pos; if (!pa || !pb) fail('비교할 레벨 두 개를 주세요', '예: vfx diff _vfxedit_backup/level.adofai level.adofai');
  const A = new Level(pa), B = new Level(pb);
  const bag = (L: Level, items: Item[], kind: 'act' | 'deco') => items.map((it, i) => ({ it, i, key: canon(it.obj), kind, beat: kind === 'act' ? secToBeat(L.ft, eventTime(L.ft, it.obj)) : NaN }));
  const res: any = { settings: [] as any[], removed: [] as any[], added: [] as any[], changed: [] as any[] };
  for (const k of new Set([...Object.keys(A.doc.settings), ...Object.keys(B.doc.settings)])) if (canon(A.doc.settings[k]) !== canon(B.doc.settings[k])) res.settings.push({ key: k, a: A.doc.settings[k], b: B.doc.settings[k] });
  if (canon(A.doc.angleData) !== canon(B.doc.angleData)) res.settings.push({ key: 'angleData', a: `${A.doc.angleData.length}개`, b: `${B.doc.angleData.length}개` });
  for (const kind of ['act', 'deco'] as const) {
    const xa = bag(A, kind === 'act' ? A.doc.actions : A.doc.decorations, kind), xb = bag(B, kind === 'act' ? B.doc.actions : B.doc.decorations, kind);
    const cnt = new Map<string, number>(); for (const x of xb) cnt.set(x.key, (cnt.get(x.key) || 0) + 1);
    const onlyA = xa.filter((x) => { const n = cnt.get(x.key) || 0; if (n) { cnt.set(x.key, n - 1); return false; } return true; });
    const cntA = new Map<string, number>(); for (const x of xa) cntA.set(x.key, (cntA.get(x.key) || 0) + 1);
    const onlyB = xb.filter((x) => { const n = cntA.get(x.key) || 0; if (n) { cntA.set(x.key, n - 1); return false; } return true; });
    // pair "same thing, different fields": same type at the same place (events) / same tag (decorations)
    const where = (x: any) => kind === 'act' ? `${x.it.obj.eventType}@${x.it.obj.floor}@${Number(x.it.obj.angleOffset || 0)}` : `${x.it.obj.eventType}#${x.it.obj.tag ?? ''}`;
    const pool = new Map<string, any[]>(); for (const x of onlyB) { const k = where(x); if (!pool.has(k)) pool.set(k, []); pool.get(k)!.push(x); }
    const usedB = new Set<any>();
    for (const x of onlyA) {
      const p = pool.get(where(x)); const y = p?.shift();
      if (y) {
        usedB.add(y);
        const keys = [...new Set([...Object.keys(x.it.obj), ...Object.keys(y.it.obj)])].filter((k) => canon(x.it.obj[k]) !== canon(y.it.obj[k]));
        res.changed.push({ kind, beat: r3(x.beat), eventType: x.it.obj.eventType, tag: x.it.obj.tag ?? x.it.obj.eventTag ?? '', fields: keys.map((k) => ({ key: k, a: x.it.obj[k], b: y.it.obj[k] })), _x: x });
      } else res.removed.push({ kind, beat: r3(x.beat), eventType: x.it.obj.eventType, summary: kind === 'act' ? describe(x.it.obj) : `${x.it.obj.tag ?? ''} ${x.it.obj.decorationImage ?? x.it.obj.decText ?? ''}`, _x: x });
    }
    // decorations edited in place keep their index: pair what is left by index and type (a tag change, say)
    if (kind === 'deco') for (const x of onlyA) {
      if (res.changed.some((c: any) => c._x === x)) continue;
      const y = onlyB.find((y) => !usedB.has(y) && y.i === x.i && y.it.obj.eventType === x.it.obj.eventType);
      if (!y) continue;
      usedB.add(y);
      const ri = res.removed.findIndex((r: any) => r._x === x); if (ri >= 0) res.removed.splice(ri, 1);
      const keys = [...new Set([...Object.keys(x.it.obj), ...Object.keys(y.it.obj)])].filter((k) => canon(x.it.obj[k]) !== canon(y.it.obj[k]));
      res.changed.push({ kind, beat: NaN, eventType: x.it.obj.eventType, tag: y.it.obj.tag ?? '', fields: keys.map((k) => ({ key: k, a: x.it.obj[k], b: y.it.obj[k] })), _x: x });
    }
    for (const y of onlyB) if (!usedB.has(y)) res.added.push({ kind, beat: r3(y.beat), eventType: y.it.obj.eventType, summary: kind === 'act' ? describe(y.it.obj) : `${y.it.obj.tag ?? ''} ${y.it.obj.decorationImage ?? ''}` });
  }
  for (const x of [...res.removed, ...res.changed]) delete x._x;
  for (const x of res.changed) if (x.kind === 'deco') x.beat = null;
  const TIMING: Record<string, string> = { bpm: '모든 이벤트의 곡 시간이 바뀜', offset: '모든 타일·이벤트의 곡 시간이 밀림', pitch: '재생 빠르기가 바뀜' };
  for (const x of res.settings) { if (SETTINGS[x.key]) x.label = SETTINGS[x.key].label; if (TIMING[x.key]) x.timing = TIMING[x.key]; }
  const bv = (x: any) => (x.beat == null || isNaN(x.beat) ? 1e9 : x.beat);
  const byBeat = (p: any, q: any) => bv(p) - bv(q);
  res.removed.sort(byBeat); res.added.sort(byBeat); res.changed.sort(byBeat);
  if (CTX.opt.json) return json(res);
  const n = res.settings.length + res.removed.length + res.added.length + res.changed.length;
  if (!n) { out('차이 없음 (이벤트·장식·설정 내용이 같음)'); return; }
  out(`${pa} → ${pb}: 설정 ${res.settings.length} · 빠짐 ${res.removed.length} · 추가 ${res.added.length} · 바뀜 ${res.changed.length}`);
  const at = (x: any) => (x.kind === 'act' ? `박 ${fmtB(x.beat)}` : '장식');
  for (const s of res.settings.slice(0, 40)) out(`  설정 ${s.key}${s.label ? ` (${s.label})` : ''}: ${clip(JSON.stringify(s.a) ?? '없음', 30)} → ${clip(JSON.stringify(s.b) ?? '없음', 30)}${s.timing ? `  ⚠ ${s.timing}` : ''}`);
  if (res.settings.length > 40) out(`  … 설정 외 ${res.settings.length - 40}개 (--json)`);
  const lim = CTX.opt.all ? Infinity : 60;
  const lines: [number, string][] = [
    ...res.removed.map((x: any) => [x.beat, `- ${at(x)}  ${x.eventType}  ${clip(x.summary, 50)}`]),
    ...res.added.map((x: any) => [x.beat, `+ ${at(x)}  ${x.eventType}  ${clip(x.summary, 50)}`]),
    ...res.changed.map((x: any) => [x.beat, `~ ${at(x)}  ${x.eventType}${x.tag ? ' ' + x.tag : ''}: ${x.fields.map((f: any) => `${f.key} ${clip(JSON.stringify(f.a) ?? '없음', 20)}→${clip(JSON.stringify(f.b) ?? '없음', 20)}`).join(', ')}`]),
  ];
  lines.sort((p, q) => (p[0] == null || isNaN(p[0]) ? 1e9 : p[0]) - (q[0] == null || isNaN(q[0]) ? 1e9 : q[0]));
  for (const [, s] of lines.slice(0, lim)) out('  ' + s);
  if (lines.length > lim) out(`  … 외 ${lines.length - lim}개 (--all, --json)`);
}

// ------------------------------------------------------------------ audio (song analysis)

const SECTION_KO: Record<string, string> = { intro: '인트로', verse: '본편', buildup: '빌드업', drop: '드롭', break: '브레이크', outro: '아웃트로' };
const BAND_KO: Record<string, string> = { low: '저음', mid: '중음', high: '고음' };
const sgn = (x: number, d = 1) => (x > 0 ? '+' : x < 0 ? '−' : '±') + Math.abs(x).toFixed(d);
const BLOCKS = ' ▁▂▃▄▅▆▇█';
const meter = (v: number, lo: number, hi: number, n = 12) => { const x = Math.max(0, Math.min(1, (v - lo) / (hi - lo || 1))) * n; let s = ''; for (let i = 0; i < n; i++) { const f = Math.max(0, Math.min(1, x - i)); s += f >= 1 ? '█' : BLOCKS[Math.round(f * 8)]; } return s.trimEnd(); };

function songOf(L: Level) {
  const s = L.doc.settings.songFilename;
  if (!s) fail('레벨에 곡 파일(songFilename)이 없습니다', `vfx settings ${L.relArg()} songFilename 으로 확인하세요.`);
  const p = path.join(path.dirname(L.file), String(s));
  if (!fs.existsSync(p)) fail(`곡 파일이 레벨 폴더에 없습니다: ${s}`, '레벨 폴더에 곡 파일을 넣거나 vfx settings 로 songFilename 을 고치세요.');
  return p;
}

/** sections by 1-based number or name: drop = every drop, drop2 = the second one; Korean names too (드롭2) */
function pickSections(rep: AudioReport, spec: string) {
  if (spec === 'all' || spec === 'true') return rep.sections.map((s, i) => i);
  const out: number[][] =
  String(spec).split(',').map((t) => t.trim()).filter(Boolean).map((t) => {
    if (/^\d+$/.test(t)) { const i = +t - 1; if (i < 0 || i >= rep.sections.length) fail(`--zoom ${t}: 구간 번호는 1~${rep.sections.length}`, 'vfx audio <레벨> --section 으로 번호를 보세요.'); return [i]; }
    const m = /^([a-z가-힣]+)(\d*)$/.exec(t.toLowerCase());
    const name = m ? (Object.entries(SECTION_KO).find(([, k]) => k === m[1])?.[0] ?? m[1]) : t;
    const all = rep.sections.map((s, i) => (s.name === name ? i : -1)).filter((i) => i >= 0);
    const k = m && m[2] ? +m[2] - 1 : -1;
    if (m && m[2] && k < 0) fail(`--zoom ${t}: 순번은 1부터입니다`, `예: ${m[1]}1`);
    if (!all.length || (k >= 0 && all[k] === undefined)) fail(`--zoom ${t}: 그런 구간이 없습니다`, `있는 구간: ${rep.sections.map((s, i) => `${i + 1}:${s.name}`).join(' ')}`);
    return k >= 0 ? [all[k]] : all;
  });
  return out.flat().filter((i, n, a) => a.indexOf(i) === n);
}

function cmdAudio(L: Level, o: Opts) {
  const VIEWS = ['section', 'energy', 'bands', 'onsets', 'sync'];
  const views = VIEWS.filter((k) => o[k]);
  const song = songOf(L);
  if (L.ft.n < 2) fail('타일이 없는 레벨입니다', '곡 분석은 타일(angleData)이 있어야 박·타일로 옮길 수 있습니다.');
  const step = o.step != null ? Number(o.step) : 1;
  if (![0.25, 0.5, 1, 2, 4].includes(step)) fail(`--step 은 0.25, 0.5, 1, 2, 4 중 하나: ${o.step}`, '반 박마다 보려면 --step 0.5');
  let ld: ReturnType<typeof loadFeatures>;
  try { ld = loadFeatures(song, { noCache: !!o['no-cache'] }); }
  catch (e: any) { if (e instanceof AudioError) return fail(e.message, e.hint); throw e; }
  const rep = analyzeLevel(ld.F, { ft: L.ft, settings: L.doc.settings, actions: L.doc.actions }, { step });
  const [rb0, rb1] = beatsRange(o.beats, L.ft);
  const hasRange = !!o.beats;
  const inR = (b: number) => b >= rb0 - 1e-6 && b <= rb1;
  const overlaps = (a: number, b: number) => b > rb0 && a <= rb1;
  const s = rep.song, sy = rep.sync, te = rep.tempo;
  let fxTotal = 0; for (const it of L.doc.actions) if (isVisualFx(it.obj.eventType)) fxTotal++;
  const title = [L.doc.settings.artist, L.doc.settings.song].map((x: any) => String(x || '').replace(/<[^>]+>/g, '').trim()).filter(Boolean).join(' - ');

  // ---- pictures
  const pngs: { file: string; from: number; to: number; what: string }[] = [];
  if (o.png) {
    const file = abs(String(o.png)), ext = path.extname(file) || '.png', base = file.slice(0, file.length - path.extname(file).length);
    const W = o.width != null ? Number(o.width) : undefined;
    if (W != null && !(W >= 400 && W <= 4000)) fail(`--width 는 400~4000 픽셀: ${o.width}`);
    const draw = (from: number, to: number, out: string, zoom: boolean, what: string) => {
      writePng(out, renderAudio(ld.F, rep, L.ft, { from, to, width: W ?? (zoom ? 1600 : 2400), title, zoom }));
      pngs.push({ file: shortPath(path.resolve(out)), from: r3(from), to: r3(to), what });
    };
    if (o.zoom) {
      // --zoom: section pictures only. One section -> exactly the --png path; several -> <name>-s3-drop.png …
      // (--zoom all also writes the overview at the --png path)
      const pick = pickSections(rep, String(o.zoom)), all = String(o.zoom) === 'all' || o.zoom === true;
      if (all) draw(s.firstBeat, s.lastBeat, base + ext, false, '전체');
      for (const i of pick) {
        const sc = rep.sections[i], pad = rep.bar;
        draw(Math.max(s.firstBeat, sc.startBeat - pad), Math.min(s.lastBeat, sc.endBeat + pad), pick.length === 1 && !all ? base + ext : `${base}-s${i + 1}-${sc.name}${ext}`, true, `구간 ${i + 1} ${sc.name}`);
      }
    } else if (hasRange) draw(Math.max(rb0, s.firstBeat), Math.min(rb1 + 1e-6, s.lastBeat), base + ext, true, '구간 확대');
    else draw(s.firstBeat, s.lastBeat, base + ext, false, '전체');
  } else if (o.zoom) fail('--zoom 은 --png 와 함께 씁니다', `예: vfx audio ${L.relArg()} --png song.png --zoom all`);

  // ---- JSON
  if (CTX.opt.json) {
    const res: any = {
      ok: true, file: L.relArg(), song: { ...s, file: L.doc.settings.songFilename, sha1: ld.hash, cached: ld.cached, analysisMs: Math.round(ld.ms) }, tempo: te, visualFx: fxTotal,
      range: hasRange ? [rb0, rb1 === Infinity ? null : r3(rb1)] : null, bar: rep.bar, downbeat: rep.downbeat,
      sync: { ...sy, windows: undefined, issues: sy.issues.filter((x) => overlaps(x.from, x.to)) },
    };
    if (!views.length || o.section) res.sections = rep.sections.map((x, i) => ({ n: i + 1, ...x })).filter((x) => overlaps(x.startBeat, x.endBeat));
    if (o.energy) { res.step = rep.step; res.energy = rep.energy.filter((e) => inR(e.beat)); }
    if (o.bands) res.bands = { peak: rep.bands.peak, surges: rep.bands.surges.filter((x) => inR(x.beat)), hits: Object.fromEntries(Object.entries(rep.bands.hits).map(([k, v]) => [k, v.filter((x) => inR(x.beat))])) };
    else if (!views.length) res.bands = { peak: rep.bands.peak, surges: rep.bands.surges.filter((x) => inR(x.beat)) };
    if (o.onsets) {
      const min = o.min != null ? Number(o.min) : 0.15, lim = o.limit != null && !o.all ? Number(o.limit) : Infinity;
      const all = rep.onsets.filter((x) => inR(x.beat) && x.s >= min);
      res.onsets = all.slice(0, lim); res.onsetsTotal = all.length;
    }
    if (o.sync) res.sync.windows = sy.windows.filter((w) => overlaps(w.from, w.to));
    if (pngs.length) res.png = pngs;
    return json(res);
  }

  // ---- text
  out(`${L.relArg()} · 곡 ${L.doc.settings.songFilename} ${fmtT(s.duration)} · ${ld.cached ? '캐시' : '분석'} ${(ld.ms / 1000).toFixed(1)}초`);
  out(`BPM ${s.bpm} · pitch ${s.pitch}%${s.pitch !== 100 ? ` (들리는 BPM ${s.heardBpm}, 실제 재생 시간 = 곡 시각 ÷ ${s.pitch / 100})` : ''} · offset ${s.offsetMs}ms · 곡 파일 시각 = 편집기 초 ${sgn(s.shift, 3)}초${s.separateCountdown ? '' : ' (카운트다운이 곡에 포함)'} · 박 ${s.firstBeat}~${s.lastBeat} (레벨 끝 ${s.levelEndBeat}박)${s.speedChanges ? ` · SetSpeed ${s.speedChanges}개` : ''}`);
  if (te.estimated) out(`템포 추정 ${te.estimated} BPM = 레벨 BPM × ${te.ratio} (오차 ${sgn(te.errPct, 2)}%, 신뢰 ${te.conf}) · 레벨 BPM 근처에서 가장 잘 맞는 값 ${te.nearLevel} · 마디 = ${rep.bar}박${rep.downbeat ? ` (박 ${rep.downbeat}부터)` : ''}`);
  out(`박자: ${sy.verdict} · 소리−타일 ${sgn(sy.shiftMs)}ms · 일치율 ${sy.fit} (offset 그대로 ${sy.fitAt0}) · 강한 소리 ${sy.support}개${sy.bpmCue ? ` → 먼저 BPM ${sy.bpmCue} 확인 (vfx settings ${L.relArg()} bpm=${sy.bpmCue} --dry-run 뒤 다시 vfx audio --sync)` : Math.abs(sy.shiftMs) >= 15 && sy.fit >= 0.25 ? ` → offset ${sy.suggestOffsetMs} 제안 (vfx settings ${L.relArg()} offset=${sy.suggestOffsetMs} --dry-run)` : ''}`);
  if (s.pitch !== 100) out(`시간 열은 곡 파일 시각(편집기 초)입니다. 실제로 들리는 시각 = 곡 시각 ÷ ${s.pitch / 100}`);

  const secTable = () => {
    const tab: string[][] = [['#', '구간', '박', '시간', '타일', '신뢰', 'LUFS', '저음dB', '고음dB', '밀도/초', '상승', '이펙트/4박', '이유']];
    rep.sections.forEach((x, i) => {
      if (!overlaps(x.startBeat, x.endBeat)) return;
      tab.push([String(i + 1), `${SECTION_KO[x.name]}(${x.name})`, `${fmtB(x.startBeat)}–${fmtB(x.endBeat)}`, `${fmtT(x.startSec)}–${fmtT(x.endSec)}`, `${x.startTile}–${x.endTile}`, String(x.conf), String(x.lufs), String(x.low), String(x.high), String(x.density), String(x.rise), String(x.fx), x.why]);
    });
    out(''); out(`구간 ${tab.length - 1}개 (박 0 = 타일 1, 끝 박 제외 · 신뢰 0~1, 0.5 미만은 애매함 · 이펙트/4박 = 이 레벨에 이미 있는 시각 이펙트 밀도)`); table(tab, [5, 6, 7, 8, 9, 10, 11]);
    if (fxTotal < 50) out(`  (이 레벨의 시각 이펙트는 ${fxTotal}개뿐이라 이펙트/4박 열은 참고가 안 됩니다)`);
  };
  const syncView = () => {
    out('');
    out(`박자 검사: 16박 창(8박 간격)마다 강한 소리와 타일 시각의 어긋남(+ = 소리가 늦음)`);
    const ws = sy.windows.filter((w) => overlaps(w.from, w.to));
    const lim = o.all ? Infinity : Number(o.limit ?? (hasRange ? 200 : 40));
    const bad = new Set(sy.issues.flatMap((x) => ws.filter((w) => w.from >= x.from && w.to <= x.to)));
    const tab: string[][] = [['박', '어긋남ms', '일치율', 'offset 그대로', '소리', '']];
    const shown = hasRange ? ws : ws.filter((w) => bad.has(w)).concat(ws.filter((w) => !bad.has(w)).slice(0, Math.max(0, 12 - bad.size))).sort((a, b) => a.from - b.from);
    for (const w of shown.slice(0, lim)) tab.push([`${w.from}–${w.to}`, sgn(w.shiftMs), String(w.fit), String(w.fitAt0), String(w.n), bad.has(w) ? '◀ 확인' : '']);
    table(tab, [1, 2, 3, 4]);
    if (!hasRange && shown.length < ws.length) out(`  (창 ${ws.length}개 중 문제 창과 일부만 표시. 전체: --beats a-b 또는 --json)`);
    const is = sy.issues.filter((x) => overlaps(x.from, x.to));
    if (is.length) {
      out(''); out(`확인할 곳 ${is.length}개:`);
      for (const x of is) out(`  박 ${x.from}–${x.to} (타일 ${x.fromTile}–${x.toTile}, ${fmtT(x.fromSec)}) ${x.kind === 'shift' ? lateText(x.shiftMs) : '소리와 타일이 거의 안 겹침(타일 없는 리듬·쉼·롱노트일 수 있음)'} · 신뢰 ${x.conf}`);
    } else out('확인할 곳 없음.');
    if (sy.alternatives?.length) out(`다른 후보: ${sy.alternatives.map((a) => `${lateText(a.shiftMs)}(일치율 ${a.fit})`).join(', ')} — 타일 간격만큼 건너 맞는 경우라 귀로 확인하세요.`);
    if (Math.abs(sy.driftMsPerMin) >= 1) out(`흐름: ${sgn(sy.driftMsPerMin)}ms/분${sy.impliedBpm !== s.bpm ? ` → 맞는 BPM ≈ ${sy.impliedBpm}` : ''}`);
  };
  const energyView = () => {
    const per = hasRange ? rep.step : Math.max(rep.step, rep.bar);
    const rows = rep.energy.filter((e) => inR(e.beat));
    let lmax = -Infinity; for (const e of rep.energy) lmax = Math.max(lmax, e.lufs);
    const tab: string[][] = [['박', '시간', '타일', 'LUFS', '', 'RMS', 'Δ', '밀도/박', '변화', '저', '중', '고']];
    const groups: typeof rows[] = [];
    // rows grouped by bar (bar lines from the downbeat), or by step inside a --beats range
    const key = (b: number) => (per === rep.step ? Math.floor((b - (rows[0]?.beat ?? 0)) / per + 1e-9) : Math.floor((b - rep.downbeat) / per + 1e-9));
    for (const e of rows) { const g = groups[groups.length - 1]; if (g && key(e.beat) === key(g[0].beat)) g.push(e); else groups.push([e]); }
    const lim = o.all ? Infinity : Number(o.limit ?? 120);
    let prevL = NaN;
    for (const g of groups.slice(0, lim)) {
      const e = g[0], lu = 10 * Math.log10(g.reduce((a, x) => a + Math.pow(10, x.lufs / 10), 0) / g.length), m = (k: keyof typeof e) => mean(g.map((x) => Number(x[k])));
      tab.push([fmtB(e.beat), fmtT(e.sec), String(e.tile), lu.toFixed(1), meter(lu, lmax - 30, lmax), m('rms').toFixed(1), isFinite(prevL) ? sgn(lu - prevL) : '', m('density').toFixed(2), m('flux').toFixed(2), m('low').toFixed(0), m('mid').toFixed(0), m('high').toFixed(0)]);
      prevL = lu;
    }
    out(''); out(`에너지 (${per}박마다${per !== rep.step ? `, --beats 로 좁히면 ${rep.step}박마다` : ''} · LUFS 근사 = K-가중 평균 · Δ = 앞 줄 대비 dB · 밀도 = 박당 onset · 변화 = 스펙트럼 변화량 · 저/중/고 = 곡 최대 대비 dB)`);
    table(tab, [3, 5, 6, 7, 8, 9, 10, 11]);
    if (groups.length > lim) out(`… ${groups.length}줄 중 ${lim}줄 (--limit N, --all, --beats a-b, --json)`);
  };
  const bandsView = () => {
    out(''); out(`음역: 저음 20–150Hz(킥·베이스) · 중음 150–5kHz · 고음 5kHz 이상(하이햇·심벌·신스 윗부분)`);
    for (const k of BAND_NAMES) {
      const p = rep.bands.peak[k], hs = rep.bands.hits[k].filter((x) => inR(x.beat));
      const top = [...hs].sort((a, b) => b.s - a.s).slice(0, Number(o.limit ?? 8)).sort((a, b) => a.beat - b.beat);
      out(`  ${BAND_KO[k]}: 가장 센 박 ${p.beat} (타일 ${p.tile}, ${fmtT(p.sec)}) · 강한 타격 ${hs.length}개${top.length ? ` · 가장 센 것: ${top.map((x) => `박 ${fmtB(x.beat)}(T${x.tile} ${x.s})`).join(', ')}` : ''}`);
    }
    const su = rep.bands.surges.filter((x) => inR(x.beat));
    if (su.length) {
      out(''); out(`음역이 들어오는 곳 (앞 4박 대비 뒤 4박이 6dB 이상 커짐):`);
      const tab: string[][] = [['박', '시간', '타일', '음역', '증가dB']];
      for (const x of su.slice(0, o.all ? Infinity : Number(o.limit ?? 30))) tab.push([String(x.beat), fmtT(x.sec), String(x.tile), BAND_KO[x.band], sgn(x.db)]);
      table(tab, [4]);
      if (!o.all && su.length > Number(o.limit ?? 30)) out(`… ${su.length}개 중 일부 (--all)`);
    }
  };
  const onsetView = () => {
    const min = o.min != null ? Number(o.min) : 0.15, lim = o.all ? Infinity : Number(o.limit ?? 60);
    const all = rep.onsets.filter((x) => inR(x.beat) && x.s >= min);
    out(''); out(`onset ${all.length}개 (세기 ≥ ${min}${hasRange ? '' : ', 곡 전체'}) · 타일± = 가장 가까운 타일과의 차이 · 박± = 가장 가까운 정박과의 차이 · 격자 = 25ms 안에 맞는 박 분할`);
    const tab: string[][] = [['박', '시간', '타일', '타일±ms', '가까운 박', '박±ms', '격자', '세기', '음역']];
    for (const x of all.slice(0, lim)) tab.push([fmtB(x.beat), fmtT(x.sec), String(x.tile), sgn(x.tileMs), String(x.nearBeat), sgn(x.offMs), x.grid, String(x.s), BAND_KO[x.band]]);
    table(tab, [3, 5, 7]);
    if (all.length > lim) out(`… ${all.length}개 중 ${lim}개 (--beats a-b 로 좁히기, --min 0.4 로 센 것만, --limit N, --all, --json)`);
  };
  if (!views.length) {
    secTable();
    const is = sy.issues.filter((x) => overlaps(x.from, x.to) && x.kind === 'shift');
    if (is.length) out(`\n박자 확인할 곳: ${is.map((x) => `박 ${x.from}–${x.to}(${sgn(x.shiftMs)}ms)`).join(', ')}  → --sync`);
    const su = rep.bands.surges.filter((x) => inR(x.beat) && x.db >= 10).slice(0, 12);
    if (su.length) out(`음역이 크게 들어오는 곳: ${su.map((x) => `박 ${x.beat} ${BAND_KO[x.band]} ${sgn(x.db, 0)}dB`).join(', ')}  → --bands`);
  }
  if (o.section) secTable();
  if (o.energy) energyView();
  if (o.bands) bandsView();
  if (o.onsets) onsetView();
  if (o.sync) syncView();
  for (const p of pngs) out(`그림(${p.what}, 박 ${p.from}–${p.to}): ${p.file}`);
  if (!views.length && !pngs.length) out(`\n자세히: --section --energy --bands --onsets --sync · 범위 --beats a-b · 그림 --png out.png [--zoom all|3|drop2]`);
}

// ------------------------------------------------------------------ chart profile

/** vfx chart_profile: the chart window by window (presses per second, streaks, dups, midspins, twirls, speed changes,
 *  turns, track bounds, tiles outside the camera view) on the vfx audio beat axis; --with-audio adds the music */
function cmdChartProfile(L: Level, o: Opts) {
  const ft = L.ft;
  if (ft.n < 2) fail('타일이 없는 레벨입니다', '차트 분석은 타일(angleData)이 있어야 합니다.');
  const num = (k: string, lo: number, hi: number, ex: string) => {
    if (o[k] == null) return undefined;
    const v = Number(o[k]);
    if (!isFinite(v) || v < lo || v > hi) fail(`--${k} 값이 ${lo}~${hi} 범위의 숫자가 아닙니다: ${o[k]}`, `예: --${k} ${ex}`);
    return v;
  };
  const step = num('step', 0.25, 4096, '16 (16박 창), 4 (한 마디), 32');
  const by = o.by != null ? String(o.by) : 'step';
  if (!['step', 'section', 'sections'].includes(by)) fail(`--by ${o.by} 은(는) 모르는 값입니다`, '--by section (곡 분석 구간을 창으로) 또는 생략(--step 박 단위 창)');
  if (by !== 'step' && step != null) fail('--by section 과 --step 은 함께 쓰지 않습니다', '구간 단위면 --by section, 고정 창이면 --step N');
  const bySections = by !== 'step';
  const [rb0, rb1] = beatsRange(o.beats, ft);
  if (o.detail && !o.beatmap) fail('--detail 은 --beatmap 과 함께 씁니다', '예: vfx chart_profile <레벨> --beatmap --detail');
  if (o.beatmap) { const bad = ['by', 'step', 'fast', 'min-run', 'dup', 'turn', 'no-camera', 'events'].filter((k) => o[k] != null); if (bad.length) fail(`--beatmap 과 ${bad.map((k) => '--' + k).join(' ')} 은 함께 쓰지 않습니다`, '박·마디 지도는 창을 나누지 않습니다. 쓸 수 있는 것: --with-audio --detail --beats a-b --limit N --all --json'); }
  // audio (optional): a missing song or a failing ffmpeg leaves the chart part as it is
  let rep: AudioReport | null = null, audioInfo: any = null, feats: any = null;
  if (o['with-audio'] || bySections) {
    try {
      const song = songOf(L), ld = loadFeatures(song, { noCache: !!o['no-cache'] });
      rep = analyzeLevel(ld.F, { ft, settings: L.doc.settings, actions: L.doc.actions }, { step: 1 }); feats = ld.F;
      // short: the section table is for lining the windows up (vfx audio --section has the rest)
      audioInfo = { ok: true, file: L.doc.settings.songFilename, cached: ld.cached, bar: rep.bar, downbeat: rep.downbeat,
        firstBeat: rep.song.firstBeat, lastBeat: rep.song.lastBeat, syncVerdict: rep.sync.verdict,
        sections: rep.sections.map((x) => ({ name: x.name, startBeat: x.startBeat, endBeat: x.endBeat, conf: x.conf })) };
    } catch (e: any) {
      if (!(e instanceof AudioError) && !(e instanceof CliError)) throw e;
      audioInfo = { ok: false, error: e.message, hint: e.hint || '' };
    }
  }
  if (o.beatmap) return outBeatMap(L, beatMap(L.doc, ft, { audio: feats ? { F: feats, report: rep } : null, detail: !!o.detail,
    from: o.beats && rb0 !== -Infinity ? rb0 : undefined, to: o.beats && rb1 !== Infinity ? r3(rb1 + 1e-6) : undefined }), audioInfo, !!o['with-audio'], o);
  const fastMs = num('fast', 1, 2000, '100'), dupMs = num('dup', 0, 500, '25');
  if ((dupMs ?? 25) >= (fastMs ?? 100)) fail(`--dup ${dupMs ?? 25}ms 가 --fast ${fastMs ?? 100}ms 이상이면 연타를 하나도 셀 수 없습니다`, '동타 기준을 연타 기준보다 작게: 예 --fast 100 --dup 25');
  const P = chartProfile(L.doc, ft, {
    step, bySections, from: o.beats ? rb0 : undefined, to: o.beats && rb1 !== Infinity ? r3(rb1 + 1e-6) : undefined,
    fastMs, minRun: num('min-run', 2, 1000, '4'), dupMs, sharpTurn: num('turn', 1, 180, '135'), noCamera: !!o['no-camera'],
  }, rep);
  if (CTX.opt.json) return json({ ok: true, file: L.relArg(), ...compactProfile(P, { events: !!o.events, audio: !!rep }), ...(audioInfo ? { audio: audioInfo } : {}) });

  // ---- text
  const lv = P.level, T = P.totals, wantAudio = !!(o['with-audio'] || bySections);
  out(`${L.relArg()} · BPM ${lv.bpm}${lv.pitch !== 100 ? ` · pitch ${lv.pitch}%` : ''} · 타일 ${lv.tiles} · 누름 ${lv.hits} (박 ${lv.firstBeat}~${lv.lastBeat}, ${fmtT(lv.seconds)})`);
  out(`축: 박 0 = 타일 1을 치는 순간, 레벨 기본 BPM의 박 (vfx audio 와 같음) · 시간 = 편집기 초${lv.pitch !== 100 ? ' (실제 재생 = 곡 시각 ÷ ' + lv.pitch / 100 + ')' : ''} · 창 = ${P.options.by === 'section' ? '곡 분석 구간' : `${P.options.step}박`}${o.beats ? ` · 범위 ${o.beats}` : ''}`);
  out(`전체: 누름 ${T.hits} · 평균 ${T.density}/초 (창 최대 ${T.maxDensity}) · 연타 ${T.streaks}곳(최장 ${T.longestRun}) · 동타 ${T.dups} · 미드스핀 ${T.midspins} · 트위리 ${T.twirls} · 속도 변화 ${T.speedChanges} · 꺾임≥90° ${T.bends} · 급꺾임≥${P.options.sharpTurn}° ${T.sharp}` +
    `${T.bbox ? ` · 트랙 범위 ${T.bbox.w}×${T.bbox.h} 타일` : ''}${T.offscreen != null ? ` · 화면 밖 ${T.offscreen} · 가장자리 ${T.edge}` : ''}`);
  for (const x of P.warnings) out(`주의: ${x}`);
  if (wantAudio && audioInfo && !audioInfo.ok) out(`곡 분석 없이 차트만: ${audioInfo.error}${audioInfo.hint ? ` (${audioInfo.hint})` : ''}${bySections ? ' · --by section 대신 16박 창' : ''}`);
  const withA = !!rep;
  const head = ['#', '박', '시간', '타일', '누름', '/초', '최소ms', '연타', '동타', '미드', '트위', '속도', '꺾임', '방향', '범위', '화면밖'];
  if (withA) head.push('구간', 'LUFS', 'onset/초');
  const tab: string[][] = [head];
  const lim = o.all ? Infinity : Number(o.limit ?? 120);
  for (const w of P.windows.slice(0, lim)) {
    const row = [String(w.n), `${fmtB(w.from)}–${fmtB(w.to)}`, fmtT(w.fromSec), w.tiles ? `${w.tiles[0]}–${w.tiles[1]}` : String(w.tile), String(w.hits), w.density.toFixed(1), w.minGapMs != null ? String(Math.round(w.minGapMs)) : '',
      w.streaks ? `${w.streaks}(${w.longestRun})` : '', w.dups ? String(w.dups) : '', w.midspins ? String(w.midspins) : '', w.twirls ? String(w.twirls) : '',
      w.speed.length > 2 ? `${w.speed.length}번→${r3(w.speed[w.speed.length - 1].to)}` : w.speed.map((s) => `${r3(s.to)}`).join('→'), w.bends ? `${w.bends}${w.sharp ? `/${w.sharp}` : ''}` : '', w.arrow + (w.heading != null ? Math.round(w.travel) : ''),
      w.bbox ? `${Math.round(w.bbox.w)}×${Math.round(w.bbox.h)}` : '', w.camera ? (w.camera.off ? `${w.camera.off}◀` : w.camera.edge ? `(${w.camera.edge})` : '') : ''];
    if (withA) row.push(w.outside ? '곡 밖' : (w.sectionStart ? '▶' : '') + (w.section ? SECTION_KO[w.section] ?? w.section : ''), w.audio?.lufs != null ? String(w.audio.lufs) : '', w.audio?.onsetsPerSec != null ? w.audio.onsetsPerSec.toFixed(1) : '');
    tab.push(row);
  }
  out('');
  out('창별 (누름 = 키 누르는 수, 미드스핀 다음 타일은 같은 순간이라 뺌 · /초 = 창 안 누름들이 걸린 시간(앞 누름부터)당 누름 수, 전체 평균과 같은 기준 · 최소ms = 가장 짧은 간격 · 연타 = 개수(최장 누름 수) · 꺾임 = ≥90°/급꺾임 수 ·');
  out(`       방향 = 창 안 진행 방향과 거리(타일) · 범위 = 트랙 가로×세로(타일) · 화면밖 = 칠 타일이 카메라 시야 밖인 수◀, (n) = 가장자리 ${P.options.edge}타일 안${withA ? ' · 구간 ▶ = 이 창에서 시작, 곡 밖 = 곡 전·후의 누름' : ''} · 마지막 창은 마지막 누름에서 끝남)`);
  table(tab, [4, 5, 6]);
  if (P.windows.length > lim) out(`… ${P.windows.length}줄 중 ${lim}줄 (--limit N, --all, --beats a-b, --json)`);
  const E = P.events, few = o.all ? Infinity : Number(o.limit ?? 12);
  const lst = <X>(title: string, xs: X[], f: (x: X) => string, sort?: (a: X, b: X) => number) => {
    if (!xs.length) return;
    const pick = sort ? [...xs].sort(sort).slice(0, few).sort((a: any, b: any) => a.beat - b.beat) : xs.slice(0, few);
    out(''); out(`${title} ${xs.length}${xs.length > pick.length ? ` (${pick.length}개 표시)` : ''}:`);
    out('  ' + pick.map(f).join(' · '));
  };
  if (!o.events) {
    if (P.camera.checked) out(T.offscreen ? `\n화면 밖 위험 ${T.offscreen}곳 · 가장자리 ${T.edge}곳 (창별 '화면밖' 열; 위치는 --events)` : `\n화면 밖 위험 없음 (가장자리 ${T.edge}곳)`);
    else out('\n카메라 확인 안 함 (--no-camera)');
    out('항목별 목록(연타·동타·속도 변화·미드스핀·트위리·급꺾임·화면 밖, 박·타일): --events');
  } else {
  lst(`연타(간격 ≤ ${P.options.fastMs}ms, ${P.options.minRun}번 이상; 긴 것부터)`, E.streaks, (s) => `박 ${s.beat}–${s.endBeat} T${s.tile}–${s.endTile} ${s.hits}번 최소 ${s.minGapMs}ms`, (a, b) => b.hits - a.hits || a.minGapMs - b.minGapMs);
  lst(`동타(간격 ≤ ${P.options.dupMs}ms)`, E.dups, (d) => `박 ${d.beat} T${d.tile} ${d.gapMs}ms`);
  lst('속도 변화', E.speed, (s) => `박 ${s.beat} T${s.tile} ${s.from}→${s.to}${s.kind === 'Multiplier' ? ` (×${s.ratio})` : ''}`);
  lst('미드스핀', E.midspins, (m) => `박 ${m.beat} T${m.tile}`);
  lst('트위리', E.twirls, (m) => `박 ${m.beat} T${m.tile}`);
  lst(`급꺾임(≥ ${P.options.sharpTurn}°)`, E.sharpTurns, (m) => `박 ${m.beat} T${m.tile} ${m.turn > 0 ? '+' : ''}${m.turn}°`);
  if (P.camera.checked) {
    lst('화면 밖 위험(칠 타일이 시야 밖; 여유 음수 = 타일 수만큼 밖, 덜한 것 순)', E.offscreen, (m) => `박 ${m.beat} T${m.tile} ${m.margin} (${m.at === 'before' ? '앞 타일 칠 때' : '칠 때'}, 줌 ${m.zoom}%)`, (a, b) => a.margin - b.margin);
    if (!E.offscreen.length) out(`\n화면 밖 위험 없음 (가장자리 ${E.edge.length}곳)`);
    out(`카메라 판단: ${P.camera.basis} · 시야 ${P.camera.view}`);
  } else out('\n카메라 확인 안 함 (--no-camera)');
  }
  if (withA && audioInfo?.ok) out(`곡 구간: ${audioInfo.sections.map((s: any, i: number) => `${i + 1}:${SECTION_KO[s.name] ?? s.name} ${s.startBeat}–${s.endBeat}`).join(' · ')} · 박자 ${audioInfo.syncVerdict}`);
  if (!wantAudio) out(`\n음악과 나란히: --with-audio (구간·LUFS·onset) · 곡 구간을 창으로: --by section · 좁히기: --beats a-b --step 4`);
}

/** vfx chart_profile --beatmap: the estimated music beat / bar map (src/core/beatmap.ts). Short by default (one line
 *  per segment); --detail lists every beat. The warning always comes first. */
const BEAT_CAP = 400;
function outBeatMap(L: Level, M: BeatMap, audioInfo: any, wantAudio: boolean, o: Opts) {
  // the same caps in text and JSON (MCP reads JSON): segments --limit (40), beats BEAT_CAP, --all lifts both
  const lim = o.all ? Infinity : Number(o.limit ?? 40), segTotal = M.segments.length, beatTotal = M.beats?.length ?? 0;
  const segs = M.segments.slice(0, lim), beats = M.beats ? (o.all ? M.beats : M.beats.slice(0, BEAT_CAP)) : undefined;
  if (CTX.opt.json) {
    const bm: any = { ...M, segments: o.detail ? segs : segs.map(leanSegment), ...(beats ? { beats } : {}) };
    if (segs.length < segTotal) bm.segmentsTotal = segTotal;
    if (beats && beats.length < beatTotal) bm.beatsTotal = beatTotal;
    if (segs.length < segTotal || (beats && beats.length < beatTotal)) bm.truncated = `앞 ${segs.length}구간${beats ? `·${beats.length}박` : ''}만 (--beats a-b 로 좁히거나 --all)`;
    return json({ ok: true, file: L.relArg(), beatmap: bm, ...(audioInfo ? { audio: audioInfo } : {}) });
  }
  out(`주의: ${M.warning}`);
  const tl = (p: { tile: number; deg: number }) => `T${p.tile}${p.deg ? '@' + p.deg : ''}`;
  out(`${L.relArg()} · 박·마디 지도 · 레벨 BPM ${M.level.bpm} · ${M.audio.used ? `곡 분석 사용(곡 빠르기 ${M.audio.tempo})` : wantAudio ? '곡 분석 실패, 채보만' : '채보만(--with-audio 로 곡과 대조)'}${o.beats ? ` · 범위 ${o.beats}` : ''}`);
  if (wantAudio && audioInfo && !audioInfo.ok) out(`곡 분석 없이: ${audioInfo.error}${audioInfo.hint ? ` (${audioInfo.hint})` : ''}`);
  if (M.music.why.length) out(`박 길이(곡 전체): ${M.music.why.join('; ')} [${CONF_KO[M.music.conf]}]`);
  for (const w of M.warnings) out(`주의: ${w}`);
  const T = M.totals;
  out(`구간 ${T.segments}개 · 박 신뢰도 높음 ${T.high}·중간 ${T.mid}·낮음 ${T.low} (초: ${T.seconds.high}/${T.seconds.mid}/${T.seconds.low}) · 마디 높음 ${T.barHigh}`);
  const kindKo: Record<string, string> = { grid: '', ramp: '변속', audio: '곡만' };
  const rows = [['#', '박(레벨)', '타일', '음악BPM', '레벨박/박', '첫 정박', '마디', '신뢰 박/마디', '이유']];
  for (const s of segs) rows.push([
    String(s.n) + (kindKo[s.kind] ? ' ' + kindKo[s.kind] : ''), `${fmtB(s.from.beat)}–${fmtB(s.to.beat)}`, `${tl(s.from)}–${tl(s.to)}`,
    s.bpmEnd != null ? `${s.bpm}→${s.bpmEnd}` : String(s.bpm), String(s.levelBeats), `${fmtB(s.onBeat.beat)}${s.levelShift > 0.01 && s.levelShift < 0.99 ? ` (+${s.levelShift})` : ''}`,
    s.downbeat && s.barBeats ? `${s.meter}/4 ${fmtB(s.downbeat.beat)}부터 ${s.barBeats}박마다${s.downbeatAlt ? ` (또는 ${fmtB(s.downbeatAlt.beat)})` : ''}` : '-',
    `${CONF_KO[s.conf]}/${CONF_KO[s.barConf]}`, [...s.why, ...(s.barConf !== 'high' && s.downbeat ? s.barWhy.slice(0, 2) : [])].join('; '),
  ]);
  table(rows, [3, 4]);
  if (segs.length < segTotal) out(`… ${segTotal}구간 중 ${segs.length}개 (--limit N, --all, --beats a-b)`);
  out('단위: 박 = 레벨 박(vfx 의 --beat, 박 0 = 타일 1) · 타일 = T번호@각도 · 레벨박/박 = 음악 한 박이 레벨 몇 박인지 · 첫 정박 (+x) = 정박이 레벨 박에서 x박 밀림 · 마디 k = 첫 마디 박 + k × 마디 길이');
  if (beats) {
    out('');
    let cur = -1, line = '';
    const flush = () => { if (line) out(line); line = ''; };
    for (const b of beats) {
      if (b.seg !== cur) { flush(); cur = b.seg; out(`구간 ${b.seg}:`); }
      if (b.bar) { flush(); line = `  | ${fmtB(b.beat)}`; } else line += (line ? ' ' : '  ') + fmtB(b.beat);
    }
    flush();
    out(`박 ${beatTotal}개${beats.length < beatTotal ? ` 중 앞 ${beats.length}개 (--beats a-b 로 좁히거나 --all)` : ''} (| = 마디 첫 박 · --json 이면 박마다 초·타일·각도)`);
  } else out('모든 박 목록: --detail (길다; 좁히려면 --beats a-b)');
}

// ------------------------------------------------------------------ PACL2 events

function fieldTxt(F: any) {
  let t = F.type;
  const vals = enumValues(F);
  if (vals.length) t += ': ' + (vals.length > 8 ? vals.slice(0, 8).join(' ') + ` … (${vals.length}개)` : vals.join(' '));
  if (F.items) t += ` [${F.items}${F.length ? '×' + F.length : ''}]`;
  if (F.ref) t += ` → ${F.ref === 'decoTag' ? '장식 태그' : F.ref === 'eventTag' ? `이벤트 태그${F.scope === 'sameFloor' ? '(같은 타일)' : ''}` : F.ref === 'variable' ? '변수' : F.ref}`;
  return t;
}
function cmdPacl2(pos: string[], o: Opts) {
  const what = pos[0];
  if (!what) {
    const list = pacl2Types().map((k) => { const E = pacl2Def(k)!; return { eventType: k, id: E.id, label: E.label, desc: E.desc, fields: Object.keys(E.fields) }; });
    if (CTX.opt.json) return json({ version: PACL2.version, events: list, functions: programFunctions().map((f) => ({ name: f.name, args: f.argCount, returns: f.returns, desc: f.desc })), judgeTags: judgeTags() });
    out(`PACL2 ${PACL2.version} 커스텀 이벤트 (넣으면 settings.requiredMods 에 PACL2 가 자동으로 들어감)`);
    table([['종류', 'id', '이름', '필드', '하는 일'], ...list.map((x) => [x.eventType, String(x.id ?? ''), x.label ?? '', String(x.fields.length), clip(x.desc ?? '', 60)])]);
    out(`자세히: vfx pacl2 <종류>  ·  프로그램 함수: vfx pacl2 functions  ·  스크립트 검사: vfx pacl2 check '<코드>' [--type Low]`);
    out(`넣기: vfx add <레벨> --beat B SetVariable '{"name":"hits","operandValue":0}' --dry-run`);
    return;
  }
  if (what === 'functions') {
    const fns = programFunctions();
    if (CTX.opt.json) return json(fns);
    table([['함수', '인자', '반환', '설명'], ...fns.map((f) => [f.name, f.argCount.min === f.argCount.max ? String(f.argCount.min) : `${f.argCount.min}~${f.argCount.max}`, f.returns ?? '-', clip(f.desc, 70)])]);
    out(`판정 태그 ({이름} 으로 읽기): ${judgeTags().join(' ')}`);
    return;
  }
  if (what === 'check') {
    const code = pos[1] === undefined ? fail('검사할 스크립트를 주세요', `예: vfx pacl2 check 'a = 1; MoveCamera(1, "Linear", null, null, null, 150);'  또는 @script.txt`) : pos[1].startsWith('@') ? (() => { try { return fs.readFileSync(abs(pos[1].slice(1)), 'utf8'); } catch { return fail(`파일을 읽을 수 없습니다: ${pos[1].slice(1)}`); } })() : pos[1] === '-' ? stdin() : pos[1];
    const mode = o.type ? String(o.type) : 'High';
    if (!['High', 'Low'].includes(mode)) fail(`--type ${mode}: High 또는 Low 입니다`);
    const r = checkProgram(code, mode);
    if (CTX.opt.json) { json({ ok: !r.errors.length, ...r }); if (r.errors.length) setCode(1); return; }
    out(`프로그램(${r.mode}): ${r.summary}`);
    for (const e of r.errors) out(`  오류: ${e}`);
    for (const w of r.warnings) out(`  주의: ${w}`);
    if (!r.errors.length && !r.warnings.length) out('  문제 없음 (PACL2 컴파일 규칙 기준, 게임에서 실행해 본 것은 아님)');
    if (r.errors.length) setCode(1);
    return;
  }
  const et = pacl2Types().find((k) => k.toLowerCase() === what.toLowerCase());
  if (!et) { const g = suggest(what, [...pacl2Types(), 'functions', 'check']); return fail(`PACL2 이벤트가 아닙니다: ${what}`, `${g ? `${g}? ` : ''}목록: vfx pacl2`); }
  const E = pacl2Def(et)!;
  const tpl = pacl2Template(et, {}, 1, 0);
  if (CTX.opt.json) return json({ eventType: et, ...E, template: tpl });
  out(`${et} — ${E.label ?? ''} (PACL2 ${PACL2.version}, id ${E.id ?? '?'})`);
  if (E.desc) out(E.desc);
  table([['필드', '이름', '종류', '기본값', '보이는 조건'], ...Object.entries(E.fields).map(([k, F]: [string, any]) => [k, F.label ?? '', clip(fieldTxt(F), 70), clip(JSON.stringify(F.default ?? null), 20), F.showIf ? clip(Object.entries(F.showIf).map(([a, b]: any) => `${a}=${b.join('|')}`).join(' '), 30) : ''])]);
  if (!('angleOffset' in E.fields)) out('angleOffset 없음: 타일을 치는 순간에만 놓입니다 (vfx add 의 --beat 는 타일 시작 박이어야 함).');
  if (et === 'Program') out(`스크립트(${codeField(et)}) 문법·함수: vfx pacl2 functions, 검사: vfx pacl2 check '<코드>'`);
  out(`기본 구성: ${JSON.stringify(tpl)}`);
  out(`넣기: vfx add <레벨> --beat B ${et} '{"필드":값}' --dry-run   (안 준 필드는 위 기본값)`);
}

// ------------------------------------------------------------------ edit history (undo / redo)

/** the command line as the history shows it: level paths cut to their file name, @param files marked */
function cmdLine(argv: string[]) {
  return ('vfx ' + argv.filter((a) => a !== '--json' && a !== '--pretty').map((a) => (/\.adofai$/i.test(a) ? path.basename(a) : a.startsWith('@') ? '@params' : /\s/.test(a) ? JSON.stringify(a) : a)).join(' ')).slice(0, 300);
}
/** record a write in the level's history; a failure here never undoes the save, it is only reported */
function remember(file: string, what: string, before: Uint8Array | null, after: Uint8Array | string, files: { path: string; before: Uint8Array | null; after: Uint8Array }[] = []) {
  try {
    const e = new History(file).record(CTX.cmdline, what, before, after, files);
    return { id: e.id, external: !!e.external };
  } catch (err: any) { return { id: null, error: String(err?.message || err) }; }
}
function rememberOut(h: any) {
  if (CTX.opt.json) return;
  if (h.id) out(`기록: ${h.id} (되돌리기: vfx undo · 목록: vfx history)${h.external ? '  ※ 직전 기록 뒤에 레벨이 바깥(게임·편집기)에서 바뀌어 있었음: 그 이전으로는 그대로 되돌릴 수 없음' : ''}`);
  else if (h.error) out(`주의: 편집 기록을 남기지 못했습니다 (${h.error}). 저장은 됐습니다.`);
}

const short = (h: string | null) => (h ? h.slice(0, 8) : '(없음)');
function levelPathArg(p: string | undefined, cmd: string) {
  if (!p) fail(`${cmd}: 레벨 파일 경로가 필요합니다`, `예: vfx ${cmd} mylevel/level.adofai`);
  const f = abs(p!);
  if (fs.existsSync(f) && fs.statSync(f).isDirectory()) fail(`폴더가 아니라 .adofai 파일을 주세요: ${p}`);
  return f;
}

function cmdHistory(pos: string[], o: Opts) {
  const file = levelPathArg(pos[0], 'history'), H = new History(file), ix = H.load(), cur = H.current();
  const expect = ix.cursor > 0 ? ix.entries[ix.cursor - 1].after : ix.entries[0]?.before ?? null;
  const matches = !ix.entries.length || cur === expect;
  if (CTX.opt.json) return json({ file: shortPath(file), cursor: ix.cursor, entries: ix.entries.map((e, i) => ({ n: i + 1, ...e, applied: i < ix.cursor })), current: cur, expected: expect, matches, limits: { entries: MAX_ENTRIES, bytes: MAX_BYTES } });
  if (!ix.entries.length) { out(`${shortPath(file)}: 편집 기록 없음 (vfx 로 저장한 적이 없거나 기록이 지워짐)`); return; }
  const lim = o.all ? Infinity : Number(o.limit ?? 30);
  const rows = ix.entries.map((e, i) => [i === ix.cursor - 1 ? '→' : i >= ix.cursor ? '↶' : '', String(i + 1), e.id, e.time.replace('T', ' ').slice(5, 19), clip(e.cmd.replace(/^vfx /, ''), 46), clip(e.what, 40), e.kind === 'patch' ? `−${e.lines[0]} +${e.lines[1]}` : '통째', (e.bytes / 1024).toFixed(1) + 'K' + (e.external ? ' ※' : '')]);
  table([['', '#', 'id', '시각', '명령', '바뀐 것', '줄', '크기'], ...rows.slice(-lim)]);
  if (rows.length > lim) out(`… 앞의 ${rows.length - lim}개는 --all`);
  out(`→ 지금 상태 (${ix.cursor}/${ix.entries.length})${ix.cursor < ix.entries.length ? ` · ↶ 되돌린 것 ${ix.entries.length - ix.cursor}개 (vfx redo)` : ''}${ix.entries.some((e) => e.external) ? ' · ※ 이 기록 직전에 바깥 변경이 있었음' : ''}`);
  out(matches ? '레벨 파일: 마지막 기록과 같음' : `레벨 파일: 마지막 기록 뒤에 바깥(게임·편집기)에서 바뀜 (기록 ${short(expect)}, 지금 ${short(cur)}). undo/redo 는 --force 일 때만, 지금 파일을 보관한 뒤 시도`);
  out(`한도: 최근 ${MAX_ENTRIES}개 · ${(MAX_BYTES / (1 << 20)).toFixed(0)} MB (오래된 것부터 지움, 처음 원본은 _vfxedit_backup/ 에 그대로)`);
}

function cmdUndoRedo(pos: string[], o: Opts, dir: 'undo' | 'redo') {
  const file = levelPathArg(pos[0], dir), H = new History(file), ix = H.load();
  if (!ix.entries.length) fail(`${shortPath(file)}: 편집 기록이 없습니다`, 'vfx 로 저장한 편집만 기록됩니다. 처음 원본은 _vfxedit_backup/ 에 있습니다.');
  let steps: number;
  if (o.to != null) {
    const t = ix.entries.findIndex((e) => e.id === String(o.to));
    if (t < 0) { const g = suggest(String(o.to), ix.entries.map((e) => e.id)); fail(`기록 id ${o.to} 가 없습니다`, `${g ? `${g}? ` : ''}vfx history ${shortPath(file)} 로 id를 보세요.`); }
    // undo --to X: X 의 결과 상태로 (X 는 남김) · redo --to X: X 까지 다시
    steps = dir === 'undo' ? ix.cursor - 1 - t : t - ix.cursor + 1;
    if (steps <= 0) fail(dir === 'undo' ? `${o.to} 는 지금 상태보다 앞이 아닙니다` : `${o.to} 는 이미 적용돼 있습니다`, `vfx history ${shortPath(file)} 에서 → 표시가 지금 상태입니다.`);
  } else {
    steps = pos[1] != null ? Number(pos[1]) : 1;
    if (!Number.isInteger(steps) || steps < 1) fail(`되돌릴 개수가 1 이상의 정수가 아닙니다: ${pos[1]}`, `예: vfx ${dir} lvl.adofai 3  또는  --to h1a2b3c4`);
  }
  const avail = dir === 'undo' ? ix.cursor : ix.entries.length - ix.cursor;
  if (!avail) fail(dir === 'undo' ? '더 되돌릴 기록이 없습니다' : '다시 할 기록이 없습니다 (되돌린 것이 없음)', dir === 'undo' && ix.entries.length >= MAX_ENTRIES ? `기록은 최근 ${MAX_ENTRIES}개까지만 남습니다. 처음 원본은 _vfxedit_backup/ 에 있습니다.` : `vfx history ${shortPath(file)}`);
  if (steps > avail) fail(`${dir === 'undo' ? '되돌릴' : '다시 할'} 수 있는 것은 ${avail}개입니다 (${steps}개 요청)`, `vfx history ${shortPath(file)}`);
  const orig = fs.existsSync(file) ? new Uint8Array(fs.readFileSync(file)) : null;
  let cur = orig, cursor = ix.cursor, kept: string | null = null;
  const files = new Map<string, Uint8Array | null>(), done: any[] = [], notes: string[] = [];
  const sideKeep = new Map<string, Buffer>();   // side files changed outside vfx: copies kept before --force overwrites them
  let merged = false;
  for (let s = 0; s < steps; s++) {
    const e = dir === 'undo' ? ix.entries[cursor - 1] : ix.entries[cursor];
    let r;
    try { r = H.step(e, dir, cur, !!CTX.opt.force); }
    catch (err: any) {
      if (!(err instanceof StepError)) throw err;
      const at = done.length ? ` (${done.length}개는 했지만 저장하지 않았습니다)` : '';
      if (err.kind === 'changed') fail(`레벨 파일이 ${e.id} 기록 뒤에 바뀌었습니다${at}: 게임이나 편집기에서 저장한 것 같습니다 (기록 ${short(err.want)}, 지금 ${short(err.got)})`,
        `바뀐 내용을 그대로 두려면 하지 마세요. 그래도 ${dir === 'undo' ? '되돌리려면' : '다시 하려면'} --force: 지금 파일을 _vfxedit_backup/history/ 에 보관하고, 바뀐 줄이 겹치지 않을 때만 패치를 적용합니다.`);
      if (err.kind === 'files') fail(`${e.id} 와 함께 기록된 파일이 그 뒤에 바뀌었습니다${at}: ${err.message}`, `그 파일들을 그대로 두려면 하지 마세요. --force 면 지금 파일을 _vfxedit_backup/history/ 에 보관하고 기록의 내용으로 덮어씁니다.`);
      fail(`${e.id} 를 ${dir === 'undo' ? '되돌릴' : '다시 할'} 수 없습니다${at}: ${err.message}`, '바깥에서 바뀐 내용을 지키려고 아무것도 쓰지 않았습니다. vfx diff 로 비교한 뒤 직접 고치거나, 바깥 변경을 버려도 되면 _vfxedit_backup/ 의 원본을 쓰세요.');
    }
    if (r.fuzzy) { merged = true; notes.push(`${e.id}: 레벨이 바깥에서 바뀐 상태라 바뀐 줄(과 앞뒤 줄)을 찾아 적용함`); }
    cur = r.level;
    for (const f of r.files) { if (f.changed && f.current && !files.has(f.path) && !sideKeep.has(f.path)) sideKeep.set(f.path, f.current); files.set(f.path, f.data); }
    done.push({ id: e.id, cmd: e.cmd, what: e.what, time: e.time });
    cursor += dir === 'undo' ? -1 : 1;
  }
  // merged onto a level changed outside vfx: the result must still read as a level, or nothing is written
  if (merged && cur) {
    try { new AdofaiDoc(new TextDecoder('utf-8', { ignoreBOM: true }).decode(cur)); loads(new TextDecoder('utf-8', { ignoreBOM: true }).decode(cur)); }
    catch (err: any) { fail(`바깥 변경과 합친 결과가 올바른 레벨이 아니라 저장하지 않았습니다: ${err?.message || err}`, '바깥에서 바뀐 줄이 이 기록과 엇갈립니다. vfx diff 로 비교한 뒤 직접 고치세요.'); }
  }
  const res: any = { ok: true, file: shortPath(file), dir, steps: done, cursor, entries: ix.entries.length, saved: false, notes, files: [...files.keys()] };
  if (!CTX.opt['dry-run']) {
    if (sideKeep.size) res.keptFiles = [...sideKeep].map(([p, b]) => H.keepExternal(new Uint8Array(b), p));
    if (orig && CTX.opt.force && sha1(orig) !== (dir === 'undo' ? ix.entries[ix.cursor - 1].after : ix.entries[ix.cursor].before)) kept = H.keepExternal(orig);
    const dirn = path.dirname(file);
    for (const [p, data] of files) { const f = path.join(dirn, ...p.split('/')); if (data === null) fs.rmSync(f, { force: true }); else { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, data); } }
    if (cur === null) fs.rmSync(file, { force: true }); else fs.writeFileSync(file, cur);
    ix.cursor = cursor; H.save(ix);
    res.saved = true; if (kept) res.kept = kept;
  }
  if (cur) try { const rep = validate(new TextDecoder('utf-8', { ignoreBOM: true }).decode(cur), { files: new Set(new NodeFolder(path.dirname(file)).list().keys()) }); res.validate = { errors: rep.errors, warnings: rep.warnings };  } catch (e: any) { res.validate = { error: String(e?.message || e) }; }
  if (CTX.opt.json) return json(res);
  out(`${CTX.opt['dry-run'] ? '미리보기(저장 안 함)' : dir === 'undo' ? '되돌림' : '다시 함'}: ${shortPath(file)} · ${done.length}개 → 지금 ${cursor}/${ix.entries.length}`);
  for (const d of done) out(`  ${dir === 'undo' ? '↶' : '↷'} ${d.id}  ${clip(d.cmd.replace(/^vfx /, ''), 60)}  (${clip(d.what, 50)})`);
  if (files.size) out(`  함께 바뀐 파일 ${files.size}개: ${clip([...files.keys()].join(', '), 80)}`);
  for (const n of notes) out(`주의: ${n}`);
  if (kept) out(`바깥에서 바뀌어 있던 레벨을 보관함: ${kept}`);
  if (res.keptFiles?.length) out(`바깥에서 바뀌어 있던 파일 ${res.keptFiles.length}개를 보관함: ${clip(res.keptFiles.join(', '), 100)}`);
  if (res.validate) out(res.validate.error ? `검증: 레벨을 읽지 못함 (${res.validate.error})` : `검증: 오류 ${res.validate.errors} · 경고 ${res.validate.warnings}`);
  if (cur === null) out('이 기록이 레벨 파일을 새로 만든 것이라 파일을 지웠습니다 (vfx redo 로 다시 만듦).');
  out(dir === 'undo' ? `다시 하기: vfx redo ${shortPath(file)}${done.length > 1 ? ' ' + done.length : ''}` : `목록: vfx history ${shortPath(file)}`);
}

// ------------------------------------------------------------------ help

const HELP = `vfx — ADOFAI 이펙트 편집 명령줄 도구 (편집기와 같은 코어)

  vfx summary  <레벨>                         곡·BPM·타일·이벤트 종류·장식·검증 요약
  vfx show     <레벨> [--beats 16-24 (끝 박 제외)] [--type MoveCamera,filter] [--tag t] [--limit N|--all] [--full]
                                              구간 이벤트: id · 박 · 시간 · 타일@각도 · 종류 · 길이 · 요약
  vfx add      <레벨> --beat B <매크로|이벤트종류> ['<json 인자>'|@file.json] [--dry-run]
  vfx set      <레벨> <id> key=value … [-key]  필드 바꾸기 (-key 는 필드 삭제)
  vfx rm       <레벨> <id> …
  vfx mv       <레벨> <id> --beat B   |   <id> … --by ±N
  vfx batch    <레벨> <ops.json|@ops.json|-> [--dry-run] [--force]
                                              여러 편집(add·set·mv·rm·deco·settings·copy)을 한 번에: 한 번 읽고 모두 적용 → 한 번 검증 → 한 번 저장, 편집 기록 1개.
                                              하나라도 실패하면 아무것도 저장하지 않고 몇 번째 op가 왜 실패했는지 알려 줌. "$N"/"$N.k" = 앞 op가 만든 id.
                                              op에 "force":true = 그 op만 --force (입력 검사와, 그 op가 만든 검증 문제).
                                              op: {"op":"add","beat":16,"what":"MoveCamera","params":{…}} · {"op":"set","id":"$0","set":{…},"unset":[…]}
                                                  {"op":"mv","ids":[…],"beat"|"by":N} · {"op":"rm","ids":[…]} · {"op":"settings","set"|"add"|"unset":…}
                                                  {"op":"deco","action":"add|set|tag|rename_tag|rm", …} (필드는 MCP 도구와 같음)
  vfx state_at <레벨> --beat B | --sec S | --tile N [--angle A] [--only camera,filters,…] [--limit N|--all]
                                              그 순간 켜져 있는 것: 카메라(위치·줌·회전·relativeTo)·필터와 세기·Bloom·Flash·
                                              화면(HallOfMirrors 등)·배경·트랙 색·보이는 장식과 속성·진행 중인 duration 이벤트,
                                              그리고 각 상태를 만든 이벤트 id(vfx show 와 같은 id). --sec 는 편집기 초.
                                              --only: camera filters bloom flash screen background track decorations active
                                              (웹 미리보기와 같은 상태 계산. 화면 효과의 실제 모양은 게임 도구로 확인)
  vfx macros   [이름]                          매크로 목록 / 인자·실측 기본값
  vfx settings <레벨> [키 …]                  레벨 설정 보기 (키를 주면 그 키의 값과 허용 값)
  vfx settings <레벨> key=value … [key+=N] [-key] [--dry-run]
                                              설정 바꾸기: 곡·BPM·오프셋·피치·볼륨·히트음, 트랙 색·스타일·애니,
                                              배경색·배경 이미지, 카메라 기본값(relativeTo·position·rotation·zoom), 행성 이징 …
                                              종류·enum·색 hex·숫자 범위·파일 존재를 검사. 모르는 키(모드 것 등)는 그대로 둠.
                                              bpm·offset·pitch 를 바꾸면 이벤트 곡 시간에 생기는 영향을 경고로 알림
  vfx deco     list|add|tag|rename-tag|rm <레벨> …   장식 (이미지 파일이 있는지 확인)
  vfx deco     add  <레벨> '{"image":"sq.png","tag":"t","size":10,…}' [--dry-run]   (dry-run 은 펼쳐진 장식 필드를 보여 줌)
                                              크기: size = 화면 너비 %([가로%, 세로%] 가능; 이미지 픽셀 크기와 settings.zoom 으로 환산,
                                              scale = size × 1920/이미지폭 × 2.79 × zoom/300) · u = 이미지 원래 픽셀 크기의 %(1920 폭 화면,
                                              줌 300 기준; u=100 → 원래 픽셀, scale = u × 2.79) · scale = 게임 값 그대로(u·size 없을 때 존중).
                                              Camera 기준 장식은 게임에서 300/settings.zoom 배로 그려짐.
                                              좌표: relativeTo Camera 는 x ±10 = 화면 가로, y ±10 = 화면 세로(16:9 에서 y 1칸이 더 짧음),
                                              CameraAspect 는 두 축 모두 화면 세로 기준(x ±17.8). MoveDecorations positionOffset 은
                                              Camera/CameraAspect 장식을 1.5배 움직임(매크로는 units:"screen" 으로 보정)
  vfx deco     show <레벨> <장식id …|--tag t>      장식 필드 전체, 안 넣은 필드, 이 태그를 움직이는 이벤트
  vfx deco     set  <레벨> <장식id …|--tag t> key=value … [key+=N] [-key] [--dry-run]
                                              장식 속성: position pivotOffset(pivot) scale rotation depth opacity color
                                              parallax parallaxOffset lockRotation lockScale visible(hidden) maskingType …
                                              decorationImage(image) · 글자 장식 decText(text) font · 오브젝트 장식 필드
                                              --tag 면 그 태그의 장식 모두. += / -= 는 각 장식의 지금 값 기준
  vfx deco_gen shape|set|path|curves <레벨> … [--add] [--dry-run]   장식 그림(투명 PNG)을 코드로 그려 <레벨 폴더>/deco/ 에 (같은 이름 거부,
                                              manifest.json), --add 면 vfx batch 로 장식 추가, path --frames N 은 그려지는 프레임 + imageSequence (vfx deco_gen help)
  vfx validate <레벨> [--info] [--all]
  vfx lag      <레벨>                          렉 원인 (이미지 메모리, 겹침, 필터, 이벤트 밀도)
  vfx optimize <레벨> --fix images,events[,unused] [--dry-run]
  vfx apply    <레벨> <storyboard.json|@storyboard.json|-> [--new] [--calib]   (레벨이 없으면 새로 만듦)
                                              새로 만들 때도 검증 오류가 있으면 저장하지 않음(--force 로 그래도). 폴더에 아직 없는 이미지·곡은 알림만
  vfx new      <레벨.adofai> --floors N --bpm B [--angle 0] [--song song.wav] [--zoom 300] [--offset ms] [--force] [--dry-run]
                                              시험용 빈 일자 레벨: 타일 N개(angleData = angle N개), 버전 19 설정, 이벤트·장식 없음.
                                              --song 이 없으면 곡 없음(songFilename "", 검증은 정보). 곡은 레벨 폴더 안 파일 이름.
                                              파일이 이미 있으면 거부, --force 면 덮어씀(원본은 _vfxedit_backup/·편집 기록)
  vfx diff     <a.adofai> <b.adofai>           이벤트·장식·설정 단위 차이 (박 위치)
  vfx pacl2    [종류|functions|check '<코드>' [--type Low]]   PACL2 커스텀 이벤트: 종류·필드·기본값, 프로그램 함수, 스크립트 검사
                                              PACL2 이벤트도 add·set·show·validate 가 그대로 다룸(넣으면 requiredMods 에 PACL2 자동 추가)
  vfx history  <레벨> [--all]                  편집 기록: 시각 · 명령 · 바뀐 것 · 기록 id (→ = 지금 상태, ↶ = 되돌린 것)
  vfx undo     <레벨> [N | --to 기록id] [--dry-run] [--force]   N개(기본 1) 또는 그 기록의 결과 상태까지 되돌리기
  vfx redo     <레벨> [N | --to 기록id] [--dry-run] [--force]   되돌린 것을 다시
                                              레벨을 쓰는 모든 명령이 기록을 남김(차이만, 최근 100개·32 MB). 게임·편집기에서
                                              파일이 바뀌었으면(해시 비교) 거부, --force 면 지금 파일을 보관하고 겹치지 않을 때만 적용
  vfx audio    <레벨> [--section|--energy|--bands|--onsets|--sync] [--beats a-b] [--png out.png [--zoom all|3|drop2]]
                                              곡 분석: 구간(인트로·빌드업·드롭·브레이크·아웃트로)·에너지·음역·onset·박자 검사.
                                              옵션 없이 = 요약(구간표·박자 판정). --step 0.5 (반 박) · --min 0.4 (센 onset만)
                                              --png 는 전체 그림(--beats 면 그 구간 확대). --zoom 3|drop2|드롭 은 그 구간 확대만
                                              (하나면 --png 경로에, 여럿이면 <이름>-s3-drop.png; drop = 모든 드롭, all = 전체 + 모든 구간).
                                              ffmpeg(Shotcut 것 우선)로 디코딩, 결과는 곡 파일 해시로 캐시(--no-cache)
  vfx chart_profile <레벨> [--beats a-b] [--step 16 | --by section] [--with-audio] [--fast 100] [--min-run 4] [--dup 25] [--turn 135] [--events]
                                              차트(타일)를 창마다 요약(읽기만): 초당 누름·최소 간격·연타·동타·미드스핀·트위리·SetSpeed 위치·
                                              진행 방향과 꺾임·트랙 범위·칠 타일이 카메라 시야 밖인 곳(state_at 과 같은 카메라 계산).
                                              축은 vfx audio 와 같음(박 0 = 타일 1). --with-audio 면 창마다 구간 이름·LUFS·onset/초를 옆에
                                              (곡이 없거나 ffmpeg 실패면 차트만). --by section = 곡 분석 구간을 창으로. --no-camera 빠르게
                                              --json 은 짧게(창 = cols·rows 표); --events 면 항목별 목록(연타·동타·속도 변화 … 박·초·타일)도
  vfx db scan|query|sql|classify|reclassify|status …   맵 분석 DB (vfx db help)
  vfx looks [--n 8] [--seed S] [--mood 말] [--group pastel|flat|odd|dark|mix|none] [--mix [비율]] [--no-diverse] [--role drop] [--mode conservative|explore] [--point] [--at 박] [--until 박] [--hom-prob 0~1] [--json|--md]
                                              룩 후보(길게 켜 두는 필터 2~3개 + Bloom + 기준 색에서 파생한 배경·트랙 색 + 가끔 HallOfMirrors)를
                                              맵 DB 통계(src/data/looks-stats.json) 범위 안에서 시드로 결정적으로 뽑기: 쌍 제약·세기 p25~p75·
                                              위험 추정(화면 뜸 포함)·vfx batch 용 ops(--until 박에 HoM·필터·Bloom 끄기)·settingsOps. 레벨 없음.
                                              기본: 묶음(파스텔·2D·특이·어둡게) 섞어 n×12 개 중 서로 가장 다른 n개(farthest-point)
  vfx looks save <태그> --seed S --index i | --from 후보.json · vfx looks list   룩 라이브러리(skills/adofai-effects/looks) (vfx looks help)
  vfx accents [--seed S] [--n 4] [--from 박 --to 박] [--level L] [--bpm B] [--feel glitch,aggressive] [--intensity 1-5] [--pattern breakcore|basic|<이름>] [--looks 룩.json] [--no-safety] [--json|--md]
                                              강조 후보(박·반박마다 짧게: 필터 켬→끔·Flash·카메라 킥·ScreenTile·프레임 끊기·룩 통째 교체)를 시드로.
                                              강도 1~5·느낌으로 양·세기·재료, --level 이면 연타·화면 밖 창에서 낮춤. 깜빡임 1초 3회 이하 등 안전장치 (vfx accents help)
  vfx sections <레벨> show|suggest [--write] [--minor-bars 4|8]|set <id|new> [--kind K] [--from 박] [--to 박] [--name 글]|split <박> [--exact]|minor <id> --bars N|unpin <id|all>|rm <id>
                                              연출 단계용 구간(대구간·소구간) <레벨>.sections.json: 곡 분석+박·마디 지도로 초안, 고정(pinned)은 suggest 가 안 바꿈 (vfx sections help)
  vfx comments <레벨> list|sync [--plan plan.json] [--dry-run]|clear [--dry-run]   구간 표시 주석: 대구간 첫 타일에 "[direct] M2 드롭 · …" EditorComment
                                              (sections.json + plan.json). 우리 것("[direct] " 로 시작)만 고치고 지움, 사람 주석은 그대로. vfx batch 로 씀
  vfx stage save <레벨> <NN-이름> [--note 글] | list <레벨> | restore <레벨> <NN-이름> [--dry-run]
                                              단계 스냅숏 work/<맵>/stages/NN-이름/ (레벨·sections·plan.json·plan.md·note.json, 음악·이미지 제외).
                                              restore 는 지금 것을 stages/_before-restore-<n>/ 에 먼저 저장, 편집 기록 1개 (vfx stage help)
  vfx merge <본 레벨> <초안 레벨> --beats a-b [--decos] [--pacl2] [--overlap keep-base|replace|both] [--close-state|--no-close-state] [--dry-run]
                                              초안(같은 채보 사본)의 박 범위 [a,b) 이펙트를 본 레벨로: 게임플레이·소리·주석 이벤트 제외, 같은 이벤트는 건너뜀,
                                              박 b 에 본 레벨 상태(필터·Bloom·HoM·배경·카메라 줌·트랙 색) 되돌리기, 진입·경계 표. vfx batch 한 번(rm + copy) (vfx merge help)

공통: --json (기계용 출력)  --dry-run (저장 안 함)  --force (검증 오류·모르는 필드가 있어도 저장)
위치: 박 단위 = 레벨 기본 BPM(settings.bpm)의 박, 박 0 = 타일 1을 치는 순간. 곡 시간과 같은 눈금이라 SetSpeed로 타일 BPM이
      바뀌어도 음악 박과 맞음. 안에서 floor·angleOffset(그 타일의 BPM 기준)으로 바꿈.
저장: 쓰기 전에 검증을 돌려 이번 편집이 새로 만든 문제(오류, 없는 태그를 가리키는 이벤트)만 거부. 원래 있던 오류는 그대로 둠. 처음 덮어쓸 때 원본을 레벨 폴더의 _vfxedit_backup/ 에 남김.
      저장마다 편집 기록(_vfxedit_backup/history/<레벨>/)에 차이를 남김: vfx history · undo · redo.
id: 내용으로 만든 고정 id (e…=이벤트, d…=장식). 다른 이벤트를 고쳐도 유지, 그 이벤트를 고치면 바뀜(출력에 새 id).

AI용 사용법
  1. vfx summary 로 레벨 파악 → vfx audio 로 곡 흐름(구간·드롭·박자)을 본다 → vfx show --beats … 로 구간을 보고 id를 얻는다.
     .adofai를 직접 열어 고치지 않는다.
  2. 새 연출은 매크로부터: vfx macros 로 고르고, vfx add … --dry-run 으로 펼쳐질 이벤트를 본 뒤 --dry-run 없이 넣는다.
  3. 값 손보기는 vfx set <id> key=value, 시간은 vfx mv. 출력의 새 id를 다음 명령에 쓴다.
     레벨 설정은 vfx settings, 장식 속성은 vfx deco show → vfx deco set (여러 개는 --tag).
  4. 편집이 둘 이상이면 vfx batch 로 묶는다 (dry-run 먼저). 편집 기록이 하나라 vfx undo 한 번에 통째로 되돌아간다.
  5. 저장이 거부되면 메시지의 "고치는 법"대로 고친다. --force 는 이유가 있을 때만.
  6. 끝나면 vfx validate, vfx lag 로 확인하고, vfx diff _vfxedit_backup/<레벨> <레벨> 로 바뀐 것을 요약한다.
  7. 파싱할 때는 --json. 셸 따옴표가 어려우면 인자를 @params.json 파일로 넘긴다.`;

// ------------------------------------------------------------------ main

// options each command understands (besides the common --json --pretty --help)
const CMD_OPTS: Record<string, string[]> = {
  summary: [], show: ['beats', 'beat', 'type', 'tag', 'limit', 'all', 'full'], state_at: ['beat', 'sec', 'tile', 'angle', 'only', 'limit', 'all'], add: ['beat', 'floor', 'angle', 'dry-run', 'force'],
  set: ['dry-run', 'force'], settings: ['dry-run', 'force'], rm: ['dry-run', 'force'], mv: ['beat', 'by', 'dry-run', 'force'], batch: ['dry-run', 'force'], macros: [],
  deco: ['tag', 'limit', 'all', 'add', 'rm', 'dry-run', 'force'], validate: ['info', 'all'], lag: [],
  optimize: ['fix', 'dry-run', 'force'], apply: ['new', 'calib', 'dry-run', 'force'], diff: ['all'], help: [],
  new: ['floors', 'bpm', 'angle', 'song', 'zoom', 'offset', 'dry-run', 'force'],
  pacl2: ['type'], history: ['all', 'limit'], undo: ['to', 'dry-run', 'force'], redo: ['to', 'dry-run', 'force'],
  audio: ['section', 'energy', 'bands', 'onsets', 'sync', 'beats', 'png', 'zoom', 'step', 'min', 'width', 'limit', 'all', 'no-cache'],
  chart_profile: ['beats', 'step', 'by', 'with-audio', 'no-cache', 'fast', 'min-run', 'dup', 'turn', 'no-camera', 'limit', 'all', 'beatmap', 'detail', 'events'],
};
async function main(argv: string[]) {
  if (argv[0] === 'db') { CTX.writeErr('vfx db(맵 분석 DB)는 이 공개판에 들어 있지 않습니다. 룩·강도·강조 도구는 editor/src/data/ 의 집계 통계만 씁니다.\n'); setCode(2); return; }
  if (argv[0] === 'looks') { const { runLooks } = await import('./looks.ts'); setCode(await runLooks(argv.slice(1), { cwd: CTX.cwd, out: CTX.write, err: CTX.writeErr })); return; }
  if (argv[0] === 'accents') { const { runAccents } = await import('./accents.ts'); setCode(await runAccents(argv.slice(1), { cwd: CTX.cwd, out: CTX.write, err: CTX.writeErr })); return; }
  if (argv[0] === 'sections') { const { runSections } = await import('./sections.ts'); setCode(await runSections(argv.slice(1), { cwd: CTX.cwd, out: CTX.write, err: CTX.writeErr })); return; }
  if (argv[0] === 'comments') { const { runComments } = await import('./comments.ts'); setCode(await runComments(argv.slice(1), { cwd: CTX.cwd, out: CTX.write, err: CTX.writeErr, vfx: innerVfx })); return; }
  if (argv[0] === 'stage') { const { runStage } = await import('./stage.ts'); setCode(await runStage(argv.slice(1), { cwd: CTX.cwd, out: CTX.write, err: CTX.writeErr })); return; }
  if (argv[0] === 'merge') { const { runMerge } = await import('./merge.ts'); setCode(await runMerge(argv.slice(1), { cwd: CTX.cwd, out: CTX.write, err: CTX.writeErr, batch: (a) => innerVfx(['batch', ...a]) })); return; }
  if (argv[0] === 'deco_gen' || argv[0] === 'deco-gen' || argv[0] === 'decogen') { const { runDecoGen } = await import('./decogen.ts'); setCode(await runDecoGen(argv.slice(1), { cwd: CTX.cwd, out: CTX.write, err: CTX.writeErr, vfx: innerVfx })); return; }
  const { pos, opt } = parseArgs(argv);
  CTX.opt = opt;
  CTX.cmdline = cmdLine(argv);
  const cmd = pos.shift();
  if (!cmd || cmd === 'help' || opt.help) { out(HELP); return; }
  if (CMD_OPTS[cmd]) for (const k of Object.keys(opt)) if (!['json', 'pretty', 'help'].includes(k) && !CMD_OPTS[cmd].includes(k)) {
    const s = suggest(k, CMD_OPTS[cmd]);
    fail(`${cmd} 에는 --${k} 옵션이 없습니다`, `${s ? `--${s}? ` : ''}${cmd} 옵션: ${CMD_OPTS[cmd].map((x) => '--' + x).join(' ') || '없음'}`);
  }
  if (cmd === 'show' && opt.beat != null && opt.beats == null) opt.beats = String(opt.beat);
  if (cmd === 'state-at' || cmd === 'stateat') return main(['state_at', ...argv.filter((x) => x !== cmd)]);
  if (cmd === 'chart-profile' || cmd === 'chartprofile') return main(['chart_profile', ...argv.filter((x) => x !== cmd)]);
  const needLevel = () => { const p = pos.shift(); if (!p) fail(`${cmd}: 레벨 파일 경로가 필요합니다`, `예: vfx ${cmd} mylevel/level.adofai`); return new Level(p!); };
  switch (cmd) {
    case 'summary': return cmdSummary(needLevel());
    case 'show': return cmdShow(needLevel(), opt);
    case 'state_at': return cmdStateAt(needLevel(), opt);
    case 'add': return cmdAdd(needLevel(), pos, opt);
    case 'set': return cmdSet(needLevel(), pos);
    case 'settings': return cmdSettings(needLevel(), pos);
    case 'rm': return cmdRm(needLevel(), pos);
    case 'mv': return cmdMv(needLevel(), pos, opt);
    case 'batch': return cmdBatch(needLevel(), pos);
    case 'macros': return cmdMacros(pos);
    case 'deco': { const sub = pos.shift(); const L = needLevel(); return cmdDeco(L, [sub!, ...pos], opt); }
    case 'validate': return cmdValidate(needLevel(), opt);
    case 'lag': return cmdLag(needLevel());
    case 'optimize': return cmdOptimize(needLevel(), opt);
    case 'apply': return cmdApply(pos, opt);
    case 'new': return cmdNew(pos, opt);
    case 'diff': return cmdDiff(pos);
    case 'audio': return cmdAudio(needLevel(), opt);
    case 'chart_profile': return cmdChartProfile(needLevel(), opt);
    case 'pacl2': return cmdPacl2(pos, opt);
    case 'history': return cmdHistory(pos, opt);
    case 'undo': return cmdUndoRedo(pos, opt, 'undo');
    case 'redo': return cmdUndoRedo(pos, opt, 'redo');
    default: {
      const cmds = ['summary', 'show', 'state_at', 'add', 'set', 'settings', 'rm', 'mv', 'batch', 'macros', 'deco', 'validate', 'lag', 'optimize', 'apply', 'new', 'diff', 'audio', 'chart_profile', 'pacl2', 'history', 'undo', 'redo', 'db', 'looks', 'accents', 'sections', 'comments', 'stage', 'merge', 'deco_gen', 'help'];
      fail(`알 수 없는 명령: ${cmd}`, `${suggest(cmd, cmds) ? suggest(cmd, cmds) + '? ' : ''}vfx help 로 목록을 보세요.`);
    }
  }
}

// ------------------------------------------------------------------ library entry

export type VfxIO = {
  cwd?: string;                  // base for relative paths and for the short paths in the output; default process.cwd()
  readStdin?: () => string;      // what "-" reads; absent -> "-" fails (library mode)
  stdout?: (s: string) => void;  // sinks; absent -> buffered and returned
  stderr?: (s: string) => void;
};
export type VfxResult = { code: number; out: string; err: string };   // code: 0 ok, 1 validation, 2 input, 3 internal

/** Run one vfx command in this process, e.g. runVfx(['summary', 'lvl/level.adofai', '--json'], { cwd }).
 *  Calls are queued (one at a time): the per-call state lives in a module variable, and two writes to one
 *  level must not interleave. Never touches process.exitCode or the process streams unless given them. */
let chain: Promise<unknown> = Promise.resolve();
/** a vfx command run from inside another one (comments → batch): not queued (the outer call holds the queue); the outer call's state comes back after */
async function innerVfx(argv: string[]): Promise<VfxResult> { const saved = CTX; try { return await execute(argv, { cwd: saved.cwd }); } finally { CTX = saved; } }
export function runVfx(argv: string[], io: VfxIO = {}): Promise<VfxResult> {
  const p = chain.then(() => execute(argv, io));
  chain = p.catch(() => {});
  return p;
}
async function execute(argv: string[], io: VfxIO): Promise<VfxResult> {
  const o: string[] = [], e: string[] = [];
  CTX = { opt: {}, cmdline: 'vfx', cwd: io.cwd ?? process.cwd(), readStdin: io.readStdin,
    write: io.stdout ?? ((s) => { o.push(s); }), writeErr: io.stderr ?? ((s) => { e.push(s); }), code: 0 };
  try { await main(argv); }
  catch (err: any) {
    if (err instanceof CliError) {
      if (CTX.opt.json) json(err.data ?? { ok: false, error: err.message, hint: err.hint });
      else { CTX.writeErr(`오류: ${err.message}\n`); if (err.hint) CTX.writeErr(`고치는 법: ${err.hint}\n`); if (err.tail) CTX.writeErr(err.tail + '\n'); }
      setCode(2);
    } else { CTX.writeErr(`내부 오류: ${err?.stack || err}\n`); setCode(3); }
  }
  return { code: CTX.code, out: o.join(''), err: e.join('') };
}

/** command-line mode: the process's streams and exit code */
export async function run(argv: string[]) {
  const r = await runVfx(argv, { cwd: process.cwd(), readStdin: () => fs.readFileSync(0, 'utf8'),
    stdout: (s) => { process.stdout.write(s); }, stderr: (s) => { process.stderr.write(s); } });
  if (r.code) process.exitCode = r.code;
}

const self = process.argv[1] && path.resolve(process.argv[1]);
if (self && (self.endsWith(path.join('cli', 'vfx.ts')) || self.endsWith(path.join('cli', 'vfx.js')) || self.endsWith('vfx.mjs'))) { installEpipe(); await run(process.argv.slice(2)); }
