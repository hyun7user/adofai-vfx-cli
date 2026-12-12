// Tests for `vfx batch` and the in-process API runVfx(), on throw-away copies of gen/out/vfx16 under work/_s1test_cli/.
//   node editor/tests/batch.test.ts          (src: cli/vfx.ts)   VFX=dist node … (built dist/vfx.mjs + dist/js/cli/vfx.js)
// 1) a batch == the same edits run one by one (bytes and ids)   2) one history entry, one undo reverts it all
// 3) dry-run writes nothing   4) a failing op -> nothing written, the error names the op index
// 5) validation refusal / --force / per-op force   6) old ids followed through earlier ops, removed ids refused,
//    pre-batch ids never re-bound to another item when content ids or -2 suffixes shift; deco set keeps the given order
// 7) timing: a bpm change before an add   8) input forms   9) no-op batch   10) deco and settings ops, mixed add+rm
// 11) runVfx in-process == the spawned CLI; exit codes without process.exitCode; concurrency; "-" without stdin
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ED = path.resolve(HERE, '..'), STUDY = path.resolve(ED, '..');
const VFX16 = path.join(STUDY, 'gen/out/vfx16');
const DIST = process.env.VFX === 'dist';
const BIN = DIST ? path.join(ED, 'dist/vfx.mjs') : path.join(ED, 'cli/vfx.ts');
const { runVfx } = await import(pathToFileURL(DIST ? path.join(ED, 'dist/js/cli/vfx.js') : path.join(ED, 'cli/vfx.ts')).href);
let failN = 0;
const ok = (c: boolean, msg: string) => { console.log((c ? 'ok   ' : 'FAIL ') + msg); if (!c) failN++; };

const ROOT = path.join(STUDY, 'work', '_s1test_cli', `batch-${Date.now()}`);
fs.mkdirSync(ROOT, { recursive: true });
let nCopy = 0;
const copy = (name = `c${nCopy++}`) => {
  const d = path.join(ROOT, name);
  fs.mkdirSync(d);
  for (const f of fs.readdirSync(VFX16)) if (f !== 'backup.adofai' && fs.statSync(path.join(VFX16, f)).isFile()) fs.copyFileSync(path.join(VFX16, f), path.join(d, f));
  return path.join(d, 'level.adofai');
};
const run = (args: string[], o: { input?: string; cwd?: string } = {}) => spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8', maxBuffer: 1 << 26, input: o.input, cwd: o.cwd });
const J = (...args: string[]) => { const r = run([...args, '--json']); try { return JSON.parse(r.stdout); } catch { throw new Error(`not JSON from ${args.join(' ')}: ${r.stdout}${r.stderr}`); } };
const B = (lv: string, ops: any, ...flags: string[]) => { const r = run(['batch', lv, JSON.stringify(ops), ...flags, '--json']); let j: any; try { j = JSON.parse(r.stdout); } catch { throw new Error(`not JSON: ${r.stdout}${r.stderr}`); } return { ...j, _code: r.status }; };
const bytes = (f: string) => fs.readFileSync(f);
const same = (a: Buffer, b: Buffer) => Buffer.compare(a, b) === 0;
const hist = (lv: string) => J('history', lv).entries.length;
const bkDir = (lv: string) => path.join(path.dirname(lv), '_vfxedit_backup');
const ORIG = bytes(path.join(VFX16, 'level.adofai'));

const EXAMPLE = [
  { op: 'settings', set: { trackColor: 'ff8800' } },
  { op: 'add', beat: 16, what: 'MoveCamera', params: { zoom: 150, duration: 1, ease: 'OutCubic' } },
  { op: 'add', beat: 18, what: 'glitchBurst' },
  { op: 'set', id: '$1', set: { zoom: 160 } },
  { op: 'mv', ids: ['$2'], by: 0.5 },
  { op: 'rm', ids: ['$2.0'] },
  { op: 'deco', action: 'add', deco: { image: 'ai16_dot.png', tag: 'dots', u: 10, visible: false } },
  { op: 'deco', action: 'set', tag: 'dots', set: { opacity: 50 }, add: { position: [1, 0] } },
  { op: 'deco', action: 'tag', ids: ['$6'], add: 'glow' },
];

