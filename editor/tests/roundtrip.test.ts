// Byte-preservation test for static/js/doc.js.
//   node editor/tests/roundtrip.test.ts LEVEL.adofai [...]
// 1) open + save without edits = identical bytes
// 2) edit one action, delete one, insert one: everything outside those elements unchanged,
//    and the result still parses (lenient) with the expected counts
// 3) parse + timing speed
// 4) settings edits (key by key): change + add + delete -> only those lines differ, unknown keys kept;
//    setting the values back -> identical bytes; a one-line (compact) settings object stays one line
// 5) edit-history patches (core/history.ts): edited text -> patch -> apply forwards and backwards gives the exact bytes
import fs from 'node:fs';
import { AdofaiDoc, Item, lenientParse, patchObject } from '../src/core/doc.ts';
import { diff, apply, invert } from '../src/core/history.ts';
import { floorTimes, eventTime } from '../src/core/timing.ts';

let fail = 0;
for (const p of process.argv.slice(2)) { try {
  const buf = fs.readFileSync(p);
  const text = buf.toString('utf8');
  const t0 = performance.now();
  const doc = new AdofaiDoc(text);
  const t1 = performance.now();
  const ft = floorTimes(doc.angleData, doc.settings, doc.actions);
  let last = 0; for (const it of doc.actions) last = Math.max(last, eventTime(ft, it.obj));
  const t2 = performance.now();
  const same = Buffer.from(doc.serialize(), 'utf8').equals(buf);
  console.log(`${p}\n  ${(buf.length / 1e6).toFixed(2)} MB, floors ${ft.n}, actions ${doc.actions.length}, decorations ${doc.decorations.length}, spaced ${doc.spaced}`);
  console.log(`  parse ${(t1 - t0).toFixed(0)} ms, timing ${(t2 - t1).toFixed(0)} ms, last event ${last.toFixed(2)} s`);
  console.log(`  unchanged save identical: ${same}`);
  if (!same) fail++;
  // edits
  const acts = doc.actions.slice();
  const k = Math.min(3, acts.length - 1);
  acts[k] = acts[k].edited({ ...acts[k].obj, angleOffset: 12.5 });
  const removed = acts.splice(1, 1)[0];
  acts.push(new Item({ floor: 1, eventType: 'Flash', duration: 0.5, plane: 'Foreground', startColor: 'ffffff', startOpacity: 100, endColor: 'ffffff', endOpacity: 0, angleOffset: 0, ease: 'Linear', eventTag: '' }));
  doc.actions = acts;
  const out = doc.serialize();
  const d2 = lenientParse(out.replace(/^﻿/, ''));
  const okCount = d2.actions.length === acts.length && (d2.decorations?.length ?? 0) === doc.decorations.length;
  const okEdit = d2.actions.some((a) => a.angleOffset === 12.5);
  // every untouched original action line still appears verbatim
  let verbatim = 0;
  for (const it of acts) if (it.raw !== null && out.includes(it.raw)) verbatim++;
  const okVerb = verbatim === acts.filter((x) => x.raw !== null).length;
  const okHead = out.slice(0, doc.spans.actions[0]) === text.slice(0, doc.spans.actions[0]);
  console.log(`  edit/delete/insert: counts ${okCount}, edited value ${okEdit}, verbatim ${okVerb}, header bytes ${okHead}, removed ${removed.obj.eventType}`);
  if (!(okCount && okEdit && okVerb && okHead)) fail++;
  // settings, on a fresh document
  const sd = new AdofaiDoc(text), st0 = structuredClone(sd.settings);
  const keys = Object.keys(st0);
  const kNum = keys.find((k) => typeof st0[k] === 'number')!, kDel = keys.find((k) => k !== kNum && typeof st0[k] === 'string')!;
  sd.settings = { ...st0, [kNum]: st0[kNum] + 7, __vfxTest: [1, 2] };
  delete sd.settings[kDel];
  const s1 = sd.serialize();
  const parsed = lenientParse(s1.replace(/^﻿/, '')).settings;
  const okVals = parsed[kNum] === st0[kNum] + 7 && JSON.stringify(parsed.__vfxTest) === '[1,2]' && !(kDel in parsed) && keys.filter((k) => k !== kNum && k !== kDel).every((k) => JSON.stringify(parsed[k]) === JSON.stringify(st0[k]));
  const okRest = s1.slice(sd.spans.settings[1] + (s1.length - text.length)) === text.slice(sd.spans.settings[1]) && s1.slice(0, sd.spans.settings[0]) === text.slice(0, sd.spans.settings[0]);
  // change + add, then back (a deleted key would come back at the end, so it is left out here)
  const sb = new AdofaiDoc(text); sb.settings = { ...st0, [kNum]: st0[kNum] + 7, __vfxTest: { x: 1 } };
  const sb2 = new AdofaiDoc(sb.serialize()); sb2.settings = structuredClone(st0);
  const okBack = sb2.serialize() === text;
  const sd3 = new AdofaiDoc(text); sd3.settings = structuredClone(st0); sd3.settings[kNum] += 1; sd3.settings[kNum] -= 1;
  const okNoop = sd3.serialize() === text && !sd3.dirty;
  const one = '{"a":1,"b":[1,2],"c":"x"}';
  const okOne = patchObject(one, JSON.parse(one), { a: 2, b: [1, 2], d: true }) === '{"a":2,"b":[1,2],"d":true}';
  console.log(`  settings: values ${okVals}, outside settings unchanged ${okRest}, unchanged settings = same bytes ${okNoop}, one-line object ${okOne}, change + add then back = same bytes ${okBack}`);
  if (!(okVals && okRest && okNoop && okOne && okBack)) fail++;
  // history patches between the original and the edited / settings-patched texts
  let okPatch = true, maxHunks = 0;
  for (const b of [out, s1, sb.serialize()]) {
    const pt = diff(text, b);
    if (!pt) { okPatch = false; continue; }
    maxHunks = Math.max(maxHunks, pt.length);
    const f = apply(text, pt), r = apply(b, invert(pt));
    if (!f.ok || f.text !== b || !r.ok || r.text !== text) okPatch = false;
  }
  const stale = diff(text, out)!;
  const okRefuse = stale.length > 0 && !apply(sb.serialize(), invert(stale)).ok;
  console.log(`  history patches: forwards/backwards exact ${okPatch} (max ${maxHunks} hunks), stale patch refused ${okRefuse}`);
  if (!(okPatch && okRefuse)) fail++;
} catch (e) { console.log(`${p}\n  ERROR ${e.stack.split('\n').slice(0, 2).join(' ')}`); fail++; } }
console.log(fail ? 'ROUNDTRIP FAIL' : 'ROUNDTRIP PASS');
process.exitCode = fail ? 1 : 0;
