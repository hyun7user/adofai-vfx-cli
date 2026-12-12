// vfx accents — 강조(박·반박마다 짧게 거는 이펙트) 후보를 시드로 뽑기 (src/core/accents.ts, 강도·느낌 src/core/intensity.ts).
//   vfx accents [--seed S] [--n 4] [--from 박 --to 박] [--level L] [--bpm B] [--feel glitch,aggressive] [--intensity 1-5]
//               [--pattern breakcore|basic|offbeat|sparse|<패턴.json>] [--looks <룩 후보.json>] [--looks-pick 0,3,5] [--no-safety] [--json|--md]
// 레벨은 읽기만 한다(chart_profile 로 연타·화면 밖 위험 창, BPM·pitch·줌, 이미 쓰는 필터). ops 는 vfx batch <레벨> @ops.json 에 그대로.
// 통계: --accent-stats (기본 src/data/accent-stats.json, VFX_ACCENT_STATS) · --intensity-stats (기본 src/data/intensity-stats.json,
// VFX_INTENSITY_STATS). 파일이 없으면 기본 해석으로 뽑고 notes 에 경고.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AdofaiDoc } from '../src/core/doc.ts';
import { floorTimes, secToBeat, eventTime } from '../src/core/timing.ts';
import { chartProfile } from '../src/core/chartprofile.ts';
import { generateAccents, checkAccentStats } from '../src/core/accents.ts';
import type { AccentStats, RiskWindow, AccentResult } from '../src/core/accents.ts';
import { checkIntensityStats, parseFeels, FEEL_KEYS } from '../src/core/intensity.ts';
import type { IntensityStats } from '../src/core/intensity.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
class AccentsError extends Error { hint: string; constructor(m: string, hint = '') { super(m); this.hint = hint; } }
const fail = (m: string, hint = ''): never => { throw new AccentsError(m, hint); };

function editorRoot() {
  for (let d = HERE, i = 0; i < 5; i++, d = path.dirname(d)) if (fs.existsSync(path.join(d, 'package.json')) && fs.existsSync(path.join(d, 'src', 'core'))) return d;
  return path.resolve(HERE, '..');
}
export const defaultAccentStatsPath = () => process.env.VFX_ACCENT_STATS || path.join(editorRoot(), 'src', 'data', 'accent-stats.json');
export const defaultIntensityStatsPath = () => process.env.VFX_INTENSITY_STATS || path.join(editorRoot(), 'src', 'data', 'intensity-stats.json');

/** 통계 파일 읽기. 없으면 null(기본 해석), 있는데 형식이 틀리면 오류. */
function readStats<T>(file: string, check: (s: any) => string[], what: string, explicit: boolean): T | null {
  if (!fs.existsSync(file)) { if (explicit) fail(`${what} 파일이 없습니다: ${file}`); return null; }
  let s: any;
  try { s = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e: any) { return fail(`${what} 파일이 JSON 이 아닙니다: ${file} (${e.message})`); }
  const bad = check(s);
  if (bad.length) fail(`${what} 파일 형식이 맞지 않습니다: ${file}\n  ${bad.slice(0, 8).join('\n  ')}`, 'version 1 계약대로 다시 만드세요.');
  return s as T;
}
export const loadAccentStats = (f: string, explicit = true) => readStats<AccentStats>(f, checkAccentStats, '강조 통계', explicit);
export const loadIntensityStats = (f: string, explicit = true) => readStats<IntensityStats>(f, checkIntensityStats, '강도 통계', explicit);

