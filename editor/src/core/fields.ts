// Checked field edits shared by level settings (core/settings.ts) and decoration properties (core/decoprops.ts):
// "key=value", "key+=n", "key-=n", "-key" parsed into operations, each value checked against a field spec
// (type, enum values, hex color, number range, file present in the level folder) before anything is written.
import { suggest } from './edit.ts';

export type Kind = 'str' | 'int' | 'num' | 'bool' | 'color' | 'enum' | 'vec2' | 'file' | 'list' | 'sound' | 'json';
export type Spec = {
  kind: Kind;
  label?: string;
  /** enum: allowed values. `soft` = only the values seen in real levels (another value is refused unless --force) */
  values?: string[]; soft?: boolean;
  min?: number; max?: number; minEx?: boolean;
  /** vec2: one number means [n, n] */
  scalar?: boolean;
  /** file: '' is allowed (= none) */
  optional?: boolean;
  /** file: allowed extensions */
  ext?: RegExp;
  /** element type of int vectors */
  intElems?: boolean;
};

export type Op = { key: string; op: '=' | '+=' | '-=' | 'del'; raw: string; text: string };
export type Problem = { key: string; message: string; hint?: string; hard: boolean };

/** "key=value" / "key+=n" / "key-=n" / "-key" -> operations; anything else is a format error */
export function parseOps(pairs: string[]): { ops: Op[]; bad: string[] } {
  const ops: Op[] = [], bad: string[] = [];
  for (const p of pairs) {
    if (/^-[A-Za-z_][\w]*$/.test(p)) { ops.push({ key: p.slice(1), op: 'del', raw: '', text: p }); continue; }
    const m = /^([A-Za-z_][\w.]*?)(\+=|-=|=)([\s\S]*)$/.exec(p);
    if (!m) { bad.push(p); continue; }
    ops.push({ key: m[1], op: m[2] as Op['op'], raw: m[3], text: p });
  }
  return { ops, bad };
}

