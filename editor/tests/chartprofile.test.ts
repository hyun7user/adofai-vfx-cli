// Tests for `vfx chart_profile` (src/core/chartprofile.ts, cli/vfx.ts).
//   node editor/tests/chartprofile.test.ts
// 1) synthetic level built from angles: a streak (SetSpeed 720 BPM for 8 tiles), a dup (5° travel), a midspin (999),
//    a Twirl, two SetSpeed changes, one sharp turn, a camera moved far away for a few tiles (tiles off screen):
//    exact counts and positions, window sums, bounding box, --beats / --step, --with-audio without a song (chart part
//    still there), errors, the chart-profile alias
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AdofaiDoc } from '../src/core/doc.ts';
import { floorTimes, secToBeat } from '../src/core/timing.ts';
import { chartProfile } from '../src/core/chartprofile.ts';
import { findFfmpeg } from '../cli/audio.ts';
import { runVfx } from '../cli/vfx.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ED = path.resolve(HERE, '..'), STUDY = path.resolve(ED, '..');
const ROOT = path.join(STUDY, 'work', '_s3test');
let failN = 0;
const ok = (c: boolean, msg: string, detail?: any) => { console.log((c ? 'ok   ' : 'FAIL ') + msg + (!c && detail !== undefined ? ` — ${JSON.stringify(detail).slice(0, 300)}` : '')); if (!c) failN++; };
const near = (a: number, b: number, e = 1e-3) => Math.abs(a - b) <= e;
const J = async (...args: string[]) => {
  const r = await runVfx([...args, '--json'], { cwd: ED });
  try { return { code: r.code, ...JSON.parse(r.out) }; } catch { throw new Error(`not JSON from ${args.join(' ')}: ${r.out}${r.err}`); }
};
/** the compact --json window table (cols + rows) as objects */
const W = (j: any): any[] => (j.windows?.rows ?? []).map((r: any[]) => Object.fromEntries(j.windows.cols.map((c: string, i: number) => [c, r[i]])));

/** 36 floors at 120 BPM (one beat per straight tile). Floors 1..8 at beats 0..7; SetSpeed 720 on floor 8 -> floors
 *  9..16 every 1/6 beat (83.3 ms, the streak: presses 8..16 = 9); SetSpeed 120 on 16; Twirl on 17; floor 20 a midspin
 *  (floor 21 passes at the same instant); floor 24 turns back by 175° with a 5° travel (twirled: angle 5 after 180) (floor 25 hit 13.9 ms later =
 *  the dup); MoveCamera Global far away on 26, back to the player on 30. */
function synthLevel() {
  const A = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 999, 180, 180, 180, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5];
  const ev = (floor: number, eventType: string, o: Record<string, any> = {}) => ({ floor, eventType, ...o });
  return {
    angleData: A,
    settings: { version: 15, bpm: 120, offset: 0, pitch: 100, zoom: 100, position: [0, 0], rotation: 0, relativeTo: 'Player', songFilename: '' },
    actions: [
      ev(8, 'SetSpeed', { speedType: 'Bpm', beatsPerMinute: 720, bpmMultiplier: 1 }),
      ev(16, 'SetSpeed', { speedType: 'Multiplier', beatsPerMinute: 100, bpmMultiplier: 1 / 6 }),
      ev(17, 'Twirl'),
      ev(26, 'MoveCamera', { duration: 0, relativeTo: 'Global', position: [500, 0], zoom: 100, angleOffset: 0 }),
      ev(30, 'MoveCamera', { duration: 0, relativeTo: 'Player', position: [0, 0], angleOffset: 0 }),
    ],
    decorations: [],
  };
}

