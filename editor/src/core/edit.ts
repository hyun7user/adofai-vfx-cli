// Editing operations shared by the browser editor and the `vfx` command-line tool: where an event
// goes in the file, building events from presets / templates, tag renames, stable ids, and
// "did you mean" suggestions for unknown names.
import { Item } from './doc.ts';
import { timeToFloor, Chart } from './timing.ts';
import type { FloorTimes } from './timing.ts';
import { Ctx, expand, MACROS, ARG_HELPERS, ARG_HIDDEN, NORM_TECH, NORM_OPT } from './macros.ts';
import type { LevelCtx } from './macros.ts';
import { PALETTE, templates } from './presets.ts';
import { refdict } from './validate.ts';
import { canon } from './util.ts';
import { isPacl2, pacl2Fields, pacl2Template, PACL2_FIELD_HINTS } from './pacl2.ts';

/** Insert keeping the file grouped by floor (each after the last action on <= its floor). */
export function insertActs(acts: Item[], items: Item[]) {
  const out = acts.slice();
  for (const it of items) {
    const f = it.obj.floor | 0;
    let k = out.length;
    while (k > 0 && (out[k - 1].obj.floor | 0) > f) k--;
    out.splice(k, 0, it);
  }
  return out;
}

/** Expand a macro preset at song time `t` (seconds). `until` / `offAt` may be "+Nb" = N beats later.
 *  `level` (decorations, settings, image sizes) enables `size` and the zoom-scaled defaults. */
export function presetEvents(ft: FloorTimes, name: string, params: Record<string, any>, t: number, level: LevelCtx | null = null) {
  params = structuredClone(params);
  const [f, d] = timeToFloor(ft, t);
  for (const k of ['until', 'offAt']) if (typeof params[k] === 'string' && /^\+?-?[\d.]+b$/.test(params[k])) params[k] = timeToFloor(ft, t + parseFloat(params[k]) * 60 / ft.bpm[f]);
  const meta = { bpm: ft.bpm[f], FS: 279, prefix: '', floors: 1 };
  const ctx = new Ctx({ meta, palette: PALETTE }, new Chart(meta));
  ctx.level = level;
  const events = expand(ctx, { ...params, do: name, at: [f, d] });
  return { events, warnings: ctx.warnings, at: [f, d] as [number, number], settings: ctx.settingsPatch };
}

/** One event of `type` at [floor, angleOffset], from the most common real v19 field set, with `params` on top. */
export function templateEvent(type: string, params: Record<string, any>, f: number, d: number) {
  if (isPacl2(type)) return pacl2Template(type, params, f, d);
  const tpl = templates()[type];
  if (!tpl) throw new Error(`unknown eventType '${type}'`);
  const obj: Record<string, any> = structuredClone(tpl);
  for (const [k, v] of Object.entries(params)) if (k !== 'floor' && k !== 'angleOffset' && k !== 'eventType') obj[k] = v;
  obj.floor = f;
  if ('angleOffset' in obj || d) obj.angleOffset = d;
  return obj;
}

const tokens = (s: any) => String(s ?? '').split(/\s+/).filter(Boolean);

/** Rename one tag token on decorations (tag) and events (tag, eventTag). */
export function renameTag(acts: Item[], decos: Item[], from: string, to: string) {
  const sw = (s: any) => String(s).split(/(\s+)/).map((t) => (t === from ? to : t)).join('');
  const has = (s: any) => tokens(s).includes(from);
  let n = 0;
  const A = acts.map((it) => {
    const a = it.obj; if (!has(a.tag) && !has(a.eventTag)) return it;
    const o = { ...a }; if (has(a.tag)) o.tag = sw(a.tag); if (has(a.eventTag)) o.eventTag = sw(a.eventTag);
    n++; return it.edited(o);
  });
  const D = decos.map((it) => { if (!has(it.obj.tag)) return it; n++; return it.edited({ ...it.obj, tag: sw(it.obj.tag) }); });
  return { acts: A, decos: D, changed: n };
}

// ------------------------------------------------------------------ ids

function fnv(s: string) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(36).padStart(7, '0');
}
/** Stable ids from content: an event keeps its id while other events are added, removed or edited.
 *  Identical events get -2, -3… in file order. Editing an event gives it a new id. */
export function itemIds(items: Item[], prefix: string): string[] {
  const seen = new Map<string, number>();
  return items.map((it) => {
    const base = prefix + fnv(canon(it.obj)), k = (seen.get(base) || 0) + 1;
    seen.set(base, k);
    return k === 1 ? base : `${base}-${k}`;
  });
}

