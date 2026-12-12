// Checker for PACL2's Program event scripts (PACL2 2.5.501, src/data/pacl2-program.json): the high-level
// language (statements ending in ';', expressions, 12 built-in functions) and the low-level stack code (one
// opcode per line, labels). Reports what PACL2 itself would refuse at compile time (brackets, ';', unknown
// function / opcode) and what fails or misbehaves at run time that we can see without running it (argument
// count and literal types, enum names, unknown judgement tags, locals read before set, missing labels).
// Also collects the variables it reads / writes and the tags it uses, and writes a one-line summary.
// Written from the rules in pacl2-program.json, not from the mod's code.
import PROG from '../data/pacl2-program.json' with { type: 'json' };
import P2 from '../data/pacl2.json' with { type: 'json' };

type FArg = { name: string; type: string; nullable?: boolean; values?: string[] };
type Fn = { name: string; argCount: { min: number; max: number }; returns: string | null; args: FArg[] | string; desc: string };
const FNS = new Map<string, Fn>((PROG as any).functions.map((f: Fn) => [f.name, f]));
const ENUMS: Record<string, string[]> = (P2 as any).enums || {};
const TAGS = new Set(Object.keys((P2 as any).variables?.tags || {}).filter((k) => k !== 'about'));
const OPS: Map<string, number> = new Map(((PROG as any).low?.opcodes || []).map((o: any) => [o.op, String(o.args || '').trim() ? String(o.args).trim().split(/\s+/).length : 0]));

export type ProgramReport = {
  mode: 'High' | 'Low'; errors: string[]; warnings: string[];
  reads: string[]; writes: string[]; eventTags: string[]; decoTags: string[]; calls: Record<string, number>; summary: string;
};

export const programFunctions = () => [...FNS.values()];

function editDistance(a: string, b: string) {
  const d = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) { let prev = d[0]; d[0] = i; for (let j = 1; j <= b.length; j++) { const t = d[j]; d[j] = Math.min(d[j] + 1, d[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1)); prev = t; } }
  return d[b.length];
}
function near(w: string, c: Iterable<string>) {
  let best: string | null = null, bd = Infinity;
  for (const x of c) { const v = x.toLowerCase() === w.toLowerCase() ? 0 : editDistance(w, x); if (v < bd) { bd = v; best = x; } }
  return best && bd <= Math.max(2, Math.floor(w.length / 3)) ? best : null;
}

// ------------------------------------------------------------------ high level

