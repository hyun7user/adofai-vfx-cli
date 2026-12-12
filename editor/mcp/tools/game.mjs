// Game tools (game_*): talk to the VfxBridge UMM mod in the running game (PACL2 timeline). The default way to check
// the screen; the web picture tools are an approximation for when the game is not running.
import path from 'node:path';
import { decodePng, encodePng, sheet, label, scale, blit, blank, meanDiff } from '../png.mjs';
import { LEVEL, IMG, lvl, textResult } from '../lib/common.mjs';
import {
  GameError, bridge, status, editorState, timeModel, virtWarn, samePath, fileCheck,
  toGame, where, describe, tag, f3, oneTime, manyTimes, widthArg,
} from '../lib/bridge.mjs';
import { gameRender } from './game-render.mjs';

const TIME_PROPS = {
  editor: { type: 'number', description: '편집기 초 = vfx_show 시간 열 (타일 1 = 레벨 offset초, 대개 0)' },
  game: { type: 'number', description: '게임 곡 시각(초) = 타일 entryTime = PACL2 타임라인 시각' },
  tile: { type: 'number', description: '타일 번호 (그 타일을 치는 순간 직후)' },
  beat: { type: 'number', description: 'vfx 박 (박 0 = 타일 1)' },
};
const LIST = (d) => ({ type: 'array', items: { type: 'number' }, description: d });
const LIST_PROPS = {
  editor: LIST('편집기 초 목록'), game: LIST('게임 초 목록'), tile: LIST('타일 번호 목록'), beats: LIST('vfx 박 목록'),
  from: { type: 'number', description: '고르게 나눌 구간 시작 (unit 단위)' }, to: { type: 'number', description: '구간 끝' },
  count: { type: 'number', description: '장 수 2~32 (기본 8)' }, unit: { type: 'string', enum: ['editor', 'game', 'tile', 'beat'], description: 'from·to 단위 (기본 editor)' },
};
const WIDTH = (d) => ({ type: ['number', 'string'], description: `가로 픽셀(예: 640, 960, 1600) 또는 "full"(게임 창 원본 크기). 기본 ${d}` });

