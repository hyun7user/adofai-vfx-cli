// Static checker for .adofai levels — port of gen/vfxgen/validate.py.
//
// Uses src/data/refdict.json, a sanitized field dictionary (event/field names, value types, enum
// names; no values from anyone's levels). Differences from the Python checker, all on purpose:
//   * no "outside the real range" INFO lines (numeric ranges were not exported)
//   * int vs float is decided by value (the text "1.0" counts as int)
//   * image / song existence is checked against the file list the caller passes
//   * hitsound values that are sound file names (custom sounds) are accepted
//   * a SetFilter filter name the reference never saw but the game has (core/gamefilters.ts) is a WARN, not an ERROR
//   * the same for the game's own event list (core/gameevents.ts, game 3.4.0): an eventType, a field or an enum value
//     the reference levels never used but the game defines is a WARN "check it in the game"; the game's field names,
//     value types and enum values are then checked (a mismatch is an ERROR). What the game does not know stays an ERROR.
//     Fields the reference saw but the game list lacks (AddDecoration failHitbox, CustomBackground unscaledSize) are
//     accepted as before. PACL2 events keep their own rules.
//   * an event tag that matches no decoration is a WARN, not an ERROR: the game loads the level and the
//     event simply does nothing (real levels keep such leftovers, e.g. 242 in one large level). Tools
//     that edit (the vfx CLI) still refuse to *add* one, since a new one is almost always a typo.
//   * mod events (core/mods.ts, e.g. PACL2's Program) are not "unknown eventType" ERRORs: INFO when
//     settings.requiredMods lists the mod, WARN when it does not. Any other unknown eventType in a level
//     that declares requiredMods is a WARN (probably a mod we have no list for); without mods it stays an ERROR.
import REF from '../data/refdict.json' with { type: 'json' };
import { lenientParse, pathDataToAngles } from './doc.ts';
import { floorTimes, eventTime } from './timing.ts';
import { Chart } from './timing.ts';
import { tname, pyRepr, pyStr, pySorted } from './util.ts';
import { modsFor, modUsage, requiredMods } from './mods.ts';
import type { ModUsage } from './mods.ts';
import { isPacl2, checkPacl2, pacl2Refs, PACL2 } from './pacl2.ts';
import { GAME_FILTERS } from './gamefilters.ts';
import { gameKnowsEvent, gameField, COMMON_KEYS, GAME_EVENTS_VERSION } from './gameevents.ts';
import type { GameField } from './gameevents.ts';

export type Severity = 'ERROR' | 'WARN' | 'INFO';
export type Finding = { severity: Severity; where: string; message: string };
export type Report = { items: Finding[]; errors: number; warnings: number; info: number; level: any; mods: ModUsage };

type Field = { types: string[]; v19types: string[]; elem: string[]; values?: string[] };
type EventDef = { keysets: { keys: string[]; v19: boolean; versions: string[] }[]; fields: Record<string, Field> };
export const refdict = REF as unknown as {
  enumFields: string[]; colorFields: string[]; sparse: string[];
  events: Record<string, EventDef>; sfa: Record<string, { propsets: string[][]; proptypes: Record<string, string[]> }>;
  settings19: string[];
};

const SPARSE = new Set(refdict.sparse);
const ENUM_FIELDS = new Set(refdict.enumFields);
const COLOR_FIELDS = new Set(refdict.colorFields);
const HEX = /^[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/;
const VEC2 = new Set(['position', 'positionOffset', 'scale', 'pivotOffset', 'parallax', 'parallaxOffset', 'tile']);
const valueSets = new Map<Field, Set<string>>();
const vals = (f: Field | undefined) => {
  if (!f) return new Set<string>();
  let s = valueSets.get(f);
  if (!s) { s = new Set(f.values || []); valueSets.set(f, s); }
  return s;
};

const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);
const split = (s: any) => String(s ?? '').split(/\s+/).filter(Boolean);
const fmtNum = (v: any) => (v === undefined ? '-' : pyStr(v));
export const whereOf = (i: number, a: any, kind = 'act') => `${kind}#${i} f${fmtNum(a.floor)}@${fmtNum(a.angleOffset)} ${pyStr(a.eventType ?? null)}`;
const pyG = (x: number) => (Number.isInteger(x) ? String(x) : String(Number(x.toPrecision(6))));

