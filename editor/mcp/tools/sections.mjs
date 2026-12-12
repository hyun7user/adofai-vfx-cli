// Sections of a level for staged effects work (vfx sections): vfx_sections. Reads the level, reads / writes
// <level name>.sections.json next to it (never the .adofai). suggest runs the song analysis, so it goes through the audio
// lane (own process, long timeout); the other actions through the text lane.
import { lvl, flag, opt, LEVEL } from '../lib/common.mjs';
import { runVfx } from '../lib/vfx-runner.mjs';

const ACTIONS = ['show', 'suggest', 'set', 'split', 'minor', 'unpin', 'rm'];
const KINDS = ['intro', 'verse', 'buildup', 'drop', 'break', 'outro', 'other'];

const SECTIONS_TOOLS = {
  vfx_sections: {
    description: '연출 단계용 구간(1단계 "구간 나누기" → 사람 검수). 레벨 옆 <레벨 이름>.sections.json 에 대구간(intro|verse|buildup|drop|break|outro|other, 보통 16~64마디)과 소구간(4·8마디 프레이즈)을 둔다. 레벨 파일은 읽기만 한다. 박 = 레벨 박(박 0 = 타일 1).\n'
      + 'action: show(사람이 읽는 표: 대구간·소구간·마디·박·편집기 초·신뢰도·고정) · suggest(곡 분석 구간 + 채보 박·마디 지도로 초안; write=true 일 때만 저장, 아니면 미리보기; 고정(pinned) 구간은 바꾸지 않고 주변 경계만 맞춤) · set(id 또는 "new"; kind·from·to·name·note; 고정됨, 이웃 경계가 따라감) · split(beat 에서 대구간을 둘로; 가장 가까운 마디선에 맞춤, exact=true 면 그대로; 두 쪽 고정) · minor(id 대구간의 소구간을 bars 마디씩, 고정) · unpin(id 또는 "all") · rm(대구간은 앞 구간에, 소구간은 앞 소구간에 합침). set·split·minor·unpin·rm 은 바로 저장(dry_run=true 면 미리보기)하고 log 에 by:"user".\n'
      + '"여기서 나눠" 절차: 사용자가 게임에서 보고 있는 지점이면 game_capture at="user"(또는 game_status)로 그 순간의 박(beat)을 얻고 → vfx_sections action="split" beat=<그 박> 을 부른다. 결과의 beat(실제로 나눈 마디선)와 snappedFrom(준 박)을 사용자에게 알리고, 마디선이 아니라 그 박 그대로를 원하면 exact=true 로 다시. 신뢰도 낮은(lowConf) 구간 경계는 큰 연출 전에 game_capture·game_strip 으로 확인한다. 단계 수칙: 사람이 검수·승인하기 전에는 다음 단계(전체 설계)로 넘어가지 않는다.',
    props: {
      level: LEVEL,
      action: { type: 'string', enum: ACTIONS, description: '기본 show' },
      id: { type: 'string', description: 'set·minor·unpin·rm 대상: 대구간 "M2", 소구간 "M2.1", set 은 "new"(새 대구간), unpin 은 "all" 도 됨' },
      beat: { type: 'number', description: 'split 할 박(레벨 박)' },
      kind: { type: 'string', enum: KINDS, description: 'set: 대구간 종류' },
      from: { type: 'number', description: 'set: 시작 박' }, to: { type: 'number', description: 'set: 끝 박(제외)' },
      name: { type: 'string', description: 'set: 대구간 이름(사람이 붙이는 이름)' }, note: { type: 'string', description: 'set: 메모' },
      bars: { type: 'number', description: 'minor: 소구간 마디 수(보통 4 또는 8)' },
      minor_bars: { type: 'number', description: 'suggest: 소구간 마디 수(기본 8, 16마디 미만 대구간은 4)' },
      min_bars: { type: 'number', description: 'suggest: 대구간 최소 마디(기본 16; 빌드업·드롭은 그 절반)' },
      max_bars: { type: 'number', description: 'suggest: 대구간 최대 마디(기본 64)' },
      write: { type: 'boolean', description: 'suggest: 파일에 저장 (없으면 미리보기)' },
      exact: { type: 'boolean', description: 'split: 마디선에 맞추지 않고 그 박 그대로' },
      dry_run: { type: 'boolean', description: 'set·split·minor·unpin·rm: 저장하지 않고 결과만' },
      no_cache: { type: 'boolean', description: 'suggest: 곡 분석 캐시 무시' },
      json: { type: 'boolean', description: '사람용 표 대신 JSON (구간마다 fromSec·toSec 포함)' },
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
