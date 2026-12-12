// Edit history as patches: a line diff between two versions of a level text, small enough to keep one per edit,
// that can be applied forwards (redo) and backwards (undo). Pure code (no Node / DOM), so the browser editor can
// use the same format. Storage (where the patches live, hashes, limits) is the caller's job: cli/history.ts.
//
// A patch is a list of hunks { at, del, add }: at line `at` of the old text, the lines `del` become `add`.
// Lines keep their own "\n" so joining them gives back the exact bytes. Applying checks that the lines it
// removes are really there; a text that was changed elsewhere (in the game, in the editor) is refused, not
// patched blindly.

/** pre / post: the unchanged line just before / after the hunk (same in both texts), so a hunk can be found again
 *  when other lines moved it. Missing at the start / end of the text. */
export type Hunk = { at: number; del: string[]; add: string[]; pre?: string; post?: string };
export type Patch = Hunk[];

/** split keeping line ends ("a\nb" -> ["a\n", "b"]) */
export function lines(text: string): string[] {
  const out: string[] = [];
  let s = 0;
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) { out.push(text.slice(s, i + 1)); s = i + 1; }
  if (s < text.length) out.push(text.slice(s));
  return out;
}

/** Myers diff over line ids. Returns null when the texts differ in more than `maxD` lines (caller stores both texts whole). */
export function diff(a: string, b: string, maxD = 4000): Patch | null {
  if (a === b) return [];
  const A = lines(a), B = lines(b);
  // common prefix / suffix first: most edits touch a few lines
  let p = 0;
  while (p < A.length && p < B.length && A[p] === B[p]) p++;
  let sa = A.length, sb = B.length;
  while (sa > p && sb > p && A[sa - 1] === B[sb - 1]) { sa--; sb--; }
  const ids = new Map<string, number>();
  const id = (s: string) => { let v = ids.get(s); if (v === undefined) { v = ids.size; ids.set(s, v); } return v; };
  const X = Int32Array.from(A.slice(p, sa), id), Y = Int32Array.from(B.slice(p, sb), id);
  const N = X.length, M = Y.length, max = Math.min(N + M, maxD);
  if (N + M > 0 && max === 0) return null;
  const off = max + 1, V = new Int32Array(2 * max + 3);
  const trace: Int32Array[] = [];
  let found = N === 0 && M === 0;
  for (let d = 0; d <= max && !found; d++) {
    trace.push(V.slice(off - d - 1, off + d + 2));
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && V[off + k - 1] < V[off + k + 1]) ? V[off + k + 1] : V[off + k - 1] + 1;
      let y = x - k;
      while (x < N && y < M && X[x] === Y[y]) { x++; y++; }
      V[off + k] = x;
      if (x >= N && y >= M) { found = true; break; }
    }
  }
  if (!found) return null;
  // walk back: list of (x, y) steps -> edit script
  type Op = { t: 'eq' | 'del' | 'add'; i: number };
  const ops: Op[] = [];
  let x = N, y = M;
  for (let d = trace.length - 1; d >= 0 && (x > 0 || y > 0); d--) {
    const T = trace[d], at = (k: number) => T[k + d + 1];
    const k = x - y;
    const prevK = k === -d || (k !== d && at(k - 1) < at(k + 1)) ? k + 1 : k - 1;
    const px = d === 0 ? 0 : at(prevK), py = px - prevK;
    while (x > px && y > py) { x--; y--; ops.push({ t: 'eq', i: x }); }
    if (d > 0) { if (x === px) { y--; ops.push({ t: 'add', i: y }); } else { x--; ops.push({ t: 'del', i: x }); } }
  }
  while (x > 0 && y > 0) { x--; y--; ops.push({ t: 'eq', i: x }); }
  ops.reverse();
  const hunks: Patch = [];
  let ia = 0, cur: Hunk | null = null;
  for (const o of ops) {
    if (o.t === 'eq') { cur = null; ia++; continue; }
    if (!cur) { cur = { at: p + ia, del: [], add: [] }; hunks.push(cur); }
    if (o.t === 'del') { cur.del.push(A[p + o.i]); ia++; }
    else cur.add.push(B[p + o.i]);
  }
  for (const h of hunks) {
    if (h.at > 0) h.pre = A[h.at - 1];
    if (h.at + h.del.length < A.length) h.post = A[h.at + h.del.length];
  }
  return hunks;
}

/** the same patch read the other way (b -> a) */
export function invert(patch: Patch): Patch {
  // hunk positions are in old-text lines; going backwards they are in new-text lines
  let shift = 0;
  return patch.map((h) => {
    const r: Hunk = { at: h.at + shift, del: h.add, add: h.del };
    if (h.pre !== undefined) r.pre = h.pre;
    if (h.post !== undefined) r.post = h.post;
    shift += h.add.length - h.del.length; return r;
  });
}

export type ApplyResult = { ok: true; text: string } | { ok: false; hunk: number; at: number; reason: string };

/** Apply a patch. Every removed line, and the unchanged line on each side, must match exactly. With `fuzzy`, a
 *  hunk whose lines moved (other lines were added or removed above it) is looked for nearby by the same lines;
 *  a pure insertion is placed only between its own two neighbours, never just "near" them. */
export function apply(text: string, patch: Patch, fuzzy = false): ApplyResult {
  const L = lines(text), out: string[] = [];
  let pos = 0, drift = 0;
  for (let n = 0; n < patch.length; n++) {
    const h = patch[n];
    const fits = (at: number) => at >= pos && at + h.del.length <= L.length && h.del.every((s, i) => L[at + i] === s)
      && (h.pre === undefined || L[at - 1] === h.pre) && (h.post === undefined || L[at + h.del.length] === h.post);
    let at = h.at + drift;
    if (!fits(at)) {
      if (!fuzzy) return { ok: false, hunk: n, at: h.at, reason: h.del.length ? '지울 줄이 그 자리에 없음' : '넣을 자리가 다름' };
      let hit = -1;
      for (let r = 1; r <= 2000 && hit < 0; r++) { if (fits(at - r)) hit = at - r; else if (fits(at + r)) hit = at + r; }
      // an insertion recorded without neighbours (older entries) has nothing to be found by
      if (hit < 0 || (!h.del.length && h.pre === undefined && h.post === undefined)) return { ok: false, hunk: n, at: h.at, reason: '바뀐 줄을 찾지 못함' };
      drift += hit - at; at = hit;
    }
    for (let i = pos; i < at; i++) out.push(L[i]);
    out.push(...h.add);
    pos = at + h.del.length;
  }
  for (let i = pos; i < L.length; i++) out.push(L[i]);
  return { ok: true, text: out.join('') };
}

/** size of a patch in characters (to decide patch vs whole text, and for limits) */
export const patchSize = (p: Patch) => p.reduce((s, h) => s + 16 + h.del.reduce((a, x) => a + x.length, 0) + h.add.reduce((a, x) => a + x.length, 0), 0);
