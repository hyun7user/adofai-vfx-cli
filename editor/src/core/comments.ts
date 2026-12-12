// Stage notes as EditorComment events (`vfx comments`): pure part. The CLI (cli/comments.ts) reads the level and the
// sections/plan files, asks this module what to change, and writes through `vfx batch` (validation, backup, history).
//
// Our comments start with DIRECT_PREFIX ("[direct] "); only those are ever changed or removed. A comment without the
// prefix was written by a person and is never touched.
//   one comment per major section, on its first tile:
//   "[direct] M2 드롭 · 역할 폭발 · 룩 <look> · 전환 M1→M2 화이트아웃(강)"   (role/look/transition only when plan.json has them)
//
// Contracts (fields may be added, never renamed or removed):
//   <level>.sections.json  { version:1, level, beatsPerBar, majors:[{id, kind, name, from, to, …}], minors:[…], log:[…] }
//   plan.json              { version:1, majors:{ M1:{role, look, camera, …} }, transitions:[{from, to, kind, strength}], … }

export const DIRECT_PREFIX = '[direct] ';

export const KIND_KO: Record<string, string> = {
  intro: '인트로', verse: '벌스', buildup: '빌드업', drop: '드롭', break: '브레이크', outro: '아웃트로', other: '기타',
};

export type Major = { id: string; kind?: string; name?: string; from: number; to?: number; [k: string]: any };
export type Sections = { version: number; level?: string; beatsPerBar?: number; majors: Major[]; minors?: any[]; log?: any[]; [k: string]: any };
export type PlanMajor = { role?: string; look?: string; camera?: string; [k: string]: any };
export type Plan = { version?: number; majors?: Record<string, PlanMajor>; transitions?: { from?: string; to?: string; kind?: string; strength?: string }[]; [k: string]: any };

/** an EditorComment we wrote */
export const isDirect = (comment: unknown) => typeof comment === 'string' && comment.startsWith(DIRECT_PREFIX);
/** the section id our comment is about ("[direct] M2 드롭 …" -> "M2"), null when the text has no id */
export function directId(comment: unknown): string | null {
  if (!isDirect(comment)) return null;
  const m = /^\S+/.exec((comment as string).slice(DIRECT_PREFIX.length));
  return m ? m[0] : null;
}

/** problems that make a sections file unusable (empty = fine) */
export function checkSections(j: any): string[] {
  const p: string[] = [];
  if (!j || typeof j !== 'object' || Array.isArray(j)) return ['JSON 객체가 아닙니다'];
  if (j.version !== 1) p.push(`version 이 1 이 아닙니다 (${JSON.stringify(j.version)})`);
  if (!Array.isArray(j.majors)) { p.push('majors 배열이 없습니다'); return p; }
  const seen = new Set<string>();
  j.majors.forEach((m: any, i: number) => {
    if (!m || typeof m !== 'object') { p.push(`majors[${i}] 가 객체가 아닙니다`); return; }
    if (typeof m.id !== 'string' || !/^\S+$/.test(m.id)) p.push(`majors[${i}].id 가 빈칸 없는 글자가 아닙니다 (${JSON.stringify(m.id)})`);
    else if (seen.has(m.id)) p.push(`majors[${i}].id ${m.id} 가 겹칩니다`); else seen.add(m.id);
    if (typeof m.from !== 'number' || !isFinite(m.from)) p.push(`majors[${i}].from 이 숫자(박)가 아닙니다 (${JSON.stringify(m.from)})`);
  });
  return p;
}

/** problems that make a plan file unusable (empty = fine). Only the fields the comment uses are checked. */
export function checkPlan(j: any): string[] {
  const p: string[] = [];
  if (!j || typeof j !== 'object' || Array.isArray(j)) return ['JSON 객체가 아닙니다'];
  if (j.version != null && j.version !== 1) p.push(`version 이 1 이 아닙니다 (${JSON.stringify(j.version)})`);
  if (j.majors != null && (typeof j.majors !== 'object' || Array.isArray(j.majors))) p.push('majors 가 {"M1": {…}} 꼴 객체가 아닙니다');
  if (j.transitions != null && !Array.isArray(j.transitions)) p.push('transitions 가 배열이 아닙니다');
  return p;
}

/** one line of text: no line breaks, trimmed */
const one = (s: unknown) => String(s ?? '').replace(/\s+/g, ' ').trim();

