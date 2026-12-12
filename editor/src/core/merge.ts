// `vfx merge`: move the effect events of one beat range [a, b) from a draft level (another copy of the same chart) into the
// base level. This file only plans: it reads two documents and returns batch ops (rm / copy) plus a report; the writing goes
// through `vfx batch` (dry run, validation, backup, one history entry) like every other edit.
//
// Rules (also in the README):
//  - same chart only: tile count, every angle and the tile timing (bpm, SetSpeed, Twirl, Pause …) must match, else refused.
//  - which events move: EFFECT types always, DECO types (MoveDecorations, SetText …, PACL2 Follow/OrbitDecoration) only with
//    decos, PACL2 logic (SetVariable, Program …) only with pacl2. GAMEPLAY, AUDIO, EDITOR types and unknown types never move
//    (counted in the report). A draft event equal (field for field) to a base event in the range is "same" and skipped.
//  - overlap: keep-base = base events stay; a draft event that hits a base event of the same type and target at the same moment
//    is dropped (base wins) · both = base stays, every different draft event is added · replace = base events in the range
//    whose type the draft range has are removed (except ones equal to a draft event), then the draft events are added.
//    replace never removes GAMEPLAY / AUDIO / EDITOR / unknown events (not "effects") nor any PACL2 event (repository rule:
//    PACL2 events are kept; FollowDecoration / OrbitDecoration / logic events are only ever added).
//  - decorations (decos): a tag used by a moved deco event names draft decorations. Same decorations in base -> reused; tag
//    not in base -> the draft decorations are copied; tag in base with different decorations -> the copies get a new tag
//    (<tag>_m<n>) and the moved events are rewritten to it. Draft decorations placed on a tile in the range that base does
//    not have are copied too. Base decorations are never removed or changed.
//  - boundary (closeState): state just before b (filters, Bloom, HallOfMirrors, SetFilterAdvanced, background, camera zoom /
//    rotation when no tween runs there, track colour = ColorTrack style of the floor at b) of the merged
//    level vs base; every difference gets a restore event at b placed before the base events of that moment (copy first:
//    true) so base events at b still take over (offs before ons). A running camera tween, camera position, screen scroll /
//    tile are reported only. Entry at a: what base had on
//    just before a, and whether base / the merged range turn it off or change it inside [a, b) (table).
import { Item } from './doc.ts';
import { floorTimes, eventTime, durationSec, secToBeat, beatToSec, timeToFloor } from './timing.ts';
import type { FloorTimes } from './timing.ts';
import { StateAt } from './stateat.ts';
import { insertActs, itemIds, templateEvent } from './edit.ts';
import { canon } from './util.ts';
import { isPacl2, pacl2Def, pacl2Refs } from './pacl2.ts';
import { modsFor, requiredMods } from './mods.ts';
import { summary as describe } from './describe.ts';

// ---------------------------------------------------------------- event classes (explicit lists)

/** change the chart or how it is played: never moved */
export const GAMEPLAY = ['SetSpeed', 'Twirl', 'Pause', 'Hold', 'MultiPlanet', 'FreeRoam', 'FreeRoamTwirl', 'FreeRoamRemove', 'FreeRoamWarning',
  'AutoPlayTiles', 'ScaleMargin', 'SetPlanetRotation', 'PositionTrack', 'Checkpoint', 'SetConditionalEvents', 'KillPlayer', 'SetInputEvent',
  'KeyLimiter', 'JudgeLimiter', 'DetailedJudgement'];
/** sound: never moved */
export const AUDIO = ['PlaySound', 'SetHitsound', 'SetHoldSound'];
/** editor only: never moved (comments stay with the base level) */
export const EDITOR = ['EditorComment', 'Bookmark'];
/** screen effects: always moved */
export const EFFECT = ['MoveCamera', 'ShakeScreen', 'ScreenTile', 'ScreenScroll', 'SetFilter', 'SetFilterAdvanced', 'HallOfMirrors', 'SetFrameRate',
  'Flash', 'Bloom', 'CustomBackground', 'RecolorTrack', 'MoveTrack', 'AnimateTrack', 'ColorTrack', 'ScalePlanets', 'ScaleRadius', 'Hide',
  'SetDefaultText', 'RepeatEvents'];