fs.rmSync(ROOT, { recursive: true, force: true });
fs.mkdirSync(ROOT, { recursive: true });
try {
  // ---------------------------------------------------------------- 1. synthetic level
  {
    const dir = path.join(ROOT, 'synth'); fs.mkdirSync(dir);
    const lv = path.join(dir, 'level.adofai');
    const text = JSON.stringify(synthLevel(), null, 1);
    fs.writeFileSync(lv, text);
    const doc = new AdofaiDoc(text), ft = floorTimes(doc.angleData, doc.settings, doc.actions);
    const beatOf = (f: number) => Math.round(secToBeat(ft, ft.t[f]) * 1000) / 1000;
    const P = chartProfile(doc, ft, { step: 4 });
    ok(P.level.hits === 35 && P.totals.hits === 35, `presses: floors 1..36 minus the one after the midspin = 35 (got ${P.level.hits})`);
    const E = P.events;
    ok(E.streaks.length === 1 && E.streaks[0].tile === 8 && E.streaks[0].endTile === 16 && E.streaks[0].hits === 9 && E.streaks[0].beat === 7 && near(E.streaks[0].minGapMs, 83.3, 0.05),
      'streak: one, tiles 8–16, 9 presses, beat 7, 83.3 ms', E.streaks);
    ok(E.dups.length === 1 && E.dups[0].tile === 25 && near(E.dups[0].gapMs, 13.9, 0.05) && E.dups[0].beat === beatOf(25), 'dup: tile 25, 13.9 ms after tile 24', E.dups);
    ok(E.midspins.length === 1 && E.midspins[0].tile === 20 && E.midspins[0].beat === beatOf(20), 'midspin: tile 20', E.midspins);
    ok(E.twirls.length === 1 && E.twirls[0].tile === 17 && E.twirls[0].beat === beatOf(17), 'twirl: tile 17', E.twirls);
    ok(E.speed.length === 2 && E.speed[0].tile === 8 && E.speed[0].from === 120 && E.speed[0].to === 720 && E.speed[0].beat === 7 && E.speed[0].kind === 'Bpm' &&
      E.speed[1].tile === 16 && E.speed[1].to === 120 && E.speed[1].kind === 'Multiplier' && near(E.speed[1].ratio, 0.167, 0.001), 'speed: 120→720 at tile 8 (beat 7), ×1/6 back to 120 at tile 16', E.speed);
    ok(E.sharpTurns.length === 1 && E.sharpTurns[0].tile === 24 && E.sharpTurns[0].turn === -175 && P.totals.bends === 1, 'turns: one sharp turn (-175°) at tile 24, no other bend (midspin reversal left out)', E.sharpTurns);
    ok(P.totals.offscreen === 5 && E.offscreen.map((o) => o.tile).join() === '26,27,28,29,30' && E.offscreen.every((o) => o.margin < -400), 'camera: tiles 26–30 off screen while the camera sits at (500, 0)', E.offscreen.map((o) => [o.tile, o.margin, o.at]));
    ok(P.totals.edge === 0, 'camera: no tile near the edge with the camera following the player', E.edge);
    const sum = (k: 'hits' | 'midspins' | 'twirls' | 'dups' | 'streaks') => P.windows.reduce((s, w) => s + w[k], 0);
    ok(sum('hits') === 35 && sum('midspins') === 1 && sum('twirls') === 1 && sum('dups') === 1 && sum('streaks') === 1, 'windows add up to the totals');
    const w0 = P.windows[0];
    ok(w0.from === 0 && w0.to === 4 && w0.hits === 4 && w0.tiles?.join() === '1,4' && w0.density === 2 && w0.minGapMs === 500 && w0.bbox?.x.join() === '1,4' && w0.bbox?.h === 0 && w0.arrow === '→',
      'window 0–4: presses 1–4, 2/s, 500 ms, bbox x 1..4, heading right', w0);
    const ws = P.windows.find((w) => w.from === 4)!;
    ok(ws.streaks === 1 && ws.longestRun === 9 && ws.speed.length === 1 && ws.speed[0].to === 720 && ws.hits === 9 && near(ws.minGapMs!, 83.3, 0.05), 'window 4–8: the streak start, 9 presses, the speed-up', ws);
    const w8 = P.windows.find((w) => w.from === 8)!;
    ok(w8.speed.length === 1 && w8.speed[0].to === 120 && w8.twirls === 1, 'window 8–12: the slow-down (beat 8.333) and the Twirl', w8);
    // CLI: same numbers, range and step
    const j = await J('chart_profile', lv, '--step', '4', '--events');
    const jw = W(j);
    ok(j.code === 0 && j.ok && JSON.stringify(j.events) === JSON.stringify(P.events) && jw.length === P.windows.length && jw.every((w, i) => w.from === P.windows[i].from && w.hits === P.windows[i].hits && w.dups === P.windows[i].dups && w.off === P.windows[i].camera!.off),
      'CLI --json --events == core (events lists, window table)');
    ok(jw[1].speed?.join() === '1,720,720' && jw[2].speed?.join() === '1,120,120' && jw[0].speed === null && jw[0].arrow === '→', 'compact window: speed = [count, first, last] or null, arrow');
    const jc = await J('chart_profile', lv, '--step', '4');
    ok(jc.code === 0 && !jc.events && /events=true/.test(jc.more) && W(jc).length === P.windows.length && !('bbox' in W(jc)[0]) && JSON.stringify(jc.totals.bbox) === JSON.stringify({ w: P.totals.bbox!.w, h: P.totals.bbox!.h }),
      'default --json: no event lists (hint to events=true), lean windows', Object.keys(jc));
    const r = await J('chart_profile', lv, '--beats', '4-12', '--step', '2', '--events');
    const rw = W(r);
    ok(rw.length === 4 && rw[0].from === 4 && rw[3].to === 12 && r.totals.streaks === 1 && r.totals.midspins === 0 && r.events.twirls.length === 1 && r.totals.dups === 0 && r.totals.speedChanges === 2,
      '--beats 4-12 --step 2: 4 windows, events inside the range only', rw.map((w: any) => [w.from, w.to]));
    const t = await runVfx(['chart_profile', lv, '--events'], { cwd: ED });
    ok(t.code === 0 && /연타\(간격 ≤ 100ms/.test(t.out) && /화면 밖 위험\(/.test(t.out) && /박 7 T8 120→720/.test(t.out), 'text output --events: table, lists, off-screen list', t.out.slice(0, 200));
    const t0 = await runVfx(['chart_profile', lv], { cwd: ED });
    ok(t0.code === 0 && !/연타\(간격/.test(t0.out) && /화면 밖 위험 5곳/.test(t0.out) && /--events/.test(t0.out), 'text output default: table, off-screen count, no lists (hint --events)', t0.out.slice(-400));
    const eb = await runVfx(['chart_profile', lv, '--beatmap', '--events'], { cwd: ED });
    ok(eb.code === 2 && /--events/.test(eb.err), '--beatmap with --events -> exit 2');
    const a = await J('chart-profile', lv, '--with-audio');
    ok(a.code === 0 && a.ok && a.audio?.ok === false && /songFilename|곡 파일/.test(a.audio.error) && a.windows.rows.length > 0 && a.totals.hits === 35, '--with-audio without a song: chart part still there, audio.ok=false with the reason (alias chart-profile)', a.audio);
    const ta = await runVfx(['chart_profile', lv, '--with-audio'], { cwd: ED });
    ok(ta.code === 0 && /곡 분석 없이 차트만/.test(ta.out), '--with-audio without a song (text): a note, exit 0');
    const e1 = await runVfx(['chart_profile', lv, '--by', 'bar'], { cwd: ED });
    ok(e1.code === 2 && /--by bar/.test(e1.err) && /고치는 법/.test(e1.err), 'unknown --by -> exit 2 with a hint');
    const e2 = await runVfx(['chart_profile', lv, '--step', '0'], { cwd: ED });
    ok(e2.code === 2 && /--step/.test(e2.err), '--step 0 -> exit 2');
    const e3 = await runVfx(['chart_profile', lv, '--png', 'x.png'], { cwd: ED });
    ok(e3.code === 2 && /--png/.test(e3.err), 'option of another command (--png) -> exit 2');
    const nc = chartProfile(doc, ft, { step: 4, noCamera: true });
    ok(nc.totals.offscreen === null && nc.windows[0].camera === null && !nc.camera.checked, 'noCamera: no camera fields');
    ok(fs.readFileSync(lv, 'utf8') === text && !fs.existsSync(path.join(dir, '_vfxedit_backup')), 'read only: the level file is unchanged, no backup made');
  }

  // ---------------------------------------------------------------- 1b. review cases (each one failed before the fix)
  {
    const dir = path.join(ROOT, 'review'); fs.mkdirSync(dir);
    const mk = (name: string, angleData: number[], actions: any[] = []) => {
      const lv = path.join(dir, name + '.adofai');
      const text = JSON.stringify({ angleData, settings: { version: 15, bpm: 120, offset: 0, pitch: 100, zoom: 100, relativeTo: 'Player', songFilename: '' }, actions, decorations: [] });
      fs.writeFileSync(lv, text);
      const doc = new AdofaiDoc(text);
      return { lv, doc, ft: floorTimes(doc.angleData, doc.settings, doc.actions) };
    };
    const straight = (k: number) => new Array(k).fill(0);
    // 1. --by section: presses before / after the song's sections get "outside" windows, nothing is lost
    {
      const { doc, ft } = mk('sections', straight(40));
      const sec = (name: string, startBeat: number, endBeat: number) => ({ name, startBeat, endBeat, startSec: 0, endSec: 0, startTile: 0, endTile: 0, conf: 1, lufs: 0, low: 0, mid: 0, high: 0, density: 0, rise: 0, fx: 0, why: '' });
      const rep: any = { sections: [sec('verse', 4, 8), sec('drop', 8, 12)], energy: [] };
      const P = chartProfile(doc, ft, { bySections: true }, rep);
      const sum = P.windows.reduce((s, w) => s + w.hits, 0);
      ok(P.windows.length === 4 && P.windows[0].outside === 'before' && P.windows[3].outside === 'after' && P.windows[1].section === 'verse' && P.windows[3].section === null &&
        sum === 40 && P.totals.hits === 40 && P.warnings.some((w) => /곡 밖/.test(w)), `1 --by section: before / 2 sections / after windows, all 40 presses counted (${sum})`, P.windows.map((w) => [w.from, w.to, w.hits, w.outside ?? w.section]));
    }
    // 2. SetSpeed 0 / not a number: no endless loop, the floors after it left out with a warning
    for (const [name, a] of [['mult0', { speedType: 'Multiplier', bpmMultiplier: 0 }], ['bpm0', { speedType: 'Bpm', beatsPerMinute: 0 }], ['nan', { speedType: 'Bpm', beatsPerMinute: 'abc' }]] as [string, any][]) {
      const { lv } = mk('speed-' + name, straight(12), [{ floor: 5, eventType: 'SetSpeed', ...a }]);
      const t0 = performance.now();
      const r = await J('chart_profile', lv, '--step', '0.25');
      const r2 = await J('chart_profile', lv, '--beats', '0-1000000000', '--step', '0.25');
      const ms = performance.now() - t0;
      ok(r.code === 0 && r.totals.hits === 5 && r.warnings.some((w: string) => /타일 6부터/.test(w)) && r2.code === 0 && r2.windows.rows.length <= 20 && ms < 10000,
        `2 SetSpeed ${name}: finishes (${ms.toFixed(0)} ms), presses up to tile 5, warning; a huge --beats range stops at the chart end (${r2.windows?.rows?.length} windows)`, r.warnings ?? r);
    }
    // 3. Twirl and SetSpeed on floor 0 (before beat 0) are counted, in the first window
    {
      const { doc, ft } = mk('floor0', straight(8), [{ floor: 0, eventType: 'Twirl' }, { floor: 0, eventType: 'SetSpeed', speedType: 'Bpm', beatsPerMinute: 240 }]);
      const P = chartProfile(doc, ft, { step: 4 });
      ok(P.totals.twirls === 1 && P.totals.speedChanges === 1 && P.windows[0].twirls === 1 && P.windows[0].speed.length === 1 && P.events.speed[0].tile === 0 && P.events.speed[0].beat < 0,
        '3 floor-0 Twirl / SetSpeed: in the totals and the first window', [P.totals, P.windows[0]]);
    }
    // 4. a press at beat 3.9996 (shown as 4) and its Twirl stay in window 0–4 together
    {
      const A = [0, 0, 0, 180.072, 0, 0, 0, 0, 0];
      const { doc, ft } = mk('edge', A, [{ floor: 4, eventType: 'Twirl' }]);
      const P = chartProfile(doc, ft, { step: 4 });
      const w0 = P.windows[0];
      ok(near(secToBeat(ft, ft.t[4]), 3.9996, 1e-4) && w0.tiles?.[1] === 4 && w0.twirls === 1 && P.windows[1].twirls === 0 && P.events.twirls[0].beat === 4,
        '4 window boundary: press and Twirl at beat 3.9996 both in window 0–4 (output beat rounded to 4)', [w0.tiles, w0.twirls, P.windows[1].twirls]);
    }
    // 5. the last window ends at the last press; densities use the same rule as the total
    {
      const { doc, ft } = mk('ten', straight(10));
      const P = chartProfile(doc, ft, { step: 3 });
      const last = P.windows[P.windows.length - 1];
      ok(P.windows.length === 4 && last.from === 9 && last.to === 9 && last.hits === 1 && last.density === 2 && P.totals.density === 2 && P.windows.every((w) => w.density === 2),
        '5 10 tiles --step 3: last window 9–9, every window and the total 2.0/s', P.windows.map((w) => [w.from, w.to, w.density]));
    }
    // 6. --beats -8 = up to beat 8 (as the hint says), in chart_profile and show; --beats 3 = beat 3 only
    {
      const { lv } = mk('range', straight(20), [{ floor: 3, eventType: 'Twirl' }, { floor: 12, eventType: 'Twirl' }]);
      const r = await J('chart_profile', lv, '--beats', '-8', '--step', '4');
      const s = await J('show', lv, '--beats', '-8');
      const s3 = await J('show', lv, '--beats', '3');
      ok(r.code === 0 && r.options.to === 8 && r.options.from === null && r.totals.hits === 8 && r.totals.twirls === 1 && s.events.length === 1 && s.events[0].beat === 2 && s3.events.length === 0,
        '6 --beats -8: beats before 8 (chart_profile and show); --beats 3 is one beat', [r.options, s.events?.map((e: any) => e.beat), s3.events?.length]);
    }
    // 7. events on floors outside the level are ignored (like timing.ts)
    {
      const { doc, ft } = mk('outside', straight(4), [{ floor: 50, eventType: 'Twirl' }, { floor: -1, eventType: 'SetSpeed', beatsPerMinute: 240 }]);
      const P = chartProfile(doc, ft, { step: 4 });
      ok(P.totals.twirls === 0 && P.totals.speedChanges === 0 && P.warnings.some((w) => /범위\(0~4\) 밖/.test(w)), '7 Twirl on floor 50 of a 4-tile level / SetSpeed on floor -1: ignored with a warning', P.warnings);
    }
    // extra: --dup >= --fast would find no streak at all -> refused; the bbox covers the window's presses only
    {
      const { lv, doc, ft } = mk('dupfast', straight(8));
      const e = await runVfx(['chart_profile', lv, '--dup', '150'], { cwd: ED });
      ok(e.code === 2 && /--dup/.test(e.err) && /고치는 법/.test(e.err), 'extra --dup 150 (>= --fast 100) -> exit 2 with a hint');
      const P = chartProfile(doc, ft, { step: 4, dupMs: 200, fastMs: 100 });
      ok(P.warnings.some((w) => /연타는 잡히지 않습니다/.test(w)), 'extra core: dupMs >= fastMs is a warning');
      ok(P.windows[1].bbox?.x.join() === '5,8', 'extra bbox of window 4–8 = presses 5..8 (x 5..8)', P.windows[1].bbox);
    }
  }

} finally {
  fs.rmSync(ROOT, { recursive: true, force: true });
}
console.log(failN ? `${failN} FAILED` : 'all passed');
process.exit(failN ? 1 : 0);
