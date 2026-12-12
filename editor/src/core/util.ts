// Small helpers shared by the ported vfxgen modules.

export type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
export type Obj = Record<string, any>;

/** Python round(x, nd) for the values we meet (no exact binary ties at 4+ decimals). */
export function pyRound(x: number, nd = 4): number {
  return Number(x.toFixed(nd));
}

/** macros.num(): round floats, keep integers; null/booleans pass through. */
export function num(x: any, nd = 4): any {
  if (x === null || x === undefined || typeof x === 'boolean') return x;
  const r = pyRound(Number(x), nd);
  return Object.is(r, -0) ? 0 : r;
}

export function vec(v: any[], nd = 4): any[] {
  return v.map((x) => (x === null || x === undefined ? null : num(x, nd)));
}

/** Python int(round(x)): banker's rounding at .5. */
export function pyIntRound(x: number): number {
  const f = Math.floor(x), d = x - f;
  if (d > 0.5) return f + 1;
  if (d < 0.5) return f;
  return f % 2 === 0 ? f : f + 1;
}

/** refdict.tname(): int/float are told apart by value (JSON text "1.0" reads as int here). */
export function tname(v: any): string {
  if (v === null || v === undefined) return 'null';
  if (typeof v === 'boolean') return 'bool';
  if (typeof v === 'number') return Number.isInteger(v) ? 'int' : 'float';
  if (typeof v === 'string') return 'str';
  if (Array.isArray(v)) return 'list';
  if (typeof v === 'object') return 'dict';
  return typeof v;
}

/** Python repr() for the messages validate.py prints. */
export function pyRepr(v: any): string {
  if (v === null || v === undefined) return 'None';
  if (v === true) return 'True';
  if (v === false) return 'False';
  if (typeof v === 'number') return Number.isInteger(v) ? String(v) : pyFloat(v);
  if (typeof v === 'string') {
    const q = v.includes("'") && !v.includes('"') ? '"' : "'";
    const body = v.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\t/g, '\\t');
    return q + (q === "'" ? body.replace(/'/g, "\\'") : body) + q;
  }
  if (Array.isArray(v)) return '[' + v.map(pyRepr).join(', ') + ']';
  if (typeof v === 'object') return '{' + Object.keys(v).map((k) => pyRepr(k) + ': ' + pyRepr(v[k])).join(', ') + '}';
  return String(v);
}

/** Python str() of a float. */
export function pyFloat(x: number): string {
  if (Number.isInteger(x)) return x.toFixed(1);
  const s = String(x);
  if (s.includes('e')) {
    const [m, e] = s.split('e');
    const n = Number(e);
    return m + 'e' + (n < 0 ? '-' : '+') + String(Math.abs(n)).padStart(2, '0');
  }
  return s;
}

/** Python '%s' of a JSON value. */
export function pyStr(v: any): string {
  if (typeof v === 'string') return v;
  return pyRepr(v);
}

/** Python sorted() for strings (code point order). */
export function pySorted(a: Iterable<string>): string[] {
  return [...a].sort((x, y) => (x < y ? -1 : x > y ? 1 : 0));
}

/** Canonical JSON (sorted keys): equal objects give equal strings whatever the key order. */
export const canon = (v: any): string => (Array.isArray(v) ? '[' + v.map(canon).join(',') + ']' : v && typeof v === 'object' ? '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}' : JSON.stringify(v));