/** act on decorations by tag: moved with decos */
export const DECO = ['MoveDecorations', 'SetText', 'SetObject', 'SetParticle', 'EmitParticle', 'FollowDecoration', 'OrbitDecoration'];
/** PACL2 variables / programs / event triggers: moved with pacl2, never removed */
export const PACL2_LOGIC = ['SetVariable', 'OperateVariable', 'CompareVariable', 'ExecuteEvent', 'Program'];
export const DECO_KINDS = ['AddDecoration', 'AddText', 'AddObject', 'AddParticle'];

export type EvClass = 'effect' | 'deco' | 'pacl2' | 'gameplay' | 'audio' | 'editor' | 'unknown';
export function classOf(et: string): EvClass {
  if (EFFECT.includes(et)) return 'effect';
  if (DECO.includes(et)) return 'deco';
  if (PACL2_LOGIC.includes(et)) return 'pacl2';
  if (GAMEPLAY.includes(et)) return 'gameplay';
  if (AUDIO.includes(et)) return 'audio';
  if (EDITOR.includes(et)) return 'editor';
  return 'unknown';
}
export const OVERLAP = ['keep-base', 'replace', 'both'] as const;
export type Overlap = typeof OVERLAP[number];

export type MergeDoc = { actions: Item[]; decorations: Item[]; settings: any; angleData: number[] };
export type MergeOptions = { from: number; to: number; decos?: boolean; pacl2?: boolean; overlap?: Overlap; closeState?: boolean };

const EPS_B = 1e-6, EPS_T = 1e-6;
const r3 = (x: number) => Math.round(x * 1000) / 1000;
const toks = (v: any) => String(v ?? '').split(/\s+/).filter(Boolean);

export class MergeError extends Error { hint: string; constructor(m: string, hint = '') { super(m); this.hint = hint; } }
const fail = (m: string, hint = ''): never => { throw new MergeError(m, hint); };

/** same chart: tile count, angles, tile times */
export function sameChart(base: MergeDoc, draft: MergeDoc, ftA: FloorTimes, ftB: FloorTimes): string | null {
  if (base.angleData.length !== draft.angleData.length) return `타일 수가 다릅니다 (본 ${base.angleData.length} · 초안 ${draft.angleData.length})`;
  for (let i = 0; i < base.angleData.length; i++) if (Math.abs(+base.angleData[i] - +draft.angleData[i]) > 1e-6) return `타일 ${i} 의 각도가 다릅니다 (본 ${base.angleData[i]} · 초안 ${draft.angleData[i]})`;
  for (let i = 0; i < ftA.n; i++) if (Math.abs(ftA.t[i] - ftB.t[i]) > 1e-4) return `타일 ${i} 의 시각이 다릅니다 (본 ${r3(ftA.t[i])}초 · 초안 ${r3(ftB.t[i])}초): bpm·offset·SetSpeed·Twirl·Pause 같은 채보 이벤트가 다름`;
  if (Math.abs(ftA.bpm0 - ftB.bpm0) > 1e-9) return `기본 BPM이 다릅니다 (본 ${ftA.bpm0} · 초안 ${ftB.bpm0})`;
  return null;
}

/** fields of an event that hold decoration tags */
export function decoTagFields(et: string): string[] {
  if (isPacl2(et)) return Object.entries(pacl2Def(et)!.fields).filter(([, F]) => F.ref === 'decoTag').map(([k]) => k);
  return DECO.includes(et) ? ['tag'] : [];
}
function decoTagsOf(a: any): string[] {
  if (a.eventType === 'Program') return pacl2Refs(a).decoTags;
  return decoTagFields(a.eventType).flatMap((k) => toks(a[k]));
}
/** what an event acts on, for keep-base collisions: filter name, decoration tag … */
function targetKey(a: any) {
  if (a.eventType === 'SetFilter' || a.eventType === 'SetFilterAdvanced') return `${a.eventType}:${a.filter}:${a.plane ?? ''}:${a.targetType ?? ''}:${a.targetTag ?? ''}`;
  if (a.eventType === 'Flash') return `Flash:${a.plane ?? ''}`;
  const t = decoTagsOf(a); if (t.length) return `${a.eventType}:${[...t].sort().join(' ')}`;
  return a.eventType;
}

