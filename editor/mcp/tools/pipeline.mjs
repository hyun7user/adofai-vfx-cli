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
    description: '구간 표시 주석(EditorComment) list·sync·clear. 우리 주석("[direct] "로 시작)만 고치고 사람이 쓴 주석은 건드리지 않는다. sync = sections.json(+plan.json) 대구간마다, clear = 최종본용. dry_run 먼저. 자세히: vfx_help topic="pipeline".',
    props: {
      level: LEVEL,
      action: { type: 'string', enum: ['list', 'sync', 'clear'] },
      plan: { type: 'string', description: 'sync: plan.json 경로 (기본 레벨 옆)' },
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
    description: '단계 스냅숏 save·list·restore(work/<맵>/stages/NN-이름/; 레벨·sections·plan 복사). 단계마다 사용자가 승인하기 전에는 다음 단계로 가지 않는다. restore는 지금 것을 자동 보관, dry_run 먼저. 자세히: vfx_help topic="pipeline".',
    props: {
      level: LEVEL,
      action: { type: 'string', enum: ['save', 'list', 'restore'] },
      name: { type: 'string', description: '"NN-이름" (restore는 "NN"도)' },
      note: { type: 'string', description: 'save: 메모' },
      time: { type: 'string', description: 'note.json 시각 ISO (기본 파일 수정 시각)' },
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