/** 레벨에서: BPM·pitch·줌, chart_profile 의 연타·화면 밖/가장자리 창, [from,to) 안에 켜져 있을 수 있는 필터·HallOfMirrors */
export function levelContext(file: string, from: number, to: number) {
  if (!fs.existsSync(file)) fail(`레벨 파일이 없습니다: ${file}`);
  if (fs.statSync(file).isDirectory()) fail(`폴더가 아니라 .adofai 파일을 주세요: ${file}`);
  let doc: AdofaiDoc;
  try { doc = new AdofaiDoc(fs.readFileSync(file, 'utf8').replace(/^﻿/, '')); } catch (e: any) { return fail(`레벨을 읽지 못했습니다: ${e.message}`); }
  const ft = floorTimes(doc.angleData, doc.settings, doc.actions);
  if (ft.n < 2) fail('타일이 없는 레벨입니다');
  const P = chartProfile(doc, ft, { from, to });
  const risk: RiskWindow[] = [];
  for (const s of P.events.streaks) risk.push({ from: s.beat, to: s.endBeat, reason: `연타 ${s.hits}타` });
  for (const x of P.events.offscreen) risk.push({ from: x.beat - 0.5, to: x.beat + 0.5, reason: '화면 밖 누름' });
  for (const x of P.events.edge) risk.push({ from: x.beat - 0.5, to: x.beat + 0.5, reason: '가장자리 누름' });
  // filters / HoM the level turns on before `to` (an accent's off op would switch them off too)
  // (conservative: any filter the level turns on before `to`, whether or not it is still on in the range)
  const before = doc.actions.map((a: any) => ({ o: a.obj, b: (() => { try { return secToBeat(ft, eventTime(ft, a.obj)); } catch { return Infinity; } })() }))
    .filter((x) => x.b < to && x.o && x.o.enabled !== false && x.o.enabled !== 'Disabled');
  const hom = before.some((x) => x.o.eventType === 'HallOfMirrors');
  const used = [...new Set(before.filter((x) => x.o.eventType === 'SetFilter' && typeof x.o.filter === 'string').map((x) => String(x.o.filter)))];
  const bpm = Number(doc.settings.bpm) || ft.bpm0, pitch = Number(doc.settings.pitch) || 100;
  const zoom = typeof doc.settings.zoom === 'number' && doc.settings.zoom > 0 ? doc.settings.zoom : 100;
  return { bpm, pitch, zoom, risk, usedFilters: used, hom, profile: { streaks: P.events.streaks.length, offscreen: P.events.offscreen.length, edge: P.events.edge.length, cameraChecked: P.camera.checked } };
}

const VALUE = new Set(['seed', 'n', 'from', 'to', 'level', 'bpm', 'feel', 'intensity', 'pattern', 'looks', 'looks-pick', 'accent-stats', 'intensity-stats', 'scope']);
const BOOL = new Set(['json', 'md', 'pretty', 'help', 'no-safety']);
function parse(argv: string[]) {
  const pos: string[] = [], o: Record<string, any> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--') && a.length > 2) {
      const eq = a.indexOf('='), k = eq > 0 ? a.slice(2, eq) : a.slice(2);
      if (!VALUE.has(k) && !BOOL.has(k)) fail(`accents 에는 --${k} 옵션이 없습니다`, `옵션: ${[...VALUE, ...BOOL].map((x) => '--' + x).join(' ')}`);
      if (eq > 0) o[k] = a.slice(eq + 1);
      else if (BOOL.has(k)) o[k] = true;
      else { if (i + 1 >= argv.length) fail(`--${k} 뒤에 값이 필요합니다`); o[k] = argv[++i]; }
    } else pos.push(a);
  }
  return { pos, o };
}