// ---------------------------------------------------------------- batch op "copy" (used by vfx batch)

/** Insert exact copies of event objects (sorted in by floor; first = before the events already on that floor, so they apply
 *  before base events of the same moment) and decoration objects (appended). Adds settings.requiredMods for mod events. */
export function copyInto(acts: Item[], decos: Item[], settings: any, events: any[], decorations: any[], first = false) {
  const evItems = events.map((o) => new Item(structuredClone(o)));
  let A: Item[];
  if (!first) A = insertActs(acts, evItems);
  else {
    A = acts.slice();
    const placed = new Map<number, number>();   // floor -> how many copies already put at its start
    for (const it of evItems) {
      const f = it.obj.floor | 0;
      let k = A.findIndex((x) => (x.obj.floor | 0) >= f);
      if (k < 0) k = A.length;
      k += placed.get(f) || 0;
      A.splice(k, 0, it); placed.set(f, (placed.get(f) || 0) + 1);
    }
  }
  const D = decos.concat(decorations.map((o) => new Item(structuredClone(o))));
  let S: any = null; const modsAdded: string[] = [];
  const need = [...new Set(events.flatMap((x) => modsFor(String(x.eventType))))];
  const req = requiredMods(settings);
  for (const m of need) if (!req.includes(m) && !(m === 'KeyLimiter' && req.includes('PACL2'))) modsAdded.push(m);
  if (modsAdded.length) S = { ...settings, requiredMods: [...(Array.isArray(settings.requiredMods) ? settings.requiredMods : []), ...modsAdded] };
  return { acts: A, decos: D, settings: S, keys: new Set([...evItems, ...decorations.map((o) => ({ obj: o }))].map((it) => canon(it.obj))), modsAdded };
}
/** a "copy" op's lists: events need eventType and a floor inside the level; decorations need an Add* eventType */
export function checkCopy(events: any, decorations: any, tiles: number): string | null {
  if (events != null && !Array.isArray(events)) return 'events 는 이벤트 객체 배열이어야 합니다';
  if (decorations != null && !Array.isArray(decorations)) return 'decorations 는 장식 객체 배열이어야 합니다';
  if (!(events?.length || decorations?.length)) return 'events 나 decorations 가 필요합니다';
  for (const [k, e] of (events || []).entries()) {
    if (!e || typeof e !== 'object' || Array.isArray(e) || typeof e.eventType !== 'string' || !e.eventType) return `events[${k}]: eventType 이 있는 객체여야 합니다`;
    if (DECO_KINDS.includes(e.eventType)) return `events[${k}]: ${e.eventType} 는 decorations 에 넣으세요`;
    if (!Number.isInteger(e.floor) || e.floor < 0 || e.floor >= tiles) return `events[${k}]: floor 가 0~${tiles - 1} 정수가 아닙니다 (${JSON.stringify(e.floor)})`;
  }
  for (const [k, d] of (decorations || []).entries()) if (!d || typeof d !== 'object' || Array.isArray(d) || !DECO_KINDS.includes(d.eventType)) return `decorations[${k}]: eventType 이 ${DECO_KINDS.join('·')} 인 객체여야 합니다`;
  return null;
}

// ---------------------------------------------------------------- state comparison

