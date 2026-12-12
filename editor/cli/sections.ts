// vfx sections — the sections of a level for staged effects work (stage 1: split → human review). Reads the level (never
// writes it) and reads / writes <level name without .adofai>.sections.json next to it. Logic: src/core/sections.ts.
//   vfx sections <레벨> show
//   vfx sections <레벨> suggest [--write] [--minor-bars 4|8] [--min-bars 16] [--max-bars 64] [--no-cache] [--no-audio] [--generated-at ISO]
//   vfx sections <레벨> set <id|new> [--kind K] [--from 박] [--to 박] [--name 글] [--note 글] [--dry-run]
//   vfx sections <레벨> split <박> [--exact] [--dry-run]
//   vfx sections <레벨> minor <대구간id> --bars N [--dry-run]
//   vfx sections <레벨> unpin <id|all> [--dry-run]
//   vfx sections <레벨> rm <id> [--dry-run]
//   common: --json --pretty
import fs from 'node:fs';
import path from 'node:path';
import { AdofaiDoc } from '../src/core/doc.ts';
import { floorTimes, secToBeat, beatToSec } from '../src/core/timing.ts';
import type { FloorTimes } from '../src/core/timing.ts';
import { analyzeLevel } from '../src/core/audio.ts';
import type { AudioReport } from '../src/core/audio.ts';
import { beatMap } from '../src/core/beatmap.ts';
import { loadFeatures } from './audio.ts';
import {
  SectionsError, buildGrid, suggest, setSection, splitAt, setMinorBars, unpin, removeSection, parseSectionsFile, checkSections,
  KIND_KO, SECTION_KINDS,
} from '../src/core/sections.ts';
import type { SectionsFile, BeatSegIn, EditResult } from '../src/core/sections.ts';

type Ctx = { cwd: string; out: (s: string) => void; err: (s: string) => void };
const fail = (m: string, hint = ''): never => { throw new SectionsError(m, hint); };

export const SECTIONS_HELP = `vfx sections — 연출 단계용 구간(대구간 16~64마디 · 소구간 4/8마디 프레이즈). 레벨은 읽기만, <레벨 이름>.sections.json 을 레벨 옆에 씀
  vfx sections <레벨> show                                  사람이 읽는 표(대구간·소구간·마디·박·초·신뢰도·고정). 파일이 없으면 안내
  vfx sections <레벨> suggest [--write] [--minor-bars 4|8]  곡 분석 구간 + 채보 박·마디 지도로 초안. --write 없으면 미리보기(저장 안 함)
        [--min-bars 16] [--max-bars 64] [--no-cache] [--no-audio] [--generated-at ISO]
        고정(pinned) 구간은 그대로 두고 그 주변만 다시 맞춘다(사람 값 우선)
  vfx sections <레벨> set <id|new> [--kind K] [--from 박] [--to 박] [--name 글] [--note 글]   값 바꾸기(고정됨); 이웃 경계가 따라 움직임
  vfx sections <레벨> split <박> [--exact]                  그 박에서 대구간을 둘로(가장 가까운 마디선에 맞춤, --exact 면 그대로); 두 쪽 고정
  vfx sections <레벨> minor <대구간id> --bars N             그 대구간의 소구간을 N마디씩 다시(고정)
  vfx sections <레벨> unpin <id|all>                        고정 풀기(다음 suggest 가 다시 정함)
  vfx sections <레벨> rm <id>                               대구간은 앞 구간에(첫 구간은 뒤에), 소구간은 같은 대구간의 앞 소구간에 합침
  편집(set·split·minor·unpin·rm)은 바로 저장(--dry-run 이면 미리보기)하고 log 에 by:"user" 로 남김.
  kind: ${SECTION_KINDS.join('|')} (한글 ${Object.values(KIND_KO).join('·')} 도 됨) · 박 = 레벨 박(박 0 = 타일 1) · --json 기계용`;

