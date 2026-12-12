// Tests for look candidates (src/core/looks.ts) and `vfx looks` (cli/looks.ts), on the small fixed stats
// tests/fixtures/looks-stats.fixture.json (not the real src/data/looks-stats.json).
//   node editor/tests/looks.test.ts      (src: cli/vfx.ts)   VFX=dist node … (built dist/vfx.mjs)
// Temp folders: work/_looks_test/ (a `vfx new` level for the batch dry run, a library folder); removed at the end.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { generateLooks, riskCheck, allowed, hexHsv, normTag, pv, rng, hueRel, checkStats, statsGaps, mixQuotas, parseMix, minPairDistance, washoutParams, isDarkScreen, screenEstimate, lookOps, tameBloom, brightBloomOpts, WASHOUT, parseFilterCount, randomLevelOf, filterCountOf, levelPairs, unsafeLook, RARE_STRICT, DEFAULT_RANDOM_LEVELS } from '../src/core/looks.ts';
import { lookCheckPixels, LOOKCHECK } from '../cli/lookcheck.ts';
import { encodePng } from '../cli/png.ts';
import { loadLibrary, saveLook, loadStats } from '../cli/looks.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ED = path.resolve(HERE, '..'), STUDY = path.resolve(ED, '..');
const BIN = process.env.VFX === 'dist' ? path.join(ED, 'dist/vfx.mjs') : path.join(ED, 'cli/vfx.ts');
const FIX = path.join(HERE, 'fixtures', 'looks-stats.fixture.json');
const TMP = path.join(STUDY, 'work', '_looks_test');
let fail = 0;
const ok = (c: boolean, msg: string) => { console.log((c ? 'ok   ' : 'FAIL ') + msg); if (!c) fail++; };
const run = (...args: string[]) => spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8', maxBuffer: 1 << 26 });
const J = (...args: string[]) => { const r = run(...args, '--json'); try { return JSON.parse(r.stdout); } catch { throw new Error(`not JSON from ${args.join(' ')}: ${r.stdout}${r.stderr}`); } };