const GAME_TOOLS = {
  game_status: {
    description: '진짜 게임(편집기 + PACL2 타임라인) 연결 상태를 사람이 읽을 요약으로: 열린 레벨, 지금 타임라인 시각(게임·편집기·박·타일), 사용자가 직접 옮긴 시각, PACL2 상태, 저장 안 한 변경, 시간 축 검사(게임 시계와 편집기 시계가 타일마다 맞는지), 파일 가상화 경고. level을 주면 그 파일이 게임에 열린 파일인지도 본다. detail=true면 원자료(JSON)도.',
    props: { level: { type: 'string', description: '(선택) 확인할 레벨 경로' }, detail: { type: 'boolean' } }, required: [],
  },
  game_open: {
    description: '게임 편집기에 레벨을 연다(편집기 밖이면 편집기 화면으로 들어감, 큰 레벨은 10~20초). 연 뒤 PACL2 타임라인과 카메라 줌 고정을 켜고 첫 분석이 끝날 때까지 기다린다. 게임에 저장 안 한 변경이 있으면 거절(force로 무시하면 그 변경은 사라짐).',
    props: { level: LEVEL, force: { type: 'boolean' } }, required: ['level'],
  },
  game_reload: {
    description: 'vfx_* 로 고친 뒤 부른다. 게임 편집기가 열린 레벨 파일을 다시 읽고(약 1초), PACL2가 새 내용을 분석할 때까지 기다린 뒤 타임라인을 원래 시각으로 되돌린다. 게임에 저장 안 한 변경이 있으면 거절한다(force=true면 그 변경은 사라짐).',
    props: { level: { type: 'string', description: '(선택) 고친 레벨 경로. 게임에 열린 레벨과 다르면 거절하고 game_open을 안내' }, force: { type: 'boolean' }, keep: { type: 'boolean', description: '원래 시각으로 돌아가기 (기본 true)' } }, required: [],
  },
  game_seek: {
    description: 'PACL2 타임라인(사용자가 보는 게임 화면)을 그 시각으로 옮기고, 그 시각이 실제로 다 그려질 때까지 기다린다. editor, game, tile, beat 중 하나, 또는 at="user"(사용자가 마지막으로 직접 옮긴 시각).',
    props: { ...TIME_PROPS, at: { type: 'string', enum: ['user'], description: 'user = 사용자가 마지막으로 직접 옮긴 시각' } }, required: [],
  },
  game_capture: {
    description: '화면 확인의 기본 도구. 진짜 게임 화면(PACL2 타임라인 미리보기: 필터·Bloom·Flash·장식·카메라 포함, 편집기 UI는 숨김)을 PNG로 돌려준다. 시각(editor/game/tile/beat)을 주면 그 시각으로 옮겨 다 그려진 것을 확인한 뒤 찍고, 원래 시각으로 되돌린다(restore=false면 그대로 둠). 시각이 없으면 지금 화면, at="user"면 사용자가 마지막으로 직접 옮긴 시각. 행성은 PACL2가 그리지 않으므로 행성 관련(ScalePlanets, ScaleRadius, 행성 색)은 game_playstrip으로 본다.',
    props: { ...TIME_PROPS, at: { type: 'string', enum: ['user', 'current'], description: 'user = 사용자가 마지막으로 옮긴 시각, current = 지금 화면(기본)' }, width: WIDTH(960), ui: { type: 'boolean', description: '편집기 UI까지 찍기' }, restore: { type: 'boolean', description: '찍은 뒤 원래 시각으로 (기본 true)' } }, required: [],
  },
  game_strip: {
    description: '여러 시각을 차례로 찍어(PACL2 타임라인, 장당 약 0.1~0.2초) 시각 라벨(E 편집기 초, B 박, T 타일)이 붙은 컷 시트 한 장으로 돌려준다. editor/game/tile/beats 목록 중 하나, 또는 from·to·count(unit 기본 editor)로 고르게 나눈다. 최대 32장. sheet=false면 장마다 따로. 끝나면 원래 시각으로 되돌린다.',
    props: { ...LIST_PROPS, width: WIDTH(480), cols: { type: 'number', description: '시트 열 수 (기본 4)' }, sheet: { type: 'boolean', description: '한 장으로 묶기 (기본 true)' } }, required: [],
  },
  game_playstrip: {
    description: '보조 도구. 타일 0부터 실제로 재생(자동 연주)하면서 주어진 시각들을 찍는다. 곡 시간만큼 실시간으로 기다린다(160초짜리 곡이면 마지막 시각까지). PACL2가 그리지 않는 행성(ScalePlanets, ScaleRadius, 행성 색) 확인용. PACL2가 켜져 있으면 트랙 등장 연출(AnimateTrack)이 실제와 다를 수 있다.',
    props: { ...LIST_PROPS, width: WIDTH(480), cols: { type: 'number' }, sheet: { type: 'boolean' } }, required: [],
  },
  game_render: {
    description: '구간을 영상으로 만든다(곡 소리 포함). PACL2 타임라인을 한 프레임씩 옮겨 다 그려진 것을 확인하고 찍어 ffmpeg(Shotcut 것)로 넘긴다. 모드(mode): "lossless" 무손실(보관용: FFV1 RGB + FLAC .mkv, 찍은 화면과 바이트까지 같음, 1080p60에서 분당 6~8 GB) · "hq" 고화질(기본: H.264 CRF 18 preset slow + AAC .mp4; Grain 같은 노이즈 필터가 있으면 매우 커짐) · "share" 공유용(작은 파일: 기본 H.264(x264 CRF 23, 8비트, 폰·메신저 어디서나 재생) + AAC .mp4, codec="av1"이면 더 작지만 많은 폰이 저장·재생 못 함, hevc도) · "target" 목표 용량(target_mb에 맞춰 무손실로 찍은 뒤 HEVC 2패스; 디스코드·업로드용). 렌더 전에 구간 몇 군데를 실제로 시험 인코딩해 예상 용량·예상 시간·남은 디스크를 보여 주고, 예상 용량이 남은 디스크의 80%를 넘으면 force=true 없이는 거절한다. estimate=true면 추정만 한다. 결과: 파일 경로, 모드, 최종 용량(예상 대비), 길이, 프레임 수, 걸린 시간, 썸네일 시트. 렌더 중에는 다른 게임 도구가 거절되고 cancel=true로 멈출 수 있다. 한계: 행성 없음·트랙 사라짐 연출 근사·파티클 등 시간 효과 어색할 수 있음.',
    props: {
      from: { type: 'number', description: '구간 시작 (unit 기준)' }, to: { type: 'number', description: '구간 끝 (unit 기준)' },
      unit: { type: 'string', enum: ['editor', 'game', 'beat', 'tile'], description: 'from·to의 단위 (기본 editor = vfx_show 시간 열)' },
      mode: { type: 'string', enum: ['lossless', 'hq', 'share', 'target'], description: 'lossless 무손실(보관용) · hq 고화질(기본) · share 공유용 · target 목표 용량' },
      target_mb: { type: 'number', description: 'target 전용: 최종 파일 크기 상한(MB = 1,000,000바이트). 예: 디스코드 10·25·50·500, 유튜브 업로드는 넉넉히' },
      codec: { type: 'string', enum: ['av1', 'h264', 'hevc'], description: 'share·target 전용. share: h264(기본, 어디서나 재생), av1(가장 작음; 많은 폰이 저장·재생 못 함), hevc(중간). target: hevc(기본) 또는 h264(AV1 2패스는 노이즈 화면에서 목표를 넘겨 받지 않음)' },
      denoise: { type: 'string', enum: ['none', 'light', 'strong'], description: '압축 모드 전용 노이즈 제거(hqdn3d, 기본 none). 화면을 바꾼다: Grain을 지우며 light는 잔결이 약간, strong은 장식·글자 결까지 뭉개짐(Flower에서 VMAF 93→79). 용량 절감은 hq에서만 큼(STAR SYSTEM 105→86 Mbps), share는 몇 %' },
      estimate: { type: 'boolean', description: 'true면 예상 용량·시간·남은 디스크만 돌려주고 렌더하지 않음' },
      force: { type: 'boolean', description: '예상 용량이 남은 디스크의 80%를 넘어도 렌더함' },
      fps: { type: 'number', description: '30 또는 60 (기본 60)' },
      width: { description: '가로 픽셀: 1280, 1920(기본), 3840 또는 "full"(게임 창 크기). 창보다 크면 게임이 크게 그린 뒤 줄인다', anyOf: [{ type: 'number' }, { type: 'string' }] },
      audio: { type: 'boolean', description: '곡 소리 넣기 (기본 true)' },
      out: { type: 'string', description: '파일 경로 (lossless는 .mkv, 나머지는 .mp4; 기본 <저장소>/work/render/<레벨>_<구간>_<모드>)' },
      crf: { type: 'number', description: 'hq·share 전용 화질 값(낮을수록 좋고 큼). 기본 hq 18, share av1 32·h264 23·hevc 24' },
      preset: { type: 'string', description: 'hq·share 전용 인코더 속도(x264·x265: slow 등, AV1: 0~13). 기본 hq slow, av1 6, h264 slow, hevc medium' },
      thumbs: { type: 'number', description: '썸네일 수 (기본 8, 0이면 없음)' },
      cancel: { type: 'boolean', description: 'true면 진행 중인 렌더를 멈춘다' },
    }, required: [],
  },
};

