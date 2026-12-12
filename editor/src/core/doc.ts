// .adofai document model (editor side of gen/vfxgen/adofai_io.py) with byte-preserving save.
//
// The file text is scanned once (string-aware bracket matching, no full JSON parse of the
// whole file). actions[] and decorations[] are split into elements that keep their raw source
// text; saving writes unchanged elements, the separators between them and everything outside
// the two arrays exactly as they were. Only edited / inserted elements are re-serialized, in the
// style detected from the file (compact v19 `{"a":1}` or older spaced `{ "a": 1 }`).
//
// Lenient element parsing (like gen/vfxgen/adofai_io.py): trailing commas and the commas that
// old editor versions left out between values on separate lines.

const TRAIL = /,(\s*[}\]])/g;
const MISSING = /([}\]"0-9el])(\s*\n\s*)(?=[{"\[])/g;

// raw control characters (e.g. a newline typed into a comment) inside strings, like Python's strict=False
const STR = /"(?:[^"\\]|\\.)*"/gs;
const ctl = (m: string) => m.replace(/[\u0000-\u001f]/g, (c: string) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));

export function lenientParse(s: string): any {
  try { return JSON.parse(s); } catch {}
  const s0 = s.replace(STR, ctl);
  const s1 = s0.replace(TRAIL, '$1');
  try { return JSON.parse(s1); } catch {}
  const s2 = s1.replace(MISSING, '$1,$2').replace(TRAIL, '$1');
  return JSON.parse(s2);
}

// index just after the value that starts at i (object, array, string, literal)
function skipValue(t: string, i: number): number {
  const c = t[i];
  if (c === '"') return skipString(t, i);
  if (c === '{' || c === '[') {
    let depth = 0;
    for (let k = i; k < t.length; k++) {
      const ch = t[k];
      if (ch === '"') { k = skipString(t, k) - 1; continue; }
      if (ch === '{' || ch === '[') depth++;
      else if (ch === '}' || ch === ']') { depth--; if (depth === 0) return k + 1; }
    }
    throw new Error('닫히지 않은 괄호 (위치 ' + i + ')');
  }
  let k = i;
  while (k < t.length && !',}]\n\r'.includes(t[k])) k++;
  return k;
}

function skipString(t: string, i: number): number {
  for (let k = i + 1; k < t.length; k++) {
    const ch = t[k];
    if (ch === '\\') { k++; continue; }
    if (ch === '"') return k + 1;
  }
  throw new Error('닫히지 않은 문자열 (위치 ' + i + ')');
}

const WS = /\s/;
function skipWs(t: string, i: number): number { while (i < t.length && WS.test(t[i])) i++; return i; }

// top-level keys of the root object -> {key: [valueStart, valueEnd]}
function scanTop(t: string): Record<string, [number, number]> {
  let i = t.charCodeAt(0) === 0xfeff ? 1 : 0;
  i = skipWs(t, i);
  if (t[i] !== '{') throw new Error('.adofai 최상위가 { 로 시작하지 않습니다');
  i++;
  const spans: Record<string, [number, number]> = {};
  for (;;) {
    i = skipWs(t, i);
    while (t[i] === ',') i = skipWs(t, i + 1);
    if (t[i] === '}' || i >= t.length) break;
    if (t[i] !== '"') throw new Error('최상위 키를 읽을 수 없습니다 (위치 ' + i + ')');
    const ke = skipString(t, i);
    const key = JSON.parse(t.slice(i, ke));
    i = skipWs(t, ke);
    if (t[i] !== ':') throw new Error('":" 가 없습니다 (키 ' + key + ')');
    i = skipWs(t, i + 1);
    const ve = skipValue(t, i);
    spans[key] = [i, ve];
    i = ve;
  }
  return spans;
}

// elements of the array at [s, e): {pre, raw}, plus the text between the last element and ']'
function scanArray(t: string, s: number, e: number): { items: { pre: string; raw: string }[]; tail: string } {
  const out: { pre: string; raw: string }[] = [];
  let i = s + 1, last = s + 1;
  for (;;) {
    let j = skipWs(t, i);
    while (t[j] === ',') j = skipWs(t, j + 1);
    if (j >= e - 1 || t[j] === ']') break;
    const ve = skipValue(t, j);
    out.push({ pre: t.slice(last, j), raw: t.slice(j, ve) });
    last = i = ve;
  }
  return { items: out, tail: t.slice(last, e - 1) };
}

