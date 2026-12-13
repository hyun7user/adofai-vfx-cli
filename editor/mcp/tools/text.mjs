// Text tools (vfx_*, pacl2_*): each one runs a `vfx` command with --json (in-process, lib/vfx-runner.mjs), so every safety rule stays
// the same: validation before saving, refusal of newly introduced errors, original kept in _vfxedit_backup/, one edit
// history entry per write. Declarative: {description, props, required, args(a, tmp) -> vfx argv, timeoutMs?, lane?(a)}
// (lane "audio" = the audio queue, a process per call: vfx_chart_profile with the song analysis).
// The object order is the tools/list order.
import path from 'node:path';
import { LEVEL, DRY, FORCE, lvl, flag, opt, pairs, tempScope } from '../lib/common.mjs';
import { runVfx } from '../lib/vfx-runner.mjs';

// the runner (worker thread, file watcher) belongs to the text tools; audio uses its own lane (a process per call)
export { close } from '../lib/vfx-runner.mjs';

// decoration size and Camera coordinates: the full text is vfx_help topic coords (help/coords.md); one line stays here
const DECO_SIZE = 'size = 화면 너비 %, u = 이미지 원래 픽셀 %(화면 %가 아님), scale = 게임 값; Camera 장식은 300/settings.zoom 배로 그려진다(size는 이것까지 환산)';
const CAM_COORDS = 'Camera x ±10 = 화면 가로 끝, y ±10 = 세로 끝; MoveDecorations positionOffset은 Camera 장식을 1.5배 움직인다';

// vfx_batch (`vfx batch <레벨> @ops.json`): the ops array goes to a per-call temp file. It sits between vfx_mv and
// vfx_deco_list in tools/list.
const VFX_BATCH = {
  description: '여러 편집을 한 번에(편집이 둘 이상이면 이것): 한 번 검증·저장, 편집 기록 1개. 하나라도 실패하면 아무것도 저장하지 않고 failed.index·error·hint를 준다. 앞 op가 만든 id는 "$N"·"$N.k", 저장 뒤 id는 finalIds·idMap. dry_run 먼저. op 모양·결과 필드: vfx_help topic="edit".',
  props: {
    level: LEVEL,
    ops: {
      type: 'array', description: '[{"op":"add","beat":16,"what":"MoveCamera","params":{"zoom":150}},{"op":"set","id":"$0","set":{"ease":"OutCubic"}}]',
      items: {
        type: 'object', properties: { op: { type: 'string', enum: ['add', 'set', 'mv', 'rm', 'deco', 'settings'] },
          action: { type: 'string', enum: ['add', 'set', 'tag', 'rename_tag', 'rm'], description: 'deco 전용' } },
        required: ['op'], additionalProperties: true,
      },
    },
    dry_run: DRY, force: FORCE,
  },
  required: ['level', 'ops'],
  args: async (a, tmp) => ['batch', lvl(a), '@' + await tmp.json(a.ops), ...flag(a.dry_run, 'dry-run'), ...flag(a.force, 'force')],
};