async function statusText(a) {
  const st = await status();
  const L = [];
  L.push(`게임 연결: 됨 (VfxBridge ${st.bridge}) · 화면 ${st.scene}${st.busy ? ` · 처리 중인 명령: ${st.busy}` : ''}${st.focused ? '' : ' · 게임 창이 뒤에 있음(동작에는 지장 없음)'}`);
  if (!st.editor || !st.levelPath) {
    L.push('편집기에 레벨이 열려 있지 않습니다 → game_open(level).');
  } else {
    L.push(`레벨: ${st.levelPath}`);
    L.push(`  타일 ${st.tiles} · 저장 안 한 변경 ${st.unsaved ? '있음 (game_reload가 거절함)' : '없음'}${st.playMode ? ' · 지금 재생 중' : ''}${st.loading ? ' · 불러오는 중' : ''}${st.noticePopup ? ' · 게임 화면에 편집기 알림 창이 떠 있음(사람의 클릭을 막음, game_reload가 닫음)' : ''}`);
    let m = null; try { m = await timeModel(st); } catch (e) { L.push(`  시간 축: 읽지 못함 — ${e.message}`); }
    const p = st.pacl2 || {};
    if (p.ok) {
      L.push(`PACL2 ${p.version}: 타임라인 ${p.timeline ? '켜짐' : '꺼짐'} · 카메라 줌 고정 ${p.cameraZoomLock ? '켜짐' : '꺼짐'}${p.pending ? ` · 갱신 대기 ${p.pending}` : ''}`);
      if (m) L.push(`  지금 화면: ${describe(where(m, p.game))}`);
    } else L.push(`PACL2 ${p.version || ''}: 시점 이동·캡처를 쓸 수 없음 — ${p.error || '알 수 없음'}`);
    if (st.user?.game != null && m) L.push(`사용자가 마지막으로 직접 옮긴 시각: ${describe(where(m, st.user.game))} (${new Date(st.user.at).toLocaleTimeString('ko-KR')})`);
    else L.push('사용자가 타임라인을 직접 옮긴 기록 없음 (at="user"는 지금 화면을 씀)');
    if (m) {
      L.push(`시간 축: 게임 초 = 편집기 초 + ${f3(m.entry[1] - (m.ft ? m.ft.t[1] : 0))} (타일 1 기준)${m.pitch != null ? ` · pitch ${m.pitch}%` : ''}`);
      if (m.ft) L.push(`  검사: 타일 ${m.nn}개에서 게임 시계와 편집기 시계의 직선 관계 오차 최대 ${m.maxErrMs.toFixed(3)}ms, 비율 ${m.ratio.toFixed(6)}${m.maxErrMs > 2 ? ' → 타일마다 변환하므로 도구는 정확하지만, 단순 덧셈으로는 틀림' : ' (정상)'}`);
      if (m.why) L.push(`  주의: ${m.why}`);
    }
  }
  if (a.level) {
    if (st.levelPath && !samePath(a.level, st.levelPath)) L.push(`주의: 게임에 열린 레벨은 위 파일입니다. ${a.level} 를 보려면 game_open을 쓰세요.`);
    const w = virtWarn(path.resolve(String(a.level))); if (w) L.push(w);
  }
  const fc = await fileCheck(st); if (fc) L.push(fc);
  if (a.detail) L.push('\n' + JSON.stringify(st, null, 1));
  return { content: [{ type: 'text', text: L.join('\n') }] };
}

