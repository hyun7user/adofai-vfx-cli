// Tests for `vfx merge` (src/core/merge.ts + cli/merge.ts + the batch "copy" op), on throw-away copies of gen/out/vfx16
// under work/_s1test_cli/.   node editor/tests/merge.test.ts      VFX=dist node … (built dist/vfx.mjs)
// 1) different chart refused (tile count, timing)   2) dry run writes nothing; effect events move, gameplay / sound / comments
// and events outside the range do not; boundary restore at b; one history entry, one undo restores the bytes
// 3) merging again changes nothing   4) overlap keep-base / both / replace   5) --no-close-state reports only
// 5b) ColorTrack / camera zoom restored, offs before ons, camera tween at b reported only
// 6) --decos: decorations copied, tag collision renamed   7) core: PACL2 events never removed, classes, copy first=true order
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ED = path.resolve(HERE, '..'), STUDY = path.resolve(ED, '..');
const VFX16 = path.join(STUDY, 'gen/out/vfx16');
const DIST = process.env.VFX === 'dist';
const BIN = DIST ? path.join(ED, 'dist/vfx.mjs') : path.join(ED, 'cli/vfx.ts');
const core = await import(pathToFileURL(DIST ? path.join(ED, 'dist/js/core/merge.js') : path.join(ED, 'src/core/merge.ts')).href);
const { AdofaiDoc, Item } = await import(pathToFileURL(DIST ? path.join(ED, 'dist/js/core/doc.js') : path.join(ED, 'src/core/doc.ts')).href);
let failN = 0;
const ok = (c: boolean, msg: string) => { console.log((c ? 'ok   ' : 'FAIL ') + msg); if (!c) failN++; };

const ROOT = path.join(STUDY, 'work', '_s1test_cli', `merge-${Date.now()}`);
fs.mkdirSync(ROOT, { recursive: true });
let nDir = 0;
/** a folder with the level (and its images) as base.adofai and draft.adofai */
const pair = () => {
  const d = path.join(ROOT, `p${nDir++}`); fs.mkdirSync(d);
  for (const f of fs.readdirSync(VFX16)) if (f.endsWith('.png') || f === 'song.wav') fs.copyFileSync(path.join(VFX16, f), path.join(d, f));
  fs.copyFileSync(path.join(VFX16, 'level.adofai'), path.join(d, 'base.adofai'));
  fs.copyFileSync(path.join(VFX16, 'level.adofai'), path.join(d, 'draft.adofai'));
  return { base: path.join(d, 'base.adofai'), draft: path.join(d, 'draft.adofai'), dir: d };
};
const blank = () => { const d = path.join(ROOT, `p${nDir++}`); fs.mkdirSync(d); const base = path.join(d, 'base.adofai'), draft = path.join(d, 'draft.adofai'); J('new', base, '--floors', '40', '--bpm', '120'); fs.copyFileSync(base, draft); return { base, draft, dir: d }; };
const run = (args: string[]) => spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8', maxBuffer: 1 << 26 });
const J = (...args: string[]) => { const r = run([...args, '--json']); try { return { ...JSON.parse(r.stdout), _code: r.status }; } catch { throw new Error(`not JSON from ${args.join(' ')}: ${r.stdout}${r.stderr}`); } };
const B = (lv: string, ops: any) => { const j = J('batch', lv, JSON.stringify(ops)); if (!j.saved) throw new Error(`batch failed: ${JSON.stringify(j).slice(0, 400)}`); return j; };
const M = (base: string, draft: string, ...flags: string[]) => J('merge', base, draft, ...flags);
const bytes = (f: string) => fs.readFileSync(f);
const hist = (lv: string) => J('history', lv).entries.length;
const filtersAt = (lv: string, beat: number) => (J('state_at', lv, '--beat', String(beat), '--only', 'filters').filters || []).map((f: any) => f.name);
const show = (lv: string, beats: string, type?: string) => J('show', lv, '--beats', beats, ...(type ? ['--type', type] : [])).events || [];