type Tok = { t: 'num' | 'str' | 'tag' | 'const' | 'name' | 'op'; v: string; line: number };
const ID = /[A-Za-z0-9_.{}"]/;
const OPCH = '-*/%+=()[],;';

function lexHigh(src: string, R: ProgramReport): Tok[] {
  // PACL2 drops comment lines ('#' as the very first character), then ignores all whitespace outside strings,
  // newlines included: "a b" is the name "ab", and a missing ';' at a line end glues two statements together.
  const chars: { c: string; line: number }[] = [];
  src.split(/\r?\n/).forEach((ln, li) => { if (!ln.startsWith('#')) { for (const c of ln) chars.push({ c, line: li + 1 }); chars.push({ c: '\n', line: li + 1 }); } });
  const toks: Tok[] = [];
  const ignored = new Set<string>();
  const ws = (c: string) => /\s/.test(c);
  let i = 0;
  while (i < chars.length) {
    const { c, line } = chars[i];
    if (ws(c)) { i++; continue; }
    if (c === '"') {
      let j = i + 1, v = '';
      while (j < chars.length && !(chars[j].c === '"' && chars[j - 1].c !== '\\')) { v += chars[j].c; j++; }
      if (j >= chars.length) { R.errors.push(`${line}번 줄: 닫히지 않은 문자열 "${v.slice(0, 20)}`); return toks; }
      toks.push({ t: 'str', v, line }); i = j + 1; continue;
    }
    const two = c + (chars[i + 1]?.c ?? '');
    if (['>=', '<=', '==', '!='].includes(two)) { toks.push({ t: 'op', v: two, line }); i += 2; continue; }
    if (c === '>') { toks.push({ t: 'op', v: '>', line }); i++; continue; }
    if (OPCH.includes(c)) { toks.push({ t: 'op', v: c, line }); i++; continue; }
    if (ID.test(c)) {
      let j = i, word = '', glued = false;
      for (;;) {
        while (j < chars.length && ID.test(chars[j].c) && chars[j].c !== '"') word += chars[j++].c;
        let k = j; while (k < chars.length && ws(chars[k].c)) k++;
        if (k > j && k < chars.length && ID.test(chars[k].c) && chars[k].c !== '"') { glued = true; j = k; continue; }
        break;
      }
      if (glued) R.warnings.push(`${line}번 줄: 공백·줄바꿈이 무시되어 이름이 '${word}' 로 붙습니다 (';' 이나 연산자가 빠지지 않았는지 보세요)`);
      if (word.startsWith('{')) {
        if (!word.endsWith('}')) R.errors.push(`${line}번 줄: 태그 ${word} 가 '}'로 닫히지 않았습니다`);
        toks.push({ t: 'tag', v: word.replace(/^\{|\}$/g, ''), line });
      } else if (['null', 'true', 'false'].includes(word)) toks.push({ t: 'const', v: word, line });
      else if (/^(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$|^(NaN|Infinity)$/.test(word)) toks.push({ t: 'num', v: word, line });
      else if (/^\d/.test(word)) { R.errors.push(`${line}번 줄: '${word}' 는 숫자도 이름도 아닙니다 (floatParseFailed)`); toks.push({ t: 'num', v: word, line }); }
      else toks.push({ t: 'name', v: word, line });
      i = j; continue;
    }
    if (c === '<') { R.warnings.push(`${line}번 줄: '<' 한 글자는 PACL2 2.5.501이 인식하지 못하고 버립니다`); i++; continue; }
    ignored.add(c); i++;
  }
  if (ignored.size) R.warnings.push(`PACL2가 무시하는 글자: ${[...ignored].join(' ')} (논리 연산·줄 중간 주석은 지원 안 됨)`);
  return toks;
}

type Val = { kind: 'num' | 'str' | 'bool' | 'null' | 'array' | 'var' | 'tag' | 'call' | 'expr'; len?: number; v?: string; returns?: string | null };

function checkHigh(src: string, R: ProgramReport) {
  const toks = lexHigh(src, R);
  // brackets over the whole script (PACL2 checks them before anything else)
  const st: Tok[] = [];
  for (const t of toks) {
    if (t.t !== 'op') continue;
    if (t.v === '(' || t.v === '[') st.push(t);
    else if (t.v === ')' || t.v === ']') {
      const o = st.pop();
      if (!o || (o.v === '(') !== (t.v === ')')) { R.errors.push(`${t.line}번 줄: 여는 ${t.v === ')' ? '(' : '['} 없이 닫는 '${t.v}' 가 나왔습니다 (${t.v === ')' ? 'parenthesesNotMatch' : 'bracketNotMatch'})`); return; }
    }
  }
  if (st.length) { R.errors.push(`${st[st.length - 1].line}번 줄: '${st[st.length - 1].v}' 를 열고 닫지 않았습니다 (${st[st.length - 1].v === '(' ? 'parenthesesNotMatch' : 'bracketNotMatch'})`); return; }
  // statements
  const stmts: Tok[][] = [];
  let cur: Tok[] = [];
  for (const t of toks) { if (t.t === 'op' && t.v === ';') { stmts.push(cur); cur = []; } else cur.push(t); }
  if (cur.length) R.errors.push(`${cur[cur.length - 1].line}번 줄: 마지막 문장이 ';' 로 끝나지 않습니다 (semicolonMissing)`);
  const locals = new Set<string>();
  for (const s of stmts) {
    if (!s.length) continue;
    let p = 0;
    const line = s[0].line;
    const peek = () => s[p], next = () => s[p++];
    const isOp = (v: string) => peek()?.t === 'op' && peek()!.v === v;
    const CMP = ['>=', '<=', '==', '!=', '>'];
    const expr = (): Val => {
      const a = sum();
      if (peek()?.t === 'op' && CMP.includes(peek()!.v)) {
        const o = next(); sum();
        R.warnings.push(`${o.line}번 줄: 비교 연산자 ${o.v} 는 고수준에서 동작하지 않습니다 (값이 남지 않고, 참이면 프로그램이 멈춤). 저수준 점프(jl·jg·je …)나 CompareVariable 이벤트를 쓰세요`);
        return { kind: 'expr' };
      }
      return a;
    };
    const sum = (): Val => {
      let a = term();
      while (isOp('+') || isOp('-')) { const o = next(); const b = term(); arith(a, o.v); arith(b, o.v); a = { kind: 'expr' }; }
      return a;
    };
    const term = (): Val => {
      let a = unary();
      while (isOp('*') || isOp('/') || isOp('%')) { const o = next(); const b = unary(); arith(a, o.v); arith(b, o.v); a = { kind: 'expr' }; }
      return a;
    };
    const arith = (v: Val, op: string) => {
      if (['str', 'bool', 'null', 'array'].includes(v.kind)) R.errors.push(`${line}번 줄: '${op}' 에 숫자가 아닌 값(${v.kind === 'str' ? '문자열' : v.kind === 'array' ? '배열' : v.v ?? v.kind})을 썼습니다 (operandTypeMismatch)`);
      if (v.kind === 'call' && v.returns === null) R.errors.push(`${line}번 줄: ${v.v}() 는 값을 돌려주지 않아 계산에 쓸 수 없습니다`);
    };
    const unary = (): Val => { if (isOp('-')) { next(); const v = unary(); arith(v, '-'); return { kind: 'expr' }; } return primary(); };
    const primary = (): Val => {
      const t = next();
      if (!t) { R.errors.push(`${line}번 줄: 연산자 뒤에 값이 없습니다 (operandMissing)`); return { kind: 'expr' }; }
      if (t.t === 'num') return { kind: 'num', v: t.v };
      if (t.t === 'str') return { kind: 'str', v: t.v };
      if (t.t === 'const') return { kind: t.v === 'null' ? 'null' : 'bool', v: t.v };
      if (t.t === 'tag') { if (TAGS.size && !TAGS.has(t.v)) { const g = near(t.v, TAGS); R.errors.push(`${t.line}번 줄: 판정 태그 {${t.v}} 가 없습니다${g ? ` ({${g}}?)` : ''} (tagNotFound)`); } return { kind: 'tag', v: t.v }; }
      if (t.t === 'name') {
        if (isOp('(')) return call(t);
        if (t.v.startsWith('_')) { if (!locals.has(t.v)) R.warnings.push(`${t.line}번 줄: 지역 변수 ${t.v} 를 값을 넣기 전에 읽습니다 (variableInitialize)`); }
        else if (!R.reads.includes(t.v)) R.reads.push(t.v);
        return { kind: 'var', v: t.v };
      }
      if (t.t === 'op' && t.v === '(') { const v = expr(); if (isOp(')')) next(); else R.errors.push(`${line}번 줄: ')' 가 필요합니다`); return v; }
      if (t.t === 'op' && t.v === '[') {
        let n = 0;
        if (!isOp(']')) for (;;) { const v = expr(); n++; if (['str', 'array', 'bool'].includes(v.kind)) R.errors.push(`${line}번 줄: 배열에는 숫자만 넣을 수 있습니다`); if (isOp(',')) { next(); continue; } break; }
        if (isOp(']')) next(); else R.errors.push(`${line}번 줄: ']' 가 필요합니다`);
        return { kind: 'array', len: n };
      }
      R.errors.push(`${t.line}번 줄: '${t.v}' 자리에 값이 와야 합니다 (operandMissing)`);
      return { kind: 'expr' };
    };
    const call = (nameTok: Tok): Val => {
      next(); // (
      const args: Val[] = [];
      if (!isOp(')')) for (;;) { args.push(expr()); if (isOp(',')) { next(); continue; } break; }
      if (isOp(')')) next(); else R.errors.push(`${line}번 줄: ')' 가 필요합니다`);
      const fn = FNS.get(nameTok.v);
      R.calls[nameTok.v] = (R.calls[nameTok.v] || 0) + 1;
      if (!fn) {
        if (['if', 'while', 'for', 'else', 'function', 'return'].includes(nameTok.v)) R.errors.push(`${nameTok.line}번 줄: ${nameTok.v} 는 고수준에서 지원되지 않습니다 (조건·반복은 programType Low 의 점프 명령이나 CompareVariable 이벤트로)`);
        else { const g = near(nameTok.v, FNS.keys()); R.errors.push(`${nameTok.line}번 줄: ${nameTok.v} 라는 함수는 없습니다${g ? ` (${g}?)` : ''} (methodNotFound)`); }
        return { kind: 'call', v: nameTok.v, returns: 'unknown' };
      }
      const { min, max } = fn.argCount;
      if (args.length < min || args.length > max) R.errors.push(`${nameTok.line}번 줄: ${fn.name} 인자는 ${min === max ? min : `${min}~${max}`}개인데 ${args.length}개입니다 (PACL2는 컴파일 때 잡지 않고 실행 때 엉뚱한 값을 씁니다)`);
      const spec: FArg[] = Array.isArray(fn.args) ? fn.args : fn.name === 'MoveDecorations2' ? [...((FNS.get('MoveDecorations')!.args as FArg[]) || []), { name: 'imageSmoothing', type: 'bool', nullable: true }] : [];
      args.forEach((a, i) => {
        const A = spec[i]; if (!A) return;
        const where = `${nameTok.line}번 줄: ${fn.name}의 ${i + 1}번째 인자 ${A.name}`;
        if (a.kind === 'null') { if (!A.nullable) R.errors.push(`${where}에는 null을 쓸 수 없습니다`); return; }
        const ty = A.type;
        if ((ty === 'number' || ty === 'int') && ['str', 'array', 'bool'].includes(a.kind)) R.errors.push(`${where}는 숫자여야 합니다 (methodParameterTypeMismatch)`);
        if (ty === 'string' && ['num', 'array', 'bool'].includes(a.kind)) R.errors.push(`${where}는 문자열이어야 합니다`);
        if (ty === 'bool' && ['num', 'str', 'array'].includes(a.kind)) R.errors.push(`${where}는 true/false 여야 합니다`);
        if (ty.startsWith('enum')) {
          if (a.kind !== 'str' && !['var', 'expr', 'call'].includes(a.kind)) R.errors.push(`${where}는 문자열(이름)이어야 합니다`);
          const vals = A.values || ENUMS[ty.split(':')[1]] || [];
          if (a.kind === 'str' && vals.length && !vals.includes(a.v!) && !/^\d+$/.test(a.v!)) { const g = near(a.v!, vals); R.errors.push(`${where} "${a.v}" 는 없는 값입니다${g ? ` ("${g}"?)` : ''} (enumValueNotFound)`); }
        }
        const m = /^array\[(\d+)\]$/.exec(ty);
        if (m && a.kind === 'array' && a.len !== Number(m[1])) R.errors.push(`${where}는 원소 ${m[1]}개 배열이어야 합니다 (${a.len}개)`);
        if (m && ['num', 'str', 'bool'].includes(a.kind)) R.errors.push(`${where}는 배열 [..] 이어야 합니다`);
        if (ty === 'array' && a.kind === 'array') R.warnings.push(`${where}: 배열은 PACL2 2.5.501 버그로 실행 오류가 납니다 (null 만 쓰세요)`);
        if (a.kind === 'str' && (fn.name === 'Execute') && A.name === 'eventTag') R.eventTags.push(...a.v!.split(/\s+/).filter(Boolean));
        if (a.kind === 'str' && fn.name.startsWith('MoveDecorations') && A.name === 'tag') R.decoTags.push(...a.v!.split(/\s+/).filter(Boolean));
      });
      return { kind: 'call', v: fn.name, returns: fn.returns };
    };
    // statement: NAME = expr | expr
    if (s.length >= 2 && s[0].t === 'name' && s[1].t === 'op' && s[1].v === '=') {
      p = 2;
      const v = expr();
      const name = s[0].v;
      if (name.startsWith('_')) locals.add(name);
      else {
        if (['str', 'bool', 'array'].includes(v.kind)) R.errors.push(`${line}번 줄: 전역 변수 ${name} 에는 숫자만 넣을 수 있습니다 (지역 변수는 '_'로 시작)`);
        if (v.kind === 'null') R.warnings.push(`${line}번 줄: 전역 변수 ${name} 에 null 을 넣습니다`);
        if (!R.writes.includes(name)) R.writes.push(name);
      }
      if (v.kind === 'call' && v.returns === null) R.errors.push(`${line}번 줄: ${v.v}() 는 값을 돌려주지 않아 대입할 수 없습니다`);
    } else if (s[0].t === 'op' && s[0].v === '=' || s.some((t, i) => i > 0 && t.t === 'op' && t.v === '=')) {
      R.errors.push(`${line}번 줄: '=' 왼쪽은 변수 이름 하나여야 합니다 (invalidSetTarget)`);
      continue;
    } else {
      const v = expr();
      if (v.kind !== 'call') R.warnings.push(`${line}번 줄: 값만 있는 문장입니다. 스택에 값이 남아 뒤의 함수가 잘못 가져갈 수 있습니다`);
      else if (v.returns != null && v.returns !== 'unknown') R.warnings.push(`${line}번 줄: ${v.v}() 의 결과를 쓰지 않습니다 (값이 스택에 남음)`);
    }
    if (p < s.length) R.errors.push(`${line}번 줄: '${s[p].v}' 부터 해석할 수 없습니다 (연산자가 빠졌거나 자리가 틀림)`);
  }
}

// ------------------------------------------------------------------ low level

function checkLow(src: string, R: ProgramReport) {
  const labels = new Map<string, number>(), jumps: [string, number][] = [];
  let lastStr: string | null = null;   // the string just pushed: Execute's / MoveDecorations' tag when `call` follows
  const locals = new Set<string>();
  const operand = (w: string, line: number) => {
    if (w.startsWith('{')) { const n = w.replace(/^\{|\}$/g, ''); if (TAGS.size && !TAGS.has(n)) R.errors.push(`${line}번 줄: 판정 태그 {${n}} 가 없습니다`); return; }
    if (/^".*"$/.test(w) || ['null', 'true', 'false'].includes(w) || /^-?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$|^(NaN|Infinity)$/.test(w)) return;
    if (w.startsWith('_')) { if (!locals.has(w)) R.warnings.push(`${line}번 줄: 지역 변수 ${w} 를 값을 넣기 전에 읽습니다`); }
    else if (!R.reads.includes(w)) R.reads.push(w);
  };
  const write = (w: string, line: number) => {
    if (!/^[A-Za-z_][\w.]*$/.test(w)) { R.errors.push(`${line}번 줄: ${w} 는 변수 이름이 아닙니다 (invalidSetTarget)`); return; }
    if (w.startsWith('_')) locals.add(w); else if (!R.writes.includes(w)) R.writes.push(w);
  };
  src.split(/\r?\n/).forEach((raw, li) => {
    const line = li + 1, ln = raw.trim();
    if (!ln || ln.startsWith(';')) return;
    if (/^[^\s]+:$/.test(ln)) { const l = ln.slice(0, -1); if (labels.has(l)) R.errors.push(`${line}번 줄: 라벨 ${l} 이(가) 두 번 선언됐습니다 (${labels.get(l)}번 줄)`); else labels.set(l, line); return; }
    const [op, ...args] = ln.split(' ').filter((x) => x !== '');
    if (!OPS.has(op)) { const g = near(op, OPS.keys()); R.errors.push(`${line}번 줄: ${op} 는 저수준 명령표에 없습니다${g ? ` (${g}?)` : ''} (unknownOpCode)`); return; }
    const want = OPS.get(op)!;
    if (args.length !== want) R.errors.push(`${line}번 줄: ${op} 는 피연산자 ${want}개인데 ${args.length}개입니다 (operandMissing)`);
    if (/\t/.test(ln)) R.warnings.push(`${line}번 줄: 탭은 구분자가 아닙니다 (스페이스를 쓰세요)`);
    if (op !== 'push' && op !== 'call') lastStr = null;
    switch (op) {
      case 'push': if (args[0]) {
        operand(args[0], line); lastStr = /^".*"$/.test(args[0]) ? args[0].slice(1, -1) : null; } break;
      case 'pop': if (args[0]) write(args[0], line); break;
      case 'mov': if (args[0]) write(args[0], line); if (args[1]) operand(args[1], line); break;
      case 'arr': case 'fparr': case 'fppopi': if (args[0] && !/^\d+$/.test(args[0])) R.errors.push(`${line}번 줄: ${op} 의 피연산자는 0 이상의 정수입니다`); break;
      case 'fpmovi': if (args[0] && !/^\d+$/.test(args[0])) R.errors.push(`${line}번 줄: fpmovi 의 첫 피연산자는 정수입니다`); if (args[1]) operand(args[1], line); break;
      case 'call': {
        const f = args[0]; if (!f) break;
        R.calls[f] = (R.calls[f] || 0) + 1;
        if (!FNS.has(f)) { const g = near(f, FNS.keys()); R.errors.push(`${line}번 줄: ${f} 라는 함수는 없습니다${g ? ` (${g}?)` : ''} (methodNotFound)`); }
        // Execute takes one argument: the string pushed right before the call is its event tag
        if (f === 'Execute' && lastStr !== null) R.eventTags.push(...lastStr.split(/\s+/).filter(Boolean));
        break;
      }
      default: if (op.startsWith('j') && args[0]) jumps.push([args[0], line]);
    }
  });
  for (const [l, line] of jumps) if (!labels.has(l)) R.errors.push(`${line}번 줄: 점프할 라벨 ${l} 이(가) 선언되지 않았습니다 (labelNotFound)`);
}

/** Check a Program script. mode = the event's programType ("High" default). */
export function checkProgram(src: string, mode: string = 'High'): ProgramReport {
  const R: ProgramReport = { mode: mode === 'Low' ? 'Low' : 'High', errors: [], warnings: [], reads: [], writes: [], eventTags: [], decoTags: [], calls: {}, summary: '' };
  if (!src.trim()) { R.warnings.push('스크립트가 비어 있습니다'); R.summary = '(빈 프로그램)'; return R; }
  if (R.mode === 'Low') checkLow(src, R); else checkHigh(src, R);
  R.warnings = [...new Set(R.warnings)];
  const parts: string[] = [];
  const calls = Object.entries(R.calls);
  if (calls.length) parts.push(calls.map(([f, n]) => (n > 1 ? `${f}×${n}` : f)).join(' '));
  if (R.eventTags.length) parts.push(`실행 ${R.eventTags.join(',')}`);
  if (R.decoTags.length) parts.push(`장식 ${[...new Set(R.decoTags)].join(',')}`);
  if (R.writes.length) parts.push(`변수 ${R.writes.join(',')} 설정`);
  const ext = R.reads.filter((v) => !R.writes.includes(v));
  if (ext.length) parts.push(`읽음 ${ext.join(',')}`);
  R.summary = `${R.mode === 'Low' ? '[저수준] ' : ''}${parts.join(' · ') || '계산만'}${R.errors.length ? ` · 오류 ${R.errors.length}` : ''}`;
  return R;
}
