// PACL2 custom events (PACL2 2.5.501, src/data/pacl2.json): field kinds, one-line summaries, field checks,
// templates for `vfx add`, and the tags / variables they point at. Names and structure only, written from the
// mod's decompiled DLL, notes/pacl2.md and real PACL2 levels (notes/pacl2-events.md says how).
//
// A newer PACL2 may add events or fields we do not know: those are WARN (kept as they are), never ERROR.
import P2 from '../data/pacl2.json' with { type: 'json' };
import { checkProgram } from './pacl2program.ts';

export type P2Field = { type: string; values?: string[]; enumRef?: string; default?: any; min?: number; max?: number; label?: string; ref?: string; scope?: string; items?: string; length?: number; multi?: boolean; optional?: boolean };
export type P2Event = { id?: number; label?: string; desc?: string; summary?: string; fields: Record<string, P2Field>; where?: string[] };
export const PACL2 = P2 as unknown as { version: string; events: Record<string, P2Event>; common?: string[]; variables?: any; enums: Record<string, string[]>; about?: string };
/** allowed names of an enum field (its own list, or the shared enum it names) */
export const enumValues = (F: P2Field): string[] => F.values || (F.enumRef ? PACL2.enums[F.enumRef] : null) || [];
/** judgement tags PACL2 counts (read-only, {Name} in programs) */
export const judgeTags = () => Object.keys(PACL2.variables?.tags || {}).filter((k) => k !== 'about');

/** names people try for a PACL2 field that are too far from the real one for a spelling guess */
export const PACL2_FIELD_HINTS: Record<string, string> = { code: 'script', program: 'script', source: 'script', src: 'script', mode: 'programType', type: 'programType', variable: 'name', value: 'operandValue', tags: 'tag', keys: 'limit' };
export const pacl2Types = () => Object.keys(PACL2.events);
export const isPacl2 = (et: string) => et in PACL2.events;
export const pacl2Def = (et: string): P2Event | undefined => PACL2.events[et];

/** field names a PACL2 event may carry: its own + the ones every event has */
export function pacl2Fields(et: string): Set<string> {
  // only floor and eventType are common: KeyLimiter, JudgeLimiter and DetailedJudgement have no angleOffset / eventTag
  const E = PACL2.events[et]; const s = new Set<string>(['floor', 'eventType', ...(PACL2.common || [])]);
  if (E) for (const k of Object.keys(E.fields)) s.add(k);
  return s;
}

/** a new event from the defaults PACL2 writes (field order as the mod writes it), `params` on top */
export function pacl2Template(et: string, params: Record<string, any>, f: number, d: number): Record<string, any> {
  const E = PACL2.events[et]; if (!E) throw new Error(`unknown PACL2 event ${et}`);
  const o: Record<string, any> = { floor: f, eventType: et };
  for (const [k, F] of Object.entries(E.fields)) if (!['floor', 'eventType', 'angleOffset', 'eventTag'].includes(k)) o[k] = params[k] !== undefined ? params[k] : structuredClone(F.default ?? null);
  // PACL2 writes the fields in its own order with angleOffset / eventTag at the end (as the dictionary lists them)
  if ('angleOffset' in E.fields) o.angleOffset = d;
  if ('eventTag' in E.fields) o.eventTag = params.eventTag ?? structuredClone(E.fields.eventTag.default ?? '');
  // fields we do not know go last, as given (a newer PACL2's; the caller warns)
  for (const [k, v] of Object.entries(params)) if (!(k in o) && !['floor', 'eventType', 'angleOffset'].includes(k)) o[k] = v;
  return o;
}