type SV = { on: boolean; val: string; src: any[]; kind: string; label: string; restorable: boolean; num?: any };
/** the comparable state of one StateAt report: key -> value */
function stateMap(rep: any, objOf: (id: string) => any): Map<string, SV> {
  const m = new Map<string, SV>();
  const srcs = (ids: string[]) => (ids || []).map(objOf).filter(Boolean);
  for (const f of rep.filters || []) {
    if (f.kind === 'SetFilter') m.set('sf:' + f.name, { on: true, val: String(Math.round(f.intensity * 10) / 10), src: srcs(f.ids), kind: 'SetFilter', label: `SetFilter ${f.name}`, restorable: true });
    else if (f.target) m.set(`afx:${f.name}@${f.target}`, { on: true, val: 'on', src: srcs(f.ids), kind: 'SetFilterAdvanced', label: `SetFilterAdvanced ${f.name} (${f.target})`, restorable: true });
    else m.set(`afx:${f.name}@${f.plane}`, { on: true, val: canon(Object.fromEntries(Object.entries(f.props || {}).map(([k, v]) => [k, typeof v === 'number' ? Math.round(v * 10) / 10 : v]))), src: srcs(f.ids), kind: 'SetFilterAdvanced', label: `SetFilterAdvanced ${f.name}${f.plane === 'Background' ? ' (배경)' : ''}`, restorable: true });
  }
  const B = rep.bloom;
  if (B) m.set('bloom', { on: !!B.on, val: B.on ? `${Math.round(B.intensity * 10) / 10}/${Math.round(B.threshold * 10) / 10}/${B.color}` : 'off', src: srcs(B.ids), kind: 'Bloom', label: 'Bloom', restorable: true });
  const S = rep.screen;
  if (S) {
    m.set('hom', { on: !!S.hallOfMirrors, val: S.hallOfMirrors ? 'on' : 'off', src: srcs(S.hallOfMirrorsIds), kind: 'HallOfMirrors', label: 'HallOfMirrors', restorable: true });
    if (S.scroll) m.set('scroll', { on: true, val: S.scroll.speed.join(','), src: srcs(S.scroll.ids), kind: 'ScreenScroll', label: 'ScreenScroll', restorable: false });
    if (S.tile) m.set('tile', { on: true, val: `${S.tile.x},${S.tile.y}`, src: srcs(S.tile.ids), kind: 'ScreenTile', label: 'ScreenTile', restorable: false });
  }
  if (rep.background) m.set('bg', { on: true, val: `${rep.background.color}${rep.background.image ? ' ' + rep.background.image : ''}`, src: srcs(rep.background.ids?.color), kind: 'CustomBackground', label: '배경', restorable: true });
  // camera zoom / rotation: restorable only while no tween runs (a duration-0 restore would cut a running base tween)
  if (rep.camera) m.set('cam', { on: true, val: `zoom ${Math.round(rep.camera.zoom)} rot ${Math.round(rep.camera.rotation)}`, src: [], kind: 'MoveCamera', label: '카메라 줌·회전', restorable: !(rep.camera.moving || []).some((x: string) => x === 'zoom' || x === 'rotation'), num: { zoom: rep.camera.zoom, rotation: rep.camera.rotation } });
  // track colour style (ColorTrack: from its floor on, static)
  if (rep.track) m.set('ct', { on: true, val: canon(rep.track.style), src: srcs(rep.track.ids?.colorTrack), kind: 'ColorTrack', label: '트랙 색 (ColorTrack)', restorable: true, num: rep.track.style });
  return m;
}
const showV = (v: SV | undefined) => (!v || !v.on ? '꺼짐' : v.val === 'on' ? '켜짐' : v.val);
const sameV = (x: SV | undefined, y: SV | undefined) => (!x?.on && !y?.on) || (!!x?.on && !!y?.on && x.val === y.val);

class Probe {
  sa: StateAt; objs: any[] = []; idx = new Map<any, string>();
  constructor(doc: MergeDoc, ft: FloorTimes) {
    this.sa = new StateAt(doc, ft, { only: new Set(['filters', 'bloom', 'screen', 'background', 'camera', 'track']), actId: (o) => { let k = this.idx.get(o); if (!k) { k = 'o' + this.objs.length; this.objs.push(o); this.idx.set(o, k); } return k; } });
  }
  at(t: number) { return stateMap(this.sa.at(t), (id) => this.objs[+id.slice(1)]); }
}

// ---------------------------------------------------------------- plan

export type MergeReport = ReturnType<typeof planMerge>;