const jsonish = (v: string) => { if (v === '') return ''; try { return JSON.parse(v); } catch { return v; } };
const BOOL_T = new Set(['true', '1', 'yes', 'on', 'y']), BOOL_F = new Set(['false', '0', 'no', 'off', 'n']);
export const HEX = /^[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/;

function toNum(raw: any): number | null {
  if (typeof raw === 'number') return isFinite(raw) ? raw : null;
  if (typeof raw !== 'string' || raw.trim() === '') return null;
  const n = Number(raw.trim());
  return isFinite(n) ? n : null;
}
function toVec(raw: any, scalar: boolean): (number | null)[] | null {
  let v: any = raw;
  if (typeof v === 'string') {
    const s = v.trim();
    if (/^\[.*\]$/.test(s)) { try { v = JSON.parse(s); } catch { return null; } }
    else if (/^[^,]+,[^,]+$/.test(s)) v = s.split(',').map((x) => (x.trim() === 'null' ? null : Number(x)));
    else if (toNum(s) !== null) v = toNum(s);
  }
  if (typeof v === 'number') return scalar ? [v, v] : null;
  if (Array.isArray(v) && v.length === 2 && v.every((x) => x === null || (typeof x === 'number' && isFinite(x)))) return v;
  return null;
}
const rangeTxt = (s: Spec) => `${s.min ?? '-∞'}${s.minEx ? ' 초과' : ''} ~ ${s.max ?? '∞'}`;
function inRange(s: Spec, n: number) {
  if (s.min != null && (s.minEx ? n <= s.min : n < s.min)) return false;
  if (s.max != null && n > s.max) return false;
  return true;
}
const fmtV = (v: any) => (typeof v === 'string' ? v : JSON.stringify(v));

export type Ctx = { files?: Set<string> | Map<string, number> };

/** Check one operation against its spec. Returns the value to store, or problems.
 *  `cur` is the current value (base of += / -=). Problems marked hard=false may be overridden with --force. */
export function coerce(key: string, spec: Spec, op: Op, cur: any, ctx: Ctx): { value?: any; problems: Problem[] } {
  const P: Problem[] = [];
  const hard = (message: string, hint?: string) => { P.push({ key, message, hint, hard: true }); return { problems: P }; };
  const soft = (message: string, hint?: string) => { P.push({ key, message, hint, hard: false }); };
  const files = ctx.files;
  const hasFile = (n: string) => !!files && (files instanceof Set ? files.has(n) : files.has(n));
  const fileNames = () => (files ? [...files.keys()] : []);
  if (op.op === '+=' || op.op === '-=') {
    const sign = op.op === '+=' ? 1 : -1;
    if (spec.kind === 'int' || spec.kind === 'num') {
      const d = toNum(op.raw), base = toNum(cur ?? '');
      if (d === null) return hard(`${op.text}: ${op.op} 뒤에는 숫자가 와야 합니다`, `예: ${key}${op.op}10`);
      if (base === null) return hard(`${key}의 현재 값(${fmtV(cur)})이 숫자가 아니라 ${op.op} 를 쓸 수 없습니다`, `${key}=값 으로 직접 주세요.`);
      const v = Math.round((base + sign * d) * 1e6) / 1e6;
      if (spec.kind === 'int' && !Number.isInteger(v)) return hard(`${key}는 정수입니다 (${base} ${op.op} ${d} = ${v})`);
      if (!inRange(spec, v)) soft(`${key}=${v}: 범위 ${rangeTxt(spec)} 밖입니다`);
      return { value: v, problems: P };
    }
    if (spec.kind === 'vec2') {
      const d = toVec(op.raw, true), base = toVec(cur ?? '', !!spec.scalar);
      if (!d) return hard(`${op.text}: ${op.op} 뒤에는 숫자 하나나 [x,y]가 와야 합니다`, `예: ${key}${op.op}[1,0] 또는 ${key}${op.op}2 (둘 다에)`);
      if (!base) return hard(`${key}의 현재 값(${fmtV(cur)})이 [x,y]가 아니라 ${op.op} 를 쓸 수 없습니다`, `${key}=[x,y] 로 직접 주세요.`);
      const v = base.map((b, i) => (b === null ? null : Math.round((b + sign * (d[i] ?? 0)) * 1e6) / 1e6));
      if (spec.intElems && v.some((x) => x !== null && !Number.isInteger(x))) return hard(`${key}의 두 값은 정수입니다`);
      return { value: v, problems: P };
    }
    return hard(`${key}는 ${spec.kind === 'bool' ? '참/거짓' : spec.kind === 'color' ? '색' : '글자'} 값이라 ${op.op} 를 쓸 수 없습니다`, `${key}=값 으로 주세요.`);
  }
  const raw = op.raw;
  switch (spec.kind) {
    case 'str': {
      const j = jsonish(raw);
      return { value: typeof j === 'string' ? j : raw, problems: P };
    }
    case 'int': case 'num': {
      const n = toNum(raw);
      if (n === null) return hard(`${key}=${raw}: 숫자가 아닙니다`, `예: ${key}=${spec.min != null && spec.min > 0 ? spec.min * 2 : 100}`);
      if (spec.kind === 'int' && !Number.isInteger(n)) return hard(`${key}=${raw}: 정수여야 합니다`);
      if (!inRange(spec, n)) soft(`${key}=${n}: 범위 ${rangeTxt(spec)} 밖입니다`);
      return { value: n, problems: P };
    }
    case 'bool': {
      const s = raw.trim().toLowerCase();
      if (BOOL_T.has(s)) return { value: true, problems: P };
      if (BOOL_F.has(s)) return { value: false, problems: P };
      return hard(`${key}=${raw}: true 또는 false 여야 합니다`);
    }
    case 'color': {
      const s = raw.trim().replace(/^#/, '');
      if (!HEX.test(s)) return hard(`${key}=${raw}: 색은 16진수 RRGGBB 또는 RRGGBBAA 입니다`, `예: ${key}=ff8800 (알파까지: ff880080)`);
      return { value: s.toLowerCase(), problems: P };
    }
    case 'enum': {
      const vals = spec.values || [];
      const s = String(jsonish(raw));
      if (vals.includes(s)) return { value: s, problems: P };
      const ci = vals.find((v) => v.toLowerCase() === s.toLowerCase());
      if (ci) return { value: ci, problems: P };
      const g = suggest(s, vals);
      const list = vals.length <= 40 ? vals.join(', ') : vals.slice(0, 40).join(', ') + ' …';
      if (spec.soft) { soft(`${key}=${s}: 실제 레벨에서 본 값이 아닙니다`, `${g ? `${g}? ` : ''}값: ${list}`); return { value: s, problems: P }; }
      return hard(`${key}=${s}: 허용 값이 아닙니다`, `${g ? `${g}? ` : ''}값: ${list}`);
    }
    case 'vec2': {
      const v = toVec(raw, !!spec.scalar);
      if (!v) return hard(`${key}=${raw}: [x,y] 두 숫자여야 합니다`, `예: ${key}=[0,2] 또는 ${key}=0,2${spec.scalar ? ` 또는 ${key}=150 (둘 다)` : ''}`);
      if (spec.intElems && v.some((x) => x !== null && !Number.isInteger(x))) return hard(`${key}의 두 값은 정수입니다`);
      return { value: v, problems: P };
    }
    case 'json': {
      // structured values (particle colour gradients, nested lists): JSON object or list only
      let j: any;
      try { j = JSON.parse(raw); } catch { return hard(`${key}=${raw}: JSON 객체나 목록이어야 합니다`, `예: ${key}='{"…":…}' (셸 따옴표가 어려우면 @params.json 으로 vfx set)`); }
      if (j === null || typeof j !== 'object') return hard(`${key}=${raw}: JSON 객체나 목록이어야 합니다`);
      return { value: j, problems: P };
    }
    case 'list': {
      const j = jsonish(raw);
      const v = Array.isArray(j) ? j : String(raw).split(',').map((x) => x.trim()).filter(Boolean);
      if (!v.every((x: any) => typeof x === 'string')) return hard(`${key}=${raw}: 글자 목록이어야 합니다`, `예: ${key}=["PACL2"] 또는 ${key}=PACL2,OtherMod (비우기: ${key}=[])`);
      return { value: v, problems: P };
    }
    case 'file': case 'sound': {
      const s = String(jsonish(raw));
      if (spec.kind === 'sound') {
        const vals = spec.values || [];
        const ci = vals.find((v) => v.toLowerCase() === s.toLowerCase());
        if (ci) return { value: ci, problems: P };
        if (hasFile(s)) return { value: s, problems: P };
        const g = suggest(s, [...vals, ...fileNames().filter((n) => /\.(wav|ogg|mp3|aiff?)$/i.test(n))]);
        soft(`${key}=${s}: 게임 히트음 이름도, 레벨 폴더의 소리 파일도 아닙니다`, `${g ? `${g}? ` : ''}히트음: ${vals.join(', ')}`);
        return { value: s, problems: P };
      }
      if (s === '') {
        if (spec.optional) return { value: '', problems: P };
        return hard(`${key}는 비울 수 없습니다`, '레벨 폴더 안의 파일 이름을 주세요.');
      }
      if (/[\\/]/.test(s) && !hasFile(s)) soft(`${key}=${s}: 레벨 폴더 기준 상대 경로여야 합니다`, '파일을 레벨 폴더에 넣고 파일 이름만 주세요.');
      if (spec.ext && !spec.ext.test(s)) soft(`${key}=${s}: 이 필드에 맞는 파일 형식이 아닙니다 (${spec.ext.source})`);
      if (!hasFile(s)) {
        const g = suggest(s, fileNames().filter((n) => !spec.ext || spec.ext.test(n)));
        soft(`${key}=${s}: 레벨 폴더에 없는 파일입니다`, `${g ? `${g}? ` : ''}먼저 파일을 레벨 폴더에 넣으세요. 파일 없이 바꾸려면 --force.`);
      }
      return { value: s, problems: P };
    }
  }
  return hard(`${key}: 알 수 없는 필드 종류`);
}

/** Value written as the user would type it back */
export const show = (v: any) => (v === undefined ? '(없음)' : typeof v === 'string' ? (v === '' ? '""' : v) : JSON.stringify(v));

/** Hard problems first, then the rest: one line each with its hint */
export function problemLines(P: Problem[]) {
  return [...P].sort((a, b) => Number(b.hard) - Number(a.hard)).map((p) => `${p.message}${p.hint ? `  (고치는 법: ${p.hint})` : ''}`);
}

export { suggest };
