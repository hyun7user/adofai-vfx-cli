// Sections of a level for staged effects work (vfx sections): vfx_sections. Reads the level, reads / writes
// <level name>.sections.json next to it (never the .adofai). suggest runs the song analysis, so it goes through the audio
// lane (own process, long timeout); the other actions through the text lane.
import { lvl, flag, opt, LEVEL } from '../lib/common.mjs';
import { runVfx } from '../lib/vfx-runner.mjs';

const ACTIONS = ['show', 'suggest', 'set', 'split', 'minor', 'unpin', 'rm'];
const KINDS = ['intro', 'verse', 'buildup', 'drop', 'break', 'outro', 'other'];

const SECTIONS_TOOLS = {
  vfx_sections: {
    description: '연출 1단계 구간(대구간·소구간)을 레벨 옆 <레벨>.sections.json에 둔다(레벨은 읽기만). action show·suggest(write=true일 때만 저장)·set·split·minor·unpin·rm. 사람이 고정한 구간은 suggest가 바꾸지 않는다. "여기서 나눠"는 game_capture at="user"의 박으로 split. 자세히: vfx_help topic="pipeline".',
    props: {
      level: LEVEL,
      action: { type: 'string', enum: ACTIONS, description: '기본 show' },
      id: { type: 'string', description: '대구간 "M2" · 소구간 "M2.1" · set "new" · unpin "all"' },
      beat: { type: 'number', description: 'split 할 박' },
      kind: { type: 'string', enum: KINDS, description: 'set: 대구간 종류' },
      from: { type: 'number', description: 'set: 시작 박' }, to: { type: 'number', description: 'set: 끝 박(제외)' },
      name: { type: 'string', description: 'set: 이름' }, note: { type: 'string', description: 'set: 메모' },
      bars: { type: 'number', description: 'minor: 소구간 마디 수 (4·8)' },
      minor_bars: { type: 'number', description: 'suggest: 소구간 마디 (기본 8)' },
      min_bars: { type: 'number', description: 'suggest: 대구간 최소 마디 (기본 16)' },
      max_bars: { type: 'number', description: 'suggest: 대구간 최대 마디 (기본 64)' },
      write: { type: 'boolean', description: 'suggest: 파일에 저장' },
      exact: { type: 'boolean', description: 'split: 마디선에 맞추지 않음' },
      dry_run: { type: 'boolean', description: 'set·split·minor·unpin·rm 미리보기' },
      no_cache: { type: 'boolean', description: 'suggest: 곡 분석 캐시 무시' },
      json: { type: 'boolean', description: 'JSON (fromSec·toSec 포함)' },
    },
    required: ['level'],
  },
};

async function callSections(a) {
  const level = lvl(a);
  const action = String(a.action || 'show');
  if (!ACTIONS.includes(action)) throw new Error(`action 은 ${ACTIONS.join('|')} 중 하나입니다: ${action}`);
  const args = ['sections', level, action];
  if (['set', 'minor', 'unpin', 'rm'].includes(action)) {
    if (!a.id) throw new Error(`${action} 에는 id 가 필요합니다 (예: "M2"${action === 'set' ? ', 새 대구간은 "new"' : action === 'unpin' ? ', 모두는 "all"' : ''})`);
    args.push(String(a.id));
  }
  if (action === 'split') {
    if (a.beat === undefined || a.beat === null || a.beat === '') throw new Error('split 에는 beat(박)가 필요합니다. 사용자가 보는 지점이면 game_capture at="user" 로 박을 먼저 얻으세요.');
    args.push(String(a.beat));
  }
  if (action === 'set') args.push(...opt(a.kind, 'kind'), ...opt(a.from, 'from'), ...opt(a.to, 'to'), ...opt(a.name, 'name'), ...opt(a.note, 'note'));
  if (action === 'minor') args.push(...opt(a.bars, 'bars'));
  if (action === 'split') args.push(...flag(a.exact, 'exact'));
  if (action === 'suggest') {
    args.push(...opt(a.minor_bars, 'minor-bars'), ...opt(a.min_bars, 'min-bars'), ...opt(a.max_bars, 'max-bars'), ...flag(a.no_cache, 'no-cache'), ...flag(a.write, 'write'));
    if (a.write) args.push('--generated-at', new Date().toISOString());
  } else if (action !== 'show') args.push(...flag(a.dry_run, 'dry-run'));
  args.push(...flag(a.json, 'json'));
  const r = action === 'suggest' ? await runVfx(args, { timeoutMs: 300_000, lane: 'audio' }) : await runVfx(args);
  let body = r.out;
  if (a.json) try { body = JSON.stringify(JSON.parse(r.out), null, 1); } catch { /* keep */ }
  return { content: [{ type: 'text', text: (body || '(출력 없음)') + (r.err ? `\n${r.err}` : '') }], isError: r.code !== 0 };
}

export const tools = Object.fromEntries(Object.entries(SECTIONS_TOOLS).map(([name, t]) => [name, { ...t, call: (a) => callSections(a) }]));