const fmt = (v: any) => (v === undefined || v === null ? '' : typeof v === 'string' ? v : Array.isArray(v) ? v.map((x) => (x == null ? '-' : x)).join(',') : JSON.stringify(v));
/** one-line human summary from the event's template ("{field}" placeholders) */
export function pacl2Summary(a: any): string {
  const E = PACL2.events[a.eventType];
  if (!E) return a.eventType;
  if (a.eventType === 'Program') {
    const code = String(a[codeField('Program')] ?? '');
    const r = checkProgram(code, a.programType);
    return `Program: ${r.summary || clipLine(code)}`;
  }
  if (!E.summary) return a.eventType;
  const val = (k: string) => (k in a ? a[k] : E.fields[k]?.default);
  // {operand}, {operand1}, {operand2}: the operand as its type says (value, variable, random range, judgement tag)
  const operand = (n: string) => {
    const ty = val('operandType' + n);
    if (ty === 'Variable') return `$${val('operandVariable' + n) || '?'}`;
    if (ty === 'Random') { const r = val('operandRandomRange' + n); return `random(${Array.isArray(r) ? r.join('~') : '?'})`; }
    if (ty === 'Tag') return `{${val('operandTag' + n)}}`;
    return fmt(val('operandValue' + n));
  };
  const OPS: Record<string, string> = { Add: '+', Subtract: '-', Multiply: '×', Divide: '÷', Modular: '%', Equal: '==', Larger: '>', Smaller: '<', LargerEqual: '>=', SmallerEqual: '<=', NotEqual: '!=' };
  return E.summary.replace(/\{(\w+)\}/g, (_, k) => {
    const m = /^operand(\d?)$/.exec(k); if (m) return operand(m[1]);
    if (k === 'operator' || k === 'comparator') return OPS[val(k)] ?? fmt(val(k));
    const v = fmt(val(k));
    return v === '' ? '-' : v;
  }).replace(/\s+/g, ' ').trim();
}
const clipLine = (s: string) => { const l = s.replace(/\s+/g, ' ').trim(); return l.length > 60 ? l.slice(0, 59) + '…' : l; };
/** name of the field holding a Program event's script */
export function codeField(et: string) { const E = PACL2.events[et]; return Object.entries(E?.fields || {}).find(([, F]) => F.type === 'code')?.[0] ?? 'code'; }

