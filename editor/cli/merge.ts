// vfx merge — move one beat range of effect events from a draft level (another copy of the same chart) into the base level.
//   vfx merge <본 레벨> <초안 레벨> --beats a-b [--decos] [--pacl2] [--overlap keep-base|replace|both]
//             [--close-state | --no-close-state] [--dry-run] [--force] [--json]
// The plan comes from src/core/merge.ts; the write is one `vfx batch` (rm + copy ops): dry run, validation, backup, one history
// entry. Nothing here writes a level file itself.
import fs from 'node:fs';
import path from 'node:path';
import { AdofaiDoc } from '../src/core/doc.ts';
import { planMerge, MergeError, OVERLAP } from '../src/core/merge.ts';
import type { Overlap } from '../src/core/merge.ts';

export type MergeCtx = {
  cwd: string; out: (s: string) => void; err: (s: string) => void;
  /** runs `vfx batch <args…>` in this process and returns what it printed (always called with --json) */
  batch: (args: string[]) => Promise<{ code: number; out: string; err: string }>;
};

export const MERGE_HELP = `vfx merge — 초안 레벨의 박 범위 [a, b) 이펙트를 본 레벨로 옮기기 (같은 채보의 사본끼리만)
  vfx merge <본 레벨> <초안 레벨> --beats a-b [--decos] [--pacl2] [--overlap keep-base|replace|both]
            [--close-state | --no-close-state] [--dry-run] [--force] [--json]
옮기는 것: 화면 이펙트(MoveCamera·SetFilter·SetFilterAdvanced·Bloom·Flash·HallOfMirrors·CustomBackground·트랙 색/이동·ScalePlanets …)
  --decos  장식 이벤트(MoveDecorations·SetText·SetObject·파티클·PACL2 Follow/OrbitDecoration)와 그들이 쓰는 장식 정의도 (태그 충돌 시 <태그>_m<n>)
  --pacl2  PACL2 로직(SetVariable·OperateVariable·CompareVariable·ExecuteEvent·Program)도
옮기지 않는 것: SetSpeed·Twirl·Pause·Hold·MultiPlanet·FreeRoam·AutoPlayTiles·ScaleMargin·PositionTrack·SetConditionalEvents·KeyLimiter 등
  게임플레이, PlaySound·SetHitsound 소리, EditorComment·Bookmark, 모르는 이벤트 (보고에 개수)
--overlap keep-base(기본): 본 레벨 이벤트 유지, 같은 순간·같은 종류·같은 대상과 겹치는 초안 이벤트는 버림
          both: 본 레벨 유지 + 다른 초안 이벤트 모두 추가 · replace: 범위 안 본 레벨의 같은 종류 이펙트를 지우고 초안 것으로
          (초안과 똑같은 이벤트는 어느 모드든 그대로 둠, PACL2 이벤트는 지우지 않음)
--close-state(기본): 박 b 직전 상태(SetFilter·SetFilterAdvanced·Bloom·HallOfMirrors·배경·카메라 줌/회전·트랙 색 ColorTrack)가
          본 레벨과 다르면 박 b 에 되돌리는 이벤트를 본 레벨의 그 순간 이벤트보다 앞에 넣음(끄기 먼저). 박 b 에서 움직이는 중인
          카메라, 카메라 위치·ScreenScroll·ScreenTile 은 보고만. --no-close-state 면 보고만.
보고: 박 a 직전 본 레벨에 켜져 있던 것이 범위 안에서 꺼지거나 바뀌는지(본 레벨 / 합친 뒤) 표, 박 b 경계 표, b 를 넘어가는 이벤트.
쓰기는 vfx batch 한 번(rm + copy op): --dry-run 먼저, 검증·백업·편집 기록 1개(vfx undo 한 번에 되돌림).`;

class Fail extends Error { hint: string; constructor(m: string, h = '') { super(m); this.hint = h; } }