const BOOL = new Set(['json', 'pretty', 'write', 'dry-run', 'exact', 'no-cache', 'no-audio', 'help']);
const VALUE = new Set(['minor-bars', 'min-bars', 'max-bars', 'kind', 'from', 'to', 'name', 'note', 'bars', 'generated-at']);
const ACT_OPTS: Record<string, string[]> = {
  show: [], suggest: ['write', 'minor-bars', 'min-bars', 'max-bars', 'no-cache', 'no-audio', 'generated-at'],
  set: ['kind', 'from', 'to', 'name', 'note', 'dry-run'], split: ['exact', 'dry-run'], minor: ['bars', 'dry-run'], unpin: ['dry-run'], rm: ['dry-run'],
};
function parse(argv: string[]) {
  const pos: string[] = [], o: Record<string, any> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') { pos.push(...argv.slice(i + 1)); break; }
    if (a.startsWith('--') && a.length > 2) {
      const eq = a.indexOf('='), k = eq > 0 ? a.slice(2, eq) : a.slice(2);
      if (!BOOL.has(k) && !VALUE.has(k)) fail(`알 수 없는 옵션 --${k}`, 'vfx sections help 로 옵션을 보세요.');
      if (eq > 0) o[k] = a.slice(eq + 1);
      else if (BOOL.has(k)) o[k] = true;
      else { if (i + 1 >= argv.length) fail(`--${k} 뒤에 값이 필요합니다`); o[k] = argv[++i]; }
    } else pos.push(a);
  }
  return { pos, o };
}

const r2 = (x: number) => Math.round(x * 100) / 100, r3 = (x: number) => Math.round(x * 1000) / 1000;
function fmtT(s: number) { const neg = s < 0; s = Math.abs(s); const m = Math.floor(s / 60), r = s - m * 60; return (neg ? '-' : '') + m + ':' + (r < 10 ? '0' : '') + r.toFixed(2); }
const dw = (s: string) => { let n = 0; for (const ch of s) n += /[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦]/.test(ch) ? 2 : 1; return n; };

/** <dir>/<name>.sections.json for <dir>/<name>.adofai */
export const sectionsPath = (levelFile: string) => path.join(path.dirname(levelFile), path.basename(levelFile).replace(/\.adofai$/i, '') + '.sections.json');

type Lv = { file: string; doc: AdofaiDoc; ft: FloorTimes; end: number };
function loadLevel(p: string): Lv {
  if (!fs.existsSync(p)) fail(`레벨 파일이 없습니다: ${p}`, '레벨 폴더 안의 .adofai 파일을 가리켜야 합니다.');
  if (fs.statSync(p).isDirectory()) fail(`폴더가 아니라 .adofai 파일을 주세요: ${p}`);
  let doc: AdofaiDoc;
  try { doc = new AdofaiDoc(fs.readFileSync(p, 'utf8').replace(/^﻿/, '')); } catch (e: any) { return fail(`레벨을 읽지 못했습니다: ${e.message}`); }
  const ft = floorTimes(doc.angleData, doc.settings, doc.actions);
  if (ft.n < 2) fail('타일이 없는 레벨입니다', '구간은 타일(angleData)이 있어야 나눌 수 있습니다.');
  return { file: p, doc, ft, end: r3(secToBeat(ft, ft.t[ft.n - 1])) };
}
function readFile(f: string): SectionsFile | null {
  if (!fs.existsSync(f)) return null;
  let j: any;
  try { j = JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e: any) { fail(`구간 파일이 JSON 이 아닙니다: ${f} (${e.message})`, '고치거나 지우고 suggest --write 로 다시 만드세요.'); }
  return parseSectionsFile(j);
}
function writeFile(f: string, s: SectionsFile) {
  const tmp = f + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(s, null, 2) + '\n');
  fs.renameSync(tmp, f);
}