// ------------------------------------------------------------------ suggestions

export function editDistance(a: string, b: string) {
  a = a.toLowerCase(); b = b.toLowerCase();
  const d = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = d[0]; d[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const t = d[j];
      d[j] = Math.min(d[j] + 1, d[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = t;
    }
  }
  return d[b.length];
}
/** closest candidate, if it is close enough to be a typo */
export function suggest(word: string, cands: Iterable<string>): string | null {
  let best: string | null = null, bd = Infinity;
  for (const c of cands) {
    const dist = c.toLowerCase().startsWith(word.toLowerCase()) && word.length >= 3 ? 0.5 : editDistance(word, c);
    if (dist < bd) { bd = dist; best = c; }
  }
  return best && bd <= Math.max(2, Math.floor(word.length / 3)) ? best : null;
}

/** every field name real levels use for this eventType */
export function knownFields(eventType: string): Set<string> {
  if (isPacl2(eventType)) return pacl2Fields(eventType);
  const E = refdict.events[eventType];
  const s = new Set<string>();
  if (E) { for (const ks of E.keysets) for (const k of ks.keys) s.add(k); for (const k of Object.keys(E.fields)) s.add(k); }
  return s;
}
/** fields of `obj` no real level uses for its eventType, each with a suggestion */
export function unknownFields(obj: Record<string, any>): { key: string; guess: string | null }[] {
  const known = knownFields(obj.eventType);
  if (!known.size) return [];
  const hint = (k: string) => (isPacl2(obj.eventType) && known.has(PACL2_FIELD_HINTS[k]) ? PACL2_FIELD_HINTS[k] : null);
  return Object.keys(obj).filter((k) => !known.has(k)).map((key) => ({ key, guess: suggest(key, known) ?? hint(key) }));
}
export const eventTypes = () => Object.keys(refdict.events);
export const macroNames = () => Object.keys(MACROS);

/** Argument names a macro reads (from its own req()/opt()/tagList() calls, so the list never drifts from the code). */
export function macroArgs(name: string): { required: string[]; optional: string[] } {
  const fn = MACROS[name]; if (!fn) return { required: [], optional: [] };
  // the macro's own source plus the arg-reading helpers it calls (and the ones those call)
  let src = fn.toString();
  for (let grew = true; grew;) {
    grew = false;
    for (const [h, f] of Object.entries(ARG_HELPERS)) {
      if (new RegExp(`\\b${h}\\(`).test(src) && !src.includes(f.toString())) { src += '\n' + f.toString(); grew = true; }
    }
  }
  const req = new Set<string>(), opt = new Set<string>();
  for (const m of src.matchAll(/\b(?:req|tagList)\(\s*\w+\s*,\s*'(\w+)'/g)) req.add(m[1]);
  for (const m of src.matchAll(/\bopt\(\s*\w+\s*,\s*'(\w+)'/g)) if (!req.has(m[1])) opt.add(m[1]);
  opt.add('eventTag');
  if (NORM_TECH.has(name) || NORM_OPT.has(name)) opt.add('beatUnit');   // read by expand(): 정규화 박 "norm" | 타일 BPM 박 "tile"
  for (const k of ARG_HIDDEN[name] || []) opt.delete(k);
  return { required: [...req], optional: [...opt] };
}

/** If an event's field set is not one real levels use, add the fields missing from the smallest real
 *  set that contains it (v19 sets first), with template defaults. Returns the names it filled. */
export function fillToRealKeyset(obj: Record<string, any>): { obj: Record<string, any>; filled: string[] } {
  const E = refdict.events[obj.eventType]; if (!E) return { obj, filled: [] };
  const have = Object.keys(obj);
  const same = (ks: string[]) => ks.length === have.length && have.every((k) => ks.includes(k));
  if (E.keysets.some((ks) => same(ks.keys))) return { obj, filled: [] };
  const sup = E.keysets.filter((ks) => have.every((k) => ks.keys.includes(k)))
    .sort((a, b) => Number(b.v19) - Number(a.v19) || a.keys.length - b.keys.length)[0];
  if (!sup) return { obj, filled: [] };
  const tpl = templates()[obj.eventType] || {}, o = { ...obj }, filled: string[] = [];
  for (const k of sup.keys) if (!(k in o)) { o[k] = structuredClone(tpl[k] ?? null); filled.push(k); }
  return { obj: o, filled };
}