/** the comment text for a major section (with the plan's role/look/transition when there is a plan) */
export function majorText(m: Major, plan?: Plan | null): string {
  const kind = KIND_KO[m.kind ?? ''] ?? one(m.kind || '기타');
  const name = one(m.name);
  const parts = [`${m.id} ${kind}${name && name !== kind ? ` "${name}"` : ''}`];
  const pm = plan?.majors?.[m.id];
  if (pm) {
    if (one(pm.role)) parts.push(`역할 ${one(pm.role)}`);
    if (one(pm.look)) parts.push(`룩 ${one(pm.look)}`);
    // feel / intensity (plan-schema: majors.<id>.feel [..], intensity 1-5)
    const fl = Array.isArray(pm.feel) ? pm.feel.map(one).filter(Boolean) : one(pm.feel) ? [one(pm.feel)] : [];
    const it = typeof pm.intensity === 'number' && isFinite(pm.intensity) ? pm.intensity : null;
    if (fl.length || it != null) parts.push(`${fl.length ? `느낌 ${fl.join('·')}` : '강도'}${it != null ? ` ${it}` : ''}`);
  }
  for (const t of plan?.transitions ?? []) {
    if (!t || t.to !== m.id) continue;
    const k = one(t.kind), s = one(t.strength);
    parts.push(`전환 ${one(t.from) || '?'}→${m.id}${k ? ' ' + k : ''}${s ? `(${s})` : ''}`);
  }
  return DIRECT_PREFIX + parts.join(' · ');
}

export type Existing = { id: string; floor: number; comment: string };
export type Desired = { major: string; floor: number; text: string };
export type SyncPlan = {
  keep: { id: string; major: string; floor: number; text: string }[];
  add: { major: string; floor: number; text: string }[];
  /** same section, new text and/or new tile. moved = the tile changed (written as rm + add) */
  change: { id: string; major: string; floor: number; fromFloor: number; text: string; prev: string; moved: boolean }[];
  remove: { id: string; floor: number; comment: string; reason: string }[];
  /** comments without the prefix: listed, never touched */
  human: number;
};

/** What sync must do: keep same text on the same tile, change the rest of our comments, add missing ones, remove our
 *  comments whose section is gone (or that repeat a section). `existing` = every EditorComment of the level. */
export function planSync(existing: Existing[], desired: Desired[]): SyncPlan {
  const ours = existing.filter((e) => isDirect(e.comment));
  const used = new Set<string>();
  const r: SyncPlan = { keep: [], add: [], change: [], remove: [], human: existing.length - ours.length };
  for (const d of desired) {
    const cands = ours.filter((e) => !used.has(e.id) && directId(e.comment) === d.major);
    const pick = cands.find((e) => e.floor === d.floor && e.comment === d.text) ?? cands.find((e) => e.floor === d.floor) ?? cands[0];
    if (!pick) { r.add.push({ major: d.major, floor: d.floor, text: d.text }); continue; }
    used.add(pick.id);
    if (pick.floor === d.floor && pick.comment === d.text) r.keep.push({ id: pick.id, major: d.major, floor: d.floor, text: d.text });
    else r.change.push({ id: pick.id, major: d.major, floor: d.floor, fromFloor: pick.floor, text: d.text, prev: pick.comment, moved: pick.floor !== d.floor });
  }
  const wanted = new Set(desired.map((d) => d.major));
  for (const e of ours) if (!used.has(e.id)) {
    const id = directId(e.comment);
    r.remove.push({ id: e.id, floor: e.floor, comment: e.comment, reason: id == null ? '구간 id 없음' : wanted.has(id) ? '같은 구간 중복' : '없어진 구간' });
  }
  return r;
}

/** `vfx batch` ops for a sync plan (empty = nothing to write). Ids are the level's ids before the batch. */
export function syncOps(p: SyncPlan): any[] {
  const ops: any[] = [];
  for (const c of p.change) if (!c.moved) ops.push({ op: 'set', id: c.id, set: { comment: c.text } });
  const rm = [...p.change.filter((c) => c.moved).map((c) => c.id), ...p.remove.map((x) => x.id)];
  if (rm.length) ops.push({ op: 'rm', ids: rm });
  for (const a of [...p.change.filter((c) => c.moved), ...p.add]) ops.push({ op: 'add', floor: a.floor, what: 'EditorComment', params: { comment: a.text } });
  return ops;
}

/** ops that remove every comment of ours (`vfx comments clear`) */
export function clearOps(existing: Existing[]): any[] {
  const ids = existing.filter((e) => isDirect(e.comment)).map((e) => e.id);
  return ids.length ? [{ op: 'rm', ids }] : [];
}