/** song analysis + beat map → suggestion inputs. A missing song / ffmpeg leaves the chart-only beat map. */
function analyse(L: Lv, o: Record<string, any>) {
  let rep: AudioReport | null = null, F: any = null, audioSrc: any;
  if (o['no-audio']) audioSrc = { ok: false, error: '--no-audio' };
  else {
    try {
      const s = L.doc.settings.songFilename;
      if (!s) throw new SectionsError('레벨에 곡 파일(songFilename)이 없습니다');
      const song = path.join(path.dirname(L.file), String(s));
      if (!fs.existsSync(song)) throw new SectionsError(`곡 파일이 레벨 폴더에 없습니다: ${s}`);
      const ld = loadFeatures(song, { noCache: !!o['no-cache'] });
      F = ld.F;
      rep = analyzeLevel(F, { ft: L.ft, settings: L.doc.settings, actions: L.doc.actions }, { step: 1 });
      audioSrc = { ok: true, file: String(s), tempo: rep.tempo.estimated, tempoRatio: rep.tempo.ratio, bar: rep.bar, downbeat: rep.downbeat, sync: rep.sync.verdict,
        sections: rep.sections.map((x) => ({ name: x.name, startBeat: x.startBeat, endBeat: x.endBeat, conf: x.conf })) };
    } catch (e: any) { audioSrc = { ok: false, error: e?.message ?? String(e) }; }
  }
  const M = beatMap(L.doc, L.ft, { audio: F ? { F, report: rep } : null });
  const segments: BeatSegIn[] = M.segments.map((s) => ({ from: s.from.beat, to: s.to.beat, barBeats: s.barBeats, downbeat: s.downbeat ? s.downbeat.beat : null, levelBeats: s.levelBeats, meter: s.meter, conf: s.conf, barConf: s.barConf, kind: s.kind }));
  const grid = buildGrid({ end: L.end, segments, audio: rep ? { bar: rep.bar, downbeat: rep.downbeat } : null });
  const beatmapSrc = { used: true, audio: M.audio.used, multiple: M.music.multiple, multipleConf: M.music.conf, segments: M.segments.length, high: M.totals.high, mid: M.totals.mid, low: M.totals.low, barHigh: M.totals.barHigh, warning: M.warning };
  return { grid, rep, M, audioSrc, beatmapSrc };
}

function showText(line: (s?: string) => void, s: SectionsFile, L: Lv, rel: string) {
  const sec = (b: number) => fmtT(beatToSec(L.ft, b));
  line(`${rel} · 구간 ${s.majors.length}개 · 소구간 ${s.minors.length}개 · 마디 = 레벨 ${s.beatsPerBar}박 · 레벨 끝 박 ${L.end}`);
  const src = s.source || {};
  if (src.audio) line(`근거: 곡 분석 ${src.audio.ok ? `사용(구간 ${src.audio.sections?.length ?? '?'}개, 박자 ${src.audio.sync ?? '?'})` : `없음(${src.audio.error})`} · 박 지도 ${src.beatmap ? `배수 ×${src.beatmap.multiple}(${src.beatmap.multipleConf}) · 구간 ${src.beatmap.segments}개 · 박 신뢰 낮음 ${src.beatmap.low}` : '없음'}${src.generatedAt ? ` · ${src.generatedAt}` : ''}`);
  const rows: string[][] = [['구간', '종류', '이름', '박', '마디', '초(편집기)', '신뢰', '고정', '메모']];
  for (const m of s.majors) {
    rows.push([m.id, KIND_KO[m.kind] ?? m.kind, m.name || '', `${r3(m.from)}–${r3(m.to)}`, String(m.bars), `${sec(m.from)}–${sec(m.to)}`, `${Math.round(m.conf * 100)}%${m.lowConf ? ' 낮음' : ''}`, m.pinned ? '고정' : '', m.note || '']);
    for (const x of s.minors.filter((y) => y.major === m.id))
      rows.push([`  ${x.id}`, '', '', `${r3(x.from)}–${r3(x.to)}`, String(x.bars), `${sec(x.from)}–${sec(x.to)}`, `${Math.round(x.conf * 100)}%`, x.pinned ? '고정' : '', '']);
  }
  const w = rows[0].map((_, c) => Math.max(...rows.map((r) => dw(r[c] ?? ''))));
  for (const r of rows) line(r.map((v, c) => (c === r.length - 1 ? v : v + ' '.repeat(w[c] - dw(v)))).join('  ').trimEnd());
  const low = s.majors.filter((m) => m.lowConf);
  if (low.length) line(`확인 필요(신뢰 낮음): ${low.map((m) => m.id).join(' ')} — 큰 연출 전에 game_capture·game_strip 으로 경계를 확인`);
  line('단위: 박 = 레벨 박(박 0 = 타일 1) · 초 = 편집기 초 · 고정 = 사람이 정한 값(suggest 가 바꾸지 않음)');
}

