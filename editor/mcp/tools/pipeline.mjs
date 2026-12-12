// Step-by-step direction pipeline tools (copy → sections → plan → drafts → merge → polish, a person approves each step):
//   vfx_comments  `vfx comments <레벨> list|sync|clear`: "[direct] …" EditorComment on each major section's first tile
//   vfx_stage     `vfx stage save|list|restore`: snapshots work/<맵>/stages/NN-<이름>/
// Both run `vfx … --json` through the shared text queue (lib/vfx-runner.mjs), so writes keep vfx's rules (comments write
// through vfx batch: validation, _vfxedit_backup/, one history entry; stage restore records one history entry too).
import path from 'node:path';
import { LEVEL, DRY, lvl, flag, opt } from '../lib/common.mjs';
import { runVfx } from '../lib/vfx-runner.mjs';

async function callJson(argv) {
  const r = await runVfx([...argv, '--json']);
  let body = r.out.trim();
  try { body = JSON.stringify(JSON.parse(body), null, 1); } catch { /* not JSON: keep text */ }
  const err = r.err.trim();
  const text = body + (err ? `\n[stderr]\n${err}` : '');
  return { content: [{ type: 'text', text: text || '(출력 없음)' }], isError: r.code !== 0 };
}
const bad = (msg) => ({ content: [{ type: 'text', text: `오류: ${msg}` }], isError: true });

export const tools = {
  vfx_comments: {
    description: '구간 표시 주석(EditorComment). 우리 주석은 본문이 "[direct] "로 시작하는 것뿐이고 그것만 고치거나 지운다(사람이 쓴 주석은 절대 안 건드림). '
      + 'action: list(모든 EditorComment, 우리/사람 구분) | sync(레벨 옆 <레벨 이름>.sections.json의 대구간마다 첫 타일(from 박 이상 첫 타일)에 '
      + '"[direct] M2 드롭 · 역할 폭발 · 룩 <look> · 전환 M1→M2 화이트아웃(강)"; 역할·룩·전환은 plan.json이 있을 때(기본: 레벨 옆 plan.json, plan으로 다른 파일). '
      + '같은 문구·같은 타일은 두고, 다르면 바꾸고, 없어진 구간 것은 지움) | clear(우리 주석만 전부 지움, 최종본용). '
      + '쓰기는 vfx_batch와 같은 경로(검증·_vfxedit_backup/·편집 기록 1개, vfx_undo로 되돌림). dry_run 먼저. EditorComment는 게임 편집기 표시용이라 플레이에 영향이 없다.',
    props: {
      level: LEVEL,
      action: { type: 'string', enum: ['list', 'sync', 'clear'] },
      plan: { type: 'string', description: 'sync: plan.json 경로 (기본: 레벨 옆 plan.json, 없으면 구간 이름만)' },
      dry_run: DRY,
    },
    required: ['level', 'action'],
    async call(a) {
      const act = String(a?.action ?? '');
      if (!['list', 'sync', 'clear'].includes(act)) return bad(`action 은 list | sync | clear 중 하나입니다 (${act || '없음'})`);
      return callJson(['comments', lvl(a), act, ...(act === 'sync' && a.plan ? ['--plan', path.resolve(String(a.plan))] : []), ...(act !== 'list' ? flag(a.dry_run, 'dry-run') : [])]);
    },
  },
  vfx_stage: {
    description: '단계 스냅숏(단계마다 사람 검수 후 저장): work/<맵 폴더>/stages/NN-<이름>/ 에 레벨·<레벨 이름>.sections.json·plan.json·plan.md(있는 것)·note.json을 복사한다(음악·이미지는 복사 안 함). '
      + '레벨은 work/ 아래 맵 폴더의 사본이어야 한다(work/ 밖이면 거부). action: save(name "NN-이름", 같은 NN이 있으면 거부; note 메모; time 시각, 없으면 레벨 파일 수정 시각) | '
      + 'list(단계 표, 지금 레벨과 같은 단계 표시) | restore(name "NN-이름" 또는 "NN": 그 단계의 레벨과 구간·plan 파일을 지금 자리에 되돌림; 되돌리기 전 지금 것을 stages/_before-restore-<n>/ 에 자동 저장, '
      + '처음 덮어쓸 때 원본은 _vfxedit_backup/, 편집 기록 1개라 vfx_undo로 되돌아감; dry_run 먼저).',
    props: {
      level: LEVEL,
      action: { type: 'string', enum: ['save', 'list', 'restore'] },
      name: { type: 'string', description: 'save/restore: 단계 이름 "NN-이름" (예 "01-구간"); restore는 "NN"만도 됨' },
      note: { type: 'string', description: 'save: 메모' },
      time: { type: 'string', description: 'save/restore: note.json 시각 (ISO, 예 "2026-12-11T10:00:00Z"); 없으면 파일 수정 시각' },
      dry_run: DRY,
    },
    required: ['level', 'action'],
    async call(a) {
      const act = String(a?.action ?? '');
      if (!['save', 'list', 'restore'].includes(act)) return bad(`action 은 save | list | restore 중 하나입니다 (${act || '없음'})`);
      if (act !== 'list' && !a.name) return bad(`${act} 에는 name("NN-이름")이 필요합니다`);
      const argv = ['stage', act, lvl(a)];
      if (act !== 'list') argv.push(String(a.name));
      if (act === 'save') argv.push(...opt(a.note, 'note'));
      if (act !== 'list') argv.push(...opt(a.time, 'time'));
      if (act === 'restore') argv.push(...flag(a.dry_run, 'dry-run'));
      return callJson(argv);
    },
  },
};