let _uid = 1;
/** One element of actions[] / decorations[]: parsed object + its original source text. */
export class Item {
  id: number;
  obj: any;
  raw: string | null;   // original source text (null = new / edited)
  pre: string | null;   // original separator before it
  orig: number;         // original index (-1 = new)
  constructor(obj: any, raw: string | null = null, pre: string | null = null, orig = -1) {
    this.id = _uid++;
    this.obj = obj; this.raw = raw; this.pre = pre; this.orig = orig;
  }
  edited(obj: any): Item { const it = new Item(obj, null, this.pre, this.orig); it.id = this.id; return it; }
}

type ArrInfo = { items: Item[]; tail: string; firstPre?: string; sep?: string | null; missing?: boolean };

export class AdofaiDoc {
  text: string;
  spans: Record<string, [number, number]>;
  settings: any;
  angleData: number[];
  pathData: any;
  arrays: Record<'actions' | 'decorations', ArrInfo>;
  spaced: boolean;
  actions: Item[];
  decorations: Item[];
  /** settings as loaded; serialize() rewrites only the settings keys that differ from it */
  settingsOrig: any;
  constructor(text: string) {
    this.text = text;
    const spans = scanTop(text);
    this.spans = spans;
    const val = (k: string) => (spans[k] ? lenientParse(text.slice(spans[k][0], spans[k][1])) : undefined);
    this.settings = val('settings') || {};
    this.settingsOrig = structuredClone(this.settings);
    this.angleData = val('angleData');
    this.pathData = val('pathData');
    if (!this.angleData && typeof this.pathData === 'string') this.angleData = pathDataToAngles(this.pathData);
    this.angleData = this.angleData || [];
    this.arrays = {} as Record<'actions' | 'decorations', ArrInfo>;
    for (const k of ['actions', 'decorations'] as const) {
      if (!spans[k]) { this.arrays[k] = { items: [], tail: '', missing: true }; continue; }
      const [s, e] = spans[k];
      const a = scanArray(text, s, e);
      const items = a.items.map((x, n) => {
        let obj: any;
        try { obj = lenientParse(x.raw); } catch (err: any) { throw new Error(`${k}[${n}] JSON 오류: ${err.message}`); }
        return new Item(obj, x.raw, x.pre, n);
      });
      this.arrays[k] = { items, tail: a.tail, firstPre: a.items[0]?.pre, sep: commonSep(a.items) };
    }
    const sample = this.arrays.actions.items[0]?.raw || this.arrays.decorations.items[0]?.raw || '';
    this.spaced = /^\{\s+"/.test(sample) || /^\{"[^"]*":\s/.test(sample);
    this.actions = this.arrays.actions.items;      // replaced (not mutated) on every edit
    this.decorations = this.arrays.decorations.items;
  }

  fmt(obj: any): string { return this.spaced ? fmtSpaced(obj) : JSON.stringify(obj); }

  serialize(): string {
    const t = this.text;
    // regions to rewrite, in file order: actions[] / decorations[] bodies, and the settings object when it changed
    const regs: { s: number; e: number; text: string }[] = [];
    for (const k of ['actions', 'decorations'] as const) if (this.spans[k]) {
      const [s, e] = this.spans[k];
      regs.push({ s: s + 1, e: e - 1, text: this._arrayBody(k) });
    }
    if (this.settingsDirty) {
      if (this.spans.settings) {
        const [s, e] = this.spans.settings;
        regs.push({ s, e, text: patchObject(t.slice(s, e), this.settingsOrig, this.settings) });
      } else {
        // a file without "settings" (very old / hand-made): add the key right after the root '{'
        const at = t.indexOf('{') + 1;
        regs.push({ s: at, e: at, text: '\n  "settings": ' + JSON.stringify(this.settings, null, 2).replace(/\n/g, '\n  ') + ',' });
      }
    }
    regs.sort((a, b) => a.s - b.s);
    const parts: string[] = [];
    let cur = 0;
    for (const r of regs) { parts.push(t.slice(cur, r.s), r.text); cur = r.e; }
    parts.push(t.slice(cur));
    return parts.join('');
  }

  get settingsDirty(): boolean { return canonJson(this.settings) !== canonJson(this.settingsOrig); }

  _arrayBody(k: 'actions' | 'decorations'): string {
    const A = this.arrays[k];
    const items = this[k];
    if (!items.length) return A.items.length ? '' : A.tail;     // emptied array: '[]'
    const firstPre = A.firstPre ?? '\n    ';
    const sep = A.sep ?? (',' + firstPre);
    const tail = A.items.length ? A.tail : '\n  ';
    const out: string[] = [];
    items.forEach((it, i) => {
      let pre: string;
      if (i === 0) pre = it.orig === 0 && it.raw !== null ? (it.pre as string) : firstPre;
      else pre = it.orig > 0 && it.pre !== null && it.pre.includes(',') ? it.pre : (sep as string);
      out.push(pre, it.raw !== null ? it.raw : this.fmt(it.obj));
    });
    out.push(tail);
    return out.join('');
  }

  get dirty(): boolean {
    if (this.settingsDirty) return true;
    for (const k of ['actions', 'decorations'] as const) {
      const a = this[k], o = this.arrays[k].items;
      if (a.length !== o.length) return true;
      for (let i = 0; i < a.length; i++) if (a[i] !== o[i]) return true;
    }
    return false;
  }
}

// key order matters to nobody here, but value equality does: compare with sorted keys
const present0 = (ents: { key: string }[], k: string) => ents.some((e) => e.key === k);
function canonJson(v: any): string {
  return JSON.stringify(v, (_k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, x[k]])) : x));
}

