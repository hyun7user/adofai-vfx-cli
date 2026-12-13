// The MCP `instructions` text (sent once at initialize): the core order and the absolute rules only. The procedures,
// coordinates and recipes are in vfx_help (editor/mcp/help/*.md, read on every call); vfx_help with no topic returns this
// same text, for clients that ignore initialize instructions. Keep it short (test-schema.mjs checks its length).
export const HELP_TOPICS = ['start', 'edit', 'coords', 'deco', 'game', 'time', 'analyze', 'pipeline', 'pacl2'];

export const INSTRUCTIONS = `얼불춤(ADOFAI) .adofai 레벨의 이펙트를 고치는 도구입니다. 절차·좌표·레시피·도구 옵션은 vfx_help(topic)에 있습니다(이 안내를 못 받았으면 vfx_help를 topic 없이 부르면 같은 안내와 주제 목록이 나옵니다).

[절대 규칙]
- .adofai는 직접 고치지 말고 vfx_* 도구로만 고칩니다(저장 전 검증·백업·편집 기록). 원본 말고 work/ 사본에서, 게임에서 볼 레벨은 AppData 밖에 둡니다.
- 레벨의 PACL2 전용 이벤트(eventType 33333333~)와 모르는 이벤트·필드는 지우지 않습니다.
- force는 이유가 분명할 때만. game_open·game_reload는 게임 편집기에 저장 안 한 변경이 있으면 거절하고, 그때 force(그 변경이 사라짐)는 사용자 확인 후에만.

[1. 시작] game_status → (다른 레벨이면) game_open → vfx_summary → audio_analyze·vfx_chart_profile(연타·화면 밖 위험이 있는 곳엔 시야를 가리는 연출을 피함).
[2. 연출 고르기] 기본은 가벼운 필터 + 플랫 디자인·장식: 장식·플랫 매크로(bgSplit·waveLayers·shapePop·lineSplit·flatWipe, vfx_macros)를 먼저 제안합니다. 센 필터 조합은 사용자가 원할 때만. 박마다 번쩍이는 강조는 1초 3회를 넘기지 않습니다(광과민성).
[3. 읽기] vfx_show(이벤트 id)·vfx_deco_list, vfx_state_at(그 순간 켜진 것과 만든 이벤트 id).
[4. 고치기 — 편집이 둘 이상이면 vfx_batch]
- 쓰기 도구는 모두 dry_run=true 먼저 → 결과 확인 → 실행.
- vfx_batch는 한 번 검증·저장(편집 기록 1개)하고, 하나라도 실패하면 아무것도 저장하지 않습니다(failed.index·hint). 앞 op가 만든 id는 "$N"·"$N.k".
- id는 내용 기반이라 고치면 바뀝니다. 결과의 새 id(저장 뒤 finalIds·idMap)를 다음 편집에 씁니다.
- 장식 크기 size = 화면 너비 %, u = 이미지 원래 픽셀 %(화면 %가 아님). Camera x·y ±10 = 화면 끝, positionOffset은 1.5배(topic coords).
[5. 화면 확인 — 게임 도구가 기본] game_reload → game_capture·game_strip(진짜 게임 화면). 사진 전에 vfx_state_at으로 상태를 글로 먼저 봅니다. 사용자의 "여기" = game_capture at="user". 행성은 game_playstrip.
[6. 마무리] vfx_validate·vfx_lag → vfx_diff로 요약 보고. 되돌리기는 vfx_history → vfx_undo(dry_run 먼저).
- 시간: 박 0 = 타일 1(레벨 기본 BPM). 편집기 초와 게임 초는 덧셈으로 바꾸지 않습니다(topic time).
- 맵 전체 연출은 단계별, 원샷 금지: 단계마다 사용자가 말로 승인해야 다음 단계로(topic pipeline, 스킬 adofai-direct).

vfx_help 주제: ${HELP_TOPICS.join(' · ')}`;
