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

// decoration size and Camera coordinates, shared by the deco tool descriptions (G3, G4)
const DECO_SIZE = '크기: size = 화면 너비 %([가로%, 세로%] 가능; 이미지 픽셀 크기와 settings.zoom으로 환산, 이미지가 폴더에 있어야 함) · u = 이미지 원래 픽셀 크기의 %(1920 폭 화면·줌 300 기준, u=100 → 원래 픽셀; 화면 너비 %가 아님) · scale = 게임 값 그대로(u·size가 없으면 존중). Camera 기준 장식은 게임에서 300/settings.zoom 배로 그려진다.';
const CAM_COORDS = '좌표: relativeTo Camera는 x ±10 = 화면 가로, y ±10 = 화면 세로(16:9에서 y 1칸이 더 짧음), CameraAspect는 두 축 모두 화면 세로 기준(x ±17.8). MoveDecorations positionOffset은 Camera/CameraAspect 장식을 1.5배 움직인다(매크로는 units:"screen"으로 보정).';

// vfx_batch (`vfx batch <레벨> @ops.json`): the ops array goes to a per-call temp file. It sits between vfx_mv and
// vfx_deco_list in tools/list.
const VFX_BATCH = {
  description: '여러 편집을 한 번에(편집이 둘 이상이면 이것을 쓴다): 레벨을 한 번 읽고 ops를 차례로 적용한 뒤 한 번 검증해 한 번 저장하고, 편집 기록은 하나만 남는다(vfx_undo 한 번에 통째로 되돌아감). 하나라도 실패하면 아무것도 저장하지 않고 failed.index(0부터)·error·hint로 몇 번째 op가 왜 실패했는지 알려 준다(적용 중 실패, 또는 마지막 검증 거부: 그때는 failed.stage="validate"이고 validate.newErrors[].op에 문제마다 그것을 만든 op; 의도한 것이면 그 op에 "force":true). 각 op는 앞 op들이 적용된 상태에서 실행된다. op: add{beat|floor+angle, what, params} · set{id, set, unset} · mv{ids, beat|by} · rm{ids} · deco{action:add, deco} · deco{action:set, ids|tag, set, add, unset} · deco{action:tag, ids, add, rm} · deco{action:rename_tag, from, to} · deco{action:rm, ids} · settings{set, add, unset}. 앞 op가 만든 id는 "$N"(N번 op의 id 전부)·"$N.k"(그중 k번째)로 가리키고, 편집 전 id(batch 전에 본 id)는 앞 op가 고쳐 id가 바뀌어도 늘 그 항목을 가리킨다(지운 항목은 오류). 결과: ops[i].ids(그 op 직후 id)·finalIds(저장된 id)·info, 전체 ids, idMap(편집 전 id → 저장 뒤 id, 지운 것은 null), 새 경고가 있으면 validate.newWarnings[](where·message·op, 최대 10개). 먼저 dry_run(add·deco add는 preview에 펼쳐진 이벤트·장식). deco add의 크기는 size(화면 너비 %)·u(이미지 원래 픽셀의 %, 화면 %가 아님)·scale.',
  props: {
    level: LEVEL,
    ops: {
      type: 'array', description: '예: [{"op":"add","beat":16,"what":"MoveCamera","params":{"zoom":150}},{"op":"set","id":"$0","set":{"ease":"OutCubic"}}]',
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
    description: '레벨 요약: 곡, BPM, 타일 수, 길이, 이벤트 종류별 개수, 장식, 검증 결과, 필요한 모드(requiredMods). 작업 시작 때 먼저 부른다.',
    props: { level: LEVEL }, required: ['level'],
    args: (a) => ['summary', lvl(a)],
  },
  vfx_show: {
    description: '구간 이벤트 목록: id · 박 · 시간 · 타일@각도 · 종류 · 길이 · 요약. 고칠 이벤트의 id를 여기서 얻는다. 박 0 = 타일 1을 치는 순간(레벨 기본 BPM 기준).',
    props: {
      level: LEVEL, beats: { type: 'string', description: '박 구간 "16-24" (끝 박 제외) 또는 "16"' },
      type: { type: 'string', description: '이벤트 종류 쉼표 목록, 예: "MoveCamera,Flash" 또는 묶음 이름 "filter"' },
      tag: { type: 'string' }, limit: { type: 'number' }, all: { type: 'boolean' }, full: { type: 'boolean', description: '필드 전체 출력' },
    }, required: ['level'],
    args: (a) => ['show', lvl(a), ...opt(a.beats, 'beats'), ...opt(a.type, 'type'), ...opt(a.tag, 'tag'), ...opt(a.limit, 'limit'), ...flag(a.all, 'all'), ...flag(a.full, 'full')],
  },
  vfx_state_at: {
    description: '한 시점에 켜져 있는 것 요약: 카메라(위치·줌·회전·relativeTo·따라가기), 켜진 필터와 세기/속성, Bloom, Flash(진행 중/끝), HallOfMirrors·ScreenScroll·ScreenTile·Shake·SetFrameRate, 배경 색·이미지, 그 타일의 트랙 색, 보이는 장식과 위치·회전·크기·투명도·태그, 아직 끝나지 않은 duration 이벤트, 그리고 각 상태를 만든 이벤트 id(vfx_show와 같은 id, json은 최근 3개까지·마지막이 최신). 시점은 beat·sec(편집기 초)·tile(+angle) 중 하나. 연출을 넣기 전에 그 순간 무엇이 켜져 있는지 확인할 때 쓴다(웹 미리보기와 같은 상태 계산이라 화면 효과의 실제 모양은 game_capture로 본다).',
    props: {
      level: LEVEL, beat: { type: 'number', description: '박 (박 0 = 타일 1)' }, sec: { type: 'number', description: '편집기 초 (vfx_show 시간 열)' },
      tile: { type: 'number', description: '타일 번호 (그 타일을 치는 순간)' }, angle: { type: 'number', description: 'tile과 함께: 그 타일에서 angleOffset(도)만큼 뒤' },
      only: { type: 'string', description: '쉼표 목록: camera,filters,bloom,flash,screen,background,track,decorations,active' },
      limit: { type: 'number', description: '장식 목록 최대 개수 (기본 40)' }, all: { type: 'boolean', description: '숨긴 장식까지, 개수 제한 없이' },
    }, required: ['level'],
    args: (a) => ['state_at', lvl(a), ...opt(a.beat, 'beat'), ...opt(a.sec, 'sec'), ...opt(a.tile, 'tile'), ...opt(a.angle, 'angle'), ...opt(a.only, 'only'), ...opt(a.limit, 'limit'), ...flag(a.all, 'all')],
  },
  vfx_chart_profile: {
    description: '차트(타일)를 구간 창마다 요약한다(읽기만): 초당 누름·최소 간격(ms)·연타(간격 ≤ fast_ms가 min_run번 이상, 동타는 한 번으로)·동타(간격 ≤ dup_ms)·미드스핀(999)·트위리(Twirl)·SetSpeed 위치(BPM 전→후)·진행 방향과 꺾임(≥90°, 급꺾임 ≥ turn)·트랙 범위(타일 좌표 bbox)·칠 타일이 카메라 시야 밖인 곳(vfx_state_at과 같은 카메라 계산: relativeTo·따라가기·줌·회전·MoveTrack; 흔들림·장식 가림은 안 봄). 축은 audio_analyze와 같다(박 0 = 타일 1, 레벨 기본 BPM). 창은 기본 16박, step으로 바꾸고 beats로 좁힌다. with_audio면 창마다 곡 구간 이름·LUFS·onset/초를 옆에 붙이고(곡 분석 캐시 사용; 곡이 없거나 ffmpeg가 실패해도 차트 부분은 나오고 audio.ok=false), by=section이면 곡 분석 구간을 창으로 쓴다. 연출 전에 그 구간의 차트 특성(연타·속도 변화·화면 밖 위험)을 확인할 때 쓴다. 결과 JSON(짧게): level·totals·windows{cols, rows}(창마다 한 줄 표: from·to 박, sec 시작 편집기 초, tiles [첫, 마지막 누름 타일], hits, density 초당 누름, minGapMs, streaks·longestRun, dups, midspins, twirls, speed [횟수, 첫 변화 후 BPM, 마지막 변화 후 BPM] 또는 null, sharp 급꺾임 수, arrow 진행 방향, off·edge 화면 밖·가장자리 누름 수; with_audio면 section·lufs·onsetsPerSec)·camera·audio(sections: name·startBeat·endBeat·conf). 항목별 위치 목록(연타·동타·미드스핀·트위리·속도 변화·급꺾임·화면 밖, 박·초·타일)은 events=true일 때만 events에 나온다(길다; beats로 좁혀서). beatmap을 주면 대신 음악 박·마디 지도(summary: 구간마다 from·to(박·타일·초)·음악 BPM·levelBeats·첫 정박 onBeat·박자 meter·마디 첫 박 downbeat·신뢰도 conf·barConf·이유 한 줄; 장식 리듬으로 박 격자가 몇 %씩 흔들리는 짧은 조각들은 한 구간으로 합침; with_audio면 곡과 대조. detail: 구간 전체 필드와 모든 박): 추정값이다. 신뢰도 낮은 구간은 game_capture·game_strip이나 사용자 녹화로 확인할 것.',
    props: {
      level: LEVEL, beats: { type: 'string', description: '박 구간 "64-96" (끝 박 제외)' }, step: { type: 'number', description: '창 길이(박, 기본 16)' },
      by: { type: 'string', enum: ['section'], description: '"section" = 곡 분석 구간을 창으로 (step과 함께 쓰지 않음)' },
      with_audio: { type: 'boolean', description: '곡 분석(구간·LUFS·onset)을 창마다 옆에 (첫 분석은 수 초)' }, no_cache: { type: 'boolean', description: '곡 분석 캐시 무시' },
      fast_ms: { type: 'number', description: '연타 간격 상한 ms (기본 100)' }, min_run: { type: 'number', description: '연타 최소 누름 수 (기본 4)' },
      dup_ms: { type: 'number', description: '동타 간격 상한 ms (기본 25)' }, turn: { type: 'number', description: '급꺾임 기준 각도 (기본 135)' },
      no_camera: { type: 'boolean', description: '카메라 시야 검사 생략' },
      events: { type: 'boolean', description: '항목별 위치 목록(연타·동타·미드스핀·트위리·속도 변화·급꺾임·화면 밖; 박·초·타일)도 낸다. 곡 전체면 매우 길다(beats로 좁힐 것). beatmap과 함께 쓰지 않음' },
      beatmap: { type: 'string', enum: ['summary', 'detail'], description: '박·마디 지도(추정). summary = 구간 요약, detail = 모든 박 (beats로 좁힘)' },
    }, required: ['level'],
    // with_audio / by=section decode the song (seconds to minutes the first time): the audio lane (own queue, own process)
    lane: (a) => (a.with_audio || a.by ? 'audio' : 'text'), timeoutMs: (a) => (a.with_audio || a.by ? 300_000 : undefined),
    args: (a) => ['chart_profile', lvl(a), ...opt(a.beats, 'beats'), ...opt(a.step, 'step'), ...opt(a.by, 'by'), ...flag(a.with_audio, 'with-audio'), ...flag(a.no_cache, 'no-cache'),
      ...opt(a.fast_ms, 'fast'), ...opt(a.min_run, 'min-run'), ...opt(a.dup_ms, 'dup'), ...opt(a.turn, 'turn'), ...flag(a.no_camera, 'no-camera'), ...flag(a.events, 'events'),
      ...flag(!!a.beatmap, 'beatmap'), ...flag(a.beatmap === 'detail', 'detail')],
  },
  vfx_macros: {
    description: '매크로 목록, 또는 name을 주면 그 매크로의 인자와 실측 기본값. 새 연출은 매크로부터 고른다. 장식 크기 인자: size = 화면 너비 %(이미지 크기·settings.zoom으로 환산), u = 이미지 원래 픽셀 크기의 %(1920 폭·줌 300 기준, 화면 %가 아님).',
    props: { name: { type: 'string' } }, required: [],
    args: (a) => ['macros', ...(a.name ? [String(a.name)] : [])],
  },
  vfx_add: {
    description: '박 위치에 매크로나 이벤트 하나를 넣는다. 먼저 dry_run으로 펼쳐질 이벤트를 확인한 뒤 실제로 넣는다. 저장 전 검증으로 새로 생기는 오류는 거부되고, 새 경고는 validate.newWarnings에 나온다. 장식 크기 인자(md 등): size = 화면 너비 %, u = 이미지 원래 픽셀 크기의 %(1920 폭·줌 300 기준, 화면 %가 아님).',
    props: {
      level: LEVEL, beat: { type: 'number', description: '넣을 박 (박 0 = 타일 1)' }, what: { type: 'string', description: '매크로 이름 또는 이벤트 종류(eventType)' },
      params: { type: 'object', description: '매크로 인자 또는 이벤트 필드', additionalProperties: true }, dry_run: DRY, force: FORCE,
    }, required: ['level', 'beat', 'what'],
    args: async (a, tmp) => ['add', lvl(a), '--beat', String(a.beat), String(a.what), ...(a.params && Object.keys(a.params).length ? ['@' + await tmp.json(a.params)] : []), ...flag(a.dry_run, 'dry-run'), ...flag(a.force, 'force')],
  },
  vfx_set: {
    description: '이벤트·장식 하나의 필드를 바꾼다(id는 vfx_show·vfx_deco_list에서). 결과에 새 id가 나오니 다음 편집엔 새 id를 쓴다.',
    props: {
      level: LEVEL, id: { type: 'string' }, set: { type: 'object', description: '{필드: 값}', additionalProperties: true },
      unset: { type: 'array', items: { type: 'string' }, description: '지울 필드 이름' }, dry_run: DRY, force: FORCE,
    }, required: ['level', 'id'],
    args: (a) => ['set', lvl(a), String(a.id), ...Object.entries(a.set || {}).map(([k, v]) => `${k}=${typeof v === 'string' ? v : JSON.stringify(v)}`), ...(a.unset || []).map((k) => '-' + k), ...flag(a.dry_run, 'dry-run'), ...flag(a.force, 'force')],
  },
  vfx_rm: {
    description: '이벤트·장식을 지운다.',
    props: { level: LEVEL, ids: { type: 'array', items: { type: 'string' } }, dry_run: DRY, force: FORCE }, required: ['level', 'ids'],
    args: (a) => ['rm', lvl(a), ...a.ids.map(String), ...flag(a.dry_run, 'dry-run'), ...flag(a.force, 'force')],
  },
  vfx_mv: {
    description: '이벤트를 옮긴다: beat(하나를 그 박으로) 또는 by(여러 개를 ±N박만큼).',
    props: { level: LEVEL, ids: { type: 'array', items: { type: 'string' } }, beat: { type: 'number' }, by: { type: 'number' }, dry_run: DRY, force: FORCE }, required: ['level', 'ids'],
    args: (a) => ['mv', lvl(a), ...a.ids.map(String), ...opt(a.beat, 'beat'), ...opt(a.by, 'by'), ...flag(a.dry_run, 'dry-run'), ...flag(a.force, 'force')],
  },
  vfx_batch: VFX_BATCH,
  vfx_deco_list: {
    description: '장식 목록(id·태그·이미지·깊이). tag로 거를 수 있다. 필드 전체는 vfx_deco_show, 바꾸기는 vfx_deco_set.',
    props: { level: LEVEL, tag: { type: 'string' }, limit: { type: 'number' }, all: { type: 'boolean' } }, required: ['level'],
    args: (a) => ['deco', 'list', lvl(a), ...opt(a.tag, 'tag'), ...opt(a.limit, 'limit'), ...flag(a.all, 'all')],
  },
  vfx_settings: {
    description: '레벨 설정(settings) 보기·바꾸기. set·add·unset이 없으면 보기만 한다(keys를 주면 그 키의 값과 허용 값). 대상: songFilename·bpm·offset(ms)·pitch·volume·hitsound, 트랙 trackColor·trackColorType·trackStyle·trackAnimation, 배경 backgroundColor·bgImage·parallax, 카메라 기본값 relativeTo·position·rotation·zoom, planetEase 등. 종류·enum·색 hex·숫자 범위·파일 존재를 검사하고, 모르는 키(모드 것 포함)는 그대로 둔다. bpm·offset·pitch를 바꾸면 결과의 timing/warnings에 모든 이벤트 곡 시간이 어떻게 바뀌는지 나온다. 먼저 dry_run.',
    props: {
      level: LEVEL, keys: { type: 'array', items: { type: 'string' }, description: '볼 키 이름 (보기 전용)' },
      set: { type: 'object', description: '{키: 값}. 색은 "ff8800", 벡터는 [x,y]', additionalProperties: true },
      add: { type: 'object', description: '{키: 더할 값} 상대값 (숫자, 또는 [dx,dy]); 빼려면 음수', additionalProperties: true },
      unset: { type: 'array', items: { type: 'string' }, description: '지울 키 (게임이 쓰는 키는 force 필요)' }, dry_run: DRY, force: FORCE,
    }, required: ['level'],
    args: (a) => ['settings', lvl(a), ...(a.keys || []).map(String), ...pairs(a), ...flag(a.dry_run, 'dry-run'), ...flag(a.force, 'force')],
  },
  vfx_deco_show: {
    description: '장식의 필드 전체(위치·피벗·크기·회전·깊이·투명도·색·시차·마스킹·이미지·글자 …), 안 넣은 필드, 그 태그를 움직이는 이벤트. ids 또는 tag로 고른다.',
    props: { level: LEVEL, ids: { type: 'array', items: { type: 'string' } }, tag: { type: 'string', description: '이 태그를 가진 장식 모두' }, all: { type: 'boolean' } }, required: ['level'],
    args: (a) => ['deco', 'show', lvl(a), ...(a.ids || []).map(String), ...opt(a.tag, 'tag'), ...flag(a.all, 'all')],
  },
  vfx_deco_set: {
    description: '장식 속성 바꾸기: position·pivotOffset·scale·rotation·depth·opacity·color·parallax·parallaxOffset·lockRotation·lockScale·visible(또는 hidden)·maskingType·decorationImage(image)·글자 장식 decText(text)·font·오브젝트 장식 필드. ids 또는 tag(그 태그의 장식 모두). add는 각 장식의 지금 값에 더한다. 필드 종류·enum·색·범위·이미지 파일을 검사한다. 장식 id는 내용 기반이라 바뀌면 결과 ids(같은 순서)에 새 id가 나온다. 먼저 dry_run. ' + CAM_COORDS,
    props: {
      level: LEVEL, ids: { type: 'array', items: { type: 'string' } }, tag: { type: 'string' },
      set: { type: 'object', description: '{필드: 값}', additionalProperties: true },
      add: { type: 'object', description: '{필드: 더할 값} 숫자 또는 [dx,dy]; 빼려면 음수', additionalProperties: true },
      unset: { type: 'array', items: { type: 'string' } }, dry_run: DRY, force: FORCE,
    }, required: ['level'],
    args: (a) => ['deco', 'set', lvl(a), ...(a.ids || []).map(String), ...opt(a.tag, 'tag'), ...pairs(a), ...flag(a.dry_run, 'dry-run'), ...flag(a.force, 'force')],
  },
  vfx_deco_add: {
    description: '장식 하나를 넣는다(이미지 장식). deco의 image(레벨 폴더의 파일 이름)는 필수. 나머지는 게임 필드 이름 그대로(tag, depth, visible, position, relativeTo, rotation, opacity, color, parallax …), 안 준 필드는 실측 기본값(relativeTo Camera). ' + DECO_SIZE + ' ' + CAM_COORDS + ' 이미지 파일이 폴더에 없으면 비슷한 이름을 알려 주고 거부(force면 그래도 넣음). 결과 ids에 새 장식 id. 먼저 dry_run(preview에 최종 장식 필드).',
    props: { level: LEVEL, deco: { type: 'object', description: '{"image":"star.png","tag":"st1","size":10,"depth":-1,"visible":false}', additionalProperties: true }, dry_run: DRY, force: FORCE },
    required: ['level', 'deco'],
    args: async (a, tmp) => ['deco', 'add', lvl(a), '@' + await tmp.json(a.deco), ...flag(a.dry_run, 'dry-run'), ...flag(a.force, 'force')],
  },
  vfx_deco_tag: {
    description: '장식 여러 개에 태그 하나를 붙이거나(add) 떼거나(rm) 둘 다. 태그는 공백 없는 한 단어(공백은 태그 구분자). id는 vfx_deco_list에서, 태그가 바뀌면 id도 바뀌니 결과의 새 id를 쓴다.',
    props: { level: LEVEL, ids: { type: 'array', items: { type: 'string' } }, add: { type: 'string', description: '붙일 태그' }, rm: { type: 'string', description: '뗄 태그' }, dry_run: DRY, force: FORCE },
    required: ['level', 'ids'],
    args: (a) => ['deco', 'tag', lvl(a), ...a.ids.map(String), ...opt(a.add, 'add'), ...opt(a.rm, 'rm'), ...flag(a.dry_run, 'dry-run'), ...flag(a.force, 'force')],
  },
  vfx_deco_rename_tag: {
    description: '태그 이름 바꾸기: 그 태그를 가진 장식(tag)과 이벤트(tag·eventTag) 모두에서 한 번에 바꾼다. 쓰는 곳이 없으면 거부.',
    props: { level: LEVEL, from: { type: 'string' }, to: { type: 'string', description: '새 이름(공백 없이)' }, dry_run: DRY, force: FORCE },
    required: ['level', 'from', 'to'],
    args: (a) => ['deco', 'rename-tag', lvl(a), String(a.from), String(a.to), ...flag(a.dry_run, 'dry-run'), ...flag(a.force, 'force')],
  },
  vfx_deco_rm: {
    description: '장식을 지운다(장식 id d…만; 이벤트는 vfx_rm). 그 태그를 움직이는 이벤트가 남아 있으면 검증이 저장을 막는다.',
    props: { level: LEVEL, ids: { type: 'array', items: { type: 'string' } }, dry_run: DRY, force: FORCE },
    required: ['level', 'ids'],
    args: (a) => ['deco', 'rm', lvl(a), ...a.ids.map(String), ...flag(a.dry_run, 'dry-run'), ...flag(a.force, 'force')],
  },
  vfx_validate: {
    description: '레벨 검증(오류·경고, PACL2 등 모드 이벤트는 "모드 필요"). info=true면 정보까지.',
    props: { level: LEVEL, info: { type: 'boolean' }, all: { type: 'boolean' } }, required: ['level'],
    args: (a) => ['validate', lvl(a), ...flag(a.info, 'info'), ...flag(a.all, 'all')],
  },
  vfx_lag: {
    description: '렉 원인: 이미지 메모리, 장식 겹침, 필터, 이벤트 밀도.',
    props: { level: LEVEL }, required: ['level'],
    args: (a) => ['lag', lvl(a)],
  },
  vfx_optimize: {
    description: '렉 줄이기. fix: "images", "events", "unused"를 쉼표로. 먼저 dry_run으로 본다.',
    props: { level: LEVEL, fix: { type: 'string' }, dry_run: DRY, force: FORCE }, required: ['level', 'fix'],
    args: (a) => ['optimize', lvl(a), '--fix', String(a.fix), ...flag(a.dry_run, 'dry-run'), ...flag(a.force, 'force')],
  },
  vfx_apply: {
    description: 'storyboard(gen/storyboard.json 형식, schema ai16-storyboard/1)를 레벨에 적용한다. 레벨 파일이 없으면 생성기와 똑같은 새 레벨을 만들고, 있으면 그 레벨에 storyboard의 이벤트·장식을 더한다(같은 태그 장식은 건너뜀, 타일·BPM은 레벨 것 유지). new=true면 기존 레벨을 storyboard로 통째로 다시 만든다(이전 내용은 _vfxedit_backup/과 편집 기록에 남음 — 사용자가 원할 때만). 새로 만들 때도 검증 오류(validate.blocking)가 있으면 저장하지 않는다(force면 그래도); 폴더에 아직 없는 이미지·곡은 validate.missingFiles로 알림만. 빈 일자 레벨만 필요하면 vfx_new. 새 레벨은 work/ 아래에 만든다. 먼저 dry_run.',
    props: {
      level: { type: 'string', description: '대상 .adofai 절대 경로(없으면 새로 만듦)' },
      storyboard: { type: 'string', description: 'storyboard.json 파일 경로' },
      storyboard_json: { type: 'object', description: 'storyboard 내용을 직접 줄 때(파일 대신)', additionalProperties: true },
      new: { type: 'boolean', description: '레벨이 있어도 storyboard로 새로 만듦' }, calib: { type: 'boolean', description: '보정 타일 포함(생성기의 --calib)' },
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
    description: '시험용 빈 일자 레벨을 새로 만든다: 타일 floors개(angleData = angle floors개), 버전 19 설정, 이벤트·장식 없음. song이 없으면 곡 없는 레벨(songFilename "", 검증은 정보); song은 레벨 폴더 안의 파일 이름(아직 없으면 알림만). 파일이 이미 있으면 거부하고, force면 덮어쓴다(이전 내용은 _vfxedit_backup/과 편집 기록). 검증 오류가 있으면 저장하지 않는다. 새 레벨은 work/ 아래에 만든다. 먼저 dry_run.',
    props: {
      level: { type: 'string', description: '만들 .adofai 절대 경로' }, floors: { type: 'number', description: '타일 수(angleData 개수)' }, bpm: { type: 'number' },
      angle: { type: 'number', description: '타일 각도(도, 기본 0 = 오른쪽 일자)' }, song: { type: 'string', description: '곡 파일 이름(레벨 폴더 안)' },
      zoom: { type: 'number', description: '카메라 줌 %(기본 300)' }, offset: { type: 'number', description: '곡 오프셋 ms(기본 0)' }, dry_run: DRY, force: FORCE,
    },
    required: ['level', 'floors', 'bpm'],
    args: (a) => ['new', lvl(a), ...opt(a.floors, 'floors'), ...opt(a.bpm, 'bpm'), ...opt(a.angle, 'angle'), ...opt(a.song, 'song'), ...opt(a.zoom, 'zoom'), ...opt(a.offset, 'offset'), ...flag(a.dry_run, 'dry-run'), ...flag(a.force, 'force')],
  },
  pacl2_events: {
    description: 'PACL2 2.5.501 커스텀 이벤트 사전. event 없이 부르면 10종 목록(id·이름·하는 일)과 Program 함수·판정 태그, event를 주면 그 이벤트의 필드(종류·허용 값·기본값·가리키는 태그/변수·보이는 조건)와 기본 구성. "functions"면 Program 함수 표. PACL2 이벤트는 vfx_add(what=이벤트 이름, params=필드)로 넣고 vfx_set으로 고친다; 넣으면 settings.requiredMods에 PACL2가 자동으로 들어간다.',
    props: { event: { type: 'string', description: 'KeyLimiter, SetVariable, Program … 또는 "functions"' } }, required: [],
    args: (a) => ['pacl2', ...(a.event ? [String(a.event)] : [])],
  },
  pacl2_check: {
    description: 'PACL2 Program 스크립트 검사(게임에서 실행하지 않고 PACL2 컴파일 규칙으로): 괄호·;·함수 이름·인자 수·리터럴 타입·enum 이름·판정 태그·지역 변수·라벨. 결과에 요약(무엇을 하는지), 읽는/쓰는 변수, Execute 태그. ok=false면 오류가 있다.',
    props: { script: { type: 'string' }, type: { type: 'string', enum: ['High', 'Low'], description: 'programType (기본 High)' } }, required: ['script'],
    args: async (a, tmp) => ['pacl2', 'check', '@' + await tmp.text(String(a.script)), ...opt(a.type, 'type')],
  },
  vfx_history: {
    description: '레벨의 편집 기록: vfx로 저장한 편집마다 시각·명령·바뀐 것·기록 id. cursor = 지금 적용된 기록 수(뒤쪽은 되돌린 것). matches=false면 마지막 기록 뒤에 게임·편집기에서 파일이 바뀐 것.',
    props: { level: LEVEL, all: { type: 'boolean' } }, required: ['level'],
    args: (a) => ['history', lvl(a), ...flag(a.all, 'all')],
  },
  vfx_undo: {
    description: '편집 되돌리기: steps개(기본 1) 또는 to(기록 id)의 결과 상태까지. 파일이 게임·편집기에서 바뀌었으면(해시가 다르면) 거부한다. force면 지금 파일을 _vfxedit_backup/history/에 보관하고, 바뀐 줄이 겹치지 않을 때만 적용. 먼저 dry_run.',
    props: { level: LEVEL, steps: { type: 'number' }, to: { type: 'string', description: '기록 id (vfx_history)' }, dry_run: DRY, force: FORCE }, required: ['level'],
    args: (a) => ['undo', lvl(a), ...(a.steps != null && a.to == null ? [String(a.steps)] : []), ...opt(a.to, 'to'), ...flag(a.dry_run, 'dry-run'), ...flag(a.force, 'force')],
  },
  vfx_redo: {
    description: '되돌린 편집을 다시: steps개(기본 1) 또는 to(기록 id)까지. 규칙은 vfx_undo와 같다.',
    props: { level: LEVEL, steps: { type: 'number' }, to: { type: 'string' }, dry_run: DRY, force: FORCE }, required: ['level'],
    args: (a) => ['redo', lvl(a), ...(a.steps != null && a.to == null ? [String(a.steps)] : []), ...opt(a.to, 'to'), ...flag(a.dry_run, 'dry-run'), ...flag(a.force, 'force')],
  },
  vfx_diff: {
    description: '두 레벨 파일의 이벤트·장식·설정 단위 차이(박 위치; 설정 변경에는 label, bpm·offset·pitch면 timing 경고). 편집 뒤 a=레벨폴더/_vfxedit_backup/<파일>, b=레벨로 바뀐 것을 요약한다.',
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