fs.rmSync(TMP, { recursive: true, force: true });
fs.mkdirSync(TMP, { recursive: true });
const LIB = path.join(TMP, 'lib');
try {
  const stats = loadStats(FIX);
  // the old path (no group, no diversity pick): candidate i never depends on n
  const S = (seed: any, extra: any = {}) => generateLooks({ stats, n: 8, seed, mode: 'explore', group: 'none', diverse: false, ...extra });

  // ---- determinism
  ok(JSON.stringify(S(42)) === JSON.stringify(S(42)), 'same seed + options -> same candidates');
  ok(JSON.stringify(S(42).candidates) !== JSON.stringify(S(43).candidates), 'different seed -> different candidates');
  ok(JSON.stringify(S(42, { n: 3 }).candidates) === JSON.stringify(S(42).candidates.slice(0, 3)), 'candidate i does not depend on n');
  const R1 = rng('x'), R2 = rng('x');
  ok([1, 2, 3].every(() => R1.next() === R2.next()), 'rng: same seed same sequence');

  // ---- constraints over many seeds
  let pairOk = true, distOk = true, colorOk = true, dupOk = true, opsOk = true, sizeOk = true, n = 0, whites = 0;
  const range = (v: number, p: any) => v >= Math.round(Math.min(pv(p, 25)!, pv(p, 75)!)) && v <= Math.round(Math.max(pv(p, 25)!, pv(p, 75)!));
  for (let s = 0; s < 40; s++) {
    const res = S('seed' + s, { role: (['drop', 'calm', 'build', 'any'] as const)[s % 4], point: s % 2 === 0, mood: s % 5 === 0 ? '몽환적' : undefined });
    const keys = new Set<string>();
    for (const c of res.candidates) {
      n++;
      const fs_ = c.filters.map((f) => f.filter);
      if (fs_.length < 2 || fs_.length > 3) sizeOk = false;
      if (!fs_.every((f) => stats.longFilters.includes(f)) || !allowed(stats, fs_)) pairOk = false;
      for (const f of c.filters) if (!range(f.intensity, stats.filters[f.filter].intensity)) distOk = false;
      const bd = stats.bloomWithFilter[fs_[0]] && stats.bloomWithFilter[fs_[0]].n >= 10 ? stats.bloomWithFilter[fs_[0]] : stats.bloomAll;
      if (!range(c.bloom.intensity, bd.intensity) || !range(c.bloom.threshold, bd.threshold)) distOk = false;
      if (c.bloom.color === 'ffffff') whites++;   // white Bloom: drawn with probability 1 − coloredShare
      else if (res.mood?.key !== '몽환적') {   // mood 몽환적 scales saturation down (기본 해석)
        const [, sa, va] = hexHsv(c.bloom.color);
        if (sa < pv(stats.bloomColor.sat, 25)! - 0.01 || sa > pv(stats.bloomColor.sat, 75)! + 0.01 || va < pv(stats.bloomColor.val, 25)! - 0.01 || va > pv(stats.bloomColor.val, 75)! + 0.01) colorOk = false;
      }
      const k = [...fs_].sort().join('+'); if (keys.has(k)) dupOk = false; keys.add(k);
      const tail = c.ops.slice(fs_.length + 1).map((o: any) => o.what).join(',');
      if (c.ops.slice(0, fs_.length).some((o: any) => o.what !== 'SetFilter') || c.ops[0].params.disableOthers !== true || c.ops.slice(1, fs_.length).some((o: any) => o.params.disableOthers !== false) || c.ops[fs_.length].what !== 'Bloom' || tail !== 'CustomBackground,ColorTrack' + (c.hom ? ',HallOfMirrors' : '')) opsOk = false;
      if (c.point && !c.point.event && (!stats.pointFilters.includes(c.point.filter!) || !range(c.point.intensity!, stats.pointIntensity[c.point.filter!]) || fs_.includes(c.point.filter!))) distOk = false;
    }
  }
  ok(sizeOk, `2~3 filters per look (${n} candidates)`);
  ok(pairOk, 'filters from longFilters, joined only by stats pairs (3 = all three pairs)');
  ok(distOk, 'filter / Bloom / point intensities inside p25~p75 (Bloom from bloomWithFilter n≥10, else bloomAll)');
  ok(colorOk, 'Bloom colour saturation / value inside bloomColor p25~p75');
  ok(whites > n * (1 - stats.bloomColor.coloredShare) * 0.6 && whites < n * (1 - stats.bloomColor.coloredShare) * 1.4, `white Bloom share near 1 − coloredShare (${whites}/${n})`);
  { const wide = { '25': 1000, '75': 114514 } as any; const st2 = { ...stats, filters: { ...stats.filters, Aberration: { ...stats.filters.Aberration, intensity: { '10': 100, ...wide, '90': 1e6 } } } }; let wOk = true, seen2 = 0; for (let s = 0; s < 30; s++) for (const c of generateLooks({ stats: st2, n: 8, seed: 'w' + s, mode: 'explore', group: 'none', diverse: false }).candidates) for (const f of c.filters) if (f.filter === 'Aberration') { seen2++; const v = f.intensity; if (v < 1000 || v > 114514 || (v >= 100 && String(v).replace(/0+$/, '').length > 2)) wOk = false; } ok(seen2 > 0 && wOk, `wide range (p75/p25 ≥ 4): inside p25~p75, 2 significant digits (${seen2} draws)`); }
  { // intensityGen (outlier-trimmed ranges) wins over filters[f].intensity / pointIntensity[f] when present
    const gen = { '10': 10, '25': 20, '50': 25, '75': 30, '90': 40 } as any;
    const st3: any = { ...stats, filters: Object.fromEntries(Object.entries(stats.filters).map(([k, v]) => [k, { ...v, intensityGen: gen }])), pointIntensityGen: Object.fromEntries(Object.keys(stats.pointIntensity).map((k) => [k, gen])) };
    let gOk = true, gN = 0, pN = 0, basisOk = true;
    for (let s = 0; s < 20; s++) for (const c of generateLooks({ stats: st3, n: 8, seed: 'ig' + s, mode: 'explore', point: true, group: 'none', diverse: false }).candidates) {
      for (const f of c.filters) { gN++; if (f.intensity < 20 || f.intensity > 30) gOk = false; }
      if (c.point && !c.point.event) { pN++; if (c.point.intensity! < 20 || c.point.intensity! > 30) gOk = false; if (!/pointIntensityGen/.test(c.basis.point)) basisOk = false; }
      if (!c.basis.intensity.every((x: string) => /intensityGen/.test(x))) basisOk = false;
    }
    ok(gOk && basisOk && gN > 0 && pN > 0, `intensityGen / pointIntensityGen used over intensity / pointIntensity (${gN} filters, ${pN} point filters)`);
  }
  { // values share formats (no topValues): "2x2" tile keys, "12" frame-rate keys are readable and drawn
    const pe2: any = { ScreenTile: { maps: 5, authors: 5, durBeats: { '25': 1, '75': 2 }, values: { tile: { '2x2': 0.6, '1x1': 0.4 } } }, SetFrameRate: { maps: 5, authors: 5, durBeats: { '25': 1, '75': 2 }, values: { '12': 1 } } };
    const st4: any = { ...stats, pointFilters: [], pointEvents: pe2 };
    const got = new Set<string>();
    for (let s = 0; s < 20; s++) for (const c of generateLooks({ stats: st4, n: 8, seed: 'vf' + s, mode: 'explore', point: true, group: 'none', diverse: false }).candidates) if (c.point?.event) got.add(c.point.event + ':' + JSON.stringify(c.point.params.tile ?? c.point.params.frameRate));
    ok(got.has('ScreenTile:[2,2]') && got.has('SetFrameRate:12') && ![...got].some((x) => x === 'ScreenTile:[1,1]'), `point event values from share keys (${[...got].join(' ')})`);
  }
  ok(dupOk, 'no two candidates with the same filter set');
  ok(opsOk, 'ops: SetFilter… (first disableOthers true, rest false) + Bloom + CustomBackground + ColorTrack (+ HallOfMirrors when hom)');
  // strict: a triple alone no longer allows a 3-set whose pair is missing (Fisheye-Grayscale is not a pair)
  ok(!allowed(stats, ['Aberration', 'Fisheye', 'Grayscale']) && !allowed(stats, ['Fisheye', 'Grayscale']), 'strict 3 filters: a triple alone is not enough (missing pair Fisheye-Grayscale)');
  const gray = Array.from({ length: 30 }, (_, s) => S('g' + s).candidates).flat().find((c) => c.filters[0].filter === 'Grayscale');
  ok(!!gray && /bloomAll/.test(gray.basis.bloom), 'main filter with bloomWithFilter n<10 uses bloomAll');
  // role weighting: drop picks drop-side filters (Aberration/Fisheye) as main more often than calm
  const mainShare = (role: any) => { let d = 0, t = 0; for (let s = 0; s < 60; s++) for (const c of S('r' + s, { role }).candidates) { t++; if (stats.filters[c.filters[0].filter].dropShare >= 0.5) d++; } return d / t; };
  ok(mainShare('drop') > mainShare('calm'), `role drop -> more drop-side main filters (${mainShare('drop').toFixed(2)} > ${mainShare('calm').toFixed(2)})`);
  const m = S(1, { mood: '몽환적' });
  ok(!!m.mood && /기본 해석/.test(m.mood.note), 'mood note says 기본 해석');

  // ---- conservative
  const cons0 = generateLooks({ stats, n: 4, seed: 5, mode: 'conservative', library: [] });
  ok(cons0.modeUsed === 'explore' && cons0.notes.some((x) => /비어 있어/.test(x)), 'conservative with an empty library falls back to explore and says so');
  const libLook = { tag: 'x', file: 'x-01.json', filters: [{ filter: 'Aberration', intensity: 55 }, { filter: 'Grain', intensity: 40 }], bloom: { intensity: 200, threshold: 10, color: '80a0ff' } };
  const cons = generateLooks({ stats, n: 3, seed: 5, mode: 'conservative', library: [libLook] });
  ok(cons.modeUsed === 'conservative' && cons.candidates.every((c) => c.filters.map((f) => f.filter).join() === 'Aberration,Grain'), 'conservative keeps the library filters (no swaps)');
  ok(cons.candidates.every((c) => c.filters.every((f, i) => Math.abs(f.intensity - libLook.filters[i].intensity) <= 25)), 'conservative nudges intensity a little');
  ok(cons.candidates.every((c) => c.background && c.track && c.basis.format && /옛 형식/.test(c.basis.format)), 'conservative: an old-format look (filters + Bloom) gets background / track derived');
  { const newLook = { ...libLook, file: 'n-01.json', baseColor: '80a0ff', background: { color: '102040' }, track: { color: 'ffd080', secondary: 'ffd080', style: 'Minimal', colorType: 'Single', rel: 'complement' as const }, hom: true };
    const cn = generateLooks({ stats, n: 3, seed: 6, mode: 'conservative', library: [newLook] });
    ok(cn.candidates.every((c) => c.hom === true && c.track!.style === 'Minimal' && Math.abs(hexHsv(c.background!.color)[2] - hexHsv('102040')[2]) <= 0.035 && Math.abs(hexHsv(c.background!.color)[0] - hexHsv('102040')[0]) < 3 && c.ops.some((o: any) => o.what === 'HallOfMirrors')), 'conservative: a new-format look keeps its background (value ±0.03) / track style / hom'); }
  { const lib2 = [libLook, { ...libLook, file: 'y-01.json', filters: [{ filter: 'Fisheye', intensity: 50 }, { filter: 'Grayscale', intensity: 100 }] }]; const C = (n: number) => JSON.stringify(generateLooks({ stats, n, seed: 7, mode: 'conservative', library: lib2 }).candidates.slice(0, 2).map((c) => [c.from, c.filters, c.bloom])); ok(C(2) === C(8), 'conservative: candidate i does not depend on n (library shorter than n)'); }

  // ---- risk
  const hot = riskCheck({ filters: [{ filter: 'Neon', intensity: 100 }, { filter: 'Aberration', intensity: 50 }], bloom: { intensity: 600, threshold: 0, color: 'ffffff' } });
  ok(hot.level === 'high' && hot.reasons.some((r) => r.rule === 'whiteout' && r.estimated), 'riskCheck: strong low-threshold Bloom + brightening filter = high whiteout (estimated)');
  const dark = riskCheck({ filters: [{ filter: 'HexagonBlack', intensity: 100 }, { filter: 'EdgeBlackLine', intensity: 100 }], bloom: { intensity: 150, threshold: 20, color: 'ffffff' } });
  ok(dark.reasons.some((r) => r.rule === 'dark'), 'riskCheck: stacked darkening filters');
  ok(riskCheck({ filters: [{ filter: 'Aberration', intensity: 50 }, { filter: 'Grain', intensity: 40 }], bloom: { intensity: 150, threshold: 20, color: 'ff8040' } }).level === 'ok', 'riskCheck: ordinary look ok');

  // ---- colour derivation (contract extension: background · trackColor · derive)
  {
    const d = stats.derive!, bg = stats.background!, tr = stats.trackColor!;
    let n2 = 0, bgValOk = true, bgHueOk = true, trOk = true, trSVOk = true, styleOk = true;
    const rel: Record<string, number> = { same: 0, complement: 0, neutral: 0 }; const styleN: Record<string, number> = {};
    for (let s = 0; s < 60; s++) for (const c of S('d' + s).candidates) {
      n2++;
      const [bh, bs, bv] = hexHsv(c.background!.color);
      if (bv > d.bgValMax! + 0.005 || bv < d.bgValRange![0] - 0.005 || bv > d.bgValRange![1] + 0.005) bgValOk = false;
      const base = c.baseColor!;
      if (bs >= 0.15 && hexHsv(base)[1] >= 0.15 && hueRel(c.background!.color, base) !== 'same') bgHueOk = false;
      const t = c.track!;
      rel[t.rel!]++;
      const got = hueRel(t.color, base);
      if (got !== t.rel) trOk = false;   // same ≤ 30°, complement 150~210°, neutral = achromatic track
      const [, ts, tv] = hexHsv(t.color);
      if (tv < d.trackValRange![0] - 0.01 || tv > d.trackValRange![1] + 0.01 || (t.rel !== 'neutral' && (ts < Math.max(0.15, d.trackSatRange![0]) - 0.01 || ts > d.trackSatRange![1] + 0.01))) trSVOk = false;
      if (!c.bloom.color.startsWith('ffffff') && bs > 0 && (bs < d.bgSatRange![0] - (0.01 + 1 / (bv * 255)) || bs > d.bgSatRange![1] + (0.01 + 1 / (bv * 255)))) bgValOk = false;   // coloured Bloom: background sat in bgSatRange (always coloured with derive); tolerance = 8-bit rounding of a dark colour
      if (bs < 0.001 && c.bloom.color !== 'ffffff') bgValOk = false;
      void tr;
      styleN[t.style] = (styleN[t.style] || 0) + 1;
      if (!(t.style in tr.styleShare) || t.colorType !== 'Single' || !t.secondary) styleOk = false;   // fixture: trackStyle drawn from styleShare, colorTypeShare top Single
      if (c.bloom.color !== 'ffffff' && c.bloom.color !== base) bgHueOk = false;   // coloured Bloom = base colour
      void bh; void bg;
    }
    ok(bgValOk, `background value inside derive.bgValRange and ≤ bgValMax, sat inside bgSatRange, always coloured with derive (${n2} candidates)`);
    ok(bgHueOk, 'Bloom = base colour; coloured background keeps the base hue (same)');
    ok(trOk, 'track hue relation to the base matches its rel (same ≤ 30°, complement 150~210°, neutral achromatic)');
    ok(trSVOk, 'track sat / val inside derive.trackSatRange / trackValRange (same/complement sat ≥ 0.15)');
    ok(styleOk, 'track op: trackStyle from styleShare, trackColorType = top share, secondary filled');
    ok(Object.entries(tr.styleShare).every(([k, w]) => Math.abs((styleN[k] || 0) / n2 - w) < 0.08), `trackStyle shares near styleShare (${JSON.stringify(styleN)})`);
    const tot = rel.same + rel.complement + rel.neutral, tr2 = d.trackRel!;
    ok(Math.abs(rel.same / tot - tr2.same) < 0.08 && Math.abs(rel.complement / tot - tr2.complement) < 0.08 && Math.abs(rel.neutral / tot - tr2.neutral) < 0.08, `track relation shares near derive.trackRel (${(rel.same / tot).toFixed(2)}/${(rel.complement / tot).toFixed(2)}/${(rel.neutral / tot).toFixed(2)})`);
    // without derive: bg value from background.val p25~p75, trackRel from trackColor.hueRelToBloom
    const { derive: _d, ...noDerive } = stats as any;
    const nd = generateLooks({ stats: noDerive, n: 8, seed: 'nd', mode: 'explore', group: 'none', diverse: false });
    ok(nd.notes.some((x) => /derive 가 없어/.test(x)) && nd.candidates.every((c) => { const v = hexHsv(c.background!.color)[2]; return v >= pv(bg.val, 25)! - 0.005 && v <= pv(bg.val, 75)! + 0.005; }), 'no derive: warning, background value from background.val p25~p75');
    // old stats (no extension): no background / track / HoM ops, warnings, no made-up defaults
    const { background: _b, trackColor: _t, hallOfMirrors: _h, pointEvents: _p, derive: _dd, ...oldS } = stats as any;
    const old = generateLooks({ stats: oldS, n: 4, seed: 'old', mode: 'explore', point: true, group: 'none', diverse: false });
    ok(old.candidates.every((c) => !c.background && !c.track && !c.hom && c.ops.every((o: any) => o.what === 'SetFilter' || o.what === 'Bloom')) && ['background', 'trackColor', 'hallOfMirrors', 'pointEvents'].every((k) => old.notes.some((x) => x.startsWith('경고') && x.includes(k))), 'stats without the extension: no bg/track/HoM ops, a 경고 note per missing field');
    ok(statsGaps(stats).length === 0, 'statsGaps: fixture has every extension field');
    ok(checkStats({ ...stats, background: { val: {} } }).some((x) => /background\.val/.test(x)) && checkStats({ ...stats, derive: { bgValRange: [0.5] } }).some((x) => /bgValRange/.test(x)) && checkStats({ ...stats, hallOfMirrors: { probSuggested: 2 } }).length > 0, 'checkStats: a present but malformed extension field is an error');
  }
  // ---- HallOfMirrors probability, --until off ops
  {
    let on = 0, tot = 0;
    for (let s = 0; s < 80; s++) for (const c of S('h' + s).candidates) { tot++; if (c.hom) on++; }
    const p = stats.hallOfMirrors!.probSuggested;
    ok(Math.abs(on / tot - p) < 0.06, `HoM share near hallOfMirrors.probSuggested ${p} (${on}/${tot})`);
    const all = S('h1', { homProb: 1 }).candidates, none = S('h1', { homProb: 0 }).candidates;
    ok(all.every((c) => c.hom && c.ops.some((o: any) => o.what === 'HallOfMirrors' && o.params.enabled === true)) && none.every((c) => !c.hom && !c.ops.some((o: any) => o.what === 'HallOfMirrors')), 'homProb 1 / 0 overrides the stats');
    ok(JSON.stringify(all.map((c) => [c.filters, c.bloom, c.background, c.track])) === JSON.stringify(none.map((c) => [c.filters, c.bloom, c.background, c.track])), 'homProb does not shift the other draws');
    const u = generateLooks({ stats, n: 6, seed: 'u', mode: 'explore', at: 16, until: 48, homProb: 1, group: 'none', diverse: false });
    const uOk = u.candidates.every((c) => {
      const off = c.ops.filter((o: any) => o.beat === 48);
      return off.some((o: any) => o.what === 'HallOfMirrors' && o.params.enabled === false) && off.some((o: any) => o.what === 'Bloom' && o.params.enabled === false)
        && c.filters.every((f) => off.some((o: any) => o.what === 'SetFilter' && o.params.filter === f.filter && o.params.enabled === false && o.params.disableOthers === false))
        && !off.some((o: any) => o.what === 'CustomBackground' || o.what === 'ColorTrack') && c.ops.filter((o: any) => o.beat === 16).length === c.filters.length + 4;
    });
    ok(uOk, 'until: HoM off, each look filter off (disableOthers false), Bloom off at that beat; bg/track not undone');
    ok(u.notes.some((x) => /다음 구간에서 바꿀 것/.test(x)), 'until: notes say bg/track colours change in the next section');
    const u0 = generateLooks({ stats, n: 6, seed: 'u', mode: 'explore', at: 16, homProb: 1, group: 'none', diverse: false });
    ok(JSON.stringify(u0.candidates.map((c) => [c.filters, c.bloom, c.track])) === JSON.stringify(u.candidates.map((c) => [c.filters, c.bloom, c.track])), 'until does not change the drawn look');
    let threw = false; try { generateLooks({ stats, n: 1, seed: 1, at: 16, until: 8 }); } catch { threw = true; }
    ok(threw, 'until ≤ at is an error');
  }
  // ---- point events (ScreenTile · SetFrameRate · ScreenScroll)
  {
    const seenE: Record<string, number> = {};
    let revOk = true, durOk = true, valOk = true; const seenTile = new Set<string>();
    for (let s = 0; s < 40; s++) for (const c of S('p' + s, { point: true, role: 'drop' }).candidates) {
      const p = c.point; if (!p?.event) continue;
      seenE[p.event] = (seenE[p.event] || 0) + 1;
      const st = stats.pointEvents![p.event]!;
      const db = st.durBeatsShort ?? st.durBeats;
      if (p.beats < Math.max(0.25, Math.floor(pv(db, 25)! * 4) / 4) || p.beats > Math.ceil(pv(db, 75)! * 4) / 4 || (p.beats * 4) % 1) durOk = false;
      const [on, off] = c.pointOps!;
      if (on.what !== p.event || off.what !== p.event || Math.abs(off.beat - on.beat - p.beats) > 1e-9) revOk = false;
      if (p.event === 'ScreenTile') { seenTile.add(on.params.tile.join('x')); if (JSON.stringify(off.params.tile) !== '[1,1]' || !['-1x-1', '2x2', '0.5x1'].includes(on.params.tile.join('x'))) valOk = false; }
      if (p.event === 'SetFrameRate') { if (off.params.enabled !== false || on.params.enabled !== true || on.params.frameRate < 8 || on.params.frameRate > 15) valOk = false; }
      if (p.event === 'ScreenScroll') { if (JSON.stringify(off.params.scroll) !== '[0,0]' || on.params.scroll.some((x: number) => !Number.isInteger(x)) || (on.params.scroll[0] === 0 && on.params.scroll[1] === 0)) valOk = false; }
    }
    ok(['ScreenTile', 'SetFrameRate', 'ScreenScroll'].every((e) => seenE[e] > 0), `--point draws point events too (${JSON.stringify(seenE)})`);
    ok(revOk, 'point event ops: on at the beat, back to the default state after beats (ScreenTile 1x1, SetFrameRate off, ScreenScroll 0,0)');
    ok(durOk, 'point event length inside durBeatsShort (else durBeats) p25~p75, 0.25-beat steps');
    ok(valOk && seenTile.has('-1x-1') && !seenTile.has('1x1'), `point event values: ScreenTile from topValues (1x1 skipped: ${[...seenTile].join(' ')}), SetFrameRate frameRate p25~p75, ScreenScroll x/y p25~p75`);
    ok(!S('p0').candidates.some((c) => c.point), 'no --point -> no point');
  }
  // ---- risk: bright background, small track/background value difference
  {
    const base = { filters: [{ filter: 'Aberration', intensity: 50 }, { filter: 'Grain', intensity: 40 }], bloom: { intensity: 150, threshold: 20, color: 'ff8040' } };
    const br = riskCheck({ ...base, background: { color: 'c0a0a0' }, track: { color: 'ffffff', secondary: 'ffffff', style: 'Neon', colorType: 'Single' } }, { bgValMax: 0.3 });
    ok(br.reasons.some((r) => r.rule === 'bgBright' && r.estimated) && br.reasons.some((r) => r.rule === 'trackContrast'), 'riskCheck: bright background + small value difference (estimated)');
    ok(riskCheck({ ...base, background: { color: '101418' }, track: { color: 'f0e0ff', secondary: 'f0e0ff', style: 'Neon', colorType: 'Single' } }, { bgValMax: 0.3 }).level === 'ok', 'riskCheck: dark background + bright track ok');
  }

  // ---- groups (묶음: pastel · flat · odd · dark), mix, diversity, strict 3 filters, washout, settingsOps
  {
    const G: any = (stats as any).groups;
    const inR = (v: number, r: number[], tol = 0.012) => v >= r[0] - tol && v <= r[1] + tol;
    const GS = (g: string, seed: any, extra: any = {}) => generateLooks({ stats, n: 8, seed, mode: 'explore', group: g, diverse: false, ...extra });
    // pastel: bg / Bloom / filter ranges from groups.pastel, track darker than the background by ≥ 0.35 (대비 규칙)
    let pOk = true, pN = 0, pTr = true, pInt = true, pHom = true;
    for (let sd = 0; sd < 20; sd++) for (const c of GS('pastel', 'gp' + sd).candidates) {
      pN++;
      const [, bs, bv] = hexHsv(c.background!.color);
      if (c.group !== 'pastel' || !inR(bv, G.pastel.bg.val) || !inR(bs, G.pastel.bg.sat, 0.02) || (c.basis.bloomBright ? !(c.bloom.off || (c.bloom.intensity <= 40 && c.bloom.threshold >= 19 && c.bloom.threshold <= G.pastel.bloom.threshold[1])) : (!inR(c.bloom.intensity, G.pastel.bloom.intensity, 0) || !inR(c.bloom.threshold, G.pastel.bloom.threshold, 0)))) pOk = false;   // bright background: Bloom tamed (tameBloom)
      if (!c.filters.every((f) => G.pastel.filters.includes(f.filter))) pOk = false;
      for (const f of c.filters) { const r = G.pastel.filterIntensity[f.filter]; if (r && !inR(f.intensity, r, 0)) pInt = false; }
      const tv = hexHsv(c.track!.color)[2]; if (bv - tv < 0.35 - 0.01) pTr = false;
      if (c.hom) pHom = false;
    }
    ok(pOk && pN > 0, `group pastel: background val/sat, Bloom intensity/threshold, filters inside groups.pastel (${pN} candidates)`);
    ok(pInt, 'group pastel: groups.pastel.filterIntensity ranges used per filter');
    ok(pTr, 'group pastel: track at least 0.35 darker than the bright background (contrast rule)');
    ok(pHom, 'group pastel: no HallOfMirrors (noHom, 기본 해석)');
    // flat: avoid list respected, Bloom low, bg range, near-black track
    let fOk = true, fN = 0;
    for (let sd = 0; sd < 20; sd++) for (const c of GS('flat', 'gf' + sd).candidates) {
      fN++;
      if (c.filters.some((f) => f.filter === 'GaussianBlur') || !inR(c.bloom.intensity, G.flat.bloom.intensity, 0) || !inR(hexHsv(c.background!.color)[2], G.flat.bg.val) || hexHsv(c.track!.color)[2] > 0.2 + 0.01) fOk = false;
    }
    ok(fOk && fN > 0, `group flat: avoid (GaussianBlur) never drawn, Bloom ≤ groups range, bg range, dark track (${fN})`);
    // odd: point filters held long with basis, 1 filter + Bloom when no pair inside the group, track null → derive
    let single = 0, lp = 0, oOk = true, oTr = true;
    for (let sd = 0; sd < 20; sd++) for (const c of GS('odd', 'go' + sd).candidates) {
      if (!c.filters.every((f) => G.odd.filters.includes(f.filter))) oOk = false;
      if (c.filters.length === 1) { single++; if (!/1필터/.test(c.basis.single ?? '')) oOk = false; }
      if (c.filters.some((f) => stats.pointFilters.includes(f.filter))) { lp++; if (!Array.isArray(c.basis.longPoint) || !c.basis.longPoint.every((x: string) => /포인트 필터를 길게/.test(x))) oOk = false; }
      for (const f of c.filters) if (f.filter === 'Aberration' && !inR(f.intensity, [60, 77], 0)) oOk = false;
      const tv = hexHsv(c.track!.color)[2]; if (tv < stats.derive!.trackValRange![0] - 0.01 || !/track 은 null/.test(c.basis.track)) oTr = false;
    }
    ok(oOk && single > 0 && lp > 0, `group odd: filters from groups.odd, 1-filter looks say so in basis.single (${single}), long point filters carry basis.longPoint (${lp})`);
    ok(oTr, 'group odd: track null in groups → derive track (basis says so)');
    const dk = GS('dark', 'gd');
    ok(dk.notes.some((x) => /groups 에 dark 가 없어/.test(x)) && dk.candidates.every((c) => c.group === 'dark'), 'group missing from stats.groups → 경고, built-in default used');
    const { groups: _g, ...noG } = stats as any;
    const ng = generateLooks({ stats: noG, n: 8, seed: 'ng', mode: 'explore' });
    ok(ng.notes.some((x) => /통계에 groups 가 없어/.test(x) && x.startsWith('경고')) && ng.candidates.length === 8, 'stats without groups: 경고 note, built-in groups (기본 해석) still generate');
    ok(ng.candidates.some((c) => c.basis.group?.from === 'default' && /기본 해석/.test(c.basis.group.basis)), 'built-in group basis says 기본 해석');
    // mood words → groups
    const mg = (w: string) => generateLooks({ stats, n: 4, seed: 1, mode: 'explore', mood: w }).group;
    ok(mg('파스텔').key === 'pastel' && mg('2D').key === 'flat' && mg('플랫').key === 'flat' && mg('특이').key === 'odd' && mg('글리치').key === 'odd' && mg('어둡게').key === 'dark' && mg('몽환적').kind === 'mix', 'mood aliases: 파스텔 · 2D · 플랫 · 특이 · 글리치 · 어둡게 → group; other words → mix');
    // mix quotas
    ok(JSON.stringify(mixQuotas(8, parseMix(true))) === JSON.stringify({ pastel: 2, flat: 2, odd: 2, dark: 2 }) && mixQuotas(12, parseMix(undefined)).dark === 2 && mixQuotas(4, parseMix(true)).dark === 1, 'mix quotas: n 8 → 2/2/2/2, dark at most 2 by default');
    ok(JSON.stringify(mixQuotas(8, parseMix('pastel:3,odd:1'))) === JSON.stringify({ pastel: 6, flat: 0, odd: 2, dark: 0 }) && mixQuotas(8, parseMix('파스텔:1,dark:3')).dark === 6, 'mix ratio string (aliases ok); a given ratio lifts the dark cap');
    let mixBad = 0; for (const v of ['zz:1', 'pastel:0']) { try { parseMix(v); } catch { mixBad++; } }
    ok(mixBad === 2, 'mix: unknown group / all zero refused');
    // diversity
    let dGt = 0, dTot = 0, dRisk = true, dQuota = true, dDark = true;
    for (let sd = 0; sd < 8; sd++) {
      const dv = generateLooks({ stats, n: 8, seed: 'dv' + sd, mode: 'explore' });
      const nd = generateLooks({ stats, n: 8, seed: 'dv' + sd, mode: 'explore', diverse: false });
      dTot++; if (minPairDistance(dv.candidates) > minPairDistance(nd.candidates)) dGt++;
      if (dv.candidates.some((c) => c.risk.level === 'high' || c.risk.reasons.some((r) => r.rule === 'washout'))) dRisk = false;
      const by: any = {}; for (const c of dv.candidates) by[c.group!] = (by[c.group!] || 0) + 1;
      if (by.dark > 2 || dv.candidates.length !== 8) dQuota = false;
      const nDarkScr = dv.candidates.filter(isDarkScreen).length;
      if (nDarkScr > 2 && !dv.notes.some((x) => /상한을 풂/.test(x))) dDark = false;
    }
    ok(dDark, 'diversity with the default mix: dark screen backgrounds (after Invert) ≤ 2 of 8 unless the note says the cap was lifted');
    ok(dGt === dTot, `diversity: min pairwise distance of the 8 picked > --no-diverse first 8 (${dGt}/${dTot} seeds)`);
    ok(dRisk, 'diversity pick never takes risk high or a washout warning');
    ok(dQuota, 'diversity with the default mix: 8 picked, dark ≤ 2');
    const d1 = generateLooks({ stats, n: 8, seed: 'same', mode: 'explore' }), d2 = generateLooks({ stats, n: 8, seed: 'same', mode: 'explore' });
    ok(JSON.stringify(d1) === JSON.stringify(d2) && d1.diverse?.on && d1.candidates.every((c, i) => c.index === i && typeof c.poolIndex === 'number'), 'diversity: same seed → same picks; index = pick order, poolIndex kept');
    ok(new Set(d1.candidates.map((c) => c.group)).size === 4, `default grid mixes the four groups (${d1.candidates.map((c) => c.group).join(',')})`);
    // strict 3 filters
    let s3 = 0, s3ok = true;
    for (let sd = 0; sd < 40; sd++) for (const c of generateLooks({ stats, n: 8, seed: 't' + sd, mode: 'explore', group: 'none', diverse: false }).candidates) if (c.filters.length === 3) {
      s3++; const fs3 = c.filters.map((f) => f.filter);
      for (let i = 0; i < 3; i++) for (let j = i + 1; j < 3; j++) { const p = stats.pairs.find((q) => (q.a === fs3[i] && q.b === fs3[j]) || (q.a === fs3[j] && q.b === fs3[i])); if (!p || p.authors < 20) s3ok = false; }
    }
    ok(s3 > 0 && s3ok, `strict 3 filters: every 3-filter look has all three pairs with ≥ 20 authors (${s3})`);
    const st19: any = { ...stats, pairs: stats.pairs.map((p) => (p.a === 'Grayscale' && p.b === 'Grain' ? { ...p, authors: 19 } : p)) };
    ok(allowed(stats, ['Aberration', 'Grayscale', 'Grain']) && !allowed(st19, ['Aberration', 'Grayscale', 'Grain']), 'strict 3: a pair with < 20 authors blocks the triple');
    // washout (screen lift)
    const wl = (bg: string, i: number, t: number, fl: any[] = [{ filter: 'Aberration', intensity: 50 }]) => riskCheck({ filters: fl, bloom: { intensity: i, threshold: t, color: 'ffffff' }, background: { color: bg } });
    const has = (r: any) => r.reasons.some((x: any) => x.rule === 'washout' && x.estimated);
    ok(has(wl('2d1a11', 400, 3)) && !has(wl('2d1a11', 100, 40)), 'washout: dark background + strong low-threshold Bloom flagged (looks-preview2 #2: 400/3); weak high-threshold Bloom not');
    ok(has(wl('131913', 160, 2, [{ filter: 'Drawing', intensity: 7 }, { filter: 'Grayscale', intensity: 95 }])), 'washout: Grayscale adds lift on a dark background (looks-preview2 #6)');
    ok(has(wl('f0e6e6', 400, 1)) && !has(wl('ffffff', 400, 1)) && has(wl('e6e0f0', 30, 60)) && !has(wl('e6e0f0', 0, 60)), 'washout: pale bright background pushed to white flagged, weak high-threshold Bloom too (looks-preview4 #1·#8 tamed 245·243); already-white background or Bloom off not');
    // calibration against looks-preview2 captures (notes/looks.md 화면 뜸 추정식): #2 · #6 flagged, #1 · #4 · #5 · #7 · #8 pass
    const pastHas = (bg: string, i: number, t: number, fl: any[]) => has(riskCheck({ filters: fl, bloom: { intensity: i, threshold: t, color: 'ffffff' }, background: { color: bg } }));
    const past: [string, string, number, number, any[], boolean][] = [
      ['1', '241709', 100, 0, [{ filter: 'Sharpen', intensity: 1400 }, { filter: 'Contrast', intensity: 23 }], false],
      ['2', '2d1a11', 400, 3, [{ filter: 'Grayscale', intensity: 69 }, { filter: 'Aberration', intensity: 51 }], true],
      ['4', '191e27', 181, 2, [{ filter: 'Contrast', intensity: 48 }, { filter: 'Fisheye', intensity: 49 }, { filter: 'Aberration', intensity: 49 }], false],
      ['5', '14110d', 140, 4, [{ filter: 'Static', intensity: 2 }, { filter: 'Grayscale', intensity: 89 }], false],
      ['6', '131913', 160, 2, [{ filter: 'Drawing', intensity: 7 }, { filter: 'Grayscale', intensity: 95 }], true],
      ['7', '140507', 97, 2, [{ filter: 'OilPaint', intensity: 36 }, { filter: 'Grayscale', intensity: 60 }, { filter: 'Sharpen', intensity: 1800 }], false],
      ['8', '0d2514', 101, 6, [{ filter: 'Aberration', intensity: 50 }, { filter: 'BlurFocus', intensity: 41 }, { filter: 'Sharpen', intensity: 8800 }], false],
    ];
    const bad = past.filter(([, bg, i, t, fl, want]) => pastHas(bg, i, t, fl) !== want).map((x) => x[0]);
    ok(!bad.length, `washout calibration: past grid #2 · #6 flagged, #1 · #4 · #5 · #7 · #8 pass (wrong: ${bad.join(',') || '-'})`);
    // looks-preview3 game captures: bright backgrounds + low-threshold Bloom turned white (#1 Y 248, #6 254, #8 251)
    const p3 = [
      riskCheck({ filters: [{ filter: 'Contrast', intensity: 16 }, { filter: 'Fisheye', intensity: 50 }], bloom: { intensity: 71, threshold: 5, color: 'f5e7c4' }, background: { color: 'f1d4a7' } }),
      riskCheck({ filters: [{ filter: 'Invert', intensity: 100 }], bloom: { intensity: 220, threshold: 11, color: 'ffffff' }, background: { color: '25440f' } }),
      riskCheck({ filters: [{ filter: 'Grayscale', intensity: 94 }, { filter: 'Contrast', intensity: 24 }], bloom: { intensity: 300, threshold: 18, color: 'ffffff' }, background: { color: 'b7ccee' } }),
    ];
    ok(p3.every(has), `washout calibration (looks-preview3 game): bright #1 · #6 (Invert) · #8 flagged (got ${p3.map((r) => (has(r) ? 'y' : 'n')).join('')})`);
    ok(!has(riskCheck({ filters: [{ filter: 'Invert', intensity: 100 }], bloom: { intensity: 300, threshold: 5, color: 'ffffff' }, background: { color: '000000' } })), 'washout: Invert on black is judged as the inverted (white) background, not as a dark one floating up');
    const wp = washoutParams({ ...stats, washout: { darkYWarn: 300, darkYHigh: 400 } } as any);
    ok(/통계 washout/.test(wp.from) && !has(riskCheck({ filters: [{ filter: 'Aberration', intensity: 50 }], bloom: { intensity: 400, threshold: 3, color: 'ffffff' }, background: { color: '2d1a11' } }, { washout: wp.p })) && washoutParams(stats).from.startsWith('기본값'), 'washout parameters: stats.washout overrides the constants by name');
    // re-calibration (notes/looks.md 화면 뜸 추정식 재보정): mean Y of 19 game captures — estimate within 20, flags as seen
    {
      const F = (n: string, i: number) => ({ filter: n, intensity: i });
      const cap: [string, string, number, number, any[], number, boolean][] = [   // id, bg, Bloom I, thr, filters, measured mean Y, washout expected
        ['p2c1', '241709', 100, 0, [F('Sharpen', 1400), F('Contrast', 23)], 14.3, false], ['p2c2', '2d1a11', 400, 3, [F('Grayscale', 69), F('Aberration', 51)], 54.1, true],
        ['p2c4', '191e27', 181, 2, [F('Contrast', 48), F('Fisheye', 49), F('Aberration', 49)], 18.2, false], ['p2c5', '14110d', 140, 4, [F('Static', 2), F('Grayscale', 89)], 37.5, false],
        ['p2c6', '131913', 160, 2, [F('Drawing', 7), F('Grayscale', 95)], 61.5, true], ['p2c7', '140507', 97, 2, [F('OilPaint', 36), F('Grayscale', 60), F('Sharpen', 1800)], 13.1, false],
        ['p2c8', '0d2514', 101, 6, [F('Aberration', 50), F('BlurFocus', 41), F('Sharpen', 8800)], 39.9, false], ['p2c9', '314028', 378, 6, [F('LED', 44), F('Fisheye', 50), F('Arcade', 100)], 88.8, true],
        ['p3c1', 'f1d4a7', 71, 5, [F('Contrast', 16), F('Fisheye', 50)], 248.4, true], ['p3c2', '000000', 310, 3, [F('Arcade', 100)], 20.8, false],
        ['p3c3', '3e1004', 460, 14, [F('MotionBlur', 262), F('Grain', 27), F('Contrast', 54)], 19.7, false], ['p3c4', '050505', 8, 0, [F('Sharpen', 5800), F('Posterize', 56)], 6, false],
        ['p3c5', '081a21', 110, 4, [F('Aberration', 51), F('Fisheye', 49), F('Drawing', 9)], 56.8, true], ['p3c6', '25440f', 220, 11, [F('Invert', 100)], 254.3, true],
        ['p3c7', '1f35a4', 25, 0, [F('Sharpen', 2600), F('Contrast', 74)], 22.1, false], ['p3c8', 'b7ccee', 300, 18, [F('Grayscale', 94), F('Contrast', 24)], 251.4, true],
        ['p3c1nb', 'f1d4a7', 0, 5, [F('Contrast', 16), F('Fisheye', 50)], 222.9, false], ['p3c6nb', '25440f', 0, 11, [F('Invert', 100)], 195, false],
        ['p3c8nb', 'b7ccee', 0, 18, [F('Grayscale', 94), F('Contrast', 24)], 214.9, false],
        // looks-preview4 tamed copies (weak, high threshold — still white): bloomCapBright fitted on these two
        ['p4c1fix', 'f1d4a7', 31, 46, [F('Contrast', 16), F('Fisheye', 50)], 245.0, true], ['p4c8fix', 'b7ccee', 24, 44, [F('Grayscale', 94), F('Contrast', 24)], 243.3, true],
      ];
      const off: string[] = [], flag: string[] = [];
      let mae = 0;
      for (const [id, bg, bi, bt, fl, y, want] of cap) {
        const L: any = { filters: fl, bloom: { intensity: bi, threshold: bt, color: 'ffffff' }, background: { color: bg } };
        const e = screenEstimate(L); mae += Math.abs(e.est - y) / cap.length;
        if (Math.abs(e.est - y) > 20) off.push(`${id} ${Math.round(e.est)}≠${y}`);
        if (has(riskCheck(L)) !== want) flag.push(id);
      }
      ok(!off.length && mae < 4, `washout re-calibration: 21 captures within 20 (MAE ${mae.toFixed(1)} < 4; off: ${off.join(',') || '-'})`);
      ok(!flag.length, `washout re-calibration: white #1·#6·#8 and lifted p2 #2·#6·#9 · p3 #5 flagged, Bloom-off copies and the rest pass (wrong: ${flag.join(',') || '-'})`);
      ok(screenEstimate({ filters: [F('Sharpen', 2600)], bloom: { intensity: 25, threshold: 0, color: 'ffffff' }, background: { color: '1f35a4' } } as any).dark === true, 'washout: a saturated blue (HSV value 0.64, Y 56) is judged on the dark side (by luminance)');
    }
    // the generator never puts a low-threshold (0~18) Bloom over a bright screen background: off, or weak and high
    {
      const F = (n: string, i: number) => ({ filter: n, intensity: i });
      const real = loadStats(path.join(ED, 'src', 'data', 'looks-stats.json'));
      let nb = 0, bad: string[] = [], offN = 0, tamed = 0, okOps = true;
      for (const st of [stats, real]) for (let sd = 0; sd < 25; sd++) for (const opt of [{ mix: true }, { group: 'pastel' }, { group: 'odd' }, { group: 'flat' }] as any[]) {
        for (const c of generateLooks({ stats: st, n: 8, seed: 'bb' + sd, mode: 'explore', at: 8, until: 24, ...opt }).candidates) {
          const e = screenEstimate(c as any);
          if (e.dark) continue;
          nb++;
          if (c.bloom.off) { offN++; if (!c.ops.some((o: any) => o.what === 'Bloom' && o.beat === 8 && o.params.enabled === false) || c.ops.some((o: any) => o.what === 'Bloom' && o.params.enabled)) okOps = false; continue; }
          if (c.basis.bloomBright) tamed++;
          if (c.bloom.threshold <= 18 || c.bloom.intensity > 40) bad.push(`${c.bloom.intensity}/${c.bloom.threshold} bg ${c.background?.color}`);
          if (c.risk.reasons.some((r) => r.rule === 'washout')) bad.push('washout ' + c.background?.color);
        }
      }
      ok(nb > 50 && !bad.length, `bright screen background: no Bloom with threshold 0~18 or intensity > 40, no washout (${nb} candidates, off ${offN}, weak ${tamed}; bad: ${bad.slice(0, 4).join(' | ') || '-'})`);
      ok(offN > 0 && tamed > 0 && okOps, 'bright screen background: both ways occur; an off Bloom is one enabled:false op at the look start and no Bloom on');
      const bo = brightBloomOpts(real);
      ok(bo.thr[0] >= 19 && bo.thr[1] <= Math.max(19, (real as any).groups.pastel.bloom.threshold[1]) && Math.abs(bo.offP - (real as any).groups.pastel.bloom.offShare) < 1e-9, `brightBloomOpts from groups.pastel: threshold ${bo.thr.join('~')}, off ${bo.offP}`);
      const dk: any = { filters: [F('Aberration', 50)], bloom: { intensity: 300, threshold: 1, color: 'ffffff' }, background: { color: '101010' } };
      ok(tameBloom(dk, rng('t'), WASHOUT, bo) === null && dk.bloom.intensity === 300, 'tameBloom leaves a dark background alone');
      const inv: any = { filters: [F('Invert', 100)], bloom: { intensity: 220, threshold: 11, color: 'ffffff' }, background: { color: '25440f' } };
      ok(typeof tameBloom(inv, rng('t2'), WASHOUT, bo) === 'string' && (inv.bloom.off || inv.bloom.threshold >= 19), 'tameBloom: Invert turning a dark background bright counts as bright (looks-preview3 #6)');
      const offOps = lookOps({ filters: [F('Contrast', 20)], bloom: { intensity: 0, threshold: 5, color: 'ffffff', off: true }, background: { color: 'f1d4a7' } } as any, 4, 12).filter((o: any) => o.what === 'Bloom');
      ok(offOps.length === 1 && offOps[0].beat === 4 && offOps[0].params.enabled === false, 'lookOps: bloom.off -> one Bloom enabled:false at the start, nothing at until');
    }
    // vfx looks check (cli/lookcheck.ts): measured mean Y and track contrast of a capture
    {
      const W = 96, H = 54, img = (bg: number, tr: number) => { const d = new Uint8Array(W * H * 4); for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const i = (y * W + x) * 4, inT = x >= 30 && x < 50 && y >= 20 && y < 26; d[i] = d[i + 1] = d[i + 2] = inT ? tr : bg; d[i + 3] = 255; } return d; };
      const white = lookCheckPixels(W, H, img(250, 120)), good = lookCheckPixels(W, H, img(20, 220)), flat = lookCheckPixels(W, H, img(60, 120)), pale = lookCheckPixels(W, H, img(220, 20));
      ok(!white.ok && /너무 밝음/.test(white.reasons.join()) && good.ok && good.contrast > 5, `lookcheck: Y 250 frame fails (too bright), dark frame + bright track passes (CR ${good.contrast})`);
      ok(!flat.ok && /대비/.test(flat.reasons.join()) && pale.ok && pale.polarity === 'bright', `lookcheck: dark frame + grey track fails on contrast (CR ${flat.contrast}), pale frame + dark track passes (${pale.meanY})`);
      ok(LOOKCHECK.maxY === 235 && LOOKCHECK.minContrast === 2.5 && lookCheckPixels(W, H, img(240, 20), { maxY: 245 }).ok, 'lookcheck: thresholds 235 / 2.5, --max-y overrides');
      const pf = path.join(TMP, 'cap-white.png'), pg = path.join(TMP, 'cap-good.png');
      fs.writeFileSync(pf, encodePng(W, H, img(250, 120))); fs.writeFileSync(pg, encodePng(W, H, img(20, 220)));
      const cr = run('looks', 'check', pf, pg, '--json'), cj = JSON.parse(cr.stdout);
      ok(cr.status === 1 && cj.ok === false && cj.failed.length === 1 && cj.results[1].ok === true, 'vfx looks check --json: exit 1, the white capture listed in failed, the good one ok');
      const cg = run('looks', 'check', pg, '--box', '0.25,0.3,0.6,0.55');
      ok(cg.status === 0 && /ok/.test(cg.stdout), 'vfx looks check: all pass -> exit 0 (--box x0,y0,x1,y1)');
      ok(run('looks', 'check', path.join(TMP, 'nope.png')).status === 2 && run('looks', 'check', pg, '--box', '1,2').status === 2, 'vfx looks check: missing file / bad --box -> exit 2');
    }
    // flat · odd with a near-black DB background: about half the draws use the coloured-background variant (기본 해석), marked
    {
      const G: any = (stats as any).groups;
      const stB: any = { ...stats, groups: { ...G, flat: { ...G.flat, bg: { val: [0, 0.05], sat: [0, 0] } }, odd: { ...G.odd, bg: { val: [0, 0], sat: [0, 0] } } } };
      let alt = 0, dk = 0, altOk = true, darkOk = true;
      for (let sd = 0; sd < 12; sd++) for (const c of generateLooks({ stats: stB, n: 8, seed: 'ab' + sd, mode: 'explore', group: 'flat' } as any).candidates as any[]) {
        const v = c.background ? hexHsv(c.background.color)[2] : -1;
        if (c.basis.group?.variant === 'altBg') { alt++; if (!(v >= 0.5 && /배경 변형\(기본 해석\)/.test(c.basis.group.basis) && /기본 해석/.test(c.basis.background))) altOk = false; }
        else { dk++; if (!(v >= 0 && v <= 0.06)) darkOk = false; }   // ≤ 0.06: hex rounding
      }
      ok(alt > 10 && dk > 10 && altOk && darkOk, `altBg: near-black flat background → coloured variant marked 기본 해석 (${alt}) and DB black kept (${dk})`);
      const altOdd = generateLooks({ stats: stB, n: 8, seed: 'ab-odd', mode: 'explore', group: 'odd' } as any).candidates.some((c: any) => c.basis.group?.variant === 'altBg');
      const noAlt = generateLooks({ stats, n: 8, seed: 'ab-fx', mode: 'explore', group: 'flat' } as any).candidates.every((c: any) => !c.basis.group?.variant);
      ok(altOdd && noAlt, 'altBg: odd gets it too; a group whose stats background is not near-black never does');
    }
    // bright-background context: no bgBright, contrast polarity flips
    const pl = { filters: [{ filter: 'Grain', intensity: 30 }, { filter: 'Fisheye', intensity: 48 }], bloom: { intensity: 0, threshold: 50, color: 'ffffff' }, background: { color: 'f0e0e8' } };   // Bloom 0: any Bloom on this background washes out (bloomCapBright)
    ok(riskCheck({ ...pl, track: { color: '403038', secondary: '403038', style: 'Neon', colorType: 'Single' } }, { brightBg: true, group: 'pastel' }).level === 'ok', 'riskCheck pastel context: bright background + dark track ok');
    ok(riskCheck({ ...pl, track: { color: 'ffffff', secondary: 'ffffff', style: 'Neon', colorType: 'Single' } }, { brightBg: true }).reasons.some((r) => r.rule === 'trackContrast'), 'riskCheck: white track on a bright background flagged (polarity)');
    // settingsOps
    const so = generateLooks({ stats, n: 8, seed: 'so', mode: 'explore' });
    ok(so.candidates.every((c) => !c.background || (JSON.stringify(c.settingsOps) === JSON.stringify([{ op: 'settings', set: { showDefaultBGIfNoImage: false } }]) && !c.ops.some((o: any) => o.op === 'settings'))) && so.candidates.some((c) => c.settingsOps) && so.notes.some((x) => /showDefaultBGIfNoImage/.test(x)), 'settingsOps: showDefaultBGIfNoImage false for looks with a background op, kept apart from ops');
    const { background: _bg2, groups: _g2, ...noBg } = stats as any;
    ok(generateLooks({ stats: noBg, n: 4, seed: 'so', mode: 'explore', group: 'none' }).candidates.every((c) => !c.settingsOps), 'settingsOps: none without a background op');
  }

  // ---- 랜덤성(모험도) 1~5 · 필터 개수 0~4
  {
    const RL = (seed: any, random: number, extra: any = {}) => generateLooks({ stats, n: 6, seed, mode: 'explore', random, ...extra });
    const pk = (a: string, b: string) => [a, b].sort().join('+');
    // axis ranges
    ok(JSON.stringify(parseFilterCount('2-3')) === '[2,3]' && JSON.stringify(parseFilterCount(0)) === '[0,0]' && JSON.stringify(parseFilterCount('3~1')) === '[1,3]', 'parseFilterCount: N · "a-b" · reversed range');
    let thr = 0; for (const v of ['5', '-1', 'x', '1-7']) { try { parseFilterCount(v); } catch { thr++; } }
    for (const v of [0, 6, 2.5]) { try { randomLevelOf(stats, v); } catch { thr++; } }
    ok(thr === 7, 'filters outside 0~4 / random outside 1~5 refused');
    ok(randomLevelOf(stats, 3).from === 'stats' && filterCountOf(stats).from === 'stats' && filterCountOf(stats).fc.rareFrom === 4, 'fixture: randomLevels · filterCount read from the stats');
    { const bare = JSON.parse(JSON.stringify(stats)); delete bare.randomLevels; delete bare.filterCount; delete bare.pairsLoose;
      const r = generateLooks({ stats: bare, n: 3, seed: 'b', mode: 'explore', random: 3, filters: '1-2' });
      ok(r.candidates.length > 0 && ['randomLevels.3', 'filterCount', 'pairsLoose'].every((k) => r.notes.some((x) => /^경고:/.test(x) && x.includes(k))) && JSON.stringify(r.random!.spec.intensityQ) === JSON.stringify(DEFAULT_RANDOM_LEVELS['3'].intensityQ), 'stats without the new fields: built-in defaults + "경고:" notes'); }
    // level 2 = the old default (same numbers in the same order)
    ok(JSON.stringify(generateLooks({ stats, n: 8, seed: 'L2', mode: 'explore' }).candidates.map((c) => c.ops)) === JSON.stringify(RL('L2', 2, { n: 8 }).candidates.map((c) => c.ops)), 'random 2 = the old explore result (ops identical)');
    // determinism
    ok(JSON.stringify(RL('d', 4, { filters: '2-4' })) === JSON.stringify(RL('d', 4, { filters: '2-4' })) && JSON.stringify(RL('d', 4).candidates) !== JSON.stringify(RL('d', 3).candidates), 'same seed + level + filters -> same result; another level -> different');
    // 0 filters
    { const r0 = RL('z', 2, { filters: 0 }), rk = RL('z', 2, { filters: 0, clearFilters: false });
      const sf = (c: any) => c.ops.filter((o: any) => o.what === 'SetFilter');
      ok(r0.candidates.length === 6 && r0.candidates.every((c) => !c.filters.length && c.filterCount === 0 && c.basis.noFilters && sf(c).length === 1 && sf(c)[0].params.enabled === false && sf(c)[0].params.disableOthers === true && sf(c)[0].beat === 0 && c.ops.some((o: any) => o.what === 'Bloom')), 'filters 0: no filter on, one SetFilter off + disableOthers (clears the filters before), Bloom kept');
      ok(rk.candidates.every((c) => !sf(c).length), 'filters 0 + clearFilters false: no SetFilter op at all');
      ok(RL('z', 2, { filters: 0, until: 32 }).candidates.every((c) => sf(c).length === 1), 'filters 0 + until: no filter-off ops at the end'); }
    // pair pools per level (group none so only longFilters and pairs decide)
    const top = levelPairs(stats, 1, randomLevelOf(stats, 1).spec).pairs.map((p) => pk(p.a, p.b));
    const strong = new Set(stats.pairs.filter((p) => p.authors >= 20).map((p) => pk(p.a, p.b)));
    const loose = new Set([...stats.pairs, ...(stats as any).pairsLoose].filter((p: any) => p.authors >= 5).map((p: any) => pk(p.a, p.b)));
    let p1 = true, p2 = true, p3 = true, usedLoose = 0, unp = 0, unpScore = true, ptLong = 0, exp5 = true, lvl1 = true;
    for (let sd = 0; sd < 25; sd++) {
      for (const c of RL('pp' + sd, 1, { filters: '2-3' }).candidates) { const fs_ = c.filters.map((f) => f.filter); for (let i = 0; i < fs_.length; i++) for (let j = i + 1; j < fs_.length; j++) if (!top.includes(pk(fs_[i], fs_[j]))) p1 = false; if (c.hom || c.group || (c.track && !['same', 'neutral'].includes(c.track.rel!))) lvl1 = false; }
      for (const c of RL('pp' + sd, 2, { group: 'none', filters: '2-3' }).candidates) { const fs_ = c.filters.map((f) => f.filter); for (let i = 0; i < fs_.length; i++) for (let j = i + 1; j < fs_.length; j++) if (!strong.has(pk(fs_[i], fs_[j]))) p2 = false; }
      for (const c of RL('pp' + sd, 3, { group: 'none', filters: '2-3' }).candidates) { const fs_ = c.filters.map((f) => f.filter); for (let i = 0; i < fs_.length; i++) for (let j = i + 1; j < fs_.length; j++) { const k = pk(fs_[i], fs_[j]); if (!loose.has(k)) p3 = false; if (!strong.has(k)) usedLoose++; } }
      for (const c of RL('pp' + sd, 4, { group: 'none', filters: '2-3' }).candidates) if (c.basis.unpaired) { unp++; if (!(c.basis.combo.score < 1)) unpScore = false; }
      const r5 = RL('pp' + sd, 5, { group: 'none' });
      if (!r5.random!.experimental) exp5 = false;
      for (const c of r5.candidates) { if (!c.experimental || !c.basis.experimental) exp5 = false; if (c.filters.some((f) => stats.pointFilters.includes(f.filter))) ptLong++; }
    }
    ok(p1 && lvl1, `random 1: only the top ${top.length} pairs, no HallOfMirrors, no group, track same/neutral`);
    ok(p2, 'random 2: every pair in pairs with ≥ 20 authors');
    ok(p3 && usedLoose > 0, `random 3: pairs ∪ pairsLoose with ≥ 5 authors (loose pairs used ${usedLoose}×; the 3-author pair never)`);
    ok(unp > 0 && unpScore, `random 4: combinations the DB never saw are allowed, marked basis.unpaired with combo.score < 1 (${unp})`);
    ok(exp5 && ptLong > 0, `random 5: every candidate experimental:true, point filters held long (${ptLong})`);
    ok(RL('pp0', 3, { group: 'none', filters: '2-3', random: 2 } as any).random!.level === 2, 'random option wins over the helper default');
    { // level 1 single filter: only filters of the top pairs; level 4·5 in a group: extraFilters / point filters outside the group's list
      const topF = new Set(levelPairs(stats, 1, randomLevelOf(stats, 1).spec).pairs.flatMap((p) => [p.a, p.b]));
      let one = true, n1 = 0; for (let sd = 0; sd < 15; sd++) for (const c of RL('t1' + sd, 1, { filters: 1 }).candidates) { n1++; if (!c.filters.every((f) => topF.has(f.filter))) one = false; }
      ok(one && n1 > 0, `random 1 + filters 1: the single filter is one of the top pairs' filters (${n1} looks)`);
      let outG = 0, outG3 = 0;
      for (let sd = 0; sd < 15; sd++) {
        for (const c of RL('og' + sd, 5, { group: 'mix', filters: '1-3' }).candidates) { const gf = (stats as any).groups?.[c.group!]?.filters; if (Array.isArray(gf) && c.filters.some((f) => !gf.includes(f.filter))) outG++; }
        for (const c of RL('og' + sd, 3, { group: 'mix', filters: '1-3' }).candidates) { const gf = (stats as any).groups?.[c.group!]?.filters; if (Array.isArray(gf) && c.filters.some((f) => !gf.includes(f.filter) && !(stats as any).groups[c.group!].longPoint?.includes(f.filter))) outG3++; }
      }
      ok(outG > 0 && outG3 === 0, `random 5 + groups: filters outside the group's own list appear (${outG}); random 3 never (${outG3})`);
    }
    // 4 filters: rare + stricter checks
    { let rareOk = true, nR = 0, strictOk = true;
      const wr = { ...WASHOUT, darkYWarn: WASHOUT.darkYWarn + RARE_STRICT.darkYWarn, darkYHigh: WASHOUT.darkYHigh + RARE_STRICT.darkYHigh, whiteY: WASHOUT.whiteY + RARE_STRICT.whiteY };
      for (let sd = 0; sd < 10; sd++) for (const lv of [3, 4, 5]) for (const c of RL('r4' + sd, lv, { filters: 4 }).candidates) {
        nR++;
        if (c.filters.length !== 4 || !c.rare || !/드묾/.test(c.basis.rare)) rareOk = false;
        const e = screenEstimate(c, wr);
        if ((e.dark && e.est >= wr.darkYWarn && e.lift >= wr.minLift) || (!e.dark && e.y0 < wr.whiteFromY && e.est >= wr.whiteY)) strictOk = false;
        if (c.risk.reasons.some((r) => r.rule === 'trackContrast' && (r.points ?? 0) >= 2)) strictOk = false;
      }
      ok(nR > 0 && rareOk, `filters 4: rare:true + basis.rare "드묾" (${nR} candidates at random 3~5)`);
      { const st11 = JSON.parse(JSON.stringify(stats)); st11.filterCount.rareFrom = 11; st11.filterCount.rareInScale = null;
        const r11 = generateLooks({ stats: st11, n: 4, seed: 'r11', mode: 'explore', random: 4, filters: 4 });
        ok(r11.candidates.length > 0 && r11.candidates.every((c) => !c.rare && /엄격 검사/.test(c.basis.strictCheck)) && r11.notes.some((x) => /드물지 않음/.test(x)), 'rareFrom 11 (DB: 4 is not rare): no "드묾" label, the stricter check still applies to 4 filters (basis.strictCheck)'); }
      ok(strictOk, 'filters 4: no picked candidate inside the stricter screen-lift zone (dark 36 · bright 225) or with a buried track');
      const look: any = { filters: [{ filter: 'Grain', intensity: 30 }], bloom: { intensity: 50, threshold: 40, color: 'ffffff' }, background: { color: '1a1a1a' }, track: { color: '808080', secondary: '808080', style: 'Neon', colorType: 'Single' } };
      ok(!riskCheck(look).reasons.some((r) => r.rule === 'trackContrast') && riskCheck(look, { contrastMin: RARE_STRICT.contrastMin }).reasons.some((r) => r.rule === 'trackContrast'), 'stricter contrast for rare looks: gap 0.4 passes 0.35, fails 0.45');
      ok(RL('r4x', 2, { filters: 4, group: 'none' }).candidates.length === 0 && RL('r4x', 2, { filters: 4, group: 'none' }).notes.some((x) => /채우지 못함/.test(x)), 'filters 4 at random 2 (no 4-clique of strong pairs in the fixture): no candidate, note says so'); }
    // safety at every level: no washout / high / buried track among the picked ones (many seeds, diverse and not)
    { let bad = 0, tot = 0;
      for (let sd = 0; sd < 30; sd++) for (const lv of [1, 2, 3, 4, 5]) for (const ex of [{}, { filters: '0-4' }, { diverse: false }, { filters: '3-4', diverse: false }]) for (const c of RL('sf' + sd, lv, ex).candidates) { tot++; if (unsafeLook(c, true)) bad++; }
      ok(tot > 2000 && bad === 0, `safety at every level: ${tot} picked candidates, ${bad} with washout / risk high / track contrast 2점`); }
    // filter-count range picks follow the weights (0..4 all appear over seeds)
    { const seen = new Set<number>(); for (let sd = 0; sd < 20; sd++) for (const c of RL('fc' + sd, 4, { filters: '0-4' }).candidates) seen.add(c.filters.length);
      ok([0, 1, 2, 3, 4].every((k) => seen.has(k)), `filters 0-4: every count appears over seeds (${[...seen].sort().join(',')})`); }
  }

  // ---- library
  ok(normTag('Dream Drop!!') === 'dream-drop' && normTag('몽환') === '', 'normTag -> [a-z0-9-]');
  const c0 = S(9).candidates[0];
  const f1 = saveLook(LIB, 'Dream Drop', { ...c0, source: { seed: '9', index: 0, mode: 'explore', statsVersion: 1 } });
  const f2 = saveLook(LIB, 'dream-drop', c0);
  const f3 = saveLook(LIB, 'other', c0);
  ok(path.basename(f1) === 'dream-drop-01.json' && path.basename(f2) === 'dream-drop-02.json' && path.basename(f3) === 'other-01.json', 'saveLook numbers <tag>-NN per tag');
  const saved = JSON.parse(fs.readFileSync(f1, 'utf8'));
  ok(saved.tag === 'dream-drop' && saved.filters.length === c0.filters.length && saved.bloom.color === c0.bloom.color && saved.source.seed === '9' && !('ops' in saved), 'saved look: tag, filters, bloom, source; no ops');
  ok(saved.background?.color === c0.background!.color && saved.track?.style === c0.track!.style && saved.track?.secondary && saved.baseColor === c0.baseColor && typeof saved.hom === 'boolean', 'saved look: baseColor, background, track, hom');
  { const pc = S('p3', { point: true }).candidates.find((c) => c.point?.event); if (pc) { const fp = saveLook(LIB, 'pev', pc); const j = JSON.parse(fs.readFileSync(fp, 'utf8')); ok(j.point.event === pc.point!.event && JSON.stringify(j.point.revert) === JSON.stringify(pc.point!.revert), 'saved look: point event with params / revert'); fs.unlinkSync(fp); } else ok(false, 'a point-event candidate to save'); }
  fs.writeFileSync(path.join(LIB, 'old-01.json'), JSON.stringify({ tag: 'old', filters: [{ filter: 'Aberration', intensity: 55 }, { filter: 'Grain', intensity: 40 }], bloom: { intensity: 200, threshold: 10, color: 'ffffff' } }));
  fs.writeFileSync(path.join(LIB, 'bad-01.json'), JSON.stringify({ tag: 'bad', filters: [{ filter: 'Aberration', intensity: 55 }], bloom: { intensity: 200, threshold: 10, color: 'ffffff' }, track: { color: 'zz' } }));
  { const L = loadLibrary(LIB); ok(L.looks.some((x) => x.file === 'old-01.json') && L.skipped.some((x) => /bad-01/.test(x)), 'loadLibrary: old format read, malformed new field skipped'); }
  fs.unlinkSync(path.join(LIB, 'old-01.json')); fs.unlinkSync(path.join(LIB, 'bad-01.json'));
  ok(loadLibrary(LIB).looks.length === 3, 'loadLibrary reads the saved looks');

  // ---- CLI
  const g1 = J('looks', '--stats', FIX, '--lib', path.join(TMP, 'empty'), '--seed', '11', '--n', '4', '--point', '--at', '16');
  ok(g1.ok && g1.candidates.length === 4 && g1.modeUsed === 'explore' && g1.notes.some((x: string) => /비어 있어/.test(x)), 'vfx looks --json: 4 candidates, conservative -> explore note');
  ok(g1.candidates.every((c: any) => c.ops.every((o: any) => o.beat === 16) && (!c.point || c.pointOps[0].beat === 16)), '--at sets the op beats');
  ok(g1.notes.some((x: string) => /구간 끝 박/.test(x)), 'no --until -> notes say the off ops come with the section end beat');
  const gu = J('looks', '--stats', FIX, '--lib', path.join(TMP, 'empty'), '--seed', '11', '--n', '4', '--point', '--at', '16', '--until', '40', '--hom-prob', '0.5');
  ok(gu.ok && gu.until === 40 && gu.candidates.every((c: any) => c.ops.some((o: any) => o.what === 'Bloom' && o.params.enabled === false && (o.beat === 40 || (c.bloom.off && o.beat === 16)))), 'vfx looks --until 40: off ops at beat 40');
  ok(J('looks', '--stats', FIX, '--seed', '1', '--at', '16', '--until', '8').ok === false && J('looks', '--stats', FIX, '--seed', '1', '--hom-prob', '2').ok === false, '--until before --at / --hom-prob outside 0~1 refused');
  const g2 = J('looks', '--stats', FIX, '--lib', path.join(TMP, 'empty'), '--seed', '11', '--n', '4', '--point', '--at', '16');
  ok(JSON.stringify(g1.candidates) === JSON.stringify(g2.candidates), 'vfx looks: same seed same output');
  const txt = run('looks', '--stats', FIX, '--lib', path.join(TMP, 'empty'), '--seed', '11', '--n', '4');
  ok(txt.status === 0 && /룩 후보 4개/.test(txt.stdout) && /seed 11/.test(txt.stdout), 'vfx looks: human table');
  const missing = run('looks', '--stats', path.join(TMP, 'nope.json'), '--seed', '1');
  ok(missing.status === 2 && /룩 통계 파일이 없습니다/.test(missing.stderr) && /gen-look-stats/.test(missing.stderr), 'missing stats file -> clear error (code 2)');
  const LIB2 = path.join(TMP, 'lib2');
  const sv = J('looks', 'save', 'Drop Look', '--stats', FIX, '--lib', LIB2, '--seed', '11', '--n', '4', '--index', '2', '--point', '--note', 'test');
  ok(sv.ok && path.basename(sv.saved) === 'drop-look-01.json' && JSON.stringify(sv.look.filters) === JSON.stringify(g1.candidates[2].filters) && sv.look.note === 'test', 'vfx looks save --seed --index saves that candidate');
  const candFile = path.join(TMP, 'cands.json'); fs.writeFileSync(candFile, JSON.stringify(g1));
  const sv2 = J('looks', 'save', 'drop-look', '--lib', LIB2, '--from', candFile, '--index', '1');
  ok(sv2.ok && path.basename(sv2.saved) === 'drop-look-02.json' && JSON.stringify(sv2.look.filters) === JSON.stringify(g1.candidates[1].filters), 'vfx looks save --from cands.json --index 1');
  // --base classic (이 블록의 라이브러리·conservative 테스트): 바닥 룩 기본 deco 는 --filters 0-1 을 채워 라이브러리 변형을 쓰지 않음
  const svAmb = J('looks', 'save', 'drop-look', '--stats', FIX, '--lib', LIB2, '--seed', '11', '--n', '4', '--index', '3', '--point', '--base', 'classic');
  ok(svAmb.ok === false && /--mode/.test(svAmb.error) && fs.readdirSync(LIB2).length === 2, 'save --seed without --mode refused once the library has looks (nothing written)');
  const svEx = J('looks', 'save', 'drop-look', '--stats', FIX, '--lib', LIB2, '--seed', '11', '--n', '4', '--index', '3', '--point', '--random', '2', '--mode', 'explore');
  ok(svEx.ok && JSON.stringify(svEx.look.filters) === JSON.stringify(g1.candidates[3].filters), 'save --seed --random 2 --mode explore with a library saves the explore candidate');
  fs.unlinkSync(svEx.saved);
  const ls = J('looks', 'list', '--lib', LIB2);
  ok(ls.ok && ls.looks.length === 2, 'vfx looks list');
  const cons2 = J('looks', '--stats', FIX, '--lib', LIB2, '--seed', '3', '--n', '3', '--base', 'classic');
  ok(cons2.modeUsed === 'conservative' && cons2.candidates.every((c: any) => /drop-look-0[12]\.json/.test(c.from)), 'vfx looks with a library: conservative from the library looks');
  { // CLI: 랜덤성(모험도) · 필터 개수 · 옛 --mode 별칭
    const E = path.join(TMP, 'empty');
    const d = J('looks', '--stats', FIX, '--lib', E, '--seed', '7', '--n', '4'), r2 = J('looks', '--stats', FIX, '--lib', E, '--seed', '7', '--n', '4', '--random', '2');
    ok(d.ok && d.random.level === 2 && JSON.stringify(d.candidates) === JSON.stringify(r2.candidates), 'vfx looks: default = --random 2');
    const mx = J('looks', '--stats', FIX, '--lib', E, '--seed', '7', '--n', '4', '--mode', 'explore'), r3 = J('looks', '--stats', FIX, '--lib', E, '--seed', '7', '--n', '4', '--random', '3');
    ok(mx.ok && mx.random.level === 3 && mx.modeUsed === 'explore' && JSON.stringify(mx.candidates) === JSON.stringify(r3.candidates), 'old --mode explore = --random 3');
    const mc = J('looks', '--stats', FIX, '--lib', LIB2, '--seed', '7', '--n', '3', '--mode', 'conservative', '--base', 'classic');
    ok(mc.ok && mc.random.level === 2 && mc.modeUsed === 'conservative' && mc.candidates.every((c: any) => /drop-look-0[12]\.json/.test(c.from)), 'old --mode conservative = --random 2 (old default), library variant when the library has looks');
    const m1 = J('looks', '--stats', FIX, '--lib', E, '--seed', '7', '--n', '3', '--mode', 'conservative');
    ok(m1.ok && m1.random.level === 2 && m1.modeUsed === 'explore' && JSON.stringify(m1.candidates) === JSON.stringify(J('looks', '--stats', FIX, '--lib', E, '--seed', '7', '--n', '3').candidates), 'old --mode conservative with an empty library: same as the default (no flag)');
    const l3 = J('looks', '--stats', FIX, '--lib', LIB2, '--seed', '7', '--n', '3', '--random', '3');
    ok(l3.ok && l3.modeUsed === 'explore' && l3.candidates.every((c: any) => !c.from), 'random 3 never uses the library variant');
    const ff = J('looks', '--stats', FIX, '--lib', E, '--seed', '7', '--n', '4', '--random', '4', '--filters', '0-2');
    ok(ff.ok && ff.filterCount.range[0] === 0 && ff.filterCount.range[1] === 2 && ff.candidates.every((c: any) => c.filters.length <= 2 && c.random === 4), 'vfx looks --random 4 --filters 0-2');
    const kf = J('looks', '--stats', FIX, '--lib', E, '--seed', '7', '--n', '2', '--filters', '0', '--keep-filters');
    ok(kf.ok && kf.candidates.every((c: any) => !c.ops.some((o: any) => o.what === 'SetFilter')), 'vfx looks --filters 0 --keep-filters: no SetFilter op');
    ok(J('looks', '--stats', FIX, '--seed', '1', '--random', '6').ok === false && J('looks', '--stats', FIX, '--seed', '1', '--filters', '5').ok === false && J('looks', '--stats', FIX, '--seed', '1', '--filters', '2-x').ok === false, '--random 6 / --filters 5 / --filters 2-x refused');
    const tx = run('looks', '--stats', FIX, '--lib', E, '--seed', '7', '--n', '4', '--random', '5', '--filters', '2-3', '--base', 'classic');
    ok(tx.status === 0 && /랜덤성\(모험도\) 5\(실험적\)/.test(tx.stdout) && /필터 개수 2~3/.test(tx.stdout) && /실험적/.test(tx.stdout.split('\n').slice(1).join('\n')) && !/강도/.test(tx.stdout), 'human table: 랜덤성(모험도) 5 · 필터 개수 · 실험적, no "강도" without --intensity');
    const tmd = run('looks', '--stats', FIX, '--lib', E, '--seed', '7', '--n', '4', '--random', '4', '--filters', '4', '--md');
    ok(tmd.status === 0 && /랜덤성\(모험도\) 4/.test(tmd.stdout) && /\| 필터 수 \|/.test(tmd.stdout) && /4 드묾/.test(tmd.stdout) && !/강도/.test(tmd.stdout), 'md table: 랜덤성(모험도) · 필터 수 · 드묾');
    const LIB4 = path.join(TMP, 'lib4');
    const sr = J('looks', 'save', 'rnd', '--stats', FIX, '--lib', LIB4, '--seed', '7', '--n', '4', '--random', '4', '--filters', '0-2', '--index', '2');
    ok(sr.ok && JSON.stringify(sr.look.filters) === JSON.stringify(ff.candidates[2].filters) && sr.look.source.random === 4 && sr.look.source.filters === '0-2', 'save --seed --random --filters: the same candidate, axes recorded in source');
    { // 바닥 룩 기본 프리셋 --base (deco 기본 · classic 예전 기본)
      const dd = J('looks', '--stats', FIX, '--lib', E, '--seed', '7', '--n', '4');
      const dx = J('looks', '--stats', FIX, '--lib', E, '--seed', '7', '--n', '4', '--base', 'deco', '--filters', '0-1', '--random', '2', '--hom-prob', '0');   // --intensity 를 직접 주면 Bloom 분위 p5~p25 를 안 씀
      ok(dd.ok && dd.base === 'deco' && dd.random.level === 2 && dd.filterCount.range[0] === 0 && dd.filterCount.range[1] === 1 && dd.candidates.every((c: any) => c.filters.length <= 1 && !c.hom) && dd.intensity?.level === 2, 'vfx looks default = --base deco: filters 0-1 · random 2 · intensity 2 · no HoM');
      ok(JSON.stringify(dd.candidates) === JSON.stringify(dx.candidates), '--base deco = the same explicit --filters 0-1 --random 2 --hom-prob 0 (intensity from the base)');
      const dc = J('looks', '--stats', FIX, '--lib', E, '--seed', '7', '--n', '4', '--base', 'classic');
      ok(dc.ok && dc.base === 'classic' && dc.intensity === undefined && JSON.stringify(dc.candidates) === JSON.stringify(J('looks', '--stats', FIX, '--lib', E, '--seed', '7', '--n', '4', '--base', 'classic', '--random', '2').candidates) && dc.candidates.some((c: any) => c.filters.length >= 2), '--base classic: old default (no intensity, 2+ filters appear)');
      const df = J('looks', '--stats', FIX, '--lib', E, '--seed', '7', '--n', '4', '--filters', '2-3');
      ok(df.ok && df.candidates.every((c: any) => c.filters.length >= 2 || c.basis?.single), 'explicit --filters wins over --base deco');
      ok(J('looks', '--stats', FIX, '--seed', '1', '--base', 'heavy').ok === false, '--base heavy refused');
    }
  }

  { // CLI: groups, mix, diversity flags, markdown table, group saved
    const E = path.join(TMP, 'empty');
    const gp = J('looks', '--stats', FIX, '--lib', E, '--seed', '5', '--n', '4', '--mood', '파스텔');
    ok(gp.ok && gp.group.kind === 'single' && gp.group.key === 'pastel' && gp.candidates.every((c: any) => c.group === 'pastel'), 'vfx looks --mood 파스텔: all candidates in group pastel');
    const gm = J('looks', '--stats', FIX, '--lib', E, '--seed', '5', '--n', '4', '--mix', 'pastel:1,odd:1');
    ok(gm.ok && gm.group.quotas.pastel === 2 && gm.group.quotas.odd === 2 && gm.candidates.every((c: any) => ['pastel', 'odd'].includes(c.group)), 'vfx looks --mix pastel:1,odd:1');
    const gm2 = J('looks', '--stats', FIX, '--lib', E, '--seed', '5', '--n', '8', '--mix', '--point');
    ok(gm2.ok && gm2.group.kind === 'mix' && gm2.candidates.length === 8, '--mix without a value (equal ratio) followed by another option');
    const gnd = J('looks', '--stats', FIX, '--lib', E, '--seed', '5', '--n', '4', '--no-diverse', '--group', 'flat');
    ok(gnd.ok && gnd.diverse.on === false && gnd.candidates.every((c: any, i: number) => c.group === 'flat' && c.index === i && (c.poolIndex === undefined || gnd.random.safetyDropped > 0)), 'vfx looks --group flat --no-diverse (랜덤성 경로: 안전하지 않은 후보는 빠지고 번호를 다시 매김)');
    ok(J('looks', '--stats', FIX, '--seed', '5', '--mix', 'zz:1').ok === false && J('looks', '--stats', FIX, '--seed', '5', '--group', 'pastel', '--mix').ok === false && J('looks', '--stats', FIX, '--seed', '5', '--oversample', '0').ok === false, 'bad --mix / --group with --mix / --oversample 0 refused (ok:false)');
    const md = run('looks', '--stats', FIX, '--lib', E, '--seed', '5', '--n', '4', '--md');
    ok(md.status === 0 && /\| 번호 \| index \| 묶음 \| 필터 · 세기 \|/.test(md.stdout) && md.stdout.trim().split('\n').length === 7, 'vfx looks --md: README table (번호·묶음·필터·세기·색)');
    const LIB3 = path.join(TMP, 'lib3');
    const sg = J('looks', 'save', 'grp', '--stats', FIX, '--lib', LIB3, '--seed', '5', '--n', '4', '--mood', '파스텔', '--index', '1');
    ok(sg.ok && sg.look.group === 'pastel' && JSON.stringify(sg.look.filters) === JSON.stringify(gp.candidates[1].filters) && sg.look.source.mood === '파스텔', 'save --seed --n --mood 파스텔: the same candidate, group recorded');
    fs.writeFileSync(path.join(LIB3, 'bad-01.json'), JSON.stringify({ tag: 'bad', filters: [{ filter: 'Grain', intensity: 30 }], bloom: { intensity: 50, threshold: 50, color: 'ffffff' }, group: 'neon' }));
    ok(loadLibrary(LIB3).skipped.some((x) => /bad-01.*group/.test(x)), 'loadLibrary: unknown group skipped');
    const cg = generateLooks({ stats, n: 2, seed: 1, mode: 'conservative', library: loadLibrary(LIB3).looks });
    ok(cg.candidates.every((c) => c.group === 'pastel' && /저장값/.test(c.basis.group?.from ?? '')), 'conservative: a saved group look keeps its group');
  }

  // ---- ops into vfx batch --dry-run on a fresh level: no validation errors
  const lv = path.join(TMP, 'lvl', 'level.adofai');
  const nw = J('new', lv, '--floors', '64', '--bpm', '120');
  ok(nw.ok !== false && fs.existsSync(lv), 'vfx new: test level');
  let bad = 0, total = 0;
  for (const c of [...g1.candidates, ...gu.candidates, ...cons2.candidates]) {
    const ops = [...c.ops, ...(c.pointOps || []), ...(c.settingsOps || [])];
    const f = path.join(TMP, 'ops.json'); fs.writeFileSync(f, JSON.stringify(ops));
    const r = J('batch', lv, '@' + f, '--dry-run');
    total++;
    if (!r.ok || (r.validate?.newErrors?.length ?? 0) > 0 || r.failed) { bad++; console.log('  batch:', JSON.stringify(r).slice(0, 400)); }
  }
  ok(bad === 0, `vfx batch --dry-run of ${total} candidates' ops (incl. CustomBackground · ColorTrack · HoM · --until off ops · point events): 0 failures / validation errors`);
  { // every point event kind and HoM through the batch
    let pbad = 0, kinds = new Set<string>();
    for (let s = 0; s < 12; s++) for (const c of S('bp' + s, { point: true, homProb: 1, at: 8, until: 40 }).candidates) {
      if (!c.point?.event || kinds.has(c.point.event)) continue; kinds.add(c.point.event);
      const f = path.join(TMP, 'ops.json'); fs.writeFileSync(f, JSON.stringify([...c.ops, ...c.pointOps!]));
      const r = J('batch', lv, '@' + f, '--dry-run');
      if (!r.ok || (r.validate?.newErrors?.length ?? 0) > 0 || r.failed) { pbad++; console.log('  batch:', JSON.stringify(r).slice(0, 400)); }
    }
    ok(kinds.size === 3 && pbad === 0, `vfx batch --dry-run: ScreenTile · SetFrameRate · ScreenScroll on/revert + HoM on/off, 0 errors (${[...kinds].join(',')})`);
  }
  { // control: the traps the tool avoids are real (a bare ColorTrack / CustomBackground is refused)
    const f = path.join(TMP, 'trap.json'); fs.writeFileSync(f, JSON.stringify([{ op: 'add', beat: 4, what: 'ColorTrack', params: { trackColor: 'ff0000' } }]));
    const r1 = J('batch', lv, '@' + f, '--dry-run');
    fs.writeFileSync(f, JSON.stringify([{ op: 'add', beat: 4, what: 'CustomBackground', params: { color: '101010' } }]));
    const r2 = J('batch', lv, '@' + f, '--dry-run');
    ok(!r1.ok && !r2.ok, 'control: ColorTrack without secondaryTrackColor / CustomBackground without imageColor are refused (the traps exist)');
  }
  const r0 = J('batch', lv, '@' + path.join(TMP, 'ops.json'), '--dry-run');
  ok(r0.dryRun === true && r0.saved === false, 'dry run saved nothing');
} finally {
  fs.rmSync(TMP, { recursive: true, force: true });
}
console.log(fail ? `\n${fail} FAILED` : '\nall passed');
process.exit(fail ? 1 : 0);