export async function runMerge(argv: string[], io: MergeCtx): Promise<number> {
  const pos: string[] = [], o: Record<string, any> = {};
  const BOOL = ['decos', 'pacl2', 'close-state', 'no-close-state', 'dry-run', 'force', 'json', 'pretty', 'help'], VAL = ['beats', 'overlap'];
  let jsonMode = argv.includes('--json');
  const say = (s = '') => io.out(s + '\n');
  try {
    for (let i = 0; i < argv.length; i++) {
      const a = argv[i];
      if (a.startsWith('--')) {
        const eq = a.indexOf('='), k = eq > 0 ? a.slice(2, eq) : a.slice(2);
        if (BOOL.includes(k)) o[k] = true;
        else if (VAL.includes(k)) { if (eq > 0) o[k] = a.slice(eq + 1); else { if (i + 1 >= argv.length) throw new Fail(`--${k} 뒤에 값이 필요합니다`); o[k] = argv[++i]; } }
        else throw new Fail(`merge 에는 --${k} 옵션이 없습니다`, `옵션: ${[...BOOL, ...VAL].map((x) => '--' + x).join(' ')}`);
      } else pos.push(a);
    }
    if (o.help || !pos.length || (pos.length === 1 && pos[0] === 'help')) { say(MERGE_HELP); return 0; }
    if (pos.length !== 2) throw new Fail('본 레벨과 초안 레벨 두 개가 필요합니다', '예: vfx merge work/x/main.adofai work/x/draft-a.adofai --beats 32-64 --dry-run');
    if (!o.beats) throw new Fail('--beats a-b 가 필요합니다 (a 이상 b 미만, 박 0 = 타일 1)', '예: --beats 32-64');
    const m = /^\s*(-?[\d.]+)\s*[-~:]\s*(-?[\d.]+)\s*$/.exec(String(o.beats));
    if (!m) throw new Fail(`--beats 형식이 아닙니다: ${o.beats}`, '예: --beats 32-64');
    if (o['close-state'] && o['no-close-state']) throw new Fail('--close-state 와 --no-close-state 는 함께 쓸 수 없습니다');
    const overlap = (o.overlap ?? 'keep-base') as Overlap;
    if (!OVERLAP.includes(overlap)) throw new Fail(`--overlap ${o.overlap} 은(는) 모르는 값입니다`, `--overlap ${OVERLAP.join('|')}`);
    const [basePath, draftPath] = pos.map((p) => path.resolve(io.cwd, p));
    if (path.resolve(basePath).toLowerCase() === path.resolve(draftPath).toLowerCase()) throw new Fail('본 레벨과 초안이 같은 파일입니다');
    const load = (p: string, what: string) => {
      if (!fs.existsSync(p) || !fs.statSync(p).isFile()) throw new Fail(`${what} 레벨 파일이 없습니다: ${p}`);
      try { return new AdofaiDoc(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(fs.readFileSync(p))); }
      catch (e: any) { throw new Fail(`${what} 레벨을 읽지 못했습니다: ${e.message}`); }
    };
    const base = load(basePath, '본'), draft = load(draftPath, '초안');
    const r = planMerge(base, draft, { from: +m[1], to: +m[2], decos: !!o.decos, pacl2: !!o.pacl2, overlap, closeState: !o['no-close-state'] });
    const dry = !!o['dry-run'];
    let batch: any = null, code = 0;
    if (r.ops.length) {
      const b = await io.batch([basePath, JSON.stringify(r.ops), ...(dry ? ['--dry-run'] : []), ...(o.force ? ['--force'] : []), '--json']);
      code = b.code;
      try { batch = JSON.parse(b.out); } catch { batch = { ok: false, error: (b.out + b.err).trim().slice(0, 2000) }; }
    }
    const strip = (x: any) => { const { ops, ...rest } = x; return rest; };
    if (jsonMode) {
      io.out(JSON.stringify({ ok: !batch || batch.ok !== false, base: basePath, draft: draftPath, dryRun: dry, saved: !!batch?.saved, merge: { ...strip(r), ops: r.ops.map((x: any) => ({ op: x.op, ...(x.ids ? { ids: x.ids.length } : {}), ...(x.events ? { events: x.events.length } : {}), ...(x.decorations ? { decorations: x.decorations.length } : {}), ...(x.first ? { first: true } : {}) })) }, batch }, null, o.pretty ? 2 : undefined) + '\n');
      return code;
    }
    // text
    const c = r.counts;
    say(`범위: 박 ${r.range.from}–${r.range.to} (타일 ${r.range.tile[0]}@${r.range.angle[0]}° – ${r.range.tile[1]}@${r.range.angle[1]}°) · overlap ${r.overlap}${r.decos ? ' · 장식 포함' : ''}${r.pacl2 ? ' · PACL2 로직 포함' : ''}`);
    say(`초안 범위 이벤트 ${c.draftInRange}개: 옮길 수 있는 것 ${c.movable} · 본 레벨과 같음 ${c.same} · 추가 ${c.added}${c.droppedByBase ? ` · 본 레벨과 겹쳐 버림 ${c.droppedByBase}` : ''}${c.removedFromBase ? ` · 본 레벨에서 지움 ${c.removedFromBase}` : ''}${c.decorationsCopied ? ` · 장식 복사 ${c.decorationsCopied}` : ''}${c.restore ? ` · 경계 복원 ${c.restore}` : ''}`);
    const nm = Object.entries(r.notMoved).filter(([, n]) => n);
    if (nm.length) say(`옮기지 않음: ${nm.map(([k, n]) => `${({ gameplay: '게임플레이', audio: '소리', editor: '편집기', deco: '장식(--decos)', pacl2: 'PACL2 로직(--pacl2)', unknown: '모르는 종류' } as any)[k]} ${n}`).join(' · ')}${r.unknownTypes.length ? ` (${r.unknownTypes.join(', ')})` : ''}`);
    for (const x of r.added.slice(0, 20)) say(`  + 박 ${x.beat} ${x.label}`);
    if (r.added.length > 20) say(`  … 외 ${r.added.length - 20}개`);
    for (const x of r.removed.slice(0, 20)) say(`  - 박 ${x.beat} ${x.label} (${x.id})`);
    for (const x of r.dropped.slice(0, 10)) say(`  · 버림(본 레벨 우선) 박 ${x.beat} ${x.label}`);
    const d = r.decorations;
    if (d.copied.length) say(`장식 복사 ${d.copied.length}개: ${d.copied.slice(0, 8).map((x) => `${x.tag || '(태그 없음)'}${x.image ? ' ' + x.image : ''}`).join(', ')}`);
    if (d.renamed.length) say(`태그 충돌로 새 이름: ${d.renamed.map((x) => `${x.from} → ${x.to}`).join(', ')}`);
    if (d.reused.length) say(`본 레벨과 같은 장식이라 그대로 씀: ${d.reused.join(', ')}`);
    if (d.missing.length) say(`주의: 초안에도 없는 장식 태그: ${d.missing.join(', ')}`);
    if (d.programTags.length) say(`주의: Program 스크립트 안 장식 태그는 바꾸지 못함: ${d.programTags.join(', ')}`);
    for (const s of r.spill) say(`주의: 박 ${s.beat}–${s.endBeat} ${s.label} 이(가) 박 ${r.range.to} 를 넘어감`);
    for (const s of r.pacl2Notes) say(`PACL2: ${s}`);
    if (r.entry.length) {
      say(`박 ${r.range.from} 진입 — 직전 본 레벨에 켜져 있던 것:`);
      for (const e of r.entry) say(`  ${e.label}: ${e.before} · 본 레벨 범위 안 ${e.base} · 합친 뒤 ${e.merged}${e.warn ? `  ← ${e.warn}` : ''}`);
    } else say(`박 ${r.range.from} 진입: 직전에 켜져 있던 필터·Bloom·HoM 없음`);
    if (r.exit.length) {
      say(`박 ${r.range.to} 경계 — 합친 뒤 상태가 본 레벨과 다른 것:`);
      for (const e of r.exit) say(`  ${e.label}: 본 ${e.base} · 합친 뒤 ${e.merged} → ${e.action}`);
    } else say(`박 ${r.range.to} 경계: 본 레벨과 상태가 같음`);
    if (r.restoreCheck) say(r.restoreCheck);
    if (!r.ops.length) { say('바꿀 것 없음 (저장 안 함)'); return 0; }
    if (!batch || batch.ok === false) {
      say(`${batch?.saved ? '' : '저장하지 않음: '}${batch?.error ?? '배치 실패'}${batch?.hint ? `\n고치는 법: ${batch.hint}` : ''}`);
      for (const x of batch?.validate?.newErrors?.slice(0, 8) || []) say(`  ERROR ${x.where}: ${x.message}`);
      return code || 1;
    }
    say(`${dry ? '미리보기(저장 안 함)' : '저장함'}: ${batch.file} · 이벤트 ${batch.events?.join('→')}${batch.decorations && batch.decorations[0] !== batch.decorations[1] ? ` · 장식 ${batch.decorations.join('→')}` : ''}`);
    say(`검증: 오류 ${batch.validate?.errors} · 경고 ${batch.validate?.warnings}${batch.validate?.newWarnings?.length ? ` · 새 경고 ${batch.validate.newWarnings.length}` : ''}`);
    if (batch.backups?.length) say(`원본 백업: ${batch.backups.join(', ')}`);
    if (batch.history) say(`편집 기록: ${batch.history.id ?? ''} (vfx undo 로 한 번에 되돌림)`);
    return code;
  } catch (e: any) {
    if (!(e instanceof Fail) && !(e instanceof MergeError)) throw e;
    if (jsonMode) io.out(JSON.stringify({ ok: false, error: e.message, hint: e.hint }) + '\n');
    else { io.err(`오류: ${e.message}\n`); if (e.hint) io.err(`고치는 법: ${e.hint}\n`); }
    return 2;
  }
}