export async function runSections(argv: string[], io: Ctx): Promise<number> {
  let jsonMode = argv.includes('--json'), pretty = argv.includes('--pretty');
  const line = (s = '') => io.out(s + '\n');
  const json = (v: any) => line(JSON.stringify(v, null, pretty ? 2 : undefined));
  try {
    const { pos, o } = parse(argv);
    jsonMode = !!o.json; pretty = !!o.pretty;
    if (o.help || pos[0] === 'help' || !pos.length) { line(SECTIONS_HELP); return 0; }
    const lvArg = pos.shift()!, act = (pos.shift() ?? 'show').toLowerCase();
    if (!ACT_OPTS[act]) fail(`알 수 없는 sections 명령: ${act}`, `show|suggest|set|split|minor|unpin|rm (vfx sections help)`);
    for (const k of Object.keys(o)) if (!['json', 'pretty', 'help'].includes(k) && !ACT_OPTS[act].includes(k)) fail(`sections ${act} 에는 --${k} 옵션이 없습니다`, `${act} 옵션: ${ACT_OPTS[act].map((x) => '--' + x).join(' ') || '없음'}`);
    const L = loadLevel(path.resolve(io.cwd, lvArg));
    const sf = sectionsPath(L.file), rel = path.relative(io.cwd, L.file) || L.file, relS = path.relative(io.cwd, sf) || sf;
    const cur = readFile(sf);

    if (act === 'show') {
      if (pos.length) fail(`show 인자가 너무 많습니다: ${pos.join(' ')}`);
      if (!cur) fail(`구간 파일이 없습니다: ${relS}`, `vfx sections ${rel} suggest 로 초안을 보고, --write 로 저장하세요.`);
      const problems = checkSections(cur!, L.end);
      if (jsonMode) { json({ ok: true, file: rel, sectionsFile: relS, end: L.end, sections: withSec(cur!, L), problems }); return problems.length ? 1 : 0; }
      showText(line, cur!, L, rel);
      for (const p of problems) line(`문제: ${p}`);
      return problems.length ? 1 : 0;
    }

    if (act === 'suggest') {
      if (pos.length) fail(`suggest 인자가 너무 많습니다: ${pos.join(' ')}`);
      const num = (k: string) => (o[k] != null ? Number(o[k]) : undefined);
      const A = analyse(L, o);
      const source: SectionsFile['source'] = { audio: A.audioSrc, beatmap: A.beatmapSrc, ...(o['generated-at'] ? { generatedAt: String(o['generated-at']) } : {}) };
      const { file, warnings } = suggest({ level: path.basename(L.file), grid: A.grid, audioSections: A.rep?.sections ?? null,
        multiple: { value: A.M.music.multiple, conf: A.M.music.conf }, source }, cur, { minorBars: num('minor-bars'), minBars: num('min-bars'), maxBars: num('max-bars') });
      if (!A.audioSrc.ok) warnings.unshift(`곡 분석 없이 채보 박 지도만: ${A.audioSrc.error}`);
      warnings.push(...planDrift(L.file, cur, file));
      if (o.write) writeFile(sf, file);
      if (jsonMode) { json({ ok: true, file: rel, sectionsFile: relS, written: !!o.write, end: L.end, warnings, sections: withSec(file, L) }); return 0; }
      for (const w of warnings) line(`주의: ${w}`);
      showText(line, file, L, rel);
      line(o.write ? `저장: ${relS}` : `미리보기(저장 안 함): --write 로 ${relS} 에 저장`);
      return 0;
    }

    // edits
    if (!cur) fail(`구간 파일이 없습니다: ${relS}`, `먼저 vfx sections ${rel} suggest --write`);
    const need = (what: string, ex: string) => pos.shift() ?? fail(`${act}: ${what} 가 필요합니다`, `예: vfx sections ${rel} ${ex}`);
    let r: EditResult & { beat?: number; snappedFrom?: number };
    if (act === 'set') r = setSection(cur!, need('id(M2, M2.1) 또는 new', 'set M2 --kind drop'), { kind: o.kind, from: o.from, to: o.to, name: o.name, note: o.note }, L.end);
    else if (act === 'split') r = splitAt(cur!, need('박', 'split 128'), L.end, { exact: !!o.exact });
    else if (act === 'minor') { const id = need('대구간 id', 'minor M2 --bars 4'); if (o.bars == null) fail('minor 에는 --bars N 이 필요합니다', `예: vfx sections ${rel} minor ${id} --bars 4`); r = setMinorBars(cur!, id, o.bars, L.end); }
    else if (act === 'unpin') r = unpin(cur!, need('id 또는 all', 'unpin M2'), L.end);
    else r = removeSection(cur!, need('id', 'rm M3'), L.end);
    if (pos.length) fail(`${act} 인자가 너무 많습니다: ${pos.join(' ')}`);
    const dry = !!o['dry-run'];
    r.warnings.push(...planDrift(L.file, cur, r.file));
    if (!dry) writeFile(sf, r.file);
    if (jsonMode) { json({ ok: true, file: rel, sectionsFile: relS, written: !dry, changed: r.changed, ...(r.beat != null ? { beat: r.beat } : {}), ...(r.snappedFrom != null ? { snappedFrom: r.snappedFrom } : {}), warnings: r.warnings, sections: withSec(r.file, L) }); return 0; }
    for (const w of r.warnings) line(`주의: ${w}`);
    showText(line, r.file, L, rel);
    line(`${dry ? '미리보기(저장 안 함)' : `저장: ${relS}`} · 바뀐 구간 ${r.changed.join(' ') || '-'}`);
    return 0;
  } catch (e: any) {
    if (!(e instanceof SectionsError) && !e?.hint && e?.name !== 'AudioError') { io.err(`내부 오류: ${e?.stack || e}\n`); return 3; }
    if (jsonMode) json({ ok: false, error: e.message, hint: e.hint || '' });
    else { io.err(`오류: ${e.message}\n`); if (e.hint) io.err(`고치는 법: ${e.hint}\n`); }
    return 2;
  }
}