export const ACCENTS_HELP = `vfx accents — 강조 후보: 바닥 룩(vfx looks) 위에 박·반박마다 짧게 거는 이펙트 패턴을 시드로 결정적으로 뽑기

  vfx accents [--seed S] [--n 4] [--from 박 --to 박] [--level L] [--bpm B] [--feel glitch,aggressive] [--intensity 1-5] [--scope all|drop]
              [--pattern breakcore|basic|offbeat|sparse|<패턴.json>] [--looks <룩 후보.json>] [--looks-pick 0,3,5] [--no-safety] [--json|--md]
    패턴 = 항목(종류·주기·길이·박 위치·값). 종류: filter(SetFilter 짧게 켬→끔) · invert · flash · shake · camera(zoomPulse/kick) ·
      tile(ScreenTile → 1x1) · framerate(SetFrameRate → 끔) · hom · lookSwap(룩 통째 교체).
    --pattern breakcore: 반박 Glitch/Compression 짧게 · 박마다 카메라 킥 · 마디 첫 박 Invert 또는 Flash · 순간 ScreenTile ·
      (강도 4+) 프레임 끊기·흔들림 · --looks 가 있으면 4박(강도 5 는 2박)마다 룩 교체. basic(기본): 강도 단계의 빈도와 느낌 재료로.
      offbeat · sparse: 작은 기본 패턴. <패턴.json>: {"items":[{"kind":"filter","what":"Glitch","period":1,"pos":"half","len":0.25}, …]}
    --intensity 1~5(기본 3): 양(주기)과 세기(Flash 불투명도·흔들림·줌 폭·필터 세기 분위). --feel: ${FEEL_KEYS.join('·')} (깔끔·글리치·몽환·공격·레트로·팝)
      여러 개면 첫 느낌 우선으로 재료를 섞음(첫 느낌의 avoidFilters 는 뺌). 안 주면 후보마다 돌려 가며.
      --scope all|drop: 강도 통계의 {all, drop} 중 어느 값(기본 all = 맵 전체, drop = 곡 drop 구간 안의 빈도·세기).
    --looks <vfx looks --json 결과 또는 후보 배열>: 룩 교체 재료(첫 후보 = 이미 깔린 바닥 룩). --looks-pick 으로 index 고르기.
      마지막 교체는 바닥 룩으로 되돌림(구간 끝 상태 = 바닥 룩). 룩에 있는 필터·HoM 은 강조 재료에서 뺌.
    --level: 레벨을 읽기만 함 — BPM·pitch·줌, chart_profile 연타·화면 밖/가장자리 창(그 창에서는 강도를 streakStepDown 단계 낮추고
      시야 가리는 강조 Invert·큰 Flash·HallOfMirrors·ScreenTile 은 뺌), 레벨이 이미 켜는 필터(강조 재료에서 뺌). 없으면 --bpm(기본 120).
    안전장치(기본 켬): 깜빡임(Flash 불투명도 ≥ 10 · Invert · 밝기 차 큰 룩 교체)은 어느 1초 창에서도 3회 이하(WCAG 2.3.1),
      같은 프레임은 한 번으로 셈, 같은 강조를 박마다 이어 쓰는 것은 maxRun 회까지(통계 maxConsecutive, 없으면 6), Flash 불투명도 ≤ min(DB p90, 60). 넘는 것은 빼거나 낮추고 safety.capped 에 적음.
      --no-safety: 상한을 끄고 위반은 safety.warnings 에 경고로만(연타 창 낮춤은 그대로).
    ops 는 vfx batch 에 그대로(강조 SetFilter 는 켬·끔 모두 disableOthers:false — 바닥 룩 필터를 지우지 않음; ScreenTile·SetFrameRate 되돌리기 포함).
      룩 교체에 배경이 있으면 settingsOps(showDefaultBGIfNoImage=false)를 작업 복사본에.
    같은 시드·옵션·통계 → 같은 결과(--seed 를 안 주면 새 시드를 만들어 출력에 적음).
    통계: --accent-stats <파일>(기본 src/data/accent-stats.json) · --intensity-stats <파일>(기본 src/data/intensity-stats.json); 없으면 기본 해석.`;

type Ctx = { cwd: string; out: (s: string) => void; err: (s: string) => void };

/** --looks 파일: vfx looks --json 결과({candidates}), 후보 배열, 후보 하나 */
function readLooks(file: string, pick?: string) {
  let j: any;
  try { j = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e: any) { return fail(`--looks 파일을 읽을 수 없습니다: ${file} (${e.message})`); }
  let xs: any[] = Array.isArray(j) ? j : Array.isArray(j?.candidates) ? j.candidates : j?.filters ? [j] : [];
  if (pick) {
    const idx = String(pick).split(',').map((s) => Number(s.trim()));
    if (idx.some((i) => !Number.isInteger(i))) fail(`--looks-pick 은 쉼표로 나눈 index: ${pick}`);
    xs = idx.map((i) => xs.find((c) => c.index === i) ?? xs[i] ?? fail(`--looks 에 index ${i} 후보가 없습니다`));
  }
  xs = xs.filter((c) => Array.isArray(c?.filters) && c.filters.length && c.bloom);
  if (xs.length < 2) fail(`--looks 에 룩이 ${xs.length}개뿐입니다: 교체하려면 2개 이상`, 'vfx looks --n 4 --json > looks.json 처럼 여러 후보를 줍니다');
  return xs;
}