class Rep {
  items: Finding[] = [];
  add(severity: Severity, where: string, message: string) { this.items.push({ severity, where, message }); }
  count(s: Severity) { return this.items.filter((x) => x.severity === s).length; }
}

const refKnownCache = new Map<string, Set<string>>();
/** every key refdict saw for this event (key sets and field list) */
function knownRef(et: string, E: EventDef) {
  let s = refKnownCache.get(et);
  if (!s) { s = new Set([...E.keysets.flatMap((k) => k.keys), ...Object.keys(E.fields)]); refKnownCache.set(et, s); }
  return s;
}
const GAME_KNOWS =`the game knows it (game ${GAME_EVENTS_VERSION} event list): check it in the game`;
/** a value against the game's own definition of its field (core/gameevents.ts): wrong JSON type or unknown enum value */
function checkGameValue(et: string, k: string, v: any, g: GameField, wh: string, rep: Rep) {
  const t = tname(v);
  if (t !== 'null' && g.json && !g.json.includes(t)) rep.add('ERROR', wh, `${k} has type ${t}; the game's ${et}.${k} is ${g.type}`);
  else if (t === 'str' && g.values && !g.values.includes(v) && !(k === 'hitsound' && /\.(ogg|wav|mp3|aiff?)$/i.test(v)))
    rep.add('ERROR', wh, `${k}=${pyRepr(v)} is not a value the game knows for ${et}.${k}`);
}
/** an event refdict never saw but the game defines: every field must be one of the game's, with a matching value */
function checkGameEvent(a: any, et: string, wh: string, rep: Rep) {
  for (const [k, v] of Object.entries(a)) {
    if (COMMON_KEYS.has(k)) continue;
    const g = gameField(et, k);
    if (!g) rep.add('ERROR', wh, `${k} is not a field of ${et} in the game (game ${GAME_EVENTS_VERSION})`);
    else checkGameValue(et, k, v, g, wh, rep);
  }
}