/** pictures from the mod -> one labelled sheet (default) or one image per time with a text label */
function pictures(items, labels, a, cellDefault) {
  const out = [];
  if (a.sheet === false) { items.forEach((it, i) => { out.push({ type: 'text', text: labels[i] }); out.push(IMG(it.png)); }); return out; }
  const imgs = items.map((it) => decodePng(Buffer.from(it.png, 'base64')));
  // width "full" keeps each picture as is, but a sheet of many full-size cells gets huge: cells stay at most 960 wide
  const cw = Math.min(...imgs.map((im) => im.w)), cell = Math.min(960, typeof cellDefault === 'number' ? Math.min(cellDefault, cw) : cw);
  const sh = sheet(imgs, items.map((_, i) => labels.tags[i]), { cellW: cell, cols: Math.max(1, Math.round(+a.cols || 4)) });
  out.push(IMG(encodePng(sh)));
  return out;
}

/** the editor's own popup after loading (e.g. files it could not load), closed by the mod with its OK button */
const noticeText = (t) => {
  if (!t) return '';
  const s = String(t).replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
  return `게임 편집기 알림(모드가 확인을 눌러 닫음): ${s.length > 400 ? `${s.slice(0, 400)} … (전체 ${s.length}자)` : s}`;
};

async function callGame(name, a, ctx) {
  const text = textResult;
  if (name === 'game_status') return statusText(a);
  if (name === 'game_render' && a.cancel) {
    const r = await bridge('render_cancel');
    return text(r.cancelling ? '렌더를 멈추는 중입니다(지금 프레임을 마치고 멈추며, 만들던 파일은 지웁니다).' : '진행 중인 렌더가 없습니다.');
  }
  if (name === 'game_open') {
    const level = lvl(a);
    const w0 = virtWarn(level);
    const r = await bridge('open', { path: level, force: a.force ? 1 : undefined });
    const st = await status(); const m = await timeModel(st).catch(() => null);
    return text([`열었습니다: ${r.levelPath} (타일 ${r.tiles}, ${(+r.seconds).toFixed(1)}초)`, `PACL2 준비: ${r.pacl2Setup || '이미 켜져 있음'}${r.warning ? ` · ${r.warning}` : ''}`,
      m ? `시간 축: 게임 초 = 편집기 초 + ${f3(m.entry[1] - (m.ft ? m.ft.t[1] : 0))}${m.ft ? ` (타일별 검사 오차 최대 ${m.maxErrMs.toFixed(3)}ms)` : ''}` : '', noticeText(r.gameNotice), w0 || await fileCheck(st)].filter(Boolean).join('\n'));
  }
  if (name === 'game_reload') {
    const st = await status();
    if (!st.editor || !st.levelPath) throw new GameError('게임 편집기에 레벨이 열려 있지 않습니다. game_open(level)을 쓰세요.');
    if (a.level && !samePath(a.level, st.levelPath)) throw new GameError(`게임에 열린 레벨은 ${st.levelPath} 입니다. ${a.level} 를 보려면 game_open을 쓰세요.`);
    const r = await bridge('reload', { force: a.force ? 1 : undefined, keep: a.keep === false ? 0 : undefined });
    const st2 = await status(); const m = await timeModel(st2).catch(() => null);
    const notes = [`다시 불러왔습니다: ${r.levelPath} (타일 ${r.tiles}, ${(+r.seconds).toFixed(2)}초)`];
    if (r.restoredTo && m) notes.push(`타임라인: ${describe(where(m, r.restoredTo.game))}`);
    if (r.warning) notes.push(`주의: ${r.warning}`);
    if (r.pacl2Setup) notes.push(`PACL2 준비: ${r.pacl2Setup}`);
    if (r.gameNotice) notes.push(noticeText(r.gameNotice));
    const fc = await fileCheck(st2); if (fc) notes.push(fc);
    return text(notes.join('\n'));
  }
  const { st, m } = await editorState(null);
  if (name === 'game_seek') {
    const t = oneTime(a);
    if (!t && a.at !== 'user') throw new GameError('editor, game, tile, beat 중 하나 또는 at="user"가 필요합니다.');
    const q = t ? { game: await toGame(m, t.kind, t.v) } : { at: 'user' };
    const r = await bridge('seek', q);
    return text(`옮김: ${describe(where(m, r.at.game))}${r.at.note ? ` (${r.at.note})` : ''}${r.warning ? `\n주의: ${r.warning}` : ''}`);
  }
  if (name === 'game_capture') {
    const t = oneTime(a);
    const q = t ? { game: await toGame(m, t.kind, t.v) } : a.at === 'user' ? { at: 'user' } : {};
    const w = widthArg(a.width, 960);
    const r = await bridge('capture', { ...q, width: w === 'full' ? 'full' : w, ui: a.ui ? 1 : undefined, restore: a.restore === false ? 0 : undefined });
    const wh = where(m, r.at.game);
    return text(`게임 화면(PACL2 타임라인) ${r.width}×${r.height} · ${describe(wh)}${r.at.note ? ` (${r.at.note})` : ''} · ${path.basename(st.levelPath)}${r.warning ? `\n주의: ${r.warning}` : ''}`, [IMG(r.png)]);
  }
  if (name === 'game_strip' || name === 'game_playstrip') {
    const { kind, list } = manyTimes(a);
    if (list.length > 32) throw new GameError('한 번에 32장까지');
    const games = []; for (const v of list) games.push(await toGame(m, kind, v));
    const w = widthArg(a.width, 480);
    const play = name === 'game_playstrip';
    const r = play
      ? await bridge('playstrip', { game: games.map((g) => g.toFixed(6)).join(','), width: w }, Math.max(...games) / Math.max(0.1, (+m.pitch || 100) / 100) + 120)   // playback runs at the level's pitch
      : await bridge('strip', { game: games.map((g) => g.toFixed(6)).join(','), width: w }, 40 + 5 * games.length);
    const ws = r.images.map((it) => where(m, play ? it.game : it.at.game));
    const lines = ws.map((x, i) => `${i + 1}. ${describe(x)}${r.images[i].warning ? ` (주의: ${r.images[i].warning})` : ''}${play && r.images[i].playerTile >= 0 ? ` · 행성 위치 타일 ${r.images[i].playerTile}` : ''}`);
    const labels = Object.assign(lines.slice(), { tags: ws.map((x, i) => tag(x, i)) });
    const head = play
      ? `실제 재생 캡처 ${r.captured}/${games.length}장 (${(+r.seconds).toFixed(0)}초 걸림)\n${r.note}`
      : `게임 화면(PACL2 타임라인) ${r.images.length}장${a.sheet === false ? '' : ', 컷 시트(왼쪽 위부터 시간순, 라벨 E=편집기 초 B=박 T=타일)'}`;
    return text(`${head}\n${lines.join('\n')}`, pictures(r.images, labels, a, typeof w === 'number' ? w : null));
  }
  if (name === 'game_render') return gameRender(a, st, m, ctx);
  throw new GameError(`알 수 없는 게임 도구: ${name}`);
}

export const tools = Object.fromEntries(Object.entries(GAME_TOOLS).map(([name, t]) => [name, { ...t, call: (a, ctx) => callGame(name, a, ctx) }]));