try {
  // 1) equivalence with single commands
  const A = copy('eqA'), Bq = copy('eqB');
  const ba = B(A, EXAMPLE);
  ok(ba._code === 0 && ba.ok && ba.saved && ba.ops.length === 9, `batch of 9 ops saved (events ${ba.events}, decorations ${ba.decorations})`);
  const s0 = J('settings', Bq, 'trackColor=ff8800');
  const s1 = J('add', Bq, '--beat', '16', 'MoveCamera', '{"zoom":150,"duration":1,"ease":"OutCubic"}');
  const s2 = J('add', Bq, '--beat', '18', 'glitchBurst');
  const s3 = J('set', Bq, s1.ids[0], 'zoom=160');
  const s4 = J('mv', Bq, ...s2.ids, '--by', '0.5');
  const s5 = J('rm', Bq, s4.ids[0]);
  const s6 = J('deco', 'add', Bq, '{"image":"ai16_dot.png","tag":"dots","u":10,"visible":false}');
  const s7 = J('deco', 'set', Bq, '--tag', 'dots', 'opacity=50', 'position+=[1,0]');
  const s8 = J('deco', 'tag', Bq, s7.ids[0], '--add', 'glow');
  ok([s0, s1, s2, s3, s4, s5, s6, s7, s8].every((x) => x.saved), 'the same 9 edits one by one all saved');
  ok(same(bytes(A), bytes(Bq)), 'batch result is byte-identical to the one-by-one result');
  const seqIds = [s0.ids, s1.ids, s2.ids, s3.ids, s4.ids, [], s6.ids, s7.ids];
  ok(seqIds.every((ids, i) => isDeepStrictEqual(ba.ops[i].ids, ids)), 'ops[i].ids == the ids each single command returned');
  const finalActs = new Set(J('show', Bq, '--all').events.map((e: any) => e.id)), finalDecos = new Set(J('deco', 'list', Bq, '--all').decorations.map((d: any) => d.id));
  const live = (id: string) => finalActs.has(id) || finalDecos.has(id);
  ok(ba.ops.every((o: any) => o.finalIds.every((id: any) => id === null || live(id))) && ba.ops[1].finalIds[0] === s3.ids[0] && ba.ops[2].finalIds[0] === null && ba.ops[4].finalIds[0] === null,
    'finalIds are ids of the saved level (op 1 -> its set result, the removed glitch event -> null)');
  ok(ba.ids.length === 1 + 12 + 1 && ba.ids.every(live) && ba.ids.includes(s3.ids[0]) && ba.ids.includes(ba.ops[8].finalIds[0]), 'top-level ids = every created/changed item that survived, as saved');
  ok(isDeepStrictEqual(ba.idMap, {}), 'idMap empty: no pre-batch item was edited');
  ok(ba.ops[0].info.changes[0].key === 'trackColor' && ba.ops[1].op === 'add' && ba.ops[6].op === 'deco.add' && ba.ops[8].op === 'deco.tag', 'ops carry their label and info');

  // 2) one history entry, one undo reverts the batch, redo brings it back
  ok(hist(A) === 1, 'the batch left exactly one history entry');
  const afterBatch = bytes(A);
  const u = J('undo', A);
  ok(u.saved && same(bytes(A), ORIG), 'one vfx undo restores the original bytes');
  J('redo', A);
  ok(same(bytes(A), afterBatch), 'vfx redo brings the batch result back');

  // 3) dry-run
  const D = copy('dry');
  const bd = B(D, EXAMPLE, '--dry-run');
  ok(bd._code === 0 && bd.ok && bd.saved === false && bd.dryRun === true && !bd.history, 'dry-run: ok, saved:false, dryRun:true, no history');
  ok(same(bytes(D), ORIG) && !fs.existsSync(bkDir(D)), 'dry-run: file unchanged, no _vfxedit_backup/');
  ok(Array.isArray(bd.ops[1].preview) && bd.ops[1].preview[0].eventType === 'MoveCamera' && bd.ops[1].preview[0].zoom === 150 && bd.ops[2].preview.length === 13, 'dry-run: add ops carry the expanded events in preview');
  ok(bd.ids.length === ba.ids.length && isDeepStrictEqual(bd.ops.map((o: any) => o.ids), ba.ops.map((o: any) => o.ids)), 'dry-run: same ids as the real run');
  ok(!('preview' in ba.ops[1]), 'no preview without --dry-run');

  // 4) a failing op -> nothing written, the error names the op
  const F = copy('fail');
  const mc = J('show', F, '--type', 'MoveCamera').events[0].id;
  const cases: [string, any[], number, RegExp | null][] = [
    ['unknown field zom', [{ op: 'add', beat: 4, what: 'MoveCamera', params: { zoom: 150 } }, { op: 'set', id: '$0', set: { zom: 160 } }], 1, /zom → zoom\?/],
    ['unknown id', [{ op: 'settings', set: { zoom: 120 } }, { op: 'set', id: 'e0000000', set: { zoom: 1 } }], 1, /e0000000/],
    ['forward reference "$9"', [{ op: 'add', beat: 4, what: 'MoveCamera', params: { zoom: 150 } }, { op: 'mv', ids: ['$9'], by: 1 }], 1, /앞의 op/],
    ['"$0" with 13 ids in set', [{ op: 'add', beat: 18, what: 'glitchBurst' }, { op: 'set', id: '$0', set: { ease: 'Linear' } }], 1, /13개/],
    ['id removed by an earlier op', [{ op: 'rm', ids: [mc] }, { op: 'set', id: mc, set: { zoom: 120 } }], 1, /op 0 에서 지워졌/],
    ['unknown op mvv', [{ op: 'settings', set: { zoom: 120 } }, { op: 'add', beat: 2, what: 'MoveCamera', params: { zoom: 90 } }, { op: 'mvv', ids: [mc], by: 1 }], 2, /mv\?/],
    ['unknown deco action', [{ op: 'deco', action: 'sett', tag: 'ai16_got', set: { opacity: 5 } }], 0, /set\?/],
    ['unknown op field ida', [{ op: 'rm', ida: [mc] }], 0, /ids\?/],
    ['set with add', [{ op: 'set', id: mc, add: { zoom: 5 } }], 0, /set 에는 add 가 없습니다/],
    ['bad beat type', [{ op: 'add', beat: '16', what: 'MoveCamera' }], 0, /숫자/],
  ];
  for (const [name, ops, k, re] of cases) {
    const r = B(F, ops);
    const good = r._code === 2 && r.ok === false && r.saved === false && r.failed?.index === k && isDeepStrictEqual(r.failed.op, ops[k]) && r.done === k
      && !!r.error && !!r.hint && r.error.startsWith(`op ${k} (`) && (!re || re.test(r.error));
    ok(good, `fails at op ${k}: ${name} -> ${r.error}`);
  }
  ok(same(bytes(F), ORIG) && !fs.existsSync(bkDir(F)), 'after all failures: file byte-identical, no backup, no history');
  const ft = run(['batch', F, JSON.stringify(cases[0][1])]);
  ok(ft.status === 2 && /^오류: op 1 \(set\): /m.test(ft.stderr) && /^고치는 법: /m.test(ft.stderr) && /아무것도 저장하지 않았습니다 \(op 0 은 문제없었음\)/.test(ft.stderr), 'text mode: 오류 / 고치는 법 / 아무것도 저장하지 않았습니다 lines on stderr');

  // 5) validation refusal, --force
  const V = copy('valid');
  const vops = [{ op: 'add', beat: 2, what: 'MoveCamera', params: { zoom: 90 } }, { op: 'add', beat: 3, what: 'show', params: { tags: ['no_such_tag'] } }];
  const v1 = B(V, vops);
  ok(v1._code === 1 && v1.ok === false && v1.saved === false && /검증 오류/.test(v1.error) && v1.validate.newErrors.length === 1 && v1.validate.newErrors[0].op === 1 && v1.ops.length === 2, `a new validation error refuses the save, attributed to op 1 (${v1.validate.newErrors[0]?.where})`);
  ok(v1.failed?.index === 1 && v1.failed.stage === 'validate' && isDeepStrictEqual(v1.failed.op, vops[1]) && /op 1/.test(v1.failed.hint) && v1.hint === v1.failed.hint, `refusal also gives failed.index (op 1) and stage "validate" (${v1.failed?.error})`);
  ok(same(bytes(V), ORIG) && !fs.existsSync(bkDir(V)), 'refused: nothing written');
  const v2 = B(V, vops, '--force');
  ok(v2._code === 0 && v2.saved && v2.validate.newErrors.length === 1 && hist(V) === 1, '--force saves anyway (one history entry)');
  const V3 = copy();
  const v3 = B(V3, [{ ...vops[0] }, { ...vops[1], force: true }]);
  ok(v3._code === 0 && v3.saved && v3.validate.newErrors.length === 1 && v3.validate.newErrors[0].op === 1 && v3.validate.newErrors[0].forced === true && hist(V3) === 1, 'per-op force on the op that made the problem saves (like --force on that one command)');
  const v4 = B(copy(), [{ ...vops[0], force: true }, { ...vops[1] }]);
  ok(v4._code === 1 && !v4.saved && v4.failed?.index === 1, 'force on another op does not lift it');
  // a problem whose "where" names no event (assets: missing image) is found by replaying the ops, not by id
  const V5 = copy(), img = { op: 'deco', action: 'add', force: true, deco: { image: 'nope.png', tag: 'zz', u: 10 } };
  const v6 = B(V5, [{ op: 'add', beat: 2, what: 'MoveCamera', params: { zoom: 90 } }, img, { op: 'add', beat: 3, what: 'MoveCamera', params: { zoom: 91 } }]);
  const v6s = J('deco', 'add', copy(), JSON.stringify(img.deco), '--force', '--dry-run');
  ok(v6._code === 0 && v6.saved && v6s.ok && v6.validate.newErrors.length >= 1 && v6.validate.newErrors.every((x: any) => x.op === 1 && x.forced) && hist(V5) === 1,
    `deco add with "force": true in a batch saves, like vfx deco add --force (${v6.validate.newErrors.map((x: any) => `${x.where} → op ${x.op}`).join(', ')})`);
  const vt = run(['batch', copy(), JSON.stringify(vops)]);
  ok(vt.status === 1 && /\(op 1\)$/m.test(vt.stdout + vt.stderr) && /고치는 법: op 1 /.test(vt.stdout + vt.stderr), 'text mode: the refused problem names its op and the hint names it too');

  // 6) old ids are followed through earlier ops; removed ids are refused
  const AL = copy('alias');
  const x = J('show', AL, '--type', 'MoveCamera').events[0];
  const a1 = B(AL, [{ op: 'set', id: x.id, set: { zoom: 133 } }, { op: 'mv', ids: [x.id], by: 0.25 }]);
  const moved = J('show', AL, '--type', 'MoveCamera', '--all').events.find((e: any) => e.id === a1.idMap[x.id]);
  ok(a1.saved && !!a1.idMap[x.id] && a1.idMap[x.id] !== x.id && a1.ops[1].ids[0] === a1.idMap[x.id] && !!moved && moved.event.zoom === 133 && Math.abs(moved.beat - (x.beat + 0.25)) < 1e-6,
    'set then mv with the pre-batch id: both apply to the same event; idMap[old] = final id');
  const a2 = B(AL, [{ op: 'rm', ids: [a1.idMap[x.id]] }, { op: 'set', id: a1.idMap[x.id], set: { zoom: 1 } }]);
  ok(a2._code === 2 && a2.failed.index === 1 && /op 0/.test(a2.error), `rm then set of that id fails naming op 0 (${a2.error})`);
  // set there and back: the old id comes back and still works
  const a3 = B(AL, [{ op: 'set', id: a1.idMap[x.id], set: { zoom: 150 } }, { op: 'set', id: '$0', set: { zoom: 133 } }, { op: 'set', id: a1.idMap[x.id], set: { ease: 'OutBack' } }]);
  ok(a3.saved && a3.ops[1].ids[0] === a1.idMap[x.id] && a3.ops[2].ids.length === 1, 'set A->B->A: the id that came back resolves to the live event (no alias loop)');

  // 6b) ids that shift during the batch: an op makes A's content equal to B's (A takes B's id, B gets -2)
  const SH = copy('shift'), SH2 = copy('shift2');
  for (const lv of [SH, SH2]) { J('add', lv, '--beat', '16', 'Flash', '{"duration":1}'); J('add', lv, '--beat', '16', 'Flash', '{"duration":2}'); }
  const fl = (lv: string) => J('show', lv, '--type', 'Flash', '--beats', '16', '--all').events;
  const f0 = fl(SH), fa = f0.find((e: any) => e.event.duration === 1).id, fb = f0.find((e: any) => e.event.duration === 2).id;
  const sh = B(SH, [{ op: 'set', id: fa, set: { duration: 2 } }, { op: 'set', id: fb, set: { startColor: '00ff00' } }]);
  B(SH2, [{ op: 'set', id: fb, set: { startColor: '00ff00' } }, { op: 'set', id: fa, set: { duration: 2 } }]);   // no collision in this order
  ok(sh.saved && Object.keys(sh.idMap).length === 2 && sh.ops[0].finalIds[0] !== sh.ops[1].finalIds[0] && same(bytes(SH), bytes(SH2)),
    `A takes B's id after op 0: op 1 still edits B (idMap ${JSON.stringify(sh.idMap)})`);
  const DU = copy('dup'), dupP = '{"duration":1,"startColor":"123456"}';
  J('add', DU, '--beat', '20', 'Flash', dupP); J('add', DU, '--beat', '20', 'Flash', dupP);
  const mineF = (lv: string) => J('show', lv, '--type', 'Flash', '--beats', '20', '--all').events.filter((e: any) => e.event.startColor === '123456');
  const [dx, dx2] = mineF(DU).map((e: any) => e.id).sort();
  const durs = () => mineF(DU).map((e: any) => e.event.duration).sort();
  const du1 = B(DU, [{ op: 'set', id: dx, set: { duration: 3 } }, { op: 'set', id: dx2, set: { duration: 4 } }], '--dry-run');
  ok(du1._code === 0 && du1.ok && /-2$/.test(dx2), `duplicates x / x-2: both pre-batch ids work (${dx}, ${dx2})`);
  const du2 = B(DU, [{ op: 'set', id: dx, set: { duration: 5 } }, { op: 'set', id: dx, set: { duration: 6 } }]);
  ok(du2.saved && isDeepStrictEqual(durs(), [1, 6]), `set x twice edits the same item twice (durations ${durs()})`);
  const DU2 = copy('dup2');
  J('add', DU2, '--beat', '20', 'Flash', dupP); J('add', DU2, '--beat', '20', 'Flash', dupP);
  const y = mineF(DU2).map((e: any) => e.id).sort()[0];
  const du3 = B(DU2, [{ op: 'rm', ids: [y] }, { op: 'set', id: y, set: { duration: 7 } }]);
  ok(du3._code === 2 && du3.failed?.index === 1 && /op 0 에서 지워졌습니다/.test(du3.error), `rm x, set x: refused (not the surviving duplicate) (${du3.error})`);

  // 6c) deco set: ids / "$N.k" in the order the ids were given, like the single command
  const DO = copy('dorder'), DO2 = copy('dorder2');
  const dl = J('deco', 'list', DO).decorations.map((x: any) => x.id), [dA, dB] = [dl[0], dl[1]];
  const ds = B(DO, [{ op: 'deco', action: 'set', ids: [dB, dA], set: { opacity: 33 } }, { op: 'deco', action: 'set', ids: ['$0.0'], set: { opacity: 77 } }]);
  const single = J('deco', 'set', DO2, dB, dA, 'opacity=33');
  const dshowB = J('deco', 'show', DO, ds.idMap[dB]).decorations[0];
  ok(ds.saved && ds.ops[0].info.changes.map((c: any) => c.id).join() === [dB, dA].join() && isDeepStrictEqual(ds.ops[0].ids, single.ids) && dshowB.index === 1 && dshowB.decoration.opacity === 77,
    `deco set ids in the given order (${ds.ops[0].ids.join(' ')} == ${single.ids.join(' ')}); "$0.0" = the first given`);

  // 6d) apply with @file: the history names no temp file
  const APd = path.join(ROOT, 'apply-at'); fs.mkdirSync(APd);
  const sbTmp = path.join(ROOT, 'vfx-mcp-123-456-tmp.json'); fs.copyFileSync(path.join(STUDY, 'gen', 'storyboard.json'), sbTmp);
  const apl = J('apply', path.join(APd, 'level.adofai'), '@' + sbTmp);
  const ahist = J('history', path.join(APd, 'level.adofai')).entries;
  ok(apl.ok && apl.saved && ahist.length === 1 && /직접 준 내용/.test(JSON.stringify(ahist[0])) && !/vfx-mcp-/.test(JSON.stringify(ahist[0])), `apply @file: history "${ahist[0]?.what}"`);

  // 7) timing: a bpm change, then an add at a beat == settings then add one by one
  const T1 = copy('t1'), T2 = copy('t2');
  const tb = B(T1, [{ op: 'settings', set: { bpm: 150 } }, { op: 'add', beat: 8, what: 'MoveCamera', params: { zoom: 120 } }]);
  J('settings', T2, 'bpm=150');
  const tadd = J('add', T2, '--beat', '8', 'MoveCamera', '{"zoom":120}');
  ok(tb.saved && /타일 (\d+)@/.exec(tb.ops[1].what)?.[0] === /타일 (\d+)@/.exec(tadd.what)?.[0] && tb.ops[1].what === tadd.what && same(bytes(T1), bytes(T2)), `bpm change then add: same floor/angle as one by one (${tb.ops[1].what})`);

  // 8) input forms
  const I = copy('input');
  const ops1 = [{ op: 'add', beat: 5, what: 'MoveCamera', params: { zoom: 111 } }];
  const opsFile = path.join(ROOT, 'ops.json');
  fs.writeFileSync(opsFile, JSON.stringify({ ops: ops1 }));
  const i1 = J('batch', I, '@' + opsFile, '--dry-run');
  const i2 = JSON.parse(run(['batch', I, '-', '--dry-run', '--json'], { input: JSON.stringify(ops1) }).stdout);
  const i3 = J('batch', I, JSON.stringify(ops1), '--dry-run');
  ok(i1.ok && i2.ok && i3.ok && i1.ids[0] === i2.ids[0] && i2.ids[0] === i3.ids[0], '@file ({"ops":[…]} wrapper), - via stdin and inline JSON give the same result');
  for (const [bad, re] of [['[]', /배열/], ['{}', /배열/], ['{"op":"add"}', /배열/], ['not json', /JSON이 아닙니다/]] as const) {
    const r = run(['batch', I, bad, '--json']); const j = JSON.parse(r.stdout);
    ok(r.status === 2 && !j.ok && re.test(j.error) && !!j.hint && !j.failed, `bad input ${bad} -> exit 2 with a hint (${j.error})`);
  }
  ok(run(['batch', I]).status === 2 && /ops/.test(run(['batch', I]).stderr), 'missing ops -> exit 2');
  const tx = run(['batch', I, JSON.stringify([...ops1, { op: 'settings', set: { zoom: 130 } }])]);
  ok(tx.status === 0 && /^op 0 add: MoveCamera/m.test(tx.stdout) && /^op 1 settings: 설정 zoom/m.test(tx.stdout) && /^저장함: /m.test(tx.stdout) && /^기록: h/m.test(tx.stdout), 'text mode prints one line per op, then 저장함 / 검증 / 기록');
  ok(same(bytes(copy()), ORIG), '(sanity) fresh copies are the original');

  // 9) no-op batch
  const N = copy('noop');
  const n1 = B(N, [{ op: 'settings', set: { trackColor: 'f2f0e9' } }, { op: 'deco', action: 'set', tag: 'ai16_got', set: { opacity: 100 } }]);
  ok(n1._code === 0 && n1.ok && n1.saved === false && n1.what === '바뀐 것 없음' && n1.ops.every((o: any) => o.noop) && same(bytes(N), ORIG) && !fs.existsSync(bkDir(N)), 'values already set -> saved:false, 바뀐 것 없음, nothing written');
  const n2 = B(N, [{ op: 'add', beat: 5, what: 'MoveCamera', params: { zoom: 111 } }, { op: 'rm', ids: ['$0'] }]);
  ok(n2.ok && n2.saved === false && n2.what === '바뀐 것 없음' && n2.ops[0].finalIds[0] === null && hist(N) === 0, 'add then rm of it -> nothing to save, no history');

  // 10) deco ops, settings op, mixed add + rm
  const DC = copy('deco'), DC2 = copy('deco2');
  const d1 = B(DC, [
    { op: 'deco', action: 'add', deco: { image: 'ai16_dot.png', tag: 'dots', u: 10, visible: false } },
    { op: 'deco', action: 'tag', ids: ['$0'], add: 'glow' },
    { op: 'deco', action: 'rename-tag', from: 'dots', to: 'dots2' },
    { op: 'deco', action: 'set', ids: ['$0'], set: { opacity: 40 }, add: { rotation: 15 } },
  ]);
  const dshow = J('deco', 'show', DC, d1.ops[3].finalIds[0]).decorations[0].decoration;
  ok(d1.saved && dshow.tag === 'dots2 glow' && dshow.opacity === 40 && dshow.rotation === 15 && d1.ops[2].op === 'deco.rename_tag', `deco add/tag/rename_tag/set: tag "${dshow.tag}", opacity ${dshow.opacity}, rotation ${dshow.rotation}`);
  J('deco', 'add', DC2, '{"image":"ai16_dot.png","tag":"dots","u":10,"visible":false}');
  const dl2 = J('deco', 'list', DC2, '--tag', 'dots').decorations[0].id;
  J('deco', 'tag', DC2, dl2, '--add', 'glow'); J('deco', 'rename-tag', DC2, 'dots', 'dots2'); J('deco', 'set', DC2, '--tag', 'dots2', 'opacity=40', 'rotation+=15');
  ok(same(bytes(DC), bytes(DC2)), 'deco ops == the same deco commands one by one (bytes)');
  const d2 = B(DC, [{ op: 'deco', action: 'rm', ids: [d1.ops[3].finalIds[0]] }]);
  ok(d2.saved && d2.decorations[1] === d2.decorations[0] - 1 && same(bytes(DC), ORIG), 'deco rm -> back to the original bytes');
  const d3 = B(DC, [{ op: 'deco', action: 'rm', ids: [mc] }]);
  ok(d3._code === 2 && /장식 id/.test(d3.error), 'deco rm with an event id is refused');
  const ST = copy('set1'), ST2 = copy('set2');
  const st = B(ST, [{ op: 'settings', set: { trackColor: '#FF8800', trackStyle: 'neon' }, add: { zoom: 20 } }]);
  J('settings', ST2, 'trackColor=#FF8800', 'trackStyle=neon', 'zoom+=20');
  ok(st.saved && st.ops[0].info.changes.length === 3 && same(bytes(ST), bytes(ST2)), 'settings op (set + add) == vfx settings (bytes)');
  const st3 = B(ST, [{ op: 'settings', add: { zoom: -20 }, set: { trackColor: 'f2f0e9', trackStyle: 'Standard' } }]);
  ok(st3.saved && same(bytes(ST), ORIG), 'negative add (zoom-=20) and set back -> original bytes');
  const MX = copy('mixed');
  const ev = J('show', MX, '--type', 'MoveCamera').events.map((e: any) => e.id);
  const mx = B(MX, [
    { op: 'add', beat: 5, what: 'MoveCamera', params: { zoom: 111 } },
    { op: 'add', beat: 6, what: 'MoveCamera', params: { zoom: 112 } },
    { op: 'rm', ids: ['$0', ev[0]] },
    { op: 'mv', ids: [ev[1], '$1'], by: 0.5 },
  ]);
  ok(mx.saved && mx.events[1] === mx.events[0] && mx.ops[0].finalIds[0] === null && mx.ops[1].finalIds[0] !== null && mx.ops[2].ids.length === 0, 'mixed add + rm: removed new event -> finalIds null, net event count unchanged');
  ok(mx.idMap[ev[0]] === null && !!mx.idMap[ev[1]] && mx.ids.length === 2 && mx.ids.includes(mx.idMap[ev[1]]) && mx.ids.includes(mx.ops[1].finalIds[0]), 'idMap: removed pre-batch id -> null, moved one -> its new id; ids = the 2 survivors');

  // 11) library API: runVfx in-process == spawned CLI
  const LB = copy('lib');
  const rel = path.relative(STUDY, LB);
  const opsRel = path.relative(STUDY, path.join(ROOT, 'lib-ops.json'));
  fs.writeFileSync(path.join(STUDY, opsRel), JSON.stringify(EXAMPLE));
  for (const args of [['summary', rel, '--json'], ['summary', rel], ['show', rel, '--beats', '0-8', '--json'], ['show', rel, '--beats', '0-8'], ['batch', rel, '@' + opsRel, '--dry-run', '--json'], ['batch', rel, '@' + opsRel, '--dry-run'], ['set', rel, 'e0000000', 'zoom=1']]) {
    const sp = run(args, { cwd: STUDY }), lib = await runVfx(args, { cwd: STUDY });
    ok(lib.out === sp.stdout && lib.err === sp.stderr && lib.code === (sp.status ?? -1), `runVfx(${args.slice(0, 2).join(' ')}${args.includes('--json') ? ' --json' : ''}${args.includes('--dry-run') ? ' --dry-run' : ''}) == spawned CLI (code ${lib.code}, ${lib.out.length} chars)`);
  }
  ok(/"file":"work\\\\_s1test_cli/.test((await runVfx(['summary', rel, '--json'], { cwd: STUDY })).out) || path.sep === '/', 'paths in the output are relative to io.cwd');
  const bad = copy('libbad');
  J('deco', 'add', bad, '{"image":"nope.png","tag":"zz"}', '--force');
  const pe = process.exitCode;
  const vr = await runVfx(['validate', bad]);
  ok(vr.code === 1 && /오류 1/.test(vr.out) && process.exitCode === pe, `failing validate -> code 1, process.exitCode untouched (${process.exitCode})`);
  const [ca, cb] = await Promise.all([runVfx(['summary', LB, '--json']), runVfx(['show', LB, '--beats', '0-4', '--json'])]);
  ok(ca.code === 0 && cb.code === 0 && JSON.parse(ca.out).tiles === 25 && Array.isArray(JSON.parse(cb.out).events), 'two concurrent runVfx calls: both complete, outputs not mixed');
  const sd = await runVfx(['add', LB, '--beat', '3', 'MoveCamera', '-']);
  ok(sd.code === 2 && /표준 입력/.test(sd.err) && same(bytes(LB), ORIG), '"-" without readStdin -> code 2, nothing written');
  const sd2 = await runVfx(['add', LB, '--beat', '3', 'MoveCamera', '-', '--dry-run', '--json'], { readStdin: () => '{"zoom":140}' });
  ok(sd2.code === 0 && JSON.parse(sd2.out).ok, '"-" with readStdin works');
  const ex = await runVfx(['nope']);
  ok(ex.code === 2 && /알 수 없는 명령/.test(ex.err) && ex.out === '', 'unknown command -> code 2 on err');
  let streamed = '';
  const sr = await runVfx(['summary', LB], { stdout: (s: string) => { streamed += s; } });
  ok(sr.out === '' && /타일 25/.test(streamed), 'io.stdout gets the output (and out is empty)');
} finally {
  if (!process.argv.includes('--keep')) fs.rmSync(ROOT, { recursive: true, force: true });
}

console.log(failN ? `\nBATCH FAIL (${failN})` : '\nBATCH PASS');
process.exitCode = failN ? 1 : 0;
