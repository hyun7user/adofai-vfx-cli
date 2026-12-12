// Tests for accent candidates (src/core/accents.ts), intensity / feel (src/core/intensity.ts) and `vfx accents` (cli/accents.ts),
// on the fixed stats tests/fixtures/accent-stats.fixture.json · intensity-stats.fixture.json (not the real src/data files).
//   node editor/tests/accents.test.ts      (src: cli/vfx.ts)   VFX=dist node … (built dist/vfx.mjs)
// Temp folder: work/_acc_test/ (vfx new levels for the batch dry run and the risk windows); removed at the end.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { generateAccents, maxPerWindow, mergeRisk, posOf, checkAccentStats, SAFETY } from '../src/core/accents.ts';
import type { AccentOptions } from '../src/core/accents.ts';
import {
  resolveLevel, parseFeels, feelToLookOptions, intensityToLookQuantile, quantileOf, stepDown, checkIntensityStats, blendFeels, feelLookGroups,
} from '../src/core/intensity.ts';
import { loadAccentStats, loadIntensityStats } from '../cli/accents.ts';
import { loadStats } from '../cli/looks.ts';
import { generateLooks } from '../src/core/looks.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ED = path.resolve(HERE, '..'), STUDY = path.resolve(ED, '..');
const BIN = process.env.VFX === 'dist' ? path.join(ED, 'dist/vfx.mjs') : path.join(ED, 'cli/vfx.ts');
const AFIX = path.join(HERE, 'fixtures', 'accent-stats.fixture.json');
const IFIX = path.join(HERE, 'fixtures', 'intensity-stats.fixture.json');
const LFIX = path.join(HERE, 'fixtures', 'looks-stats.fixture.json');
const TMP = path.join(STUDY, 'work', '_acc_test');
let fail = 0;
const ok = (c: boolean, msg: string) => { console.log((c ? 'ok   ' : 'FAIL ') + msg); if (!c) fail++; };
const run = (...args: string[]) => spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8', maxBuffer: 1 << 26 });
const J = (...args: string[]) => { const r = run(...args, '--json'); try { return JSON.parse(r.stdout); } catch { throw new Error(`not JSON from ${args.join(' ')}: ${r.stdout}${r.stderr}`); } };
const STATS = ['--accent-stats', AFIX, '--intensity-stats', IFIX];

