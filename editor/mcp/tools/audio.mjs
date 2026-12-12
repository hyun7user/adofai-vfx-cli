// Song analysis tools (vfx audio): audio_analyze, audio_image.
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { STUDY, LEVEL, lvl, flag, opt } from '../lib/common.mjs';
import { runVfx } from '../lib/vfx-runner.mjs';

const AUDIO_VIEWS = ['section', 'energy', 'bands', 'onsets', 'sync'];
const BEATS = { type: 'string', description: '박 구간 "64-96" (끝 박 제외). 박 0 = 타일 1을 치는 순간(레벨 기본 BPM)' };
const AUDIO_TOOLS = {
  audio_analyze: {
    description: '레벨의 곡을 분석해 연출 위치를 정할 근거를 준다(ffmpeg 디코딩, 곡 파일 해시로 캐시; 첫 분석 수 초, 다음부터 즉시). views 없이 부르면 요약: 템포·박자 판정과 구간표(인트로/본편/빌드업/드롭/브레이크/아웃트로, 시작·끝 박·편집기 초·타일, 신뢰도, LUFS·저음·밀도, 이 레벨의 이펙트 밀도). views: section(구간표), energy(박마다 LUFS 근사·RMS·onset 밀도·변화량·저/중/고 dB; beats를 주면 step 박마다, 아니면 마디마다), bands(저음 20–150Hz·중음·고음 5k+의 가장 센 박, 강한 타격, 음역이 들어오는 곳), onsets(강한 소리마다 박·타일·가장 가까운 타일과 정박에서의 어긋남 ms·박 분할 격자·세기·음역), sync(16박 창마다 소리와 타일의 어긋남, 확인할 구간, offset 제안, BPM 흐름). 연출은 드롭 시작·음역이 들어오는 박·강한 onset에 맞춘다. json=true면 기계용 JSON.',
    props: {
      level: LEVEL, views: { type: 'array', items: { type: 'string', enum: AUDIO_VIEWS }, description: '보고 싶은 표 (없으면 요약)' },
      beats: BEATS, step: { type: 'number', description: 'energy 간격(박): 0.25, 0.5, 1, 2, 4 (기본 1)' },
      min: { type: 'number', description: 'onsets 최소 세기 0~1+ (기본 0.15; 센 것만은 0.4)' }, limit: { type: 'number', description: '표 줄 수' },
      json: { type: 'boolean', description: '사람용 표 대신 JSON' }, no_cache: { type: 'boolean', description: '캐시 무시하고 다시 분석' },
    }, required: ['level'],
  },
  audio_image: {
    description: '곡 분석 그림(PNG): 구간 띠, 멜 스펙트로그램, 저/중/고 음역 곡선, LUFS 곡선과 onset 밀도, 박자 검사(16박 창의 어긋남), 박·마디 눈금과 박 번호·타일 번호. 아무것도 안 주면 곡 전체, section이면 그 구간 확대(번호 1부터, 또는 "drop"·"drop2"·"buildup" 처럼 이름+순번), beats면 그 박 구간 확대.',
    props: {
      level: LEVEL, section: { type: 'string', description: '구간 번호("3") 또는 이름("drop2" = 두 번째 드롭, "drop" = 모든 드롭(최대 4장), 한글 "드롭2"도 됨)' }, beats: BEATS,
      width: { type: 'number', description: '가로 픽셀 400~4000 (기본: 전체 2400, 확대 1600)' },
    }, required: ['level'],
  },
};
async function callAudio(name, a) {
  const level = lvl(a);
  if (name === 'audio_analyze') {
    const views = (a.views || []).map(String);
    for (const v of views) if (!AUDIO_VIEWS.includes(v)) throw new Error(`views에 없는 값: ${v} (${AUDIO_VIEWS.join(', ')})`);
    const args = ['audio', level, ...views.map((v) => '--' + v), ...opt(a.beats, 'beats'), ...opt(a.step, 'step'), ...opt(a.min, 'min'), ...opt(a.limit, 'limit'), ...flag(a.no_cache, 'no-cache'), ...flag(a.json, 'json')];
    const r = await runVfx(args, { timeoutMs: 300_000, lane: 'audio' });
    let body = r.out;
    if (a.json) try { body = JSON.stringify(JSON.parse(r.out), null, 1); } catch { /* keep */ }
    return { content: [{ type: 'text', text: (body || '(출력 없음)') + (r.err ? `\n[stderr]\n${r.err}` : '') }], isError: r.code !== 0 };
  }
  // audio_image
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'vfx-audio-img-'));
  try {
    const png = path.join(dir, 'song.png');
    const args = ['audio', level, '--json', '--png', png, ...opt(a.width, 'width')];
    if (a.section != null && a.section !== '') args.push('--zoom', String(a.section));
    else if (a.beats) args.push('--beats', String(a.beats));
    const r = await runVfx(args, { timeoutMs: 300_000, lane: 'audio' });
    let j = null; try { j = JSON.parse(r.out); } catch { /* error text */ }
    if (r.code !== 0 || !j?.ok) {
      const msg = j?.error ? `${j.error}${j.hint ? `\n고치는 법: ${j.hint}` : ''}` : (r.out || r.err || '그림을 만들지 못했습니다');
      return { content: [{ type: 'text', text: msg }], isError: true };
    }
    const zoomed = a.section != null && a.section !== '';
    const all = zoomed ? j.png.filter((p) => p.what !== '전체') : j.png, pics = all.slice(0, 4);
    const imgs = await Promise.all(pics.map(async (p) => ({ type: 'image', data: (await fsp.readFile(path.resolve(STUDY, p.file))).toString('base64'), mimeType: 'image/png' })));
    const secs = (j.sections || []).map((s) => `${s.n}:${s.name} ${s.startBeat}–${s.endBeat}박(T${s.startTile}) ${Math.round(s.conf * 100)}%`).join(' · ');
    const text = `${path.basename(level)} · ${pics.map((p) => `${p.what} 박 ${p.from}–${p.to}`).join(', ')}${all.length > pics.length ? ` (${all.length}장 중 ${pics.length}장)` : ''} · ${j.song.bpm} BPM · 박자 ${j.sync.verdict}${secs ? `\n구간: ${secs}` : ''}\n줄: SECTION(구간 띠) · SPECTRO(멜 스펙트로그램, 아래가 저음) · BANDS(빨강 저음·초록 중음·파랑 고음, 곡 최대 대비 dB) · ENERGY(노랑 LUFS, 회색 막대 박당 onset 수, 위쪽 눈금 = onset) · SYNC(초록 = 맞음, 빨강 = 15ms 이상 어긋남, 회색 = 판단 불가; 위 = 소리가 늦음) · 아래 B = 박, T = 타일`;
    return { content: [{ type: 'text', text }, ...imgs] };
  } finally { await fsp.rm(dir, { recursive: true, force: true }).catch(() => {}); }
}

export const tools = Object.fromEntries(Object.entries(AUDIO_TOOLS).map(([name, t]) => [name, { ...t, call: (a) => callAudio(name, a) }]));