/** Rewrite the object source `src` ({...}) from `orig` to `next`, touching only the keys whose value changed:
 *  changed values are re-written in the object's own style (pretty-printed at the key's indent, or one line),
 *  removed keys lose their line, new keys go after the last one. Everything else stays byte for byte. */
export function patchObject(src: string, orig: any, next: any): string {
  // entries: key start (its opening quote), value [start, end)
  const ents: { key: string; ks: number; vs: number; ve: number }[] = [];
  let i = skipWs(src, 1);
  for (;;) {
    while (src[i] === ',') i = skipWs(src, i + 1);
    if (i >= src.length || src[i] === '}') break;
    if (src[i] !== '"') throw new Error('settings 키를 읽을 수 없습니다 (위치 ' + i + ')');
    const ke = skipString(src, i), key = JSON.parse(src.slice(i, ke));
    let j = skipWs(src, ke);
    if (src[j] !== ':') throw new Error('":" 가 없습니다 (settings 키 ' + key + ')');
    j = skipWs(src, j + 1);
    // a bare literal runs up to the next ',' / '}' / line end: keep the spaces after it ("15 ,") outside the value
    let ve = skipValue(src, j);
    while (ve > j && (src[ve - 1] === ' ' || src[ve - 1] === '\t')) ve--;
    ents.push({ key, ks: i, vs: j, ve });
    i = skipWs(src, ve);
  }
  const multiline = ents.length ? /\n/.test(src.slice(0, ents[0].ks)) : true;
  const pre0 = ents.length ? src.slice(1, ents[0].ks) : '\n    ';
  const indent = multiline ? pre0.slice(pre0.lastIndexOf('\n') + 1) : '';
  const sep = ents.length > 1 ? src.slice(ents[0].ve, ents[1].ks) : multiline ? ',\n' + indent : ', ';
  const colon = ents.length ? src.slice(skipString(src, ents[0].ks), ents[0].vs) : ': ';
  const fmt = (v: any) => (multiline ? JSON.stringify(v, null, 2).replace(/\n/g, '\n' + indent) : JSON.stringify(v));
  const same = (a: any, b: any) => canonJson(a) === canonJson(b);
  const has = (o: any, k: string) => o && Object.prototype.hasOwnProperty.call(o, k);
  if (!Object.keys(next).some((k) => present0(ents, k))) {
    // nothing of the old object is kept: write it whole
    return multiline ? JSON.stringify(next, null, 2).replace(/\n/g, '\n' + indent.slice(0, Math.max(0, indent.length - 2))) : JSON.stringify(next);
  }
  const out: string[] = [];
  let cur = 0, lastKept = -1;
  ents.forEach((en, n) => {
    if (!has(next, en.key)) {
      // drop the entry with the separator before it (or after it, when no earlier entry is kept)
      if (lastKept >= 0) { out.push(src.slice(cur, lastKept)); cur = en.ve; }
      else { out.push(src.slice(cur, en.ks)); cur = ents[n + 1] ? ents[n + 1].ks : en.ve; }
      return;
    }
    if (!(has(orig, en.key) && same(orig[en.key], next[en.key]))) { out.push(src.slice(cur, en.vs), fmt(next[en.key])); cur = en.ve; }
    lastKept = en.ve;
  });
  const present = new Set(ents.map((e) => e.key));
  const added = Object.keys(next).filter((k) => !present.has(k));
  if (added.length) {
    out.push(src.slice(cur, Math.max(cur, lastKept)));
    for (const k of added) out.push(sep, JSON.stringify(k) + colon + fmt(next[k]));
    cur = Math.max(cur, lastKept);
  }
  out.push(src.slice(cur));
  return out.join('');
}