/** plan.json (next to the level) keys its majors by id; ids are renumbered by position, so after an edit an id may name
 *  another range. Warn for every plan.json major whose id now starts at a different beat (or is gone). */
function planDrift(level: string, before: SectionsFile | null, after: SectionsFile): string[] {
  const pf = path.join(path.dirname(level), 'plan.json');
  if (!before || !fs.existsSync(pf)) return [];
  let plan: any; try { plan = JSON.parse(fs.readFileSync(pf, 'utf8')); } catch { return []; }
  const ids = Object.keys(plan?.majors ?? {}); if (!ids.length) return [];
  const at = (s: SectionsFile, id: string) => s.majors.find((m) => m.id === id);
  const moved = ids.filter((id) => { const a = at(before, id), b = at(after, id); return a && (!b || a.from !== b.from); });
  if (!moved.length) return [];
  return [`plan.json 의 ${moved.join(' ')} 는 이제 다른 범위(또는 없는 구간)를 가리킵니다 — 구간 id 는 위치 순서로 다시 매겨짐. plan.json majors·transitions 의 id 를 새 구간에 맞게 고친 뒤 vfx comments sync 하세요`];
}

/** the file plus editor seconds on every section (JSON output only; the file on disk has beats) */
function withSec(s: SectionsFile, L: Lv) {
  const sec = (b: number) => r3(beatToSec(L.ft, b));
  const { grid, ...rest } = s;
  return { ...rest, majors: s.majors.map((m) => ({ ...m, fromSec: sec(m.from), toSec: sec(m.to) })), minors: s.minors.map((x) => ({ ...x, fromSec: sec(x.from), toSec: sec(x.to) })), gridLines: grid?.lines.length ?? 0 };
}