export async function runAccents(argv: string[], io: Ctx): Promise<number> {
  let jsonMode = argv.includes('--json'), pretty = argv.includes('--pretty');
  const line = (s = '') => io.out(s + '\n');
  const json = (v: any) => line(JSON.stringify(v, null, pretty ? 2 : undefined));
  try {
    const { pos, o } = parse(argv);
    jsonMode = !!o.json; pretty = !!o.pretty;
    if (o.help || pos[0] === 'help') { line(ACCENTS_HELP); return 0; }
    if (pos.length) fail(`알 수 없는 인자: ${pos.join(' ')}`, '레벨은 --level 로 줍니다. 예: vfx accents --level work/x/level.adofai --from 64 --to 96');
    const absP = (p: string) => path.resolve(io.cwd, p);
    const num = (k: string, d: number, lo = -Infinity, hi = Infinity) => {
      if (o[k] == null) return d; const v = Number(o[k]);
      if (!isFinite(v) || v < lo || v > hi) fail(`--${k} 는 ${lo}~${hi} 숫자입니다: ${o[k]}`); return v;
    };
    const from = num('from', 0), to = num('to', from + 16);
    if (!(to > from)) fail(`--to(${to}) 는 --from(${from}) 보다 뒤 박이어야 합니다`);
    const intensity = num('intensity', 3, 1, 5);
    if (!Number.isInteger(intensity)) fail(`--intensity 는 1~5 정수입니다: ${o.intensity}`);
    const n = num('n', 4, 1, 32);
    const accentStats = loadAccentStats(o['accent-stats'] ? absP(o['accent-stats']) : defaultAccentStatsPath(), !!o['accent-stats']);
    const intensityStats = loadIntensityStats(o['intensity-stats'] ? absP(o['intensity-stats']) : defaultIntensityStatsPath(), !!o['intensity-stats']);
    const fe = parseFeels(intensityStats, o.feel);
    if (fe.unknown.length) fail(`모르는 느낌: ${fe.unknown.join(', ')}`, `느낌: ${FEEL_KEYS.join(', ')} (깔끔·글리치·몽환·공격·레트로·팝)`);
    let pattern: any = o.pattern ?? 'basic';
    if (/\.json$/i.test(pattern)) {
      let j: any;
      try { j = JSON.parse(fs.readFileSync(absP(pattern), 'utf8')); } catch (e: any) { fail(`--pattern 파일을 읽을 수 없습니다: ${pattern} (${e.message})`); }
      pattern = { name: j.name ?? path.basename(pattern, '.json'), items: Array.isArray(j) ? j : j.items };
    } else if (!['breakcore', 'basic', 'offbeat', 'sparse'].includes(pattern)) fail(`모르는 패턴: ${pattern}`, '--pattern breakcore|basic|offbeat|sparse 또는 패턴 JSON 파일');
    if (o.scope != null && !['all', 'drop'].includes(o.scope)) fail(`--scope 는 all 또는 drop: ${o.scope}`);
    const looks = o.looks ? readLooks(absP(o.looks), o['looks-pick']) : undefined;
    let lv: ReturnType<typeof levelContext> | null = null;
    if (o.level) lv = levelContext(absP(o.level), from, to);
    const bpm = lv ? lv.bpm : num('bpm', 120, 1, 10000);
    if (lv && o.bpm != null) fail('--level 과 --bpm 은 같이 쓰지 않습니다(레벨의 BPM 을 씀)');
    const seed = o.seed != null ? String(o.seed) : Date.now().toString(36);
    let res: AccentResult;
    try {
      res = generateAccents({
        accentStats, intensityStats, seed, n, from, to, bpm, pitch: lv?.pitch ?? 100, zoom: lv?.zoom ?? 100,
        feels: fe.keys, intensity, pattern, scope: o.scope === 'drop' ? 'drop' : 'all', looks, risk: lv ? lv.risk : undefined,
        avoidFilters: lv?.usedFilters ?? [], avoidHom: lv?.hom ?? false, safety: !o['no-safety'],
      });
    } catch (e: any) { if (e instanceof AccentsError) throw e; return fail(e?.message ?? String(e)); }
    if (o['no-safety']) res.notes.unshift('경고: --no-safety — 깜빡임 횟수·불투명도 상한을 껐습니다. 광과민 발작 위험이 있으니 시험용으로만 쓰세요');
    if (lv) res.notes.push(`레벨: BPM ${lv.bpm}${lv.pitch !== 100 ? ` · pitch ${lv.pitch}%` : ''} · 줌 ${lv.zoom} · 연타 ${lv.profile.streaks} · 화면 밖 ${lv.profile.offscreen} · 가장자리 ${lv.profile.edge}${lv.profile.cameraChecked ? '' : ' (카메라 확인 안 됨)'}`);
    else if (o.bpm == null) res.notes.push('BPM 을 몰라 120 으로 계산(--level 또는 --bpm 을 주면 깜빡임 초 계산이 맞아짐)');
    if (jsonMode) { json({ ok: true, accentStats: accentStats ? 'file' : 'default', intensityStats: intensityStats ? 'file' : 'default', ...(o.level ? { level: absP(o.level) } : {}), ...res }); return 0; }
    if (o.md) {
      line(`<!-- vfx accents --seed ${seed} --n ${n} --from ${from} --to ${to} --pattern ${res.pattern} --intensity ${intensity}${fe.keys.length ? ` --feel ${fe.keys.join(',')}` : ''} -->`);
      line('| index | 느낌 | 항목(종류 주기/위치/길이) | ops | 깜빡임(최대/초) | 상한 적용 | 연타 창 낮춤 |');
      line('|---|---|---|---|---|---|---|');
      for (const c of res.candidates) line(`| ${c.index} | ${c.feel.join('·')} | ${c.pattern.items.map((x) => `${x.kind}:${x.what} ${x.period}박/${x.pos}${x.barFirst ? '(마디 첫 박)' : ''}/${x.len}`).join('<br>')} | ${c.ops.length} | ${c.safety.flashes} (${c.safety.maxPerSec}) | ${c.safety.capped.map((x) => `${x.rule} ${x.what}×${x.count}`).join(', ') || '-'} | ${c.safety.downgraded.map((d) => `${d.from}~${d.to} ${d.reason} ${d.intensityFrom}→${d.intensityTo} −${d.removed}`).join(', ') || '-'} |`);
      return 0;
    }
    line(`강조 후보 ${res.candidates.length}개 · seed ${seed} · 패턴 ${res.pattern} · 강도 ${intensity} · 박 ${from}~${to} · BPM ${res.bpm}`);
    for (const nt of res.notes) line(`메모: ${nt}`);
    const r = res.safetyRules;
    line(`안전: ${r.on ? '켬' : '끔(--no-safety)'} · 깜빡임 1초에 ≤ ${r.maxFlashPerSec} · 같은 강조 박마다 이어짐 ≤ ${r.maxRun} · Flash 불투명도 ≤ ${r.flashOpacityCap} · 위험 창 ${r.riskWindows.length}개(강도 −${r.streakStepDown})`);
    for (const c of res.candidates) {
      line(`#${c.index} 느낌 ${c.feel.join('·')} · ops ${c.ops.length} · 깜빡임 ${c.safety.flashes}(1초 최대 ${c.safety.maxPerSec})`);
      for (const x of c.pattern.items) line(`    ${x.kind.padEnd(9)} ${x.what.padEnd(13)} ${String(x.period).padStart(2)}박마다 +${x.offset} (${x.pos}${x.barFirst ? '·마디 첫 박' : ''}) 길이 ${x.len} · ${x.count}회 · 근거 ${x.basis}${x.why ? ` · ${x.why}` : ''}`);
      for (const x of c.safety.capped) line(`    상한: ${x.rule} ${x.kind}:${x.what} ×${x.count} (${x.detail}) 박 ${x.beats.join(',')}${x.count > x.beats.length ? '…' : ''}`);
      for (const d of c.safety.downgraded) line(`    낮춤: 박 ${d.from}~${d.to} ${d.reason} · 강도 ${d.intensityFrom}→${d.intensityTo} · 뺀 것 ${d.removed} · 약하게 ${d.weakened}`);
      for (const w of c.safety.warnings) line(`    ${w}`);
      for (const nt of (c.basis as any)?.notes ?? []) line(`    메모: ${nt}`);
    }
    line(`넣기: vfx accents --seed ${seed} … --json 의 candidates[i].ops(+settingsOps) → vfx batch <레벨> @ops.json --dry-run`);
    return 0;
  } catch (e: any) {
    if (!(e instanceof AccentsError)) { io.err(`내부 오류: ${e?.stack || e}\n`); return 3; }
    if (jsonMode) json({ ok: false, error: e.message, hint: e.hint });
    else { io.err(`오류: ${e.message}\n`); if (e.hint) io.err(`고치는 법: ${e.hint}\n`); }
    return 2;
  }
}