try {
  // 1) refusals
  {
    const p = pair();
    const other = path.join(p.dir, 'other.adofai');
    J('new', other, '--floors', '12', '--bpm', '120');
    const r = M(p.base, other, '--beats', '4-8');
    ok(r._code === 2 && /타일 수/.test(r.error), `different tile count refused: ${r.error}`);
    B(p.draft, [{ op: 'settings', set: { bpm: 150 } }]);
    const r2 = M(p.base, p.draft, '--beats', '4-8');
    ok(r2._code === 2 && /(시각|BPM)/.test(r2.error), `different timing refused: ${r2.error}`);
    const r3 = M(p.base, p.base, '--beats', '4-8');
    ok(r3._code === 2, 'same file refused');
    const r4 = M(p.base, other, '--beats', '8-4');
    ok(r4._code === 2, 'bad range refused');
  }

  // 2) the main path
  const p = pair();
  B(p.draft, [
    { op: 'add', beat: 6, what: 'SetFilter', params: { filter: 'Invert', enabled: true, intensity: 100 } },
    { op: 'add', beat: 8.5, what: 'Flash', params: { duration: 1, startColor: '00ff00' } },
    { op: 'add', beat: 9, what: 'PlaySound', params: {} },
    { op: 'add', beat: 5, what: 'EditorComment', params: { comment: 'draft note' } },
    { op: 'add', beat: 14, what: 'MoveCamera', params: { zoom: 222, duration: 1 } },
  ]);
  const orig = bytes(p.base), h0 = hist(p.base);
  const dry = M(p.base, p.draft, '--beats', '4-12', '--dry-run');
  ok(dry._code === 0 && dry.ok && dry.dryRun && !dry.saved && Buffer.compare(bytes(p.base), orig) === 0, 'dry run writes nothing');
  const c = dry.merge.counts;
  ok(c.added === 2 && dry.merge.added.some((x: any) => /Invert/.test(x.label)) && dry.merge.added.some((x: any) => x.eventType === 'Flash'), `effect events in range added (${c.added}: ${dry.merge.added.map((x: any) => x.label).join(' | ')})`);
  ok(dry.merge.notMoved.audio === 1 && dry.merge.notMoved.editor >= 1, `sound and comments not moved (${JSON.stringify(dry.merge.notMoved)})`);
  ok(!dry.merge.added.some((x: any) => x.eventType === 'MoveCamera' && x.beat >= 12), 'event outside the range not moved');
  ok(dry.merge.restore.length === 1 && dry.merge.restore[0].eventType === 'SetFilter' && dry.merge.restore[0].filter === 'Invert' && dry.merge.restore[0].enabled === false, 'boundary: Invert turned off at b');
  ok(dry.merge.exit.some((e: any) => /Invert/.test(e.label) && /복원/.test(e.action)) && /같음/.test(dry.merge.restoreCheck), `exit table + restore check (${dry.merge.restoreCheck})`);
  ok(dry.batch?.dryRun === true && dry.merge.ops.some((o: any) => o.op === 'copy' && o.first), 'went through vfx batch (copy ops, restore first)');
  const real = M(p.base, p.draft, '--beats', '4-12');
  ok(real._code === 0 && real.saved && hist(p.base) === h0 + 1 && real.batch.backups.length === 1, 'merge saved: one history entry, backup');
  ok(filtersAt(p.base, 11.9).includes('Invert') && !filtersAt(p.base, 12).includes('Invert'), 'Invert on inside the range, off at b');
  ok(!show(p.base, '13.5-14.5', 'MoveCamera').some((e: any) => /222/.test(e.label)) && !show(p.base, '4-12', 'PlaySound').length && !show(p.base, '4-12', 'EditorComment').some((e: any) => /draft note/.test(JSON.stringify(e))), 'base did not get the camera at 14, the sound or the comment');
  const t = run(['merge', p.base, p.draft, '--beats', '4-12', '--dry-run']);
  ok(t.status === 0 && /바꿀 것 없음|같음/.test(t.stdout), 'text output works');
  // 3) again: nothing to do
  const again = M(p.base, p.draft, '--beats', '4-12');
  ok(again._code === 0 && !again.saved && again.merge.counts.added === 0 && again.merge.ops.length === 0, `merging again changes nothing (same ${again.merge.counts.same})`);
  const u = J('undo', p.base);
  ok(u.saved !== false && Buffer.compare(bytes(p.base), orig) === 0, 'one undo restores the base bytes');

  // 4) overlap
  {
    const q = pair();
    const ba = B(q.base, [{ op: 'add', beat: 8, what: 'Flash', params: { duration: 1, startColor: 'ff0000' } }]);
    fs.copyFileSync(q.base, q.draft);
    const id = ba.ids[0];
    B(q.draft, [{ op: 'set', id, set: { startColor: '00ff00' } }]);
    const kb = M(q.base, q.draft, '--beats', '4-12', '--dry-run');
    ok(kb.merge.counts.droppedByBase === 1 && kb.merge.counts.added === 0 && kb.merge.counts.removedFromBase === 0, 'keep-base: the clashing draft Flash is dropped');
    const bo = M(q.base, q.draft, '--beats', '4-12', '--dry-run', '--overlap', 'both');
    ok(bo.merge.counts.added === 1 && bo.merge.counts.removedFromBase === 0, 'both: draft Flash added, base kept');
    const rp = M(q.base, q.draft, '--beats', '4-12', '--overlap', 'replace');
    ok(rp.saved && rp.merge.counts.added === 1 && rp.merge.removed.length >= 1 && rp.merge.removed.some((r: any) => r.id === id), `replace: base Flashes in range removed (${rp.merge.removed.length}), draft one added`);
    const fl = show(q.base, '4-12', 'Flash');
    ok(fl.some((e: any) => e.id) && !JSON.stringify(J('show', q.base, '--beats', '8', '--type', 'Flash', '--full')).includes('ff0000'), 'replace: the red base Flash is gone');
    const bad = M(q.base, q.draft, '--beats', '4-12', '--overlap', 'nope');
    ok(bad._code === 2, 'unknown overlap refused');
  }

  // 5) --no-close-state
  {
    const q = pair();
    B(q.draft, [{ op: 'add', beat: 6, what: 'HallOfMirrors', params: { enabled: true } }]);
    const r = M(q.base, q.draft, '--beats', '4-12', '--dry-run', '--no-close-state');
    ok(r.merge.restore.length === 0 && r.merge.exit.some((e: any) => e.label === 'HallOfMirrors' && /보고만/.test(e.action)), 'no-close-state: reported only');
    const r2 = M(q.base, q.draft, '--beats', '4-12', '--dry-run');
    ok(r2.merge.restore.some((e: any) => e.eventType === 'HallOfMirrors' && e.enabled === false), 'close-state: HallOfMirrors off at b');
  }

  // 5b) boundary: track colour (ColorTrack) and camera zoom are restored at b; offs come before ons; a running tween is reported only
  {
    const q = blank();
    B(q.base, [{ op: 'add', beat: 0, what: 'SetFilter', params: { filter: 'Grain', enabled: true, intensity: 100, duration: 0 } }]);
    fs.copyFileSync(q.base, q.draft);
    B(q.draft, [
      { op: 'add', beat: 6, what: 'ColorTrack', params: { trackColor: 'ececec', secondaryTrackColor: 'ffffff', trackStyle: 'Minimal' } },
      { op: 'add', beat: 6, what: 'MoveCamera', params: { zoom: 180, duration: 0 } },
      { op: 'add', beat: 6, what: 'SetFilter', params: { filter: 'Grain', enabled: false, duration: 0 } },
      { op: 'add', beat: 6, what: 'SetFilter', params: { filter: 'Fisheye', enabled: true, intensity: 50, duration: 0 } },
    ]);
    const r = M(q.base, q.draft, '--beats', '4-12', '--dry-run');
    const R = r.merge.restore;
    ok(R.some((e: any) => e.eventType === 'ColorTrack') && R.some((e: any) => e.eventType === 'MoveCamera' && e.zoom != null && !('relativeTo' in e) && !('position' in e)), 'close-state: ColorTrack and camera zoom restored at b (camera without relativeTo / position)');
    const fi = R.filter((e: any) => e.eventType === 'SetFilter');
    ok(fi.length === 2 && fi[0].enabled === false && fi[1].enabled === true, 'restore order: filter off before filter on');
    ok(/같음/.test(r.merge.restoreCheck || ''), `restore check: ${r.merge.restoreCheck}`);
    const s = M(q.base, q.draft, '--beats', '4-12');
    ok(s.saved, 'merge with track / camera restore saved');
    const st = J('state_at', q.base, '--beat', '20', '--only', 'camera,track');
    const st0 = J('state_at', q.draft, '--beat', '2', '--only', 'camera,track');
    ok(Math.round(st.camera.zoom) === Math.round(st0.camera.zoom) && st.track.style.trackStyle === st0.track.style.trackStyle, 'after b: camera zoom and track style back to the base values');
    // base camera tween running across b: report only
    const q2 = blank();
    B(q2.base, [{ op: 'add', beat: 8, what: 'MoveCamera', params: { zoom: 200, duration: 8 } }]);
    fs.copyFileSync(q2.base, q2.draft);
    B(q2.draft, [{ op: 'add', beat: 6, what: 'MoveCamera', params: { zoom: 150, duration: 0 } }]);
    const r2 = M(q2.base, q2.draft, '--beats', '4-12', '--dry-run');
    ok(!r2.merge.restore.some((e: any) => e.eventType === 'MoveCamera') && r2.merge.exit.some((e: any) => e.key === 'cam' && /보고만/.test(e.action)), 'camera tween running at b: reported only');
  }

  // 6) decorations
  {
    const q = pair();
    B(q.base, [{ op: 'deco', action: 'add', deco: { image: 'ai16_ring.png', tag: 'mx', u: 10, visible: false } }]);
    fs.copyFileSync(q.base, q.draft);
    B(q.draft, [
      { op: 'deco', action: 'add', deco: { image: 'ai16_dot.png', tag: 'my', u: 10, visible: true } },
      { op: 'add', beat: 6, what: 'MoveDecorations', params: { tag: 'my', duration: 1, positionOffset: [1, 0] } },
    ]);
    const no = M(q.base, q.draft, '--beats', '4-12', '--dry-run');
    ok(no.merge.notMoved.deco >= 1 && no.merge.counts.decorationsCopied === 0, 'without --decos: deco events stay');
    const yes = M(q.base, q.draft, '--beats', '4-12', '--decos');
    ok(yes.saved && yes.merge.counts.decorationsCopied === 1 && yes.merge.added.some((x: any) => x.eventType === 'MoveDecorations') && yes.merge.decorations.renamed.length === 0, '--decos: decoration + event copied (new tag kept)');
    ok((yes.batch.validate.newErrors || []).length === 0, 'no new validation errors');
    // collision: draft changes the decoration tagged mx and moves it -> copied under mx_m1
    const q2 = pair();
    const b2 = B(q2.base, [{ op: 'deco', action: 'add', deco: { image: 'ai16_ring.png', tag: 'mx', u: 10, visible: false } }]);
    fs.copyFileSync(q2.base, q2.draft);
    B(q2.draft, [{ op: 'deco', action: 'set', tag: 'mx', set: { opacity: 50 } }, { op: 'add', beat: 7, what: 'MoveDecorations', params: { tag: 'mx', duration: 1, rotationOffset: 90 } }]);
    const col = M(q2.base, q2.draft, '--beats', '4-12', '--decos');
    ok(col.saved && col.merge.decorations.renamed.some((r: any) => r.from === 'mx' && r.to === 'mx_m1') && col.merge.counts.decorationsCopied === 1, `tag collision renamed: ${JSON.stringify(col.merge.decorations.renamed)}`);
    const ev = J('show', q2.base, '--beats', '7', '--type', 'MoveDecorations', '--full');
    ok(JSON.stringify(ev).includes('mx_m1'), 'moved event points at the renamed tag');
    ok(b2.ids.length === 1, 'base decoration untouched');
  }

  // 7) core
  {
    const text = fs.readFileSync(path.join(VFX16, 'level.adofai'), 'utf8');
    const base = new AdofaiDoc(text), draft = new AdofaiDoc(text);
    const f = 8;
    base.actions = [...base.actions, new Item({ floor: f, eventType: 'FollowDecoration', tag: 'aa', targetTag: 'bb' })];
    draft.actions = [...draft.actions, new Item({ floor: f, eventType: 'FollowDecoration', tag: 'aa', targetTag: 'cc' })];
    const r = core.planMerge(base, draft, { from: 0, to: 20, decos: true, overlap: 'replace' });
    ok(!r.removed.some((x: any) => x.eventType === 'FollowDecoration') && r.added.some((x: any) => x.eventType === 'FollowDecoration'), 'replace never removes a PACL2 event (only adds)');
    ok(core.classOf('SetSpeed') === 'gameplay' && core.classOf('Twirl') === 'gameplay' && core.classOf('Pause') === 'gameplay' && core.classOf('KeyLimiter') === 'gameplay' && core.classOf('Program') === 'pacl2' && core.classOf('Bloom') === 'effect' && core.classOf('Whatever') === 'unknown', 'event classes');
    const acts = [new Item({ floor: 1, eventType: 'Flash' }), new Item({ floor: 2, eventType: 'Flash', n: 1 }), new Item({ floor: 2, eventType: 'Flash', n: 2 }), new Item({ floor: 3, eventType: 'Flash' })];
    const cp = core.copyInto(acts, [], {}, [{ floor: 2, eventType: 'Bloom', k: 1 }, { floor: 2, eventType: 'Bloom', k: 2 }], [], true);
    ok(cp.acts.map((x: any) => x.obj.eventType + (x.obj.k ?? x.obj.n ?? '')).join(',') === 'Flash,Bloom1,Bloom2,Flash1,Flash2,Flash', 'copy first=true: before the floor\'s events, in given order');
    const cp2 = core.copyInto(acts, [], {}, [{ floor: 2, eventType: 'Program', script: '' }], [], false);
    ok(cp2.acts[3].obj.eventType === 'Program' && cp2.settings?.requiredMods?.includes('PACL2'), 'copy: after the floor\'s events, requiredMods gets PACL2');
    ok(core.checkCopy([{ floor: 999, eventType: 'Flash' }], null, 25) != null && core.checkCopy([{ floor: 1, eventType: 'AddDecoration' }], null, 25) != null && core.checkCopy([{ floor: 1, eventType: 'Flash' }], null, 25) == null, 'copy op input checks');
  }
} finally {
  if (!process.argv.includes('--keep')) fs.rmSync(ROOT, { recursive: true, force: true });
}
console.log(failN ? `${failN} FAIL` : 'all ok');
process.exit(failN ? 1 : 0);