function commonSep(items: { pre: string }[]): string | null {
  const c = new Map<string, number>();
  for (let i = 1; i < items.length && i < 400; i++) c.set(items[i].pre, (c.get(items[i].pre) || 0) + 1);
  let best: string | null = null, n = 0;
  for (const [k, v] of c) if (v > n && k.includes(',')) { best = k; n = v; }
  return best;
}

function fmtSpaced(v: any): string {
  if (Array.isArray(v)) return '[' + v.map(fmtSpaced).join(', ') + ']';
  if (v && typeof v === 'object') {
    const ks = Object.keys(v);
    return ks.length ? '{ ' + ks.map((k) => JSON.stringify(k) + ': ' + fmtSpaced(v[k])).join(', ') + ' }' : '{}';
  }
  return JSON.stringify(v);
}

// pre-v? levels: one letter per tile direction
const PATH: Record<string, number> = { R: 0, p: 15, J: 30, E: 45, T: 60, o: 75, U: 90, q: 105, G: 120, Q: 135, H: 150, W: 165, L: 180, x: 195,
  N: 210, Z: 225, F: 240, V: 255, D: 270, Y: 285, B: 300, C: 315, M: 330, A: 345, '!': 999 };
export function pathDataToAngles(s: string): number[] {
  return Array.from(s).map((c) => (c in PATH ? PATH[c] : 0));
}

// ------------------------------------------------------------------ canonical writer
// Port of adofai_io.dumps(): the layout of version-19 files saved by the game (UTF-8 BOM, LF,
// 2-space indent, settings pretty-printed, one compact JSON object per line in actions/decorations).
// Used for newly built levels; edits to existing files go through AdofaiDoc.serialize().

const compact = (v: any) => JSON.stringify(v);

export function dumps(level: Record<string, any>): string {
  const out = ['{'];
  const keys = Object.keys(level);
  keys.forEach((k, i) => {
    const v = level[k];
    const tail = i === keys.length - 1 ? '' : ',';
    if (k === 'settings') {
      out.push('  "settings": ' + JSON.stringify(v, null, 2).replace(/\n/g, '\n  ') + tail);
    } else if ((k === 'actions' || k === 'decorations') && Array.isArray(v)) {
      if (!v.length) { out.push(`  "${k}": []${tail}`); return; }
      out.push(`  "${k}": [`);
      v.forEach((a, j) => out.push('    ' + compact(a) + (j < v.length - 1 ? ',' : '')));
      out.push('  ]' + tail);
    } else out.push('  ' + compact(k) + ': ' + compact(v) + tail);
  });
  out.push('}');
  return '\ufeff' + out.join('\n');
}

/** adofai_io.loads(): lenient read of a whole file. */
export function loads(s: string): any {
  if (s.charCodeAt(0) === 0xfeff) s = s.slice(1);
  return lenientParse(s);
}