function checkItem(a: any, wh: string, rep: Rep, prefix: string | null, req: string[] = []) {
  const et = a.eventType;
  // PACL2's events are checked against the PACL2 dictionary even where refdict saw the name (old KeyLimiter-mod levels)
  const E = typeof et === 'string' && isPacl2(et) ? undefined : refdict.events[et];
  if (!E) {
    const mods = typeof et === 'string' ? modsFor(et) : [];
    const checked = typeof et === 'string' && isPacl2(et) ? `fields checked against PACL2 ${PACL2.version}` : 'fields not checked';
    if (mods.length && mods.some((m) => req.includes(m))) rep.add('INFO', wh, `${mods[0]} mod event ${pyRepr(et)} (needs mod ${mods.join(' or ')}; ${checked})`);
    else if (mods.length) rep.add('WARN', wh, `${pyRepr(et)} is a ${mods.join(' or ')} mod event but settings.requiredMods ${pyRepr(req)} does not list it (players without the mod cannot play the level)`);
    else if (gameKnowsEvent(et)) {
      // a vanilla event no reference level used (Checkpoint, KillPlayer, SetInputEvent …): checked against the game's own list
      rep.add('WARN', wh, `eventType ${pyRepr(et)} not seen in real levels, but ${GAME_KNOWS}`);
      checkGameEvent(a, et, wh, rep);
      return;
    }
    else if (req.length) rep.add('WARN', wh, `unknown eventType ${pyRepr(et ?? null)}; the level requires mods ${pyRepr(req)}, so it is probably a mod event (fields not checked)`);
    else rep.add('ERROR', wh, `unknown eventType ${pyRepr(et ?? null)} (never seen in the reference levels)`);
    if (typeof et === 'string' && isPacl2(et)) for (const f of checkPacl2(a)) rep.add(f.severity, wh, f.message);
    return;
  }
  // fields no reference level used for this event but the game defines (MoveDecorations cropPivotOffset, SetObject
  // trackGlowColor …): a WARN, and the key-set check below looks at the other keys
  const refKnown = knownRef(et, E);
  const gx = pySorted(Object.keys(a).filter((k) => !refKnown.has(k) && !COMMON_KEYS.has(k) && gameField(et, k)));
  if (gx.length) rep.add('WARN', wh, `${gx.length > 1 ? `fields ${pyRepr(gx)}` : `field ${pyRepr(gx[0])}`} not seen in real levels for ${et}, but ${GAME_KNOWS}`);
  const keys = pySorted(Object.keys(a).filter((k) => !gx.includes(k)));
  const v19 = E.keysets.filter((k) => k.v19);
  const hit = E.keysets.find((k) => sameSet(pySorted(k.keys), keys));
  if (hit && hit.v19) { /* ok */ } else if (hit) {
    // a subset of a v19 event's fields loads fine (the game fills the rest with defaults): information, not a warning
    rep.add('INFO', wh, `key set only seen in version ${hit.versions.join(',')} files, not in v19`);
  } else {
    const pool = v19.length ? v19 : E.keysets;
    const union = new Set(pool.flatMap((k) => k.keys));
    let inter = pool.length ? new Set(pool[0].keys) : new Set<string>();
    for (const k of pool.slice(1)) inter = new Set([...inter].filter((x) => k.keys.includes(x)));
    const ks = new Set(keys);
    const extra = pySorted(keys.filter((k) => !union.has(k)));
    const missing = pySorted([...inter].filter((k) => !ks.has(k)));
    if (SPARSE.has(et) && !extra.length && !missing.length) {
      rep.add('INFO', wh, `key combination not seen in v19 files (all keys valid for ${et}): ${keys.join(' ')}`);
    } else {
      let near = pool[0]?.keys || [], nd = Infinity;
      for (const k of pool) {
        const s = new Set(k.keys);
        const d = keys.filter((x) => !s.has(x)).length + k.keys.filter((x) => !ks.has(x)).length;
        if (d < nd) { nd = d; near = k.keys; }
      }
      const ns = new Set(near);
      rep.add('ERROR', wh, `key set not seen for ${et}. extra ${pyRepr(extra)}, missing ${pyRepr(missing)}; nearest real set differs by +${pyRepr(pySorted(keys.filter((x) => !ns.has(x))))} -${pyRepr(pySorted(near.filter((x) => !ks.has(x))))}`);
    }
  }
  for (const [k, v] of Object.entries(a)) {
    const f = E.fields[k];
    if (!f) { const g = gx.includes(k) ? gameField(et, k) : null; if (g) checkGameValue(et, k, v, g, wh, rep); continue; }
    const t = tname(v);
    const types = f.v19types.length ? f.v19types : f.types;
    if (!types.includes(t)) {
      if (t === 'float' && types.includes('int')) rep.add('WARN', wh, `${k}=${pyRepr(v)} is float; real files only have int here`);
      else if (!(t === 'int' && types.includes('float'))) rep.add('ERROR', wh, `${k} has type ${t}; real files have ${pyRepr(pySorted(types))}`);
    }
    if (t === 'list') {
      for (const x of v as any[]) {
        const xt = tname(x);
        if (f.elem.length && !f.elem.includes(xt) && !(xt === 'int' && f.elem.includes('float')) && !(xt === 'float' && f.elem.includes('int')))
          rep.add('ERROR', wh, `${k} element ${pyRepr(x)} type ${xt}; real files have ${pyRepr(pySorted(f.elem))}`);
      }
    }
    if (ENUM_FIELDS.has(k)) {
      // a custom sound file name (PlaySound etc.) is the level's own content, not game vocabulary;
      // those names were kept out of refdict.json, so they are accepted here
      if (t === 'str' && k === 'hitsound' && /\.(ogg|wav|mp3|aiff?)$/i.test(v as string)) { /* custom sound */ }
      else if (t === 'str' && !vals(f).has(v as string) && et === 'SetFilter' && k === 'filter' && GAME_FILTERS.includes(v as string)) {
        // a game filter the level DB never saw (NightVision, SuperDot, Handheld, Tunnel, Weird3D, Petals …): real, just rare
        rep.add('WARN', wh, `${k}=${pyRepr(v)} not seen in real levels for ${et}, but it is a game filter: check it in the game`);
      } else if (t === 'str' && !vals(f).has(v as string) && gameField(et, k)?.values?.includes(v as string)) {
        // an enum value the game has for this field but no reference level used (new hitsounds, Checkpoint icons …)
        rep.add('WARN', wh, `${k}=${pyRepr(v)} not seen in real levels for ${et}, but ${GAME_KNOWS}`);
      } else if (t === 'str' && !vals(f).has(v as string)) {
        const anywhere = Object.values(refdict.events).some((G) => vals(G.fields[k]).has(v as string));
        rep.add(anywhere ? 'WARN' : 'ERROR', wh, `${k}=${pyRepr(v)} not seen for ${et}${anywhere ? ' (seen on other event types)' : ''}`);
      } else if (t === 'list' && (v as any[]).length === 2 && typeof (v as any[])[1] === 'string' && !vals(f).has('@' + (v as any[])[1])) {
        rep.add('ERROR', wh, `${k} tile reference ${pyRepr(v)} not seen`);
      }
    }
    if (COLOR_FIELDS.has(k) && typeof v === 'string' && !HEX.test(v)) rep.add('ERROR', wh, `${k}=${pyRepr(v)} is not rrggbb/rrggbbaa hex`);
    if (VEC2.has(k) && Array.isArray(v) && v.length !== 2) rep.add('ERROR', wh, `${k} must have 2 elements`);
    if (prefix && (k === 'tag' || k === 'eventTag' || k === 'decorationImage') && typeof v === 'string' && v) {
      for (const tok of split(v)) if (!tok.startsWith(prefix)) rep.add('WARN', wh, `${k} token ${pyRepr(tok)} lacks prefix ${prefix}`);
    }
  }
  if (et === 'SetFilterAdvanced') {
    const S = refdict.sfa[a.filter];
    const fp = a.filterProperties;
    if (!S) rep.add('ERROR', wh, `SetFilterAdvanced filter ${pyRepr(a.filter ?? null)} never seen`);
    else if (fp && typeof fp === 'object' && !Array.isArray(fp)) {
      const pk = pySorted(Object.keys(fp));
      const sets = S.propsets.map((p) => pySorted(p));
      if (!sets.some((s) => sameSet(s, pk))) {
        const union = new Set(sets.flat());
        if (pk.every((x) => union.has(x))) rep.add('WARN', wh, `filterProperties key set unseen for ${a.filter}: ${pyRepr(pk)}`);
        else rep.add('ERROR', wh, `filterProperties keys ${pyRepr(pySorted(pk.filter((x) => !union.has(x))))} not seen for ${a.filter} (seen: ${pyRepr(sets.slice(0, 3))})`);
      }
      for (const [k, pv] of Object.entries(fp)) {
        const pt = S.proptypes[k];
        const tp = tname(pv);
        if (pt && !pt.includes(tp) && ![tp, ...pt].every((x) => x === 'int' || x === 'float'))
          rep.add('ERROR', wh, `filterProperties.${k} type ${tp}; real ${pyRepr(pySorted(pt))}`);
      }
    }
  }
}