const T = {
  vfx_summary: {
    description: '레벨 요약(곡·BPM·타일·이벤트 수·장식·검증·필요한 모드). 작업 시작 때 먼저 부른다.',
    props: { level: LEVEL }, required: ['level'],
    args: (a) => ['summary', lvl(a)],
  },
  vfx_show: {
    description: '구간 이벤트 목록(id·박·편집기 초·타일·종류·요약). 고칠 이벤트의 id를 여기서 얻는다. 박 0 = 타일 1.',
    props: {
      level: LEVEL, beats: { type: 'string', description: '박 구간 "16-24"(끝 제외) 또는 "16"' },
      type: { type: 'string', description: '종류 쉼표 목록 또는 묶음 이름("filter")' },
      tag: { type: 'string' }, limit: { type: 'number' }, all: { type: 'boolean' }, full: { type: 'boolean', description: '필드 전체' },
    }, required: ['level'],
    args: (a) => ['show', lvl(a), ...opt(a.beats, 'beats'), ...opt(a.type, 'type'), ...opt(a.tag, 'tag'), ...opt(a.limit, 'limit'), ...flag(a.all, 'all'), ...flag(a.full, 'full')],
  },
  vfx_state_at: {
    description: '한 시점에 켜진 것(카메라·필터·Bloom·Flash·화면 효과·배경·트랙 색·보이는 장식·진행 중 이벤트)과 그것을 만든 이벤트 id. 연출을 넣기 전과 게임 사진을 찍기 전에 쓴다(실제 모양은 game_capture). 시점은 beat·sec·tile 중 하나.',
    props: {
      level: LEVEL, beat: { type: 'number', description: '박 (0 = 타일 1)' }, sec: { type: 'number', description: '편집기 초 (vfx_show 시간 열)' },
      tile: { type: 'number', description: '타일 번호' }, angle: { type: 'number', description: 'tile과 함께: angleOffset(도)' },
      only: { type: 'string', description: '쉼표 목록: camera,filters,bloom,flash,screen,background,track,decorations,active' },
      limit: { type: 'number', description: '장식 최대 개수 (기본 40)' }, all: { type: 'boolean', description: '숨긴 장식까지' },
    }, required: ['level'],
    args: (a) => ['state_at', lvl(a), ...opt(a.beat, 'beat'), ...opt(a.sec, 'sec'), ...opt(a.tile, 'tile'), ...opt(a.angle, 'angle'), ...opt(a.only, 'only'), ...opt(a.limit, 'limit'), ...flag(a.all, 'all')],
  },
  vfx_chart_profile: {
    description: '차트를 구간 창마다 요약(읽기만): 초당 누름·연타·동타·미드스핀·트위리·속도 변화·급꺾임·트랙 범위·화면 밖 누름. 연타·화면 밖 위험이 있는 곳엔 시야를 가리는 연출을 피한다. beatmap이면 음악 박·마디 지도(추정). 결과 필드: vfx_help topic="analyze".',
    props: {
      level: LEVEL, beats: { type: 'string', description: '박 구간 "64-96"(끝 제외)' }, step: { type: 'number', description: '창 길이 박 (기본 16)' },
      by: { type: 'string', enum: ['section'], description: '"section" = 곡 분석 구간을 창으로' },
      with_audio: { type: 'boolean', description: '창마다 곡 구간·LUFS·onset (첫 분석 수 초)' }, no_cache: { type: 'boolean', description: '곡 분석 캐시 무시' },
      fast_ms: { type: 'number', description: '연타 간격 상한 ms (기본 100)' }, min_run: { type: 'number', description: '연타 최소 누름 수 (기본 4)' },
      dup_ms: { type: 'number', description: '동타 간격 상한 ms (기본 25)' }, turn: { type: 'number', description: '급꺾임 기준 각도 (기본 135)' },
      no_camera: { type: 'boolean', description: '시야 검사 생략' },
      events: { type: 'boolean', description: '항목별 위치 목록 (길다, beats로 좁힘)' },
      beatmap: { type: 'string', enum: ['summary', 'detail'], description: '박·마디 지도(추정): summary | detail' },
    }, required: ['level'],
    // with_audio / by=section decode the song (seconds to minutes the first time): the audio lane (own queue, own process)
    lane: (a) => (a.with_audio || a.by ? 'audio' : 'text'), timeoutMs: (a) => (a.with_audio || a.by ? 300_000 : undefined),
    args: (a) => ['chart_profile', lvl(a), ...opt(a.beats, 'beats'), ...opt(a.step, 'step'), ...opt(a.by, 'by'), ...flag(a.with_audio, 'with-audio'), ...flag(a.no_cache, 'no-cache'),
      ...opt(a.fast_ms, 'fast'), ...opt(a.min_run, 'min-run'), ...opt(a.dup_ms, 'dup'), ...opt(a.turn, 'turn'), ...flag(a.no_camera, 'no-camera'), ...flag(a.events, 'events'),
      ...flag(!!a.beatmap, 'beatmap'), ...flag(a.beatmap === 'detail', 'detail')],
  },
  vfx_macros: {
    description: '매크로 목록, 또는 name을 주면 그 매크로의 인자와 실측 기본값. 새 연출은 매크로부터 고른다: 장식·플랫 매크로(bgSplit·waveLayers·shapePop·lineSplit·flatWipe)를 먼저 제안. 장식 크기 인자 size = 화면 너비 %, u = 원래 픽셀 %(vfx_help topic="coords").',
    props: { name: { type: 'string', description: '매크로 이름' } }, required: [],
    args: (a) => ['macros', ...(a.name ? [String(a.name)] : [])],
  },
  vfx_add: {
    description: '박 위치에 매크로(vfx_macros: flashPulse·bloomPunch·zoomPulse·shake·bg·md …)나 이벤트 하나를 넣는다. dry_run 먼저(펼쳐질 이벤트 확인). 편집이 둘 이상이면 vfx_batch. 새 오류는 거부, 새 경고는 validate.newWarnings.',
    props: {
      level: LEVEL, beat: { type: 'number', description: '넣을 박 (0 = 타일 1)' }, what: { type: 'string', description: '매크로 이름 또는 eventType' },
      params: { type: 'object', description: '매크로 인자 또는 이벤트 필드', additionalProperties: true }, dry_run: DRY, force: FORCE,
    }, required: ['level', 'beat', 'what'],
    args: async (a, tmp) => ['add', lvl(a), '--beat', String(a.beat), String(a.what), ...(a.params && Object.keys(a.params).length ? ['@' + await tmp.json(a.params)] : []), ...flag(a.dry_run, 'dry-run'), ...flag(a.force, 'force')],
  },
  vfx_set: {
    description: '이벤트·장식 하나의 필드를 바꾼다. id는 내용 기반이라 고치면 바뀐다: 결과의 새 id를 다음 편집에 쓴다. dry_run 먼저.',
    props: {
      level: LEVEL, id: { type: 'string' }, set: { type: 'object', description: '{필드: 값}', additionalProperties: true },
      unset: { type: 'array', items: { type: 'string' }, description: '지울 필드' }, dry_run: DRY, force: FORCE,
    }, required: ['level', 'id'],
    args: (a) => ['set', lvl(a), String(a.id), ...Object.entries(a.set || {}).map(([k, v]) => `${k}=${typeof v === 'string' ? v : JSON.stringify(v)}`), ...(a.unset || []).map((k) => '-' + k), ...flag(a.dry_run, 'dry-run'), ...flag(a.force, 'force')],
  },
  vfx_rm: {
    description: '이벤트·장식을 지운다. dry_run 먼저. PACL2 전용 이벤트(33333333~)는 지우지 않는다.',
    props: { level: LEVEL, ids: { type: 'array', items: { type: 'string' } }, dry_run: DRY, force: FORCE }, required: ['level', 'ids'],
    args: (a) => ['rm', lvl(a), ...a.ids.map(String), ...flag(a.dry_run, 'dry-run'), ...flag(a.force, 'force')],
  },
  vfx_mv: {
    description: '이벤트를 옮긴다: beat(하나를 그 박으로) 또는 by(여러 개를 ±N박). dry_run 먼저.',
    props: { level: LEVEL, ids: { type: 'array', items: { type: 'string' } }, beat: { type: 'number' }, by: { type: 'number' }, dry_run: DRY, force: FORCE }, required: ['level', 'ids'],
    args: (a) => ['mv', lvl(a), ...a.ids.map(String), ...opt(a.beat, 'beat'), ...opt(a.by, 'by'), ...flag(a.dry_run, 'dry-run'), ...flag(a.force, 'force')],
  },
  vfx_batch: VFX_BATCH,
  vfx_deco_list: {
    description: '장식 목록(id·태그·이미지·깊이). 필드 전체는 vfx_deco_show.',
    props: { level: LEVEL, tag: { type: 'string' }, limit: { type: 'number' }, all: { type: 'boolean' } }, required: ['level'],
    args: (a) => ['deco', 'list', lvl(a), ...opt(a.tag, 'tag'), ...opt(a.limit, 'limit'), ...flag(a.all, 'all')],
  },
  vfx_settings: {
    description: '레벨 설정 보기·바꾸기(set·add·unset이 없으면 보기만). bpm·offset·pitch를 바꾸면 모든 이벤트의 곡 시간이 바뀌니 결과 경고를 읽는다. 보기 → dry_run → 저장. 키 목록: vfx_help topic="edit".',
    props: {
      level: LEVEL, keys: { type: 'array', items: { type: 'string' }, description: '볼 키 (보기 전용)' },
      set: { type: 'object', description: '{키: 값}. 색 "ff8800", 벡터 [x,y]', additionalProperties: true },
      add: { type: 'object', description: '{키: 더할 값} 상대값', additionalProperties: true },
      unset: { type: 'array', items: { type: 'string' }, description: '지울 키' }, dry_run: DRY, force: FORCE,
    }, required: ['level'],
    args: (a) => ['settings', lvl(a), ...(a.keys || []).map(String), ...pairs(a), ...flag(a.dry_run, 'dry-run'), ...flag(a.force, 'force')],
  },
  vfx_deco_show: {
    description: '장식 필드 전체와 그 태그를 움직이는 이벤트. ids 또는 tag로 고른다.',
    props: { level: LEVEL, ids: { type: 'array', items: { type: 'string' } }, tag: { type: 'string', description: '이 태그의 장식 모두' }, all: { type: 'boolean' } }, required: ['level'],
    args: (a) => ['deco', 'show', lvl(a), ...(a.ids || []).map(String), ...opt(a.tag, 'tag'), ...flag(a.all, 'all')],
  },
  vfx_deco_set: {
    description: '장식 속성 바꾸기(ids 또는 tag; add는 지금 값에 더함). 장식 id는 바뀌니 결과 ids의 새 id를 쓴다. dry_run 먼저. ' + CAM_COORDS + '(자세히 vfx_help topic="coords").',
    props: {
      level: LEVEL, ids: { type: 'array', items: { type: 'string' } }, tag: { type: 'string' },
      set: { type: 'object', description: '{필드: 값}', additionalProperties: true },
      add: { type: 'object', description: '{필드: 더할 값} 숫자 또는 [dx,dy]', additionalProperties: true },
      unset: { type: 'array', items: { type: 'string' } }, dry_run: DRY, force: FORCE,
    }, required: ['level'],
    args: (a) => ['deco', 'set', lvl(a), ...(a.ids || []).map(String), ...opt(a.tag, 'tag'), ...pairs(a), ...flag(a.dry_run, 'dry-run'), ...flag(a.force, 'force')],
  },
  vfx_deco_add: {
    description: '이미지 장식 하나를 넣는다(deco.image 필수, 나머지는 게임 필드 이름, 기본 relativeTo Camera·visible false). 크기: ' + DECO_SIZE + '. ' + CAM_COORDS + '(vfx_help topic="coords"). dry_run 먼저, 결과 ids의 새 id를 쓴다.',
    props: { level: LEVEL, deco: { type: 'object', description: '{"image":"star.png","tag":"st1","size":10,"depth":-1,"visible":false}', additionalProperties: true }, dry_run: DRY, force: FORCE },
    required: ['level', 'deco'],
    args: async (a, tmp) => ['deco', 'add', lvl(a), '@' + await tmp.json(a.deco), ...flag(a.dry_run, 'dry-run'), ...flag(a.force, 'force')],
  },
  vfx_deco_tag: {
    description: '장식 여러 개에 태그를 붙이거나(add) 떼거나(rm). 태그는 공백 없는 한 단어. id가 바뀌니 결과의 새 id를 쓴다. dry_run 먼저.',
    props: { level: LEVEL, ids: { type: 'array', items: { type: 'string' } }, add: { type: 'string', description: '붙일 태그' }, rm: { type: 'string', description: '뗄 태그' }, dry_run: DRY, force: FORCE },
    required: ['level', 'ids'],
    args: (a) => ['deco', 'tag', lvl(a), ...a.ids.map(String), ...opt(a.add, 'add'), ...opt(a.rm, 'rm'), ...flag(a.dry_run, 'dry-run'), ...flag(a.force, 'force')],
  },
  vfx_deco_rename_tag: {
    description: '태그 이름 바꾸기: 장식과 이벤트(tag·eventTag) 모두에서 한 번에. dry_run 먼저.',
    props: { level: LEVEL, from: { type: 'string' }, to: { type: 'string', description: '새 이름 (공백 없이)' }, dry_run: DRY, force: FORCE },
    required: ['level', 'from', 'to'],
    args: (a) => ['deco', 'rename-tag', lvl(a), String(a.from), String(a.to), ...flag(a.dry_run, 'dry-run'), ...flag(a.force, 'force')],
  },
  vfx_deco_rm: {
    description: '장식을 지운다(id d…만; 이벤트는 vfx_rm). 그 태그를 움직이는 이벤트가 남으면 저장이 막힌다. dry_run 먼저.',
    props: { level: LEVEL, ids: { type: 'array', items: { type: 'string' } }, dry_run: DRY, force: FORCE },
    required: ['level', 'ids'],
    args: (a) => ['deco', 'rm', lvl(a), ...a.ids.map(String), ...flag(a.dry_run, 'dry-run'), ...flag(a.force, 'force')],
  },
  vfx_validate: {
    description: '레벨 검증(오류·경고; 모드 이벤트는 "모드 필요"). info=true면 정보까지.',
    props: { level: LEVEL, info: { type: 'boolean' }, all: { type: 'boolean' } }, required: ['level'],
    args: (a) => ['validate', lvl(a), ...flag(a.info, 'info'), ...flag(a.all, 'all')],
  },
  vfx_lag: {
    description: '렉 원인: 이미지 메모리, 장식 겹침, 필터, 이벤트 밀도.',
    props: { level: LEVEL }, required: ['level'],
    args: (a) => ['lag', lvl(a)],
  },
  vfx_optimize: {
    description: '렉 줄이기. fix: "images", "events", "unused"를 쉼표로. dry_run 먼저.',
    props: { level: LEVEL, fix: { type: 'string' }, dry_run: DRY, force: FORCE }, required: ['level', 'fix'],
    args: (a) => ['optimize', lvl(a), '--fix', String(a.fix), ...flag(a.dry_run, 'dry-run'), ...flag(a.force, 'force')],
  },
  vfx_apply: {
    description: 'storyboard(gen/storyboard.json 형식)를 레벨에 적용한다. 레벨이 없으면 새로 만들고, 있으면 이벤트·장식을 더한다(new=true면 통째로 다시 만듦, 사용자가 원할 때만). work/ 아래에서, dry_run 먼저. 자세히: vfx_help topic="start".',
    props: {
      level: { type: 'string', description: '대상 .adofai 절대 경로 (없으면 새로 만듦)' },
      storyboard: { type: 'string', description: 'storyboard.json 경로' },
      storyboard_json: { type: 'object', description: 'storyboard 내용 (파일 대신)', additionalProperties: true },
      new: { type: 'boolean', description: '있어도 새로 만듦' }, calib: { type: 'boolean', description: '보정 타일 포함' },
      dry_run: DRY, force: FORCE,
    },
    required: ['level'],
    // a file: its plain path (the history names the file); content: '@'+temp file, so the history says
    // "(직접 준 내용)" and the command line '@params' instead of the random temp name
    args: async (a, tmp) => {
      if (!a.storyboard === !a.storyboard_json) throw new Error('storyboard(파일 경로)와 storyboard_json(내용) 중 하나만 주세요');
      return ['apply', lvl(a), a.storyboard ? path.resolve(String(a.storyboard)) : '@' + await tmp.json(a.storyboard_json),
        ...flag(a.new, 'new'), ...flag(a.calib, 'calib'), ...flag(a.dry_run, 'dry-run'), ...flag(a.force, 'force')];
    },
  },
  vfx_new: {
    description: '시험용 빈 일자 레벨을 만든다(이벤트·장식 없음, song이 없으면 곡 없음). 파일이 있으면 거부(force면 백업 후 덮어씀). work/ 아래에, dry_run 먼저.',
    props: {
      level: { type: 'string', description: '만들 .adofai 절대 경로' }, floors: { type: 'number', description: '타일 수' }, bpm: { type: 'number' },
      angle: { type: 'number', description: '타일 각도 (기본 0 = 오른쪽)' }, song: { type: 'string', description: '곡 파일 이름 (레벨 폴더 안)' },
      zoom: { type: 'number', description: '카메라 줌 % (기본 300)' }, offset: { type: 'number', description: '곡 오프셋 ms (기본 0)' }, dry_run: DRY, force: FORCE,
    },
    required: ['level', 'floors', 'bpm'],
    args: (a) => ['new', lvl(a), ...opt(a.floors, 'floors'), ...opt(a.bpm, 'bpm'), ...opt(a.angle, 'angle'), ...opt(a.song, 'song'), ...opt(a.zoom, 'zoom'), ...opt(a.offset, 'offset'), ...flag(a.dry_run, 'dry-run'), ...flag(a.force, 'force')],
  },
  pacl2_events: {
    description: 'PACL2 커스텀 이벤트 사전: event 없이 10종 목록, event를 주면 필드·기본 구성, "functions"면 Program 함수 표. 넣기는 vfx_add(what=이벤트 이름). 레벨의 PACL2 전용 이벤트(33333333~)는 지우지 않는다.',
    props: { event: { type: 'string', description: 'KeyLimiter, SetVariable, Program … 또는 "functions"' } }, required: [],
    args: (a) => ['pacl2', ...(a.event ? [String(a.event)] : [])],
  },
  pacl2_check: {
    description: 'PACL2 Program 스크립트 검사(실행 없이 컴파일 규칙으로). 결과: 요약·읽고 쓰는 변수·Execute 태그, ok=false면 오류.',
    props: { script: { type: 'string' }, type: { type: 'string', enum: ['High', 'Low'], description: 'programType (기본 High)' } }, required: ['script'],
    args: async (a, tmp) => ['pacl2', 'check', '@' + await tmp.text(String(a.script)), ...opt(a.type, 'type')],
  },
  vfx_history: {
    description: '편집 기록(시각·명령·바뀐 것·기록 id). cursor = 적용된 기록 수, matches=false면 마지막 기록 뒤에 파일이 밖에서 바뀜.',
    props: { level: LEVEL, all: { type: 'boolean' } }, required: ['level'],
    args: (a) => ['history', lvl(a), ...flag(a.all, 'all')],
  },
  vfx_undo: {
    description: '편집 되돌리기: steps개(기본 1) 또는 to(기록 id)까지. 파일이 밖에서 바뀌었으면 거부(force는 이유가 있을 때만). dry_run 먼저.',
    props: { level: LEVEL, steps: { type: 'number' }, to: { type: 'string', description: '기록 id (vfx_history)' }, dry_run: DRY, force: FORCE }, required: ['level'],
    args: (a) => ['undo', lvl(a), ...(a.steps != null && a.to == null ? [String(a.steps)] : []), ...opt(a.to, 'to'), ...flag(a.dry_run, 'dry-run'), ...flag(a.force, 'force')],
  },
  vfx_redo: {
    description: '되돌린 편집을 다시: steps개 또는 to까지. 규칙은 vfx_undo와 같다.',
    props: { level: LEVEL, steps: { type: 'number' }, to: { type: 'string' }, dry_run: DRY, force: FORCE }, required: ['level'],
    args: (a) => ['redo', lvl(a), ...(a.steps != null && a.to == null ? [String(a.steps)] : []), ...opt(a.to, 'to'), ...flag(a.dry_run, 'dry-run'), ...flag(a.force, 'force')],
  },
  vfx_diff: {
    description: '두 레벨의 이벤트·장식·설정 차이. 편집 뒤 a = 레벨 폴더/_vfxedit_backup/<파일>, b = 레벨로 바뀐 것을 요약한다.',
    props: { a: { type: 'string' }, b: { type: 'string' }, all: { type: 'boolean' } }, required: ['a', 'b'],
    args: (a) => ['diff', path.resolve(String(a.a)), path.resolve(String(a.b)), ...flag(a.all, 'all')],
  },
};

/** one text tool call: per-call temp files (removed afterwards), vfx … --json, pretty JSON (or the text as is) */
async function callText(def, a) {
  return tempScope(async (tmp) => {
    const tm = typeof def.timeoutMs === 'function' ? def.timeoutMs(a || {}) : def.timeoutMs;
    const r = await runVfx([...(await def.args(a || {}, tmp)), '--json'], { timeoutMs: tm, lane: def.lane ? def.lane(a || {}) : 'text' });
    let body = r.out.trim();
    try { body = JSON.stringify(JSON.parse(body), null, 1); } catch { /* not JSON: keep text */ }
    const err = r.err.trim();
    const text = body + (err ? `\n[stderr]\n${err}` : '');
    return { content: [{ type: 'text', text: text || '(출력 없음)' }], isError: r.code !== 0 };
  });
}

export const tools = Object.fromEntries(Object.entries(T).map(([name, d]) => [name, { ...d, call: (a) => callText(d, a) }]));