export type P2Finding = { severity: 'ERROR' | 'WARN' | 'INFO'; message: string };
const HEX = /^[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/;
const isNum = (v: any) => typeof v === 'number' && isFinite(v);

/** check one PACL2 event's fields against the dictionary. Unknown fields: WARN (a newer PACL2), kept. */
export function checkPacl2(a: any): P2Finding[] {
  const out: P2Finding[] = [];
  const E = PACL2.events[a.eventType];
  if (!E) return out;
  const known = pacl2Fields(a.eventType);
  for (const k of Object.keys(a)) if (!known.has(k)) out.push({ severity: 'WARN', message: `PACL2 ${a.eventType}: field ${k} not in PACL2 ${PACL2.version} (newer mod version? kept as is)` });
  for (const [k, F] of Object.entries(E.fields)) {
    if (!(k in a)) { if (!F.optional && F.default !== undefined) out.push({ severity: 'WARN', message: `PACL2 ${a.eventType}: field ${k} missing (PACL2 uses ${JSON.stringify(F.default)})` }); continue; }
    const v = a[k], bad = (m: string, sev: 'ERROR' | 'WARN' = 'ERROR') => out.push({ severity: sev, message: `PACL2 ${a.eventType}: ${k}=${JSON.stringify(v)} ${m}` });
    switch (F.type) {
      case 'int': if (!isNum(v) || !Number.isInteger(v)) bad('is not an integer'); break;
      case 'float': if (!isNum(v)) bad('is not a number'); break;
      case 'bool': if (v === 'Enabled' || v === 'Disabled') bad('is text; PACL2 reads "Enabled" as true, anything else as false, and writes true/false', 'WARN'); else if (typeof v !== 'boolean') bad('is not true/false'); break;
      case 'enum': { const vals = enumValues(F); if (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < vals.length) bad(`is a number; PACL2 reads it as ${vals[v]} but writes names`, 'WARN'); else if (vals.length && !vals.includes(String(v))) bad(`is not one of ${vals.slice(0, 12).join(', ')}${vals.length > 12 ? ' …' : ''}`); break; }
      case 'color': if (typeof v !== 'string' || !HEX.test(v)) bad('is not rrggbb/rrggbbaa hex'); break;
      case 'vec2': if (!Array.isArray(v) || v.length !== 2 || !v.every((x) => x === null || isNum(x))) bad('is not [x, y]'); break;
      case 'string': case 'tag': case 'tags': case 'variable': case 'eventTag': case 'code': if (typeof v !== 'string') bad('is not text'); break;
      case 'list': if (!Array.isArray(v)) bad('is not a list'); else if (F.length && v.length !== F.length) bad(`must have ${F.length} elements`); else if (F.items === 'float' && !v.every((x) => x === null || isNum(x))) bad('must hold numbers'); break;
      default: break;
    }
    if (isNum(v) && F.min != null && v < F.min) bad(`is below ${F.min}`, 'WARN');
    if (isNum(v) && F.max != null && v > F.max) bad(`is above ${F.max}`, 'WARN');
    if (F.type === 'variable' && typeof v === 'string' && v && /[\s+\-*/%=(),;\[\]]/.test(v)) bad('has spaces or operator characters; a Program cannot read such a variable', 'WARN');
    if (F.type === 'variable' && typeof v === 'string' && v.startsWith('_')) bad("starts with '_': Programs treat _names as their own local variables and cannot read it", 'WARN');
  }
  if (a.eventType === 'Program') {
    const r = checkProgram(String(a[codeField('Program')] ?? ''), a.programType);
    for (const e of r.errors) out.push({ severity: 'ERROR', message: `PACL2 Program: ${e}` });
    for (const w of r.warnings) out.push({ severity: 'WARN', message: `PACL2 Program: ${w}` });
  }
  return out;
}

/** a field matters only when its showIf / enableIf conditions hold (PACL2 hides it otherwise) */
export function fieldActive(et: string, k: string, a: any): boolean {
  const E = PACL2.events[et], F: any = E?.fields[k]; if (!F) return true;
  for (const cond of [F.showIf, F.enableIf]) if (cond) for (const [ck, vals] of Object.entries(cond as Record<string, any[]>)) {
    const v = ck in a ? a[ck] : E.fields[ck]?.default;
    if (!vals.includes(v)) return false;
  }
  return true;
}

export type P2Refs = { decoTags: string[]; eventTags: string[]; sameFloorTags: string[]; reads: string[]; writes: string[] };
/** what an event points at: decoration tags, event tags (anywhere / on its own tile), variables it reads and writes */
export function pacl2Refs(a: any): P2Refs {
  const E = PACL2.events[a.eventType], r: P2Refs = { decoTags: [], eventTags: [], sameFloorTags: [], reads: [], writes: [] };
  if (!E) return r;
  const toks = (v: any) => String(v ?? '').split(/\s+/).filter(Boolean);
  for (const [k, F] of Object.entries(E.fields)) {
    const v = a[k];
    if (!fieldActive(a.eventType, k, a)) continue;
    if (F.ref === 'decoTag') r.decoTags.push(...toks(v));
    else if (F.ref === 'eventTag') (F.scope === 'sameFloor' ? r.sameFloorTags : r.eventTags).push(...toks(v));
    else if (F.ref === 'variable' && typeof v === 'string' && v) (k === 'name' ? r.writes : r.reads).push(v);
  }
  if (a.eventType === 'Program') {
    const p = checkProgram(String(a[codeField('Program')] ?? ''), a.programType);
    r.reads.push(...p.reads); r.writes.push(...p.writes); r.eventTags.push(...p.eventTags); r.decoTags.push(...p.decoTags);
  }
  return r;
}