fs.rmSync(TMP, { recursive: true, force: true });
fs.mkdirSync(TMP, { recursive: true });
try {
  const AS = loadAccentStats(AFIX)!, IS = loadIntensityStats(IFIX)!;
  const G = (extra: Partial<AccentOptions> = {}) => generateAccents({ accentStats: AS, intensityStats: IS, seed: 7, n: 4, from: 0, to: 32, bpm: 180, ...extra });
  const secs = (ops: any[], bpm: number, pred: (o: any) => boolean) => ops.filter(pred).map((o) => o.beat * 60 / bpm);
  const isFlashy = (o: any) => (o.what === 'Flash' && o.params.startOpacity >= SAFETY.flashCountMin) || (o.what === 'SetFilter' && o.params.filter === 'Invert' && o.params.enabled);

  // ---- contracts
  ok(checkAccentStats(AS).length === 0 && checkIntensityStats(IS).length === 0, 'fixtures pass the contract checks');
  ok(checkIntensityStats({ version: 1, levels: { '3': { flashOpacity: { all: 'x' } } } }).length > 0 && checkAccentStats({ version: 2, accents: {} }).length > 0, 'contract checks catch a bad file');
  for (const real of ['accent-stats.json', 'intensity-stats.json']) {
    const f = path.join(ED, 'src', 'data', real);
    if (fs.existsSync(f)) { const s = JSON.parse(fs.readFileSync(f, 'utf8')); ok((real.startsWith('accent') ? checkAccentStats(s) : checkIntensityStats(s)).length === 0, `real src/data/${real} passes the contract check`); }
  }

  // ---- intensity.ts
  ok(resolveLevel(IS, 3).v.flashPerBeat === 0.11 && resolveLevel(IS, 3, 'drop').v.flashPerBeat === 0.25 && resolveLevel(IS, 2).v.flashOpacity === 30, 'resolveLevel: number and {all, drop} values, scope');
  ok(resolveLevel(null, 3).basis === 'default' && resolveLevel(IS, 3).basis === 'db', 'resolveLevel: default without stats, db with');
  ok(stepDown(3, 1) === 2 && stepDown(1, 1) === 1 && stepDown(5, 2) === 3, 'stepDown: one step, floor 1');
  const pf = parseFeels(IS, '글리치,세게,몽환,뭐지');
  ok(JSON.stringify(pf.keys) === '["glitch","aggressive","dreamy"]' && pf.unknown[0] === '뭐지', 'parseFeels: Korean words → keys, unknown kept');
  const fl = feelToLookOptions(IS, ['glitch']);
  ok(fl.mood === '글리치' && fl.group === 'odd' && fl.filterWeights.Glitch === 3, 'feelToLookOptions: glitch → mood 글리치 · group odd (stats lookGroups.prefer) · filter weights');
  const iq = intensityToLookQuantile(IS, 5);
  ok(iq.filterQ === 0.67 && iq.intensityPct[0] < 67 && iq.intensityPct[1] > 67 && iq.bloomIntensity === 500, 'intensityToLookQuantile: q, percentile range around it, Bloom');
  ok(quantileOf({ 25: 10, 75: 30 }, 0.5) === 20 && quantileOf({ p50: 4 }, 0.9) === 4, 'quantileOf: interpolation, p-keys, clamp');
  ok(!('Glitch' in blendFeels(IS, ['clean', 'glitch']).filters), "blendFeels: the first feel's avoidFilters drop a later feel's filter");
  ok(posOf(0) === 'onBeat' && posOf(2.5) === 'half' && posOf(0.75) === 'quarter' && posOf(0.333) === 'other', 'posOf');

  // ---- determinism
  ok(JSON.stringify(G()) === JSON.stringify(G()), 'same seed + options → same candidates');
  ok(JSON.stringify(G().candidates) !== JSON.stringify(G({ seed: 8 }).candidates), 'different seed → different candidates');
  ok(JSON.stringify(G({ pattern: 'breakcore' })) === JSON.stringify(G({ pattern: 'breakcore' })), 'breakcore: deterministic');

  // ---- breakcore shape
  const bc = G({ pattern: 'breakcore', intensity: 4, feels: ['glitch'] }).candidates[0];
  const kinds = new Set(bc.pattern.items.map((x) => x.kind));
  ok(kinds.has('camera') && kinds.has('filter') && kinds.has('tile') && (kinds.has('flash') || kinds.has('invert')), `breakcore items: camera · half-beat filter · tile · bar flash/invert (${[...kinds].join(',')})`);
  const half = bc.pattern.items.find((x) => x.kind === 'filter')!;
  ok(half.pos === 'half' && half.period === 1 && half.len >= 0.25 && half.len <= 0.5 && ['Glitch', 'Compression'].includes(half.what), 'breakcore: half-beat Glitch/Compression, 1/4~1/2 beat');
  ok(bc.pattern.items.every((x) => typeof x.basis === 'string' && ['db', 'weak', 'default'].includes(x.basis)), 'every item has basis db|weak|default');
  ok(bc.pattern.items.find((x) => x.kind === 'framerate')?.basis === 'default' && bc.pattern.items.find((x) => x.kind === 'camera')?.basis === 'db', 'basis read from accent-stats (SetFrameRate default, MoveCamera db)');

  // ---- ops: the base look's filters are never cleared, reverts present, no empty values
  let opsOk = true, revertOk = true, emptyOk = true, bloomOk = true;
  for (const pat of ['breakcore', 'basic', 'offbeat', 'sparse']) for (let s = 0; s < 6; s++) for (const I of [2, 3, 4, 5]) {
    const r = G({ pattern: pat, seed: 's' + s, intensity: I, n: 2 });
    for (const c of r.candidates) {
      if (c.ops.some((o) => o.what === 'SetFilter' && o.params.disableOthers !== false)) opsOk = false;
      if (c.ops.some((o) => o.what === 'Bloom' || o.what === 'CustomBackground' || o.what === 'ColorTrack')) bloomOk = false;
      const tiles = c.ops.filter((o) => o.what === 'ScreenTile'), fr = c.ops.filter((o) => o.what === 'SetFrameRate');
      if (tiles.filter((o) => o.params.tile[0] === 1 && o.params.tile[1] === 1).length * 2 !== tiles.length) revertOk = false;
      if (fr.filter((o) => o.params.enabled === false).length * 2 !== fr.length) revertOk = false;
      if (tiles.length && JSON.stringify(tiles[tiles.length - 1].params.tile) !== '[1,1]') revertOk = false;
      const filt = c.ops.filter((o) => o.what === 'SetFilter');
      if (filt.filter((o) => o.params.enabled).length !== filt.filter((o) => !o.params.enabled).length) revertOk = false;
      for (const o of c.ops) for (const v of Object.values(o.params)) if (v === '' || v == null || (typeof v === 'number' && !isFinite(v))) emptyOk = false;
      if (c.ops.some((o) => o.beat < 0 || o.beat > 32.001)) opsOk = false;
    }
  }
  ok(opsOk, 'accent SetFilter ops: disableOthers false on and off (base look filters stay), all ops inside [from, to]');
  ok(bloomOk, 'no Bloom / CustomBackground / ColorTrack accents without --looks (the base look owns them)');
  ok(revertOk, 'every ScreenTile → [1,1], SetFrameRate → enabled false, every accent filter on has an off');
  ok(emptyOk, 'no empty / null / NaN param values');

  // ---- safety: ≤ 3 flashes per second, run cap, Flash opacity cap
  const flood = { name: 'flood', items: [{ kind: 'flash' as const, period: 0.5, len: 0.25 }, { kind: 'invert' as const, period: 1, pos: 'half' as const, len: 0.25 }] };
  let rateOk = true, capSeen = false, opOk = true, runOk = true;
  for (const bpm of [120, 180, 240, 300]) for (let s = 0; s < 4; s++) {
    const r = G({ pattern: flood, bpm, seed: 'f' + s, intensity: 5, n: 1 });
    const c = r.candidates[0], ts = secs(c.ops, bpm, isFlashy);
    if (maxPerWindow(ts) > 3 || c.safety.maxPerSec > 3) rateOk = false;
    if (c.safety.capped.some((x) => x.rule === 'flashPerSec')) capSeen = true;
    if (c.ops.some((o) => o.what === 'Flash' && o.params.startOpacity > 60)) opOk = false;
    // run = the same accent on consecutive beats (gap ≤ 1 beat), per kind (accent-stats safety.maxConsecutive)
    for (const kind of ['Flash', 'Invert']) {
      const bs = c.ops.filter((o) => isFlashy(o) && (kind === 'Flash' ? o.what === 'Flash' : o.what === 'SetFilter' && o.params.enabled)).map((o) => o.beat).sort((a, b) => a - b);
      let run = 1, best = bs.length ? 1 : 0;
      for (let i = 1; i < bs.length; i++) { run = bs[i] - bs[i - 1] <= 1 + 1e-9 ? run + 1 : 1; best = Math.max(best, run); }
      if (best > r.safetyRules.maxRun) runOk = false;
    }
  }
  ok(rateOk && capSeen, 'flood pattern (Flash every ½ beat + Invert every beat) at 120~300 BPM: every 1-second window ≤ 3 flashes, capped recorded');
  ok(runOk, 'the same accent on consecutive beats (gap ≤ 1 beat) ≤ maxRun (accent-stats safety.maxConsecutive 4)');
  // regression (looks-preview4 I5): at 270 BPM a Flash every 2 beats (0.44 s) is ≤ 3 per second and not "the same accent every beat"
  // — the old "gap ≤ 1 s" run rule chained the whole section and left at most 4 flashes, so intensity 5 flashed less than 3·4
  const fast2 = G({ pattern: { name: 'f2', items: [{ kind: 'flash' as const, period: 2, len: 0.5 }] }, bpm: 270, from: 0, to: 20, intensity: 5, n: 1 }).candidates[0];
  ok(fast2.ops.filter((o) => o.what === 'Flash').length === 10 && fast2.safety.maxPerSec <= 3, 'Flash every 2 beats at 270 BPM over 20 beats: all 10 kept (≤ 3 per second)');
  ok(maxPerWindow([0, 0.005, 0.5, 0.9]) === 3, 'flashes in the same frame (< 1/60 s) count once');
  ok(opOk && G({ pattern: 'breakcore', intensity: 5, n: 4 }).candidates.every((c) => c.ops.every((o) => o.what !== 'Flash' || o.params.startOpacity <= 60)), 'Flash startOpacity ≤ min(DB p90, fixed 60) = 60 at intensity 5');
  const ns = G({ pattern: flood, bpm: 240, intensity: 5, n: 1, safety: false }).candidates[0];
  ok(!ns.safety.on && maxPerWindow(secs(ns.ops, 240, isFlashy)) > 3 && ns.safety.warnings.some((w) => /no-safety/.test(w)), '--no-safety: caps off, violations reported as warnings');
  const pitched = G({ pattern: flood, bpm: 120, pitch: 200, intensity: 5, n: 1 }).candidates[0];
  ok(maxPerWindow(secs(pitched.ops, 240, isFlashy)) <= 3, 'pitch 200%: seconds use the real playback speed');

  // ---- risk windows (streak / off-screen): step down, view-blocking accents removed
  const risk = [{ from: 8, to: 16, reason: '연타 12타' }];
  let riskOk = true, downOk = true;
  for (let s = 0; s < 8; s++) {
    const r = G({ pattern: 'breakcore', intensity: 4, seed: 'r' + s, risk, n: 2 });
    for (const c of r.candidates) {
      const inW = c.ops.filter((o) => o.beat >= 8 && o.beat <= 16);
      if (inW.some((o) => (o.what === 'SetFilter' && o.params.filter === 'Invert') || (o.what === 'ScreenTile' && !(o.params.tile[0] === 1 && o.params.tile[1] === 1)) || o.what === 'HallOfMirrors' || (o.what === 'Flash' && o.params.startOpacity >= SAFETY.flashBig))) riskOk = false;
      const d = c.safety.downgraded[0];
      if (!d || d.intensityFrom !== 4 || d.intensityTo !== 3 || d.from !== 8 || d.to !== 16 || !/연타/.test(d.reason)) downOk = false;
      const kin = c.ops.find((o) => o.what === 'zoomPulse' && o.beat === 9), kout = c.ops.find((o) => o.what === 'zoomPulse' && o.beat === 1);
      if (kin && kout && kin.params.from < kout.params.from) downOk = false;   // weaker kick inside (from closer to `to`)
    }
  }
  ok(riskOk, 'risk window: no Invert · big Flash · ScreenTile · HoM inside');
  ok(downOk, 'risk window: downgraded {from 8, to 16, reason, intensity 4 → 3}, camera kick not stronger inside');
  ok(JSON.stringify(mergeRisk([{ from: 4, to: 6, reason: 'a' }, { from: 5, to: 8, reason: 'b' }, { from: 10, to: 11, reason: 'a' }])) === JSON.stringify([{ from: 4, to: 8, reason: 'a · b' }, { from: 10, to: 11, reason: 'a' }]), 'mergeRisk: overlapping windows merged');

  // ---- look swap: [0] = base, last swap returns to base, accents avoid look filters
  const lstats = loadStats(LFIX);
  const lr = generateLooks({ stats: lstats, n: 4, seed: 3, mode: 'explore', group: 'none', diverse: false, at: 0 });
  const looks = lr.candidates;
  const sw = G({ pattern: 'breakcore', intensity: 4, looks, n: 3, feels: ['glitch'] });
  let swOk = true, avoidOk = true;
  const lookF = new Set(looks.flatMap((l) => l.filters.map((f) => f.filter)));
  for (const c of sw.candidates) {
    const it = c.pattern.items.find((x) => x.kind === 'lookSwap');
    if (!it || it.period !== 4) swOk = false;
    const swaps = c.ops.filter((o) => o.what === 'SetFilter' && o.params.disableOthers === true);
    if (!swaps.length || swaps.some((o) => o.beat % 4 !== 0 || o.beat === 0)) swOk = false;
    const lastB = Math.max(...swaps.map((o) => o.beat));
    if (swaps.find((o) => o.beat === lastB)!.params.filter !== looks[0].filters[0].filter) swOk = false;
    if (looks.some((l) => l.background) && !c.settingsOps?.length) swOk = false;
    const acc = c.ops.filter((o) => o.what === 'SetFilter' && o.params.disableOthers === false && c.pattern.items.some((x) => (x.kind === 'filter' && x.what === o.params.filter)));
    if (acc.some((o) => lookF.has(o.params.filter))) avoidOk = false;
    // swap ops come before accent ops on the same beat
    const firstAt = (b: number) => c.ops.findIndex((o) => o.beat === b);
    for (const s of swaps) if (c.ops[firstAt(s.beat)].what !== 'SetFilter' || c.ops[firstAt(s.beat)].params.disableOthers !== true) swOk = false;
  }
  ok(swOk, 'look swap every 4 beats (not at from), last swap back to the base look, swap ops first on their beat, settingsOps with a background');
  ok(avoidOk, 'accent filters never use a filter of the looks');

  // ---- CLI
  const c1 = J('accents', ...STATS, '--seed', 'q', '--pattern', 'breakcore', '--intensity', '4', '--bpm', '200', '--feel', '글리치');
  ok(c1.ok && c1.candidates.length === 4 && c1.candidates.every((c: any) => c.feel[0] === 'glitch' && c.intensity === 4 && Array.isArray(c.ops) && c.safety && c.basis), 'vfx accents --json: 4 candidates {index, seed, feel, intensity, pattern, ops, safety, basis}');
  ok(JSON.stringify(J('accents', ...STATS, '--seed', 'q', '--pattern', 'breakcore', '--intensity', '4', '--bpm', '200', '--feel', '글리치')) === JSON.stringify(c1), 'vfx accents: same command → same output');
  const bad = J('accents', ...STATS, '--feel', '이상한말');
  ok(!bad.ok && /느낌/.test(bad.error), 'unknown feel → error');
  ok(!J('accents', ...STATS, '--intensity', '7').ok && !J('accents', ...STATS, '--pattern', 'nope').ok, '--intensity 7 / unknown pattern → error');
  const md = run('accents', ...STATS, '--seed', 'q', '--md');
  ok(md.status === 0 && /\| index \| 느낌/.test(md.stdout), '--md table');
  const txt = run('accents', ...STATS, '--seed', 'q', '--pattern', 'breakcore', '--bpm', '200');
  ok(txt.status === 0 && /안전: 켬/.test(txt.stdout), 'text output with the safety line');
  const nos = J('accents', ...STATS, '--seed', 'q', '--pattern', 'breakcore', '--bpm', '200', '--no-safety');
  ok(nos.ok && /no-safety/.test(nos.notes[0]), '--no-safety warns in notes');
  const pf2 = path.join(TMP, 'pat.json');
  fs.writeFileSync(pf2, JSON.stringify({ name: 'mine', items: [{ kind: 'filter', what: 'Pixelate', period: 2, pos: 'half', len: 0.25 }, { kind: 'camera', period: 1 }] }));
  const cp = J('accents', ...STATS, '--seed', 'q', '--pattern', pf2, '--n', '1');
  ok(cp.ok && cp.pattern === 'mine' && cp.candidates[0].ops.filter((o: any) => o.what === 'SetFilter' && o.params.filter === 'Pixelate').length === 16, 'custom pattern JSON: Pixelate every 2 beats on half (8 on + 8 off)');
  const lf = path.join(TMP, 'looks.json');
  fs.writeFileSync(lf, JSON.stringify(J('looks', '--stats', LFIX, '--lib', path.join(TMP, 'nolib'), '--n', '3', '--seed', '9', '--mode', 'explore', '--group', 'none', '--no-diverse')));
  const cl = J('accents', ...STATS, '--seed', 'q', '--pattern', 'breakcore', '--looks', lf, '--n', '2', '--bpm', '170');
  ok(cl.ok && cl.candidates.every((c: any) => c.pattern.items.some((x: any) => x.kind === 'lookSwap')), '--looks <vfx looks --json>: look swap items');

  // ---- --level: risk windows from chart_profile (a 700 BPM straight track = one long streak), batch dry run
  const fast = path.join(TMP, 'fast', 'level.adofai');
  ok(J('new', fast, '--floors', '80', '--bpm', '700').ok !== false && fs.existsSync(fast), 'vfx new: 700 BPM level (gaps ≈ 86 ms = streak)');
  const fl1 = J('accents', ...STATS, '--level', fast, '--seed', 'L', '--pattern', 'breakcore', '--intensity', '4', '--from', '0', '--to', '32', '--n', '2');
  ok(fl1.ok && fl1.safetyRules.riskWindows.length > 0 && fl1.candidates.every((c: any) => c.safety.downgraded.length > 0 && !c.ops.some((o: any) => o.what === 'ScreenTile' && o.params.tile[0] !== 1) && !c.ops.some((o: any) => o.what === 'SetFilter' && o.params.filter === 'Invert')), '--level: streak window → downgraded, no ScreenTile / Invert');
  ok(fl1.bpm === 700, '--level: BPM from the level');

  // ---- looks --feel / --intensity / --level (cli/looks.ts feelIntensity → generateLooks filterWeights · strength)
  {
    const LK = ['looks', '--stats', LFIX, '--lib', path.join(TMP, 'nolib'), '--intensity-stats', IFIX, '--mode', 'explore', '--n', '4', '--seed', 'fi'];
    // --base classic: 바닥 룩 기본 deco(강도 2 를 채움) 대신 예전 기본으로 고정 — "강도 안 줌 = 강도 필드 없음"을 보는 테스트
    const base = J('looks', '--stats', LFIX, '--lib', path.join(TMP, 'nolib'), '--mode', 'explore', '--n', '4', '--seed', 'fi', '--base', 'classic');
    const same = J('looks', '--stats', LFIX, '--lib', path.join(TMP, 'nolib'), '--mode', 'explore', '--n', '4', '--seed', 'fi', '--scope', 'all', '--base', 'classic');
    ok(base.ok && JSON.stringify(base.candidates) === JSON.stringify(same.candidates) && base.feel === undefined && base.intensity === undefined, 'looks without --feel/--intensity: unchanged output (no feel / intensity fields)');
    const lo = J(...LK, '--intensity', '1', '--group', 'none', '--no-diverse'), hi = J(...LK, '--intensity', '5', '--group', 'none', '--no-diverse');
    ok(lo.ok && hi.ok && lo.intensity.level === 1 && hi.intensity.level === 5 && lo.intensity.filterPct[1] < hi.intensity.filterPct[1], 'looks --intensity 1 / 5: intensity.level and a higher filter percentile window at 5');
    // same seed + same draws: candidate i has the same filters, only the strength moves up
    let up = 0, dn = 0, pairs = 0;
    lo.candidates.forEach((c: any, i: number) => { const h = hi.candidates[i]; if (!h || c.filters.map((f: any) => f.filter).join() !== h.filters.map((f: any) => f.filter).join()) return; pairs++; c.filters.forEach((f: any, j: number) => { if (h.filters[j].intensity > f.intensity) up++; else if (h.filters[j].intensity < f.intensity) dn++; }); });
    ok(pairs >= 2 && up > 0 && dn === 0, `looks --intensity: same seed keeps the filter sets, intensity 5 never weaker than 1 (${pairs} pairs, ${up} stronger)`);
    ok(hi.notes.some((x: string) => /강도 5: 필터 세기 분위/.test(x)) && hi.candidates.every((c: any) => c.basis.intensity.every((t: string) => /강도 5/.test(t))), 'looks --intensity: notes and basis.intensity name the level');
    const fg = J(...LK, '--feel', '글리치');
    const fgw = feelToLookOptions(IS, ['glitch']);
    ok(fg.ok && fg.feel[0] === 'glitch' && fg.notes.some((x: string) => /느낌 → 묶음/.test(x)) && Object.keys(fgw.filterWeights).length > 0, 'looks --feel 글리치: feel + group note + filter weights');
    const cleanAvoid = (IS.feels as any)?.clean?.avoidFilters ?? [];
    const fc = J(...LK, '--feel', 'clean', '--group', 'none', '--n', '8');
    ok(fc.ok && (!cleanAvoid.length || fc.candidates.every((c: any) => !c.filters.some((f: any) => cleanAvoid.includes(f.filter)))), 'looks --feel clean: avoidFilters of the feel are never drawn');
    ok(!J(...LK, '--feel', '이상한말').ok && !J(...LK, '--intensity', '9').ok && !J(...LK, '--scope', 'x', '--intensity', '3').ok, 'looks: unknown feel / --intensity 9 / bad --scope → error');
    // the streak window steps the whole look down one level and turns HallOfMirrors off
    const fk = J(...LK, '--level', fast, '--at', '0', '--until', '32', '--intensity', '4', '--hom-prob', '1');
    ok(fk.ok && fk.intensity.level === 3 && fk.intensity.requested === 4 && fk.safety.downgraded[0]?.intensityFrom === 4 && fk.safety.downgraded[0]?.intensityTo === 3 && fk.candidates.every((c: any) => !c.hom && !c.ops.some((o: any) => o.what === 'HallOfMirrors' && o.params.enabled)), 'looks --level (streak): intensity 4 → 3, safety.downgraded, no HallOfMirrors even with --hom-prob 1');
    const slow = path.join(TMP, 'slow', 'level.adofai'); J('new', slow, '--floors', '40', '--bpm', '120');
    const nk = J(...LK, '--level', slow, '--at', '0', '--until', '16', '--intensity', '4');
    ok(nk.ok && nk.intensity.level === 4 && nk.safety.downgraded.length === 0, 'looks --level (no streak): intensity unchanged');
    const ms = run(...LK, '--level', path.join(TMP, 'none.adofai'), '--intensity', '3');
    ok(ms.status === 2 && /레벨 파일이 없습니다/.test(ms.stderr), 'looks --level missing file → exit 2 with the message');
    // the feel → group mapping
    const g1 = feelLookGroups(IS, ['pop']), g2 = feelLookGroups(IS, ['glitch', 'pop']);
    ok((g1.group != null || g1.mix != null) && (g2.group != null || g2.mix != null), 'feelLookGroups: a group or a mix for pop / glitch+pop');
    // core: strength with no filterWeights keeps the same draws (filter sets) as plain generateLooks
    const p0 = generateLooks({ stats: lstats, n: 6, seed: 'st', mode: 'explore', group: 'none', diverse: false });
    const p1 = generateLooks({ stats: lstats, n: 6, seed: 'st', mode: 'explore', group: 'none', diverse: false, strength: { level: 5, intensityPct: [60, 90] } });
    ok(p0.candidates.map((c) => c.filters.map((f) => f.filter).join('+')).join() === p1.candidates.map((c) => c.filters.map((f) => f.filter).join('+')).join(), 'generateLooks strength: same filter sets as without (only strengths move)');
    const p2 = generateLooks({ stats: lstats, n: 6, seed: 'st', mode: 'explore', group: 'none', diverse: false, filterWeights: Object.fromEntries(lstats.longFilters.slice(0, 1).map((f: string) => [f, 0])) });
    ok(p2.candidates.every((c) => !c.filters.some((f) => f.filter === lstats.longFilters[0])), `generateLooks filterWeights 0: ${lstats.longFilters[0]} never drawn`);
  }

  const lv = path.join(TMP, 'lvl', 'level.adofai');
  ok(J('new', lv, '--floors', '72', '--bpm', '120').ok !== false && fs.existsSync(lv), 'vfx new: 120 BPM test level');
  // a filter already in the level is left out of the accents (its off op would switch the level's filter off)
  const pre = path.join(TMP, 'pre.json');
  fs.writeFileSync(pre, JSON.stringify([{ op: 'add', beat: 0, what: 'SetFilter', params: { filter: 'Compression', enabled: true, intensity: 100, duration: 0, ease: 'Linear', disableOthers: false } }]));
  const lv2 = path.join(TMP, 'lvl2', 'level.adofai');
  J('new', lv2, '--floors', '72', '--bpm', '120'); J('batch', lv2, '@' + pre);
  const av = J('accents', ...STATS, '--level', lv2, '--seed', 'A', '--pattern', 'breakcore', '--n', '4');
  ok(av.ok && av.candidates.every((c: any) => !c.ops.some((o: any) => o.what === 'SetFilter' && o.params.filter === 'Compression')) && av.notes.some((x: string) => /Compression/.test(x)), '--level: a filter the level uses (Compression) is not used as an accent');

  let total = 0, bad2 = 0;
  const cand: any[] = [];
  for (const pat of ['breakcore', 'basic', 'offbeat', 'sparse']) for (const I of ['2', '3', '5']) {
    const r = J('accents', ...STATS, '--level', lv, '--seed', pat + I, '--pattern', pat, '--intensity', I, '--from', '8', '--to', '40', '--n', '2', '--feel', I === '5' ? 'aggressive,pop' : 'glitch');
    cand.push(...r.candidates);
  }
  cand.push(...cl.candidates);
  for (const c of cand) {
    const f = path.join(TMP, 'ops.json'); fs.writeFileSync(f, JSON.stringify([...c.ops, ...(c.settingsOps || [])]));
    const r = J('batch', lv, '@' + f, '--dry-run');
    total++;
    if (!r.ok || (r.validate?.newErrors?.length ?? 0) > 0 || r.failed) { bad2++; console.log('  batch:', JSON.stringify(r).slice(0, 500)); }
  }
  ok(total > 20 && bad2 === 0, `vfx batch --dry-run of ${total} candidates' ops (zoomPulse · kick · SetFilter · Flash · ShakeScreen · ScreenTile · SetFrameRate · look swaps): 0 failures / validation errors`);
  const r0 = J('batch', lv, '@' + path.join(TMP, 'ops.json'), '--dry-run');
  ok(r0.dryRun === true && r0.saved === false, 'dry run saved nothing');
} finally {
  fs.rmSync(TMP, { recursive: true, force: true });
}
console.log(fail ? `\n${fail} FAILED` : '\nall passed');
process.exit(fail ? 1 : 0);