export function planMerge(base: MergeDoc, draft: MergeDoc, o: MergeOptions) {
  const overlap: Overlap = o.overlap ?? 'keep-base', closeState = o.closeState !== false;
  if (!OVERLAP.includes(overlap)) fail(`overlap 은 ${OVERLAP.join('·')} 중 하나입니다: ${overlap}`);
  if (!(isFinite(o.from) && isFinite(o.to) && o.to > o.from)) fail(`박 범위가 이상합니다: ${o.from}-${o.to}`, '예: --beats 32-64 (a 이상 b 미만)');
  const ftA = floorTimes(base.angleData, base.settings, base.actions), ftB = floorTimes(draft.angleData, draft.settings, draft.actions);
  const bad = sameChart(base, draft, ftA, ftB);
  if (bad) fail(`같은 채보의 사본이 아닙니다: ${bad}`, '초안은 본 레벨을 복사(vfx stage save 등)한 뒤 이펙트만 고친 파일이어야 합니다.');
  const ft = ftA, ta = beatToSec(ft, o.from), tb = beatToSec(ft, o.to);
  const [fa, da] = timeToFloor(ft, ta), [fb, db] = timeToFloor(ft, tb);
  const beatOf = (a: any) => secToBeat(ft, eventTime(ft, a));
  const inRange = (a: any) => { const b = beatOf(a); return b >= o.from - EPS_B && b < o.to - EPS_B; };
  const baseIds = itemIds(base.actions, 'e');
  const movable = (c: EvClass) => c === 'effect' || (c === 'deco' && !!o.decos) || (c === 'pacl2' && !!o.pacl2);

  // draft events in the range, by class
  const notMoved: Record<string, number> = { gameplay: 0, audio: 0, editor: 0, deco: 0, pacl2: 0, unknown: 0 };
  const unknownTypes = new Set<string>();
  const cand: any[] = [];
  for (const it of draft.actions) {
    const a = it.obj; if (!inRange(a)) continue;
    const c = classOf(String(a.eventType));
    if (movable(c)) cand.push(a);
    else { notMoved[c] = (notMoved[c] || 0) + 1; if (c === 'unknown') unknownTypes.add(String(a.eventType)); }
  }
  // base events in the range (the movable classes only; the rest is never touched)
  const baseIn = base.actions.map((it, i) => ({ a: it.obj, i, id: baseIds[i] })).filter((x) => inRange(x.a) && movable(classOf(String(x.a.eventType))));
  // equal events: multiset by content
  const pool = new Map<string, number[]>();
  for (const x of baseIn) { const k = canon(x.a); if (!pool.has(k)) pool.set(k, []); pool.get(k)!.push(x.i); }
  const sameIdx = new Set<number>(); let same = 0;
  const fresh: any[] = [];
  for (const a of cand) { const l = pool.get(canon(a)); if (l && l.length) { sameIdx.add(l.shift()!); same++; } else fresh.push(a); }

  // overlap
  const removed: { id: string; beat: number; eventType: string; label: string }[] = [], dropped: any[] = [];
  let add: any[] = fresh;
  if (overlap === 'replace') {
    const types = new Set(cand.map((a) => a.eventType));
    // PACL2 events (eventType 33333333~ in the game) are never removed from base (repository rule), only added to
    for (const x of baseIn) if (types.has(x.a.eventType) && !sameIdx.has(x.i) && !isPacl2(String(x.a.eventType))) removed.push({ id: x.id, beat: r3(beatOf(x.a)), eventType: x.a.eventType, label: describe(x.a) });
  } else if (overlap === 'keep-base') {
    const occupied = new Set(baseIn.map((x) => `${targetKey(x.a)}@${eventTime(ft, x.a).toFixed(6)}`));
    add = fresh.filter((a) => { const hit = occupied.has(`${targetKey(a)}@${eventTime(ft, a).toFixed(6)}`); if (hit) dropped.push(a); return !hit; });
  }

  // decorations
  const decoReport = { copied: [] as { tag: string; kind: string; image?: string; why: string }[], renamed: [] as { from: string; to: string }[], reused: [] as string[], missing: [] as string[], programTags: [] as string[] };
  const copyDecos: any[] = [];
  if (o.decos) {
    const baseCanon = new Set(base.decorations.map((it) => canon(it.obj)));
    const baseTokens = new Set(base.decorations.flatMap((it) => toks(it.obj.tag)));
    const draftTokens = new Set(draft.decorations.flatMap((it) => toks(it.obj.tag)));
    const decosWith = (D: Item[], t: string) => D.filter((it) => toks(it.obj.tag).includes(t)).map((it) => it.obj);
    const sameSet = (x: any[], y: any[]) => x.length === y.length && x.map(canon).sort().join('\n') === y.map(canon).sort().join('\n');
    const rename = new Map<string, string>(); const toCopy = new Set<any>();
    const fresh = (t: string) => { let k = 1, n = `${t}_m${k}`; while (baseTokens.has(n) || draftTokens.has(n) || [...rename.values()].includes(n)) n = `${t}_m${++k}`; return n; };
    const used = [...new Set(add.flatMap(decoTagsOf))];
    for (const t of used) {
      const dd = decosWith(draft.decorations, t), bd = decosWith(base.decorations, t);
      if (!dd.length) { decoReport.missing.push(t); continue; }
      if (sameSet(dd, bd)) { decoReport.reused.push(t); continue; }
      for (const d of dd) if (!baseCanon.has(canon(d))) toCopy.add(d);
      if (bd.length) rename.set(t, fresh(t));
    }
    // draft decorations placed on a tile inside the range that base does not have
    for (const it of draft.decorations) {
      const d = it.obj, f = d.floor;
      if (Number.isInteger(f) && f >= fa && f < fb + (db > 1e-6 ? 1 : 0) && !baseCanon.has(canon(d)) && !toCopy.has(d)) { toCopy.add(d); }
    }
    // every token of a copied decoration that base decorations already use gets a new name (else base events would move it)
    for (const d of toCopy) for (const t of toks(d.tag)) if (baseTokens.has(t) && !rename.has(t) && !decoReport.reused.includes(t)) rename.set(t, fresh(t));
    const sw = (s: any) => String(s ?? '').split(/(\s+)/).map((x) => rename.get(x) ?? x).join('');
    for (const d of toCopy) {
      const c = structuredClone(d); if (rename.size) c.tag = sw(c.tag);
      copyDecos.push(c);
      decoReport.copied.push({ tag: c.tag || '', kind: c.eventType, ...(c.decorationImage ? { image: c.decorationImage } : {}), why: toks(d.tag).some((t) => used.includes(t)) ? '옮긴 이벤트가 씀' : '범위 안 타일에 놓인 새 장식' });
    }
    for (const [from, to] of rename) decoReport.renamed.push({ from, to });
    if (rename.size) add = add.map((a) => {
      const fs = decoTagFields(a.eventType); if (!fs.length) { if (a.eventType === 'Program' && pacl2Refs(a).decoTags.some((t) => rename.has(t))) decoReport.programTags.push(pacl2Refs(a).decoTags.filter((t) => rename.has(t)).join(' ')); return a; }
      const c = structuredClone(a); for (const k of fs) if (c[k] != null) c[k] = sw(c[k]); return c;
    });
  }

  // spill: moved events that run past b
  const spill = add.filter((a) => a.duration != null && eventTime(ft, a) + durationSec(ft, a) > tb + EPS_T).map((a) => ({ beat: r3(beatOf(a)), endBeat: r3(secToBeat(ft, eventTime(ft, a) + durationSec(ft, a))), eventType: a.eventType, label: describe(a) }));

  // merged level in memory (no restore yet)
  const rmSet = new Set(removed.map((r) => r.id));
  const keptActs = base.actions.filter((_, i) => !rmSet.has(baseIds[i]));
  const cp = add.length || copyDecos.length ? copyInto(keptActs, base.decorations, base.settings, add, copyDecos) : { acts: keptActs, decos: base.decorations, settings: null };
  const merged: MergeDoc = { actions: cp.acts, decorations: cp.decos, settings: cp.settings ?? base.settings, angleData: base.angleData };

  // entry at a: what base had on just before a, and who turns it off / changes it inside [a, b)
  const PB = new Probe(base, ft), PM = new Probe(merged, ft);
  const times = (D: MergeDoc) => [...new Set(D.actions.map((it) => eventTime(ft, it.obj)).filter((t) => t >= ta - EPS_T && t < tb - EPS_T).map((t) => t.toFixed(9)))].map(Number).sort((x, y) => x - y);
  const before = PB.at(ta - EPS_T);
  const watch = [...before.entries()].filter(([k, v]) => v.on && k !== 'cam' && k !== 'bg' && k !== 'ct');
  const track = (P: Probe, D: MergeDoc) => {
    const res = new Map<string, string>();
    for (const t of [...times(D), tb - EPS_T]) {
      const m = P.at(t);
      for (const [k, v0] of watch) {
        if (res.has(k)) continue;
        const v = m.get(k);
        if (!v?.on) res.set(k, `박 ${r3(secToBeat(ft, t))} 에서 꺼짐`);
        else if (v.val !== v0.val && !v.val.startsWith('{')) res.set(k, `박 ${r3(secToBeat(ft, t))} 에서 ${v0.val} → ${v.val}`);
        else if (v.val !== v0.val) res.set(k, `박 ${r3(secToBeat(ft, t))} 에서 값 바뀜`);
      }
    }
    return res;
  };
  const PB2 = new Probe(base, ft), PM2 = new Probe(merged, ft);
  const tB = track(PB2, base), tM = track(PM2, merged);
  const entry = watch.map(([k, v]) => {
    const b = tB.get(k) ?? '그대로', m = tM.get(k) ?? '그대로';
    return { key: k, label: v.label, before: showV(v), base: b, merged: m, warn: b === '그대로' && m !== '그대로' ? '초안 범위가 끄거나 바꿈 — 의도 확인' : '' };
  });

  // exit at b: merged vs base just before b
  const sB = PB.at(tb - EPS_T), sM = PM.at(tb - EPS_T);
  // ColorTrack is per floor: compare the style the floor at b gets (base events at b included, restore not yet)
  { const aB = new Probe(base, ft).at(tb + EPS_T).get('ct'), aM = new Probe(merged, ft).at(tb + EPS_T).get('ct'); sB.delete('ct'); sM.delete('ct'); if (aB) sB.set('ct', aB); if (aM) sM.set('ct', aM); }
  const restore: any[] = [], exit: any[] = [];
  const [rf, rd] = [fb, db];
  const tpl = (type: string, p: any) => templateEvent(type, p, rf, rd);
  const clone = (src: any, patch: any) => { const c = structuredClone(src); c.floor = rf; if ('angleOffset' in c || rd) c.angleOffset = rd; for (const [k, v] of Object.entries(patch)) if (k in c || k === 'enabled') c[k] = v; return c; };
  for (const k of [...new Set([...sB.keys(), ...sM.keys()])]) {
    const vb = sB.get(k), vm = sM.get(k);
    if (sameV(vb, vm)) continue;
    const any = (vb ?? vm)!;
    let ev: any = null, how = '';
    if (!closeState) how = '보고만 (--no-close-state)';
    else if (!any.restorable) how = '보고만 (수동으로 확인)';
    else if (k.startsWith('sf:')) { const name = k.slice(3); ev = vb?.on ? tpl('SetFilter', { filter: name, enabled: true, intensity: +vb.val, duration: 0, disableOthers: false }) : tpl('SetFilter', { filter: name, enabled: false, intensity: 100, duration: 0, disableOthers: false }); }
    else if (k === 'bloom') {
      if (vb?.on) { const [i, th, c] = vb.val.split('/'); ev = tpl('Bloom', { enabled: true, intensity: +i, threshold: +th, color: c, duration: 0 }); }
      else ev = tpl('Bloom', { enabled: false, duration: 0 });
    } else if (k === 'hom') ev = tpl('HallOfMirrors', { enabled: !!vb?.on });
    else if (k.startsWith('afx:')) {
      const src = vb?.on ? vb.src[vb.src.length - 1] : vm?.src[vm.src.length - 1];
      if (src) ev = clone(src, { enabled: !!vb?.on, duration: 0, disableOthers: false });
      else how = '보고만 (원본 이벤트를 찾지 못함)';
    } else if (k === 'cam') {
      const z0 = vb?.num, z1 = vm?.num;
      if (!vm?.restorable) how = '보고만 (박 b 에서 카메라가 움직이는 중 — 수동으로 확인)';
      else if (z0 && z1) {
        const p: any = {};
        if (Math.round(z0.zoom) !== Math.round(z1.zoom)) p.zoom = r3(z0.zoom);
        if (Math.round(z0.rotation) !== Math.round(z1.rotation)) p.rotation = r3(z0.rotation);
        // only zoom / rotation: no relativeTo / position, so the camera keeps following as before
        ev = { floor: rf, eventType: 'MoveCamera', duration: 0, ...p, angleOffset: rd, ease: 'Linear', eventTag: '' };
      } else how = '보고만 (수동으로 확인)';
    } else if (k === 'ct') {
      const src = vb?.src[vb.src.length - 1];
      if (src) { ev = structuredClone(src); ev.floor = rf; ev.justThisTile = false; delete ev.angleOffset; }
      else {
        const S = base.settings || {}, p: any = {};
        for (const f of ['trackColorType', 'trackColor', 'secondaryTrackColor', 'trackColorAnimDuration', 'trackColorPulse', 'trackPulseLength', 'trackStyle', 'trackTexture', 'trackTextureScale', 'trackGlowIntensity']) if (S[f] !== undefined) p[f] = S[f];
        ev = templateEvent('ColorTrack', { ...p, justThisTile: false }, rf, 0); delete ev.angleOffset;
      }
    } else if (k === 'bg') {
      const src = vb?.src[vb.src.length - 1];
      if (src) ev = clone(src, {});
      else how = '보고만 (본 레벨 배경은 설정값 — 수동으로 확인)';
    }
    if (ev) { restore.push(ev); how = `복원 이벤트 ${ev.eventType}${ev.enabled === false ? ' 끄기' : ''} @ 박 ${r3(o.to)}`; }
    exit.push({ key: k, label: any.label, base: showV(vb), merged: showV(vm), action: how });
  }
  // turning things off first, then on: same moment, but checks that count filters on at once see the real state
  restore.sort((x, y) => (x.enabled === false ? 0 : 1) - (y.enabled === false ? 0 : 1));
  // check: merged + restore just after b == base just after b (restorable keys)
  let restoreCheck: string | null = null;
  if (restore.length) {
    const cp2 = copyInto(merged.actions, merged.decorations, merged.settings, restore, [], true);
    const P3 = new Probe({ ...merged, actions: cp2.acts }, ft), P4 = new Probe(base, ft);
    const a3 = P3.at(tb + EPS_T), a4 = P4.at(tb + EPS_T);
    const diff = [...new Set([...a3.keys(), ...a4.keys()])].filter((k) => { const x = a3.get(k) ?? a4.get(k)!; return x.restorable && !sameV(a3.get(k), a4.get(k)); });
    restoreCheck = diff.length ? `복원 뒤에도 다름: ${diff.join(', ')}` : '복원 뒤 박 b 상태가 본 레벨과 같음';
  }

  // PACL2 notes
  const pacl2Notes: string[] = [];
  const p2moved = add.filter((a) => isPacl2(a.eventType));
  if (p2moved.length) pacl2Notes.push(`PACL2 이벤트 ${p2moved.length}개를 옮김 (${[...new Set(p2moved.map((a) => a.eventType))].join(', ')}); requiredMods 는 copy op 가 채움`);
  if (notMoved.pacl2) pacl2Notes.push(`PACL2 로직 이벤트 ${notMoved.pacl2}개는 옮기지 않음 (--pacl2 로 옮김; 변수·태그 연결은 직접 확인)`);
  const eventTagged = add.filter((a) => a.eventTag);
  if (eventTagged.length) pacl2Notes.push(`eventTag 가 있는 이벤트 ${eventTagged.length}개를 옮김: RepeatEvents·ExecuteEvent·SetConditionalEvents 가 같은 태그를 부르는지 확인`);

  const ops: any[] = [];
  if (removed.length) ops.push({ op: 'rm', ids: removed.map((r) => r.id) });
  if (add.length || copyDecos.length) ops.push({ op: 'copy', ...(add.length ? { events: add } : {}), ...(copyDecos.length ? { decorations: copyDecos } : {}) });
  if (restore.length) ops.push({ op: 'copy', events: restore, first: true });
  const counts = { draftInRange: cand.length + Object.values(notMoved).reduce((x, y) => x + y, 0), movable: cand.length, same, added: add.length, droppedByBase: dropped.length, removedFromBase: removed.length, decorationsCopied: copyDecos.length, restore: restore.length };
  return {
    range: { from: o.from, to: o.to, sec: [r3(ta), r3(tb)], tile: [fa, fb], angle: [r3(da), r3(db)] }, overlap, decos: !!o.decos, pacl2: !!o.pacl2, closeState,
    counts, notMoved, unknownTypes: [...unknownTypes],
    added: add.map((a) => ({ beat: r3(beatOf(a)), eventType: a.eventType, label: describe(a) })),
    dropped: dropped.map((a) => ({ beat: r3(beatOf(a)), eventType: a.eventType, label: describe(a) })),
    removed, decorations: decoReport, spill, entry, exit, restore, restoreCheck, pacl2Notes, ops,
  };
}