export type ValidateOptions = {
  files?: Set<string> | null;   // names in the level folder (null = skip existence checks)
  storyboard?: any;             // gen/storyboard.json, for the chart timing check and the tag prefix
  prefix?: string | null;
};

export function validate(text: string, opts: ValidateOptions = {}): Report {
  const rep = new Rep();
  if (text.charCodeAt(0) !== 0xfeff) rep.add('WARN', 'file', 'no UTF-8 BOM (every real file has one)');
  const body = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  try { JSON.parse(body); } catch (e: any) {
    rep.add('WARN', 'file', `not strict JSON (${e.message}); the game tolerates trailing commas but our writer should not make them`);
  }
  const d = lenientParse(body);
  const sb = opts.storyboard || null;
  const prefix = opts.prefix ?? sb?.meta?.prefix ?? null;
  for (const k of ['angleData', 'settings', 'actions', 'decorations']) if (!(k in d)) rep.add('ERROR', 'file', `top-level key ${pyRepr(k)} missing`);
  if ('pathData' in d) rep.add('WARN', 'file', 'pathData present; v19 files use angleData');
  // old levels store the path as pathData letters (validate.py stops there with a KeyError)
  const A: number[] = d.angleData || (typeof d.pathData === 'string' ? pathDataToAngles(d.pathData) : []);
  const nfl = A.length + 1;
  const st = d.settings || {};
  const v19keys = refdict.settings19;
  const miss = v19keys.filter((k) => !(k in st)), extra = Object.keys(st).filter((k) => !v19keys.includes(k));
  if (miss.length) rep.add('ERROR', 'settings', `missing v19 settings keys ${pyRepr(miss)}`);
  if (extra.length) rep.add('WARN', 'settings', `settings keys not in the v19 list ${pyRepr(extra)}`);
  if (st.version !== 19) rep.add('WARN', 'settings', `version ${pyRepr(st.version ?? null)} (expected 19)`);
  const song = st.songFilename;
  // a level without a song (songFilename "") opens and plays in the game: information only
  if (opts.files && !song) rep.add('INFO', 'settings', 'no song file (songFilename is empty)');
  else if (opts.files && !opts.files.has(song)) rep.add('ERROR', 'settings', `song file ${pyRepr(song ?? null)} not in the level folder (yet)`);
  for (const k of COLOR_FIELDS) if (k in st && !HEX.test(String(st[k]))) rep.add('ERROR', 'settings', `${k}=${pyRepr(st[k])} not hex`);

  const acts: any[] = d.actions || [], decos: any[] = d.decorations || [];
  const req = requiredMods(st), mods = modUsage(st, [...acts, ...decos]);
  if (req.length) rep.add('INFO', 'settings', `requires mods ${pyRepr(req)}${mods.modEvents.length ? `; mod events: ${mods.modEvents.map((e) => `${e.eventType} x${e.count}`).join(', ')}` : ''}`);
  acts.forEach((a, i) => {
    checkItem(a, whereOf(i, a), rep, prefix, req);
    const f = a.floor;
    if (!Number.isInteger(f) || !(f >= 0 && f < nfl)) rep.add('ERROR', whereOf(i, a), `floor ${pyRepr(f ?? null)} out of range 0..${nfl - 1}`);
    else for (const k of ['startTile', 'endTile']) {
      // tile references are [n, "ThisTile" | "Start" | "End"]: ThisTile counts from the event's floor
      const r = a[k];
      if (!Array.isArray(r) || typeof r[0] !== 'number') continue;
      const base = r[1] === 'Start' ? 0 : r[1] === 'End' ? nfl - 1 : r[1] === 'ThisTile' ? f : null;
      if (base === null) continue;
      const at = base + r[0];
      if (at < 0 || at > nfl - 1) rep.add('WARN', whereOf(i, a), `${k} ${pyRepr(r)} = tile ${at}, outside the level 0..${nfl - 1}`);
    }
  });
  decos.forEach((a, i) => {
    checkItem(a, whereOf(i, a, 'deco'), rep, prefix, req);
    const f = a.floor ?? 0;
    if (!(f >= 0 && f < nfl)) rep.add('ERROR', whereOf(i, a, 'deco'), `floor ${pyRepr(f)} out of range`);
  });

  // tags, images, event tags
  const decoTokens = new Map<string, number[]>();
  decos.forEach((x, i) => { for (const tok of split(x.tag)) { if (!decoTokens.has(tok)) decoTokens.set(tok, []); decoTokens.get(tok)!.push(i); } });
  const images = new Set<string>();
  for (const x of decos) if (x.decorationImage) images.add(x.decorationImage);
  acts.forEach((a, i) => {
    if (['MoveDecorations', 'SetObject', 'SetParticle', 'EmitParticle', 'SetText'].includes(a.eventType)) {
      for (const tok of split(a.tag)) {
        if (tok === ',' || tok === '.') continue;
        if (!decoTokens.has(tok)) rep.add('WARN', whereOf(i, a), `tag ${pyRepr(tok)} matches no decoration`);
      }
    }
    if (a.eventType === 'MoveDecorations' && a.decorationImage) images.add(a.decorationImage);
  });
  if (opts.files) for (const im of pySorted(images)) if (!opts.files.has(im)) rep.add('ERROR', 'assets', `image ${pyRepr(im)} not in the level folder (yet)`);
  const byFloorTag = new Map<any, Set<string>>(), tagFloors = new Map<string, Set<number>>();
  for (const a of acts) {
    if (!a.eventTag) continue;
    for (const tok of split(a.eventTag)) {
      if (!byFloorTag.has(a.floor)) byFloorTag.set(a.floor, new Set());
      byFloorTag.get(a.floor)!.add(tok);
      if (!tagFloors.has(tok)) tagFloors.set(tok, new Set());
      tagFloors.get(tok)!.add(a.floor);
    }
  }
  const used = new Set<string>();
  acts.forEach((a, i) => {
    if (a.eventType !== 'RepeatEvents' && a.eventType !== 'SetConditionalEvents') return;
    for (const key of ['tag', 'perfectTag', 'hitTag', 'barelyTag', 'missTag', 'lossTag']) {
      const v = a[key];
      if (!v || v === 'NONE') continue;
      for (const tok of split(v)) {
        used.add(tok);
        if (byFloorTag.get(a.floor)?.has(tok)) continue;
        if (tagFloors.has(tok)) rep.add('WARN', whereOf(i, a), `eventTag ${pyRepr(tok)} only on floors ${pyRepr([...tagFloors.get(tok)!].sort((x, y) => x - y))}, not on this floor`);
        else rep.add('ERROR', whereOf(i, a), `eventTag ${pyRepr(tok)} is not set on any event`);
      }
    }
    if (a.eventType === 'RepeatEvents') {
      const n = a.repetitions ?? 0, iv = a.interval ?? 0;
      rep.add('INFO', whereOf(i, a), `repeats ${pyRepr(a.tag ?? null)} every ${pyG(iv)} beats x${Math.trunc(n)} (open question: x${Math.trunc(n) + 1} incl. the original?)`);
    }
  });
  // PACL2 events: the decoration tags, event tags and variables they point at
  const p2 = acts.map((a, i) => ({ a, i, r: typeof a.eventType === 'string' && isPacl2(a.eventType) ? pacl2Refs(a) : null })).filter((x) => x.r);
  const varSet = new Set<string>();
  for (const x of p2) for (const v of x.r!.writes) varSet.add(v);
  for (const { a, i, r } of p2) {
    const wh = whereOf(i, a);
    for (const tok of new Set(r!.decoTags)) if (!decoTokens.has(tok)) rep.add('WARN', wh, `tag ${pyRepr(tok)} matches no decoration`);
    for (const tok of new Set(r!.eventTags)) { used.add(tok); if (!tagFloors.has(tok)) rep.add('WARN', wh, `PACL2 target eventTag ${pyRepr(tok)} matches no event`); }
    for (const tok of new Set(r!.sameFloorTags)) {
      used.add(tok);
      if (byFloorTag.get(a.floor)?.has(tok)) continue;
      if (tagFloors.has(tok)) rep.add('WARN', wh, `PACL2 target eventTag ${pyRepr(tok)} is only on floors ${pyRepr([...tagFloors.get(tok)!].sort((x, y) => x - y))}; ${a.eventType} only runs events on its own floor, so it matches no event`);
      else rep.add('WARN', wh, `PACL2 target eventTag ${pyRepr(tok)} matches no event`);
    }
    for (const v of new Set(r!.reads)) if (!varSet.has(v)) rep.add('WARN', wh, `PACL2 variable ${pyRepr(v)} is read but never set (no SetVariable / OperateVariable / Program writes it)`);
  }
  for (const tok of tagFloors.keys()) if (!used.has(tok)) rep.add('INFO', 'eventTag', `${pyRepr(tok)} set on events but nothing repeats/triggers it`);

  // timing + storyboard table
  const ft = floorTimes(A, st, acts.map((obj) => ({ obj })));
  const times = ft.t;
  if (sb) {
    const c = new Chart(sb.meta);
    if (c.n !== nfl) rep.add('ERROR', 'timing', `level has ${nfl} floors, storyboard chart ${c.n}`);
    for (let f = 0; f < Math.min(nfl, c.n); f++) {
      if (Math.abs(times[f] - c.floorSec(f)) > 0.0005) {
        rep.add('ERROR', 'timing', `floor ${f} at ${times[f].toFixed(4)} s (adofai_timing) vs storyboard ${c.floorSec(f).toFixed(4)} s`);
        break;
      }
    }
  }
  const tend = times[times.length - 1];
  const seq = acts.map((a, i) => ({ t: eventTime(ft, a), i, a })).filter((x) => 'angleOffset' in x.a).sort((p, q) => p.t - q.t || p.i - q.i);
  const state = new Map<string, { on: boolean; i: number; key: any[] }>();
  for (const { t, i, a } of seq) {
    const et = a.eventType;
    if (t > tend + 1e-6) rep.add('WARN', whereOf(i, a), `fires ${t.toFixed(3)} s after the last floor is hit (${tend.toFixed(3)} s)`);
    const dur = a.duration;
    if (typeof dur === 'number' && dur > 0 && t + dur * 60 / ft.bpm[Math.max(0, Math.min(ft.n - 1, a.floor | 0))] > tend + 1e-6) rep.add('INFO', whereOf(i, a), 'animation runs past the last floor');
    let key: any[] | null = null;
    if (et === 'SetFilter') key = ['SetFilter', a.filter ?? null];
    else if (et === 'SetFilterAdvanced') key = ['SFA', a.filter ?? null, a.plane ?? null];
    else if (et === 'SetFrameRate') key = ['SetFrameRate'];
    else if (et === 'HallOfMirrors') key = ['HallOfMirrors'];
    if (!key) continue;
    const ks = JSON.stringify(key);
    const on = !!a.enabled;
    if (a.disableOthers) for (const [k2, s] of state) if (s.key[0] === key[0]) state.set(k2, { on: false, i, key: s.key });
    const prev = state.get(ks)?.on ?? false;
    if (!on && !prev && !a.disableOthers) rep.add('INFO', whereOf(i, a), `${key.map(pyStr).join(' ')} off while already off`);
    state.set(ks, { on, i, key });
  }
  for (const s of state.values()) if (s.on) rep.add('WARN', whereOf(s.i, acts[s.i]), `${s.key.map(pyStr).join(' ')} still on at the level end (no off event)`);
  // masks: more than one visible Mask decoration at the same time
  const vis = decos.map((x) => !!(x.visible ?? true));
  const masks = decos.map((x, j) => (x.maskingType === 'Mask' ? j : -1)).filter((j) => j >= 0);
  let warned = false;
  for (const { i, a } of seq) {
    if (a.eventType !== 'MoveDecorations' || !('visible' in a)) continue;
    for (const tok of split(a.tag)) for (const j of decoTokens.get(tok) || []) vis[j] = !!a.visible;
    const on = masks.filter((j) => vis[j]).map((j) => split(decos[j].tag)[0]);
    if (on.length > 1 && !warned) { rep.add('WARN', whereOf(i, a), `two Mask decorations visible at once: ${pyRepr(on)}`); warned = true; }
  }
  return { items: rep.items, errors: rep.count('ERROR'), warnings: rep.count('WARN'), info: rep.count('INFO'), level: d, mods };
}
