// 출시 전 검사 (release check) — 레벨 하나를 읽기만 하고 세 가지를 본다. 결과는 사람이 마지막에 판단할 근거다.
//   1) 순정 플레이: 모드가 있어야 동작하는 것(settings.requiredMods, PACL2 커스텀 이벤트, 다른 모드 이벤트, 모르는
//      이벤트 종류). Steam 창작마당은 모드 없이 못 하는 레벨을 숨긴다(7th Beat Games 창작물 규칙).
//   2) 광과민성: Flash · 밝기 급변 필터(Invert 등) · 배경색 · Bloom 급변 · 자체 깜빡임 필터를 곡 시간 축에 모아
//      1초 창마다 섬광 수를 센다. 기준은 WCAG 2.3.1(초당 3회 넘는 섬광 금지)과 빨강 섬광을 참고한 휴리스틱이다.
//      실제 화면 휘도를 재지 않는다(장식·배경 이미지·필터 겹침은 모름). 임계값(PHOTO)과 판정 함수는 export 한다:
//      드롭 강조 층(core/accents.ts SAFETY)의 상한과 맞춰 쓸 수 있게.
//   3) AI 사용 표시: 원본 대비 이벤트를 vfx 편집 기록(도구가 쓴 것)과 그 사이 바깥 편집(사람이 게임 편집기 등에서
//      고친 것)으로 나눠 분야별 No AI / Minor / Major 를 *제안*한다. 단정하지 않고 모르는 분야는 질문 칸으로 남긴다.
// 파일 시스템은 쓰지 않는다(입력은 텍스트). 편집 기록·단계 스냅숏·장식 생성기 manifest 를 모으는 일은
// editor/tools/release-check.ts 가 한다.
import { AdofaiDoc } from './doc.ts';
import { floorTimes, eventTime, durationSec, secToBeat, timeToFloor } from './timing.ts';
import type { FloorTimes } from './timing.ts';
import { modsFor, requiredMods } from './mods.ts';
import { isPacl2 } from './pacl2.ts';
import { refdict } from './validate.ts';
import { gameKnowsEvent, gameField } from './gameevents.ts';
import { unknownFields } from './edit.ts';
import { isVisualFx } from './audio.ts';
import { SAFETY } from './accents.ts';
import { rgba } from './track.ts';
import { canon } from './util.ts';

export const RELEASE_CHECK_VERSION = 1;
const r3 = (x: number) => Math.round(x * 1000) / 1000;
const r2 = (x: number) => Math.round(x * 100) / 100;

// ------------------------------------------------------------------ 공통: 레벨 읽기·시간 위치

export type Level = { doc: AdofaiDoc; ft: FloorTimes };
export function loadLevel(text: string): Level {
  const doc = new AdofaiDoc(text);
  return { doc, ft: floorTimes(doc.angleData, doc.settings, doc.actions) };
}
export type Where = { sec: number; beat: number; tile: number };
/** 편집기 초 → { 초, 박(레벨 기본 BPM, 박 0 = 타일 1), 그 순간 지나간 타일 } */
export function whereAt(ft: FloorTimes, sec: number): Where {
  return { sec: r3(sec), beat: r2(secToBeat(ft, sec)), tile: timeToFloor(ft, sec)[0] };
}
const bool = (v: any, dflt = true) => (v === undefined || v === null ? dflt : v === true || v === 'Enabled' || v === 'true');
const active = (a: any) => a && a.active !== false;
export const mmss = (sec: number) => { const s = Math.max(0, sec); return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`; };

// ------------------------------------------------------------------ 1) 순정 플레이

/** refdict(실제 레벨에서 모은 사전)에 없지만 순정 게임이 아는 이벤트인지 (게임 이벤트 목록 src/data/gameevents.json: Checkpoint·SetInputEvent·KillPlayer 등) */
export const vanillaExtra = (et: string): boolean => !refdict.events[et] && gameKnowsEvent(et);
export const DECO_TYPES = new Set(['AddDecoration', 'AddText', 'AddObject', 'AddParticle']);
/** PACL2 CustomLevelEventType 번호 시작 (레벨 파일에는 보통 이름으로 저장되지만 숫자로 남은 경우도 잡는다) */
export const PACL2_ID_MIN = 33333333;

export type VanillaKind = 'requiredMods' | 'pacl2Event' | 'modEvent' | 'unknownEvent' | 'unknownDeco' | 'unknownField';
export type VanillaFinding = { level: 'risk' | 'warn'; kind: VanillaKind; what: string; count: number; floors: number[]; message: string };
export type VanillaResult = { verdict: 'ok' | 'risk'; label: string; findings: VanillaFinding[]; requiredMods: string[] };

export function vanillaCheck(doc: AdofaiDoc): VanillaResult {
  const F = new Map<string, VanillaFinding>();
  const add = (level: VanillaFinding['level'], kind: VanillaKind, what: string, floor: number, message: string) => {
    const k = kind + '|' + what;
    let f = F.get(k);
    if (!f) F.set(k, f = { level, kind, what, count: 0, floors: [], message });
    f.count++; if (f.floors.length < 5 && !f.floors.includes(floor)) f.floors.push(floor);
  };
  const req = requiredMods(doc.settings);
  for (const it of doc.actions) {
    const a = it.obj, et = a?.eventType, fl = a?.floor | 0;
    if (typeof et === 'number' || (typeof et === 'string' && /^\d+$/.test(et))) {
      const n = Number(et);
      if (n >= PACL2_ID_MIN) add('risk', 'pacl2Event', String(et), fl, `PACL2 커스텀 이벤트 번호 ${et} (모드 없이는 동작하지 않음)`);
      else add('risk', 'unknownEvent', String(et), fl, `숫자 eventType ${et}: 모드 이벤트일 수 있음`);
      continue;
    }
    if (typeof et !== 'string') { add('risk', 'unknownEvent', String(et), fl, 'eventType 이 없거나 문자열이 아님'); continue; }
    if (isPacl2(et)) { add('risk', 'pacl2Event', et, fl, `PACL2 커스텀 이벤트 ${et} (PACL2 모드가 있어야 동작)`); continue; }
    const mods = modsFor(et);
    if (mods.length) { add('risk', 'modEvent', et, fl, `${mods.join('/')} 모드 이벤트 ${et}`); continue; }
    if (!refdict.events[et] && !vanillaExtra(et)) { add('risk', 'unknownEvent', et, fl, `모르는 이벤트 종류 ${et}: 모드 이벤트이거나 더 새 게임 버전의 이벤트일 수 있음`); continue; }
    if (refdict.events[et]) for (const u of unknownFields(a).filter((u) => !gameField(et, u.key))) add('warn', 'unknownField', `${et}.${u.key}`, fl, `${et} 에 순정 레벨에서 본 적 없는 필드 ${u.key}${u.guess ? ` (오타? ${u.guess})` : ''}: 게임은 보통 무시하지만 모드 전용 필드일 수 있음`);
  }
  for (const it of doc.decorations) {
    const a = it.obj, et = a?.eventType, fl = a?.floor | 0;
    if (typeof et !== 'string' || (!DECO_TYPES.has(et) && !refdict.events[et])) { add('risk', 'unknownDeco', String(et), fl, `모르는 장식 종류 ${et}`); continue; }
    for (const u of unknownFields(a)) add('warn', 'unknownField', `${et}.${u.key}`, fl, `장식 ${et} 에 순정 레벨에서 본 적 없는 필드 ${u.key}`);
  }
  const findings = [...F.values()];
  if (req.length) findings.unshift({ level: 'risk', kind: 'requiredMods', what: req.join(', '), count: req.length, floors: [], message: `settings.requiredMods = [${req.join(', ')}]: 게임이 이 모드를 요구한다고 표시함` });
  const order: Record<string, number> = { risk: 0, warn: 1 };
  findings.sort((a, b) => order[a.level] - order[b.level] || b.count - a.count);
  const risk = findings.some((f) => f.level === 'risk');
  return {
    verdict: risk ? 'risk' : 'ok',
    label: risk ? '숨김 처리 위험 — 모드 없이는 제대로 플레이할 수 없는 요소가 있음' : '순정 OK — 정적 검사로는 모드가 필요한 요소가 없음',
    findings, requiredMods: req,
  };
}

// ------------------------------------------------------------------ 2) 광과민성

/** 임계값. 모두 휴리스틱이다 — 화면 실제 휘도를 재지 않고 이벤트 값으로 밝기 변화를 어림한다. */
export const PHOTO = {
  /** 세는 창 길이(초) */
  windowSec: 1,
  /** 이 간격(초) 안에 몰린 변화는 화면 한 번의 변화로 묶는다(같은 타일에 Flash·Bloom·필터가 겹치는 경우) */
  mergeSec: 1 / 30,
  /** WCAG 2.3.1: 1초에 세 번 넘게 깜빡이면 안 됨. accents.ts SAFETY.maxFlashPerSec 와 같은 값 */
  maxFlashesPerSec: SAFETY.maxFlashPerSec,
  /** 이 크기(0..1, 화면 밝기 비율 어림) 이상 변화만 섬광으로 센다. WCAG 의 "상대 휘도 10%" 근사 */
  minDelta: 0.1,
  /** 이 불투명도 이상 Flash 를 섬광 후보로 본다 (SAFETY.flashCountMin 과 같은 값) */
  flashMinOpacity: SAFETY.flashCountMin,
  /** Flash 가 이 시간(초) 안에 끝 불투명도로 돌아가면 "급변"(그보다 길면 서서히 바뀌는 페이드) */
  quickSec: 0.5,
  /** Flash 면(plane)별 가중치: Background 는 트랙·장식 뒤라 조금 덜 보임 */
  planeWeight: { Foreground: 1, Background: 0.8 } as Record<string, number>,
  /** "큰" 변화(지속 경고용) */
  bigDelta: 0.5,
  /** 빨강 섬광: R/(R+G+B) 가 이 이상인 색(WCAG 의 saturated red 근사) */
  redRatio: 0.8,
  /** 빨강 섬광은 이 크기 이상만 센다 */
  redMinDelta: 0.2,
  /** Bloom 세기 변화가 이 시간(초) 이하로 일어나면 급변 */
  bloomStepSec: 0.2,
  /** 배경 이미지가 바뀔 때의 밝기 변화 어림(이미지를 보지 않으므로 고정값) */
  bgImageDelta: 0.3,
  /** 1초 창 섬광 수가 이 값이면 "주의"(WCAG 경계값 3 은 허용이지만 여유가 없음) */
  cautionPerSec: SAFETY.maxFlashPerSec,
  /** 큰 변화가 1초에 이 수 이상인 창이 sustainSec 초 넘게 이어지면 "주의" */
  sustainPerSec: 2, sustainSec: 3,
  /** 같은 필터를 1초 안에 이 횟수 이상 켜고 끄면 "빠른 토글"로 따로 적는다 */
  fastTogglesPerSec: 4,
} as const;
export type PhotoThresholds = typeof PHOTO;

/** 켜고 끌 때 화면 밝기를 크게 바꾸는 필터와 변화 어림(0..1). 이름은 SetFilter 와 SetFilterAdvanced(CameraFilterPack_) 둘 다 */
export const FILTER_LUMA: Record<string, number> = {
  Invert: 0.8, CameraFilterPack_Color_Invert: 0.8,
  CameraFilterPack_Drawing_Manga_Flash_Color: 0.6, CameraFilterPack_Colors_Brightness: 0.4,
  Neon: 0.5, CameraFilterPack_Edge_Neon: 0.5, EdgeBlackLine: 0.4, CameraFilterPack_Edge_Sobel: 0.5, CameraFilterPack_Edge_Edge_filter: 0.4,
  Contrast: 0.3, CameraFilterPack_Color_Contrast: 0.3, CameraFilterPack_Color_BrightContrastSaturation: 0.3,
  CameraFilterPack_Glow_Glow: 0.3, CameraFilterPack_Glow_Glow_Color: 0.3, CameraFilterPack_Vision_Aura: 0.2,
  Posterize: 0.15, CameraFilterPack_TV_Posterize: 0.15, CameraFilterPack_Colors_BleachBypass: 0.15,
  Grayscale: 0.05, Sepia: 0.05,
};
/** 켜져 있는 동안 스스로 깜빡이거나 번쩍일 수 있는 필터. strong 은 그 자체로 "주의" */
export const FLICKER_FILTERS: Record<string, 'strong' | 'weak'> = {
  CameraFilterPack_FX_Psycho: 'strong', CameraFilterPack_Color_Switching: 'strong', CameraFilterPack_Drawing_Manga_Flash_Color: 'strong',
  Static: 'weak', Glitch: 'weak', VHS: 'weak', EightiesTV: 'weak', FiftiesTV: 'weak', Compression: 'weak',
  CameraFilterPack_FX_Glitch1: 'weak', CameraFilterPack_FX_Glitch2: 'weak', CameraFilterPack_FX_Glitch3: 'weak', CameraFilterPack_Glitch_Mozaic: 'weak',
  CameraFilterPack_Noise_TV: 'weak', CameraFilterPack_Noise_TV_2: 'weak', CameraFilterPack_Noise_TV_3: 'weak',
  CameraFilterPack_TV_Old_Movie: 'weak', CameraFilterPack_TV_Old_Movie_2: 'weak', CameraFilterPack_TV_VHS_Rewind: 'weak',
  CameraFilterPack_VHS_Tracking: 'weak', CameraFilterPack_Real_VHS: 'weak', CameraFilterPack_TV_Artefact: 'weak', CameraFilterPack_TV_Distorted: 'weak',
  CameraFilterPack_Vision_Plasma: 'weak', CameraFilterPack_FX_Plasma: 'weak',
};

/** 상대 휘도(sRGB, 0..1) */
export function luminance(hex: any): number {
  const [r, g, b] = rgba(hex, [255, 255, 255, 1]);
  const lin = (c: number) => { const s = c / 255; return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4); };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}
/** WCAG 의 saturated red 근사: R/(R+G+B) ≥ redRatio */
export function isRed(hex: any, th: PhotoThresholds = PHOTO): boolean {
  const [r, g, b] = rgba(hex, [255, 255, 255, 1]);
  return r >= 128 && r / Math.max(1, r + g + b) >= th.redRatio;
}
/** Flash 색이 밝기에 주는 무게: 흰색 1, 검정 0.35 (검정 섬광도 밝은 화면을 어둡게 하니 0 이 아님) */
export const flashContrast = (hex: any) => 0.35 + 0.65 * luminance(hex);
/** Bloom 이 화면을 밝히는 정도 어림: intensity/100 × (1 − threshold/100), 0..1 */
export const bloomLuma = (on: boolean, intensity: number, threshold: number) => (on ? Math.max(0, Math.min(1, intensity / 100 * (1 - threshold / 100))) : 0);

export type ChangeKind = 'flash' | 'filter' | 'bloom' | 'bg' | 'bgImage';
/** 밝기 변화 하나. w = 섬광 단위(되돌아오는 펄스 1, 한 방향 단계 0.5 — 켜고 끄기 두 번이 섬광 하나) */
export type Change = { sec: number; mag: number; w: number; red: boolean; kind: ChangeKind; what: string; floor: number };
export type FlickerSpan = { filter: string; strength: 'strong' | 'weak'; fromSec: number; toSec: number; floor: number };

/** RepeatEvents 를 풀어 시각이 붙은 이벤트 목록 (state.ts LevelState 와 같은 규칙, 필요한 종류만) */
export function timedEvents(L: Level, types: Set<string>): { a: any; t: number; d: number }[] {
  const { doc, ft } = L;
  const rep = new Map<number, Map<string, any>>();
  for (const it of doc.actions) {
    const a = it.obj; if (a?.eventType !== 'RepeatEvents' || !active(a)) continue;
    const f = a.floor | 0; if (!rep.has(f)) rep.set(f, new Map());
    for (const tag of String(a.tag || '').split(' ')) if (tag) rep.get(f)!.set(tag, a);
  }
  const out: { a: any; t: number; d: number; i: number }[] = [];
  let i = 0;
  for (const it of doc.actions) {
    const a = it.obj;
    if (!types.has(a?.eventType) || !active(a)) continue;
    const t = eventTime(ft, a), d = durationSec(ft, a);
    out.push({ a, t, d, i: i++ });
    const R = rep.get(a.floor | 0);
    if (!R || !a.eventTag) continue;
    const r = String(a.eventTag).split(' ').map((k) => R.get(k)).find(Boolean);
    if (!r) continue;
    if ((r.repeatType || 'Beat') === 'Beat' && +r.interval > 0) {
      const spb = 60 / ft.bpm[Math.max(0, Math.min(ft.n - 1, a.floor | 0))];
      for (let k = 1; k <= (r.repetitions | 0); k++) out.push({ a, t: t + k * +r.interval * spb, d, i: i++ });
    } else {
      const gap = Math.max(1, r.gapLength | 0);
      for (let k = 1; k <= (r.floorCount | 0); k++) {
        const f = (a.floor | 0) + k * gap; if (f >= ft.n) break;
        const b = { ...a, floor: f };
        out.push({ a: b, t: eventTime(ft, b), d: durationSec(ft, b), i: i++ });
      }
    }
  }
  return out.sort((p, q) => p.t - q.t || p.i - q.i);
}

const PHOTO_TYPES = new Set(['Flash', 'SetFilter', 'SetFilterAdvanced', 'Bloom', 'CustomBackground']);

/** 레벨의 밝기 변화와 깜빡임 필터 구간을 시간순으로 모은다 */
export function photoChanges(L: Level, th: PhotoThresholds = PHOTO): { changes: Change[]; flickers: FlickerSpan[]; endSec: number } {
  const { doc, ft } = L, st = doc.settings || {};
  const endSec = ft.t[Math.max(0, ft.n - 1)];
  const changes: Change[] = [];
  // 타일 0 의 각도 0 이벤트는 레벨을 열 때의 시작 상태다(보이는 변화가 아님): 상태만 바꾸고 세지 않는다
  const t0 = ft.t[0] + 1e-6;
  const push = (c: Change) => { if (c.mag > 1e-6 && c.sec > t0) changes.push({ ...c, sec: r3(c.sec), mag: r3(c.mag) }); };
  // Flash: 면마다 지금 불투명도(직전 Flash 의 페이드를 선형으로 어림)
  const flashPrev: Record<string, { t: number; d: number; s: number; e: number } | null> = { Foreground: null, Background: null };
  const flashAt = (plane: string, t: number) => {
    const p = flashPrev[plane]; if (!p) return 0;
    if (t >= p.t + p.d || p.d <= 0) return p.e;
    return p.s + (p.e - p.s) * ((t - p.t) / p.d);
  };
  // 필터: 이름(SetFilterAdvanced 는 'adv:' 접두, 뒤 면 '@bg') → 켜짐·세기
  const filt = new Map<string, { on: boolean; k: number; since: number; floor: number }>();
  const flickers: FlickerSpan[] = [];
  const baseName = (key: string) => key.replace(/^adv:/, '').replace(/@bg$/, '');
  const setFilter = (key: string, on: boolean, k: number, t: number, floor: number) => {
    const cur = filt.get(key), was = cur?.on ?? false, wasK = cur?.on ? cur.k : 0;
    const name = baseName(key), luma = FILTER_LUMA[name] ?? 0;
    if (was !== on || (on && Math.abs(k - wasK) > 0.5)) {
      const mag = luma * Math.abs((on ? k : 0) - (was ? wasK : 0));
      push({ sec: t, mag, w: 0.5, red: false, kind: 'filter', what: `${name} ${on ? '켬' : '끔'}`, floor });
    }
    const fl = FLICKER_FILTERS[name];
    if (fl && was && !on && cur) flickers.push({ filter: name, strength: fl, fromSec: r3(cur.since), toSec: r3(t), floor: cur.floor });
    filt.set(key, { on, k: on ? k : 0, since: was && on && cur ? cur.since : t, floor: was && on && cur ? cur.floor : floor });
  };
  let bloom = { on: false, i: 100, th: 50 };
  let bgColor = String(st.backgroundColor || '000000'), bgImage = String(st.bgImage || ''), bgImgColor = String(st.bgImageColor || 'ffffff');
  for (const { a, t, d } of timedEvents(L, PHOTO_TYPES)) {
    const fl = a.floor | 0;
    switch (a.eventType) {
      case 'Flash': {
        const plane = a.plane === 'Background' ? 'Background' : 'Foreground', pw = th.planeWeight[plane] ?? 1;
        const s = +(a.startOpacity ?? 100), e = +(a.endOpacity ?? 0), prev = flashAt(plane, t);
        const sc = a.startColor ?? 'ffffff', ec = a.endColor ?? sc;
        const up = Math.abs(s - prev), back = Math.abs(s - e);
        if (up >= th.flashMinOpacity) {
          push({ sec: t, mag: up / 100 * flashContrast(sc) * pw, w: back >= up / 2 ? 1 : 0.5, red: isRed(sc, th), kind: 'flash', what: `Flash ${plane === 'Background' ? 'BG ' : ''}${sc} ${s}→${e}%${prev >= 1 ? ` (직전 ${Math.round(prev)}%)` : ''}`, floor: fl });
        } else if (d <= th.quickSec && back >= th.flashMinOpacity) {
          push({ sec: t + d, mag: back / 100 * flashContrast(ec) * pw, w: 0.5, red: isRed(ec, th), kind: 'flash', what: `Flash 빠른 페이드 ${s}→${e}%`, floor: fl });
        }
        flashPrev[plane] = { t, d, s, e };
        break;
      }
      case 'SetFilter': {
        const name = String(a.filter ?? ''), on = bool(a.enabled), k = Math.max(0, Math.min(1, +(a.intensity ?? 100) / 100));
        if (bool(a.disableOthers, false)) for (const key of [...filt.keys()]) if (!key.startsWith('adv:') && key !== name && filt.get(key)!.on) setFilter(key, false, 0, t, fl);
        if (name) setFilter(name, on, on ? k : 0, t, fl);
        break;
      }
      case 'SetFilterAdvanced': {
        const key = 'adv:' + String(a.filter ?? '') + (a.plane === 'Background' ? '@bg' : ''), on = bool(a.enabled);
        if (bool(a.disableOthers, false)) for (const k2 of [...filt.keys()]) if (k2.startsWith('adv:') && k2 !== key && filt.get(k2)!.on) setFilter(k2, false, 0, t, fl);
        setFilter(key, on, on ? 1 : 0, t, fl);
        break;
      }
      case 'Bloom': {
        const nb = { on: bool(a.enabled), i: +(a.intensity ?? 100), th: +(a.threshold ?? 50) };
        const before = bloomLuma(bloom.on, bloom.i, bloom.th), after = bloomLuma(nb.on, nb.i, nb.th);
        const instant = nb.on !== bloom.on || d <= th.bloomStepSec;
        if (instant) push({ sec: t, mag: Math.abs(after - before), w: 0.5, red: false, kind: 'bloom', what: `Bloom ${nb.on ? `${nb.i}/${nb.th}` : '끔'}`, floor: fl });
        bloom = nb;
        break;
      }
      case 'CustomBackground': {
        const img = String(a.bgImage ?? bgImage), col = String(a.color ?? bgColor), icol = String(a.imageColor ?? bgImgColor);
        if (img !== bgImage) push({ sec: t, mag: th.bgImageDelta, w: 0.5, red: false, kind: 'bgImage', what: `배경 이미지 ${img || '(없음)'} (밝기 어림 고정값)`, floor: fl });
        else if (img) { const dl = Math.abs(luminance(icol) - luminance(bgImgColor)); push({ sec: t, mag: dl, w: 0.5, red: isRed(icol, th) && dl >= th.redMinDelta, kind: 'bg', what: `배경 이미지 색 ${bgImgColor}→${icol}`, floor: fl }); }
        else { const dl = Math.abs(luminance(col) - luminance(bgColor)); push({ sec: t, mag: dl, w: 0.5, red: isRed(col, th) && dl >= th.redMinDelta, kind: 'bg', what: `배경색 ${bgColor}→${col}`, floor: fl }); }
        bgImage = img; bgColor = col; bgImgColor = icol;
        break;
      }
    }
  }
  for (const [key, v] of filt) { const name = baseName(key), fl = FLICKER_FILTERS[name]; if (fl && v.on) flickers.push({ filter: name, strength: fl, fromSec: r3(v.since), toSec: r3(endSec), floor: v.floor }); }
  changes.sort((p, q) => p.sec - q.sec);
  flickers.sort((p, q) => p.fromSec - q.fromSec);
  return { changes, flickers, endSec };
}

export type WindowCount = { fromSec: number; flashes: number; red: number; big: number; kinds: string[] };
/** 섬광으로 세는 변화인가 (크기 minDelta 이상) */
export const counts = (c: Change, th: PhotoThresholds = PHOTO) => c.mag >= th.minDelta;
/** mergeSec 안에 몰린 변화를 하나로: 크기 = 가장 큰 것(최대 1), 섬광 단위 = 가장 큰 것, 빨강 = 하나라도 */
export function mergeChanges(changes: Change[], th: PhotoThresholds = PHOTO): Change[] {
  const cs = [...changes].sort((p, q) => p.sec - q.sec), out: Change[] = [];
  for (const c of cs) {
    const g = out[out.length - 1];
    if (g && c.sec - g.sec < th.mergeSec - 1e-9) {
      if (c.mag > g.mag) { g.what = c.what; g.floor = c.floor; }
      g.mag = Math.min(1, Math.max(g.mag, c.mag)); g.w = Math.max(g.w, c.w); g.red = g.red || c.red;
      if (!g.kind.split('+').includes(c.kind)) g.kind = (g.kind + '+' + c.kind) as ChangeKind;
    } else out.push({ ...c });
  }
  return out;
}
/** 변화마다 그 시각에서 시작하는 [t, t + windowSec) 창의 섬광 수 (섬광 단위 합), 빨강, 큰 변화. 몰린 변화는 먼저 묶는다 */
export function flashWindows(changes: Change[], th: PhotoThresholds = PHOTO): WindowCount[] {
  const cs = mergeChanges(changes.filter((c) => counts(c, th)), th);
  const out: WindowCount[] = [];
  for (let i = 0, j = 0; i < cs.length; i++) {
    if (j < i) j = i;
    while (j < cs.length && cs[j].sec < cs[i].sec + th.windowSec - 1e-9) j++;
    let f = 0, red = 0, big = 0; const kinds = new Set<string>();
    for (let k = i; k < j; k++) { f += cs[k].w; if (cs[k].red && cs[k].mag >= th.redMinDelta) red += cs[k].w; if (cs[k].mag >= th.bigDelta) big += cs[k].w; for (const kk of cs[k].kind.split('+')) kinds.add(kk); }
    out.push({ fromSec: cs[i].sec, flashes: f, red, big, kinds: [...kinds] });
  }
  return out;
}

export type PhotoGrade = 'none' | 'low' | 'mid' | 'high';
export const GRADE_KO: Record<PhotoGrade, string> = { none: '없음', low: '낮음', mid: '주의', high: '위험' };
const GRADE_N: Record<PhotoGrade, number> = { none: 0, low: 1, mid: 2, high: 3 };
export const maxGrade = (a: PhotoGrade, b: PhotoGrade): PhotoGrade => (GRADE_N[a] >= GRADE_N[b] ? a : b);

/** 창 하나의 등급: 초당 3회 초과(일반·빨강) = 위험, 정확히 3회 = 주의, 그 밖은 낮음 */
export function gradeWindow(w: WindowCount, th: PhotoThresholds = PHOTO): PhotoGrade {
  if (w.flashes > th.maxFlashesPerSec || w.red > th.maxFlashesPerSec) return 'high';
  if (w.flashes >= th.cautionPerSec || w.red >= 2) return 'mid';
  return w.flashes > 0 ? 'low' : 'none';
}

export type PhotoSegment = { grade: PhotoGrade; from: Where; to: Where; maxPerSec: number; maxRedPerSec: number; changes: number; kinds: string[]; reason: string; examples: string[] };
export type PhotoResult = {
  grade: PhotoGrade; gradeLabel: string; warnRecommended: boolean;
  stats: { changes: number; counted: number; transitions: number; maxPerSec: number; maxRedPerSec: number; redChanges: number; byKind: Record<string, number> };
  segments: PhotoSegment[]; flickers: (FlickerSpan & { from: Where; to: Where })[];
  seizureWarningSetting: boolean | null;
  reasons: string[];
  warning: { ko: string; en: string } | null;
  thresholds: PhotoThresholds; heuristic: string;
};

export const PHOTO_HEURISTIC = '휴리스틱: WCAG 2.3.1(초당 3회 넘는 섬광 금지)과 빨강 섬광 기준을 참고해 이벤트 값으로 밝기 변화를 어림한 것이다. 실제 화면 휘도·면적을 재지 않으며(장식·배경 이미지·필터 겹침·PACL2 실행 이벤트·조건부 이벤트는 반영 안 됨), 의료적 판정이 아니다. 게임 화면으로 확인할 것.';

/** 광과민성 검사: 위험 구간(초·박·타일)과 등급, 경고 문구 초안 */
export function photoCheck(L: Level, th: PhotoThresholds = PHOTO): PhotoResult {
  const { ft, doc } = L;
  const { changes, flickers } = photoChanges(L, th);
  const wins = flashWindows(changes, th);
  const cs = mergeChanges(changes.filter((c) => counts(c, th)), th);
  // 위험·주의 창을 이어 붙여 구간으로
  type Acc = { grade: PhotoGrade; a: number; b: number; max: number; red: number; kinds: Set<string>; reasons: Set<string> };
  const segs: Acc[] = [];
  const addSeg = (grade: PhotoGrade, a: number, b: number, w: WindowCount | null, reason: string) => {
    const last = segs[segs.length - 1];
    if (last && a <= last.b + 1e-9) {
      last.b = Math.max(last.b, b); last.grade = maxGrade(last.grade, grade); last.reasons.add(reason);
      if (w) { last.max = Math.max(last.max, w.flashes); last.red = Math.max(last.red, w.red); w.kinds.forEach((k) => last.kinds.add(k)); }
    } else segs.push({ grade, a, b, max: w?.flashes ?? 0, red: w?.red ?? 0, kinds: new Set(w?.kinds ?? []), reasons: new Set([reason]) });
  };
  // (1) 창별 등급
  const ev: { a: number; b: number; g: PhotoGrade; w: WindowCount | null; reason: string }[] = [];
  for (const w of wins) {
    const g = gradeWindow(w, th);
    if (g === 'high') ev.push({ a: w.fromSec, b: w.fromSec + th.windowSec, g, w, reason: w.red > th.maxFlashesPerSec ? `빨강 섬광 초당 ${r2(w.red)}회` : `초당 섬광 ${r2(w.flashes)}회 (> ${th.maxFlashesPerSec})` });
    else if (g === 'mid') ev.push({ a: w.fromSec, b: w.fromSec + th.windowSec, g, w, reason: w.red >= 2 ? `빨강 섬광 초당 ${r2(w.red)}회` : `초당 섬광 ${r2(w.flashes)}회 (경계값)` });
  }
  // (2) 큰 변화가 초당 sustainPerSec 회 이상인 창이 sustainSec 넘게 이어짐
  const busy = wins.filter((w) => w.big >= th.sustainPerSec);
  for (let i = 0; i < busy.length;) {
    let j = i; while (j + 1 < busy.length && busy[j + 1].fromSec <= busy[j].fromSec + th.windowSec) j++;
    const a = busy[i].fromSec, b = busy[j].fromSec + th.windowSec;
    if (b - a >= th.sustainSec) for (let k = i; k <= j; k++) ev.push({ a: busy[k].fromSec, b: busy[k].fromSec + th.windowSec, g: 'mid', w: busy[k], reason: `큰 밝기 변화가 초당 ${th.sustainPerSec}회 이상 ${r2(b - a)}초 이어짐` });
    i = j + 1;
  }
  // (3) 강한 자체 깜빡임 필터
  for (const f of flickers) if (f.strength === 'strong') ev.push({ a: f.fromSec, b: f.toSec, g: 'mid', w: null, reason: `깜빡임 필터 ${f.filter} 켜짐` });
  ev.sort((p, q) => p.a - q.a);
  for (const e of ev) addSeg(e.g, e.a, e.b, e.w, e.reason);
  const segments: PhotoSegment[] = segs.map((s) => {
    const inside = cs.filter((c) => c.sec >= s.a - 1e-9 && c.sec < s.b);
    return {
      grade: s.grade, from: whereAt(ft, s.a), to: whereAt(ft, s.b), maxPerSec: r2(s.max), maxRedPerSec: r2(s.red), changes: inside.length,
      kinds: [...new Set([...s.kinds, ...inside.flatMap((c) => c.kind.split('+'))])], reason: [...s.reasons].slice(0, 3).join(' · '),
      examples: [...new Set(inside.map((c) => c.what))].slice(0, 4),
    };
  });
  const maxPer = wins.reduce((m, w) => Math.max(m, w.flashes), 0), maxRed = wins.reduce((m, w) => Math.max(m, w.red), 0);
  let grade: PhotoGrade = cs.length ? 'low' : 'none';
  for (const s of segments) grade = maxGrade(grade, s.grade);
  if (flickers.length) grade = maxGrade(grade, 'low');
  const byKind: Record<string, number> = {};
  for (const c of changes) if (counts(c, th)) byKind[c.kind] = (byKind[c.kind] || 0) + 1;
  const sw = doc.settings?.seizureWarning;
  const seizureWarningSetting = sw === undefined ? null : bool(sw, false);
  const warnRecommended = GRADE_N[grade] >= GRADE_N.mid;
  const reasons: string[] = [];
  if (!cs.length) reasons.push('섬광으로 셀 만한 밝기 변화가 없음');
  else reasons.push(`섬광으로 센 밝기 변화 ${changes.filter((c) => counts(c, th)).length}개(같은 순간끼리 묶으면 ${cs.length}번), 1초 창 최대 ${r2(maxPer)}회 (기준: ${th.maxFlashesPerSec}회 초과면 위험)`);
  if (maxRed > 0) reasons.push(`빨강 섬광 1초 창 최대 ${r2(maxRed)}회`);
  if (flickers.length) reasons.push(`자체 깜빡임 필터 ${[...new Set(flickers.map((f) => f.filter))].join(', ')} (실제 깜빡임 빈도는 게임 화면으로 확인)`);
  if (warnRecommended && seizureWarningSetting === false) reasons.push('settings.seizureWarning 이 꺼져 있음: 게임 안 광과민 경고도 켜는 것을 권장(vfx settings, 작업 사본에서)');
  return {
    grade, gradeLabel: GRADE_KO[grade], warnRecommended,
    stats: { changes: changes.length, counted: changes.filter((c) => counts(c, th)).length, transitions: cs.length, maxPerSec: r2(maxPer), maxRedPerSec: r2(maxRed), redChanges: cs.filter((c) => c.red).length, byKind },
    segments, flickers: flickers.map((f) => ({ ...f, from: whereAt(ft, f.fromSec), to: whereAt(ft, f.toSec) })),
    seizureWarningSetting, reasons, warning: warningText(grade, segments), thresholds: th, heuristic: PHOTO_HEURISTIC,
  };
}

/** 설명란에 붙일 경고 문구 초안 (없음이면 null). 구간 시각은 곡 시간 어림(편집기 초 ≈ 곡 재생 시각, pitch 100 기준) */
export function warningText(grade: PhotoGrade, segments: PhotoSegment[] = []): { ko: string; en: string } | null {
  if (grade === 'none') return null;
  const main = segments.filter((s) => s.grade === 'high' || s.grade === 'mid').slice(0, 4).map((s) => `${mmss(s.from.sec)}–${mmss(s.to.sec)}`);
  const whenKo = main.length ? ` (주요 구간: ${main.join(', ')}${segments.length > 4 ? ' 외' : ''})` : '';
  const whenEn = main.length ? ` (mainly around ${main.join(', ')}${segments.length > 4 ? ' and more' : ''})` : '';
  if (grade === 'high') return {
    ko: `⚠ 광과민성 발작 경고: 이 레벨에는 빠르게 깜빡이는 섬광과 화면 밝기 급변이 있습니다${whenKo}. 광과민성 뇌전증이 있거나 빛에 민감한 분은 플레이를 삼가 주세요. 플레이 중 어지러움·시야 이상·경련이 느껴지면 즉시 멈추세요.`,
    en: `⚠ Photosensitivity / seizure warning: This level contains rapidly flashing lights and sudden changes in screen brightness${whenEn}. If you have photosensitive epilepsy or are sensitive to light, please do not play. Stop immediately if you feel dizzy, notice vision changes, or experience twitching.`,
  };
  if (grade === 'mid') return {
    ko: `⚠ 광과민성 주의: 이 레벨에는 깜빡이는 섬광과 화면 밝기 급변이 있습니다${whenKo}. 빛에 민감한 분은 주의해 주세요.`,
    en: `⚠ Photosensitivity notice: This level contains flashing lights and sudden brightness changes${whenEn}. Players sensitive to light should take care.`,
  };
  return {
    ko: '(선택) 이 레벨에는 약한 깜빡임·밝기 변화 효과가 있습니다.',
    en: '(Optional) This level contains mild flashing / brightness-change effects.',
  };
}

// ------------------------------------------------------------------ 3) AI 사용 표시

export type By = 'tool' | 'outside' | 'unknown';
export const BY_KO: Record<By, string> = { tool: '도구(vfx 편집 기록)', outside: '바깥 편집(사람 추정)', unknown: '알 수 없음' };
/** 원본 → 현재 사이 한 걸음. before/after 는 레벨 텍스트(null = 레벨 없음, vfx new 처럼 도구가 새로 만든 경우) */
export type Transition = { by: By; before: string | null; after: string; cmd?: string; time?: string; what?: string };
export type StageSnap = { name: string; text: string };
export type AiInput = {
  final: string;
  original?: string | null;
  originalSource?: string;
  transitions?: Transition[];
  /** 편집 기록을 이을 때 생긴 빈틈 등 */
  historyNotes?: string[];
  stages?: StageSnap[];
  /** editor/tools/deco-gen.ts 가 만든 이미지(레벨 폴더 기준 경로) */
  decoGenImages?: string[];
  /** 레벨 폴더에 plan.json·interview-log.md 등 사람이 정한 설계 흔적이 있는가 */
  humanDesign?: string[];
};

export type Field = 'effects' | 'decorations' | 'images' | 'code' | 'chart' | 'music';
export const FIELDS: Field[] = ['effects', 'decorations', 'images', 'code', 'chart', 'music'];
export const FIELD_NAME: Record<Field, { ko: string; en: string }> = {
  effects: { ko: '이펙트', en: 'Effects (VFX)' },
  decorations: { ko: '장식 배치', en: 'Decoration placement' },
  images: { ko: '그림·장식 이미지', en: 'Art / decoration images' },
  code: { ko: '코딩(PACL2 스크립트 등)', en: 'Coding (scripts)' },
  chart: { ko: '채보·트랙', en: 'Chart / track' },
  music: { ko: '음악', en: 'Music' },
};
export type AiLevel = 'none' | 'minor' | 'major' | 'na';
export const AI_TAG: Record<AiLevel, string> = { none: 'No AI', minor: 'Minor AI use', major: 'Major AI use', na: '해당 없음' };
export const AI_RULE = '7th Beat Games 창작물 규칙: Minor AI use = 참고만 했거나 크게 고쳐 사람 기여가 크거나 AI 비중 50% 미만, Major AI use = 그대로 또는 살짝 고쳐 썼거나 AI 비중 50% 이상. 분야별 사용 범위를 설명란에 밝히고 태그를 단다.';

const META_TYPES = new Set(['EditorComment', 'Bookmark']);
const CODE_TYPES = new Set(['Program', 'SetVariable', 'OperateVariable', 'CompareVariable', 'ExecuteEvent', 'FollowDecoration', 'OrbitDecoration', 'SetConditionalEvents']);
const CHART_TYPES = new Set(['SetSpeed', 'Twirl', 'Pause', 'Hold', 'MultiPlanet', 'FreeRoam', 'FreeRoamTwirl', 'FreeRoamRemove', 'FreeRoamWarning', 'AutoPlayTiles', 'Checkpoint',
  'SetHitsound', 'PlaySound', 'SetPlanetRotation', 'ScaleRadius', 'Hide', 'ScaleMargin', 'SetHoldSound', 'PositionTrack', 'KeyLimiter', 'JudgeLimiter', 'DetailedJudgement', 'SetInputEvent']);
/** 이벤트 하나가 어느 분야인가 (null = 세지 않음: 편집기 메모) */
export function fieldOf(obj: any, kind: 'act' | 'deco'): Field | null {
  if (kind === 'deco') return 'decorations';
  const et = String(obj?.eventType ?? '');
  if (META_TYPES.has(et)) return null;
  if (CODE_TYPES.has(et)) return 'code';
  if (CHART_TYPES.has(et)) return 'chart';
  if (et === 'RepeatEvents' || isVisualFx(et)) return 'effects';
  return 'effects';
}

type Bag = Map<string, number>;
type Parsed = { bag: Bag; field: Map<string, Field>; angles: string; settings: any; images: Set<string>; song: string };
function parse(text: string | null): Parsed {
  const bag: Bag = new Map(), field = new Map<string, Field>(), images = new Set<string>();
  if (text === null) return { bag, field, angles: '', settings: {}, images, song: '' };
  const doc = new AdofaiDoc(text);
  const put = (obj: any, kind: 'act' | 'deco') => {
    const f = fieldOf(obj, kind); if (!f) return;
    const k = kind + ':' + canon(obj);
    bag.set(k, (bag.get(k) || 0) + 1); field.set(k, f);
  };
  for (const it of doc.actions) put(it.obj, 'act');
  for (const it of doc.decorations) put(it.obj, 'deco');
  for (const img of levelImages(doc)) images.add(img);
  return { bag, field, angles: JSON.stringify(doc.angleData), settings: doc.settings, images, song: String(doc.settings?.songFilename ?? '') };
}
/** 레벨이 쓰는 이미지 파일 (장식 decorationImage, 배경 bgImage, MoveDecorations 교체 이미지) */
export function levelImages(doc: AdofaiDoc): string[] {
  const s = new Set<string>();
  const add = (v: any) => { if (typeof v === 'string' && v.trim()) s.add(v.trim().replace(/\\/g, '/')); };
  add(doc.settings?.bgImage); add(doc.settings?.previewImage); add(doc.settings?.previewIcon);
  for (const it of doc.decorations) add(it.obj?.decorationImage);
  for (const it of doc.actions) { const a = it.obj; if (a?.eventType === 'CustomBackground') add(a.bgImage); if (a?.eventType === 'MoveDecorations') add(a.decorationImage); }
  return [...s];
}
const diffBag = (a: Bag, b: Bag): Bag => { const out: Bag = new Map(); for (const [k, n] of b) { const d = n - (a.get(k) || 0); if (d > 0) out.set(k, d); } return out; };

export type FieldCount = { original: number; kept: number; added: Record<By, number>; removed: Record<By, number>; toolRemovedByOutside: number; final: number };
export type FieldAi = {
  field: Field; name: { ko: string; en: string };
  suggestion: AiLevel; tag: string; question: boolean; confidence: 'high' | 'mid' | 'low';
  aiShare: number | null; reasons: string[]; ask?: string;
  phrase: { ko: string; en: string };
  counts?: FieldCount;
};
export type StageStep = { from: string; to: string; added: Record<string, number>; removed: Record<string, number> };
export type AiResult = {
  fields: FieldAi[]; overall: { suggestion: AiLevel | null; tag: string; question: boolean; note: string };
  basis: { original: string | null; transitions: { by: By; cmd?: string; time?: string; what?: string; added: number; removed: number }[]; notes: string[] };
  stages: StageStep[];
  disclosure: { ko: string; en: string };
  rule: string; disclaimer: string;
};
export const AI_DISCLAIMER = '이 제안은 편집 기록과 파일 비교로 어림한 것이다. 바깥 편집이 사람 손인지, 쓰인 그림·음악이 AI 생성물인지는 도구가 알 수 없다. 최종 판단과 공개 문구는 사람이 정한다.';

const zero = (): Record<By, number> => ({ tool: 0, outside: 0, unknown: 0 });

/** 분야별 AI 사용 제안 */
export function aiUsage(inp: AiInput): AiResult {
  const fin = parse(inp.final);
  const hasOrig = inp.original !== undefined && inp.original !== null;
  const orig = hasOrig ? parse(inp.original!) : null;
  const notes = [...(inp.historyNotes || [])];
  // 원본에서 현재까지 걸음: 편집 기록이 없으면 원본 → 현재 한 걸음(누가 했는지 모름)
  let steps: Transition[] = inp.transitions?.length ? inp.transitions : hasOrig ? [{ by: 'unknown', before: inp.original!, after: inp.final, what: '편집 기록 없음: 원본과 현재를 바로 비교' }] : [];
  const parsed = new Map<string | null, Parsed>();
  const P = (t: string | null) => { if (t === inp.final) return fin; if (hasOrig && t === inp.original) return orig!; if (!parsed.has(t)) parsed.set(t, parse(t)); return parsed.get(t)!; };
  const base = orig ?? (steps.length ? P(steps[0].before) : null);
  const stepInfo = steps.map((s) => { const a = P(s.before), b = P(s.after); return { s, add: diffBag(a.bag, b.bag), rem: diffBag(b.bag, a.bag), a, b }; });
  const counts: Record<Field, FieldCount> = Object.fromEntries(FIELDS.map((f) => [f, { original: 0, kept: 0, added: zero(), removed: zero(), toolRemovedByOutside: 0, final: 0 }])) as any;
  const fieldOfKey = (k: string) => fin.field.get(k) ?? base?.field.get(k) ?? stepInfo.find((x) => x.a.field.has(k) || x.b.field.has(k))?.a.field.get(k) ?? stepInfo.find((x) => x.b.field.has(k))?.b.field.get(k) ?? 'effects';
  if (base) {
    for (const [k, n] of base.bag) counts[fieldOfKey(k)].original += n;
    for (const [k, n] of fin.bag) counts[fieldOfKey(k)].final += n;
    const keys = new Set([...base.bag.keys(), ...fin.bag.keys()]);
    for (const k of keys) {
      const o = base.bag.get(k) || 0, f = fin.bag.get(k) || 0, c = counts[fieldOfKey(k)];
      c.kept += Math.min(o, f);
      let need = f - o;   // 더해진 것: 마지막으로 그 키를 넣은 걸음부터 거슬러 배정
      for (let i = stepInfo.length - 1; i >= 0 && need > 0; i--) { const t = Math.min(need, stepInfo[i].add.get(k) || 0); if (t) { c.added[stepInfo[i].s.by] += t; need -= t; } }
      if (need > 0) c.added.unknown += need;
      let gone = o - f;   // 원본에서 빠진 것
      for (let i = stepInfo.length - 1; i >= 0 && gone > 0; i--) { const t = Math.min(gone, stepInfo[i].rem.get(k) || 0); if (t) { c.removed[stepInfo[i].s.by] += t; gone -= t; } }
      if (gone > 0) c.removed.unknown += gone;
    }
    // 도구가 넣은 이벤트를 바깥 편집이 지운 수 (사람이 고르거나 고친 흔적)
    const toolAdded: Bag = new Map();
    for (const x of stepInfo) {
      if (x.s.by === 'tool') for (const [k, n] of x.add) if (!(base.bag.get(k))) toolAdded.set(k, (toolAdded.get(k) || 0) + n);
      if (x.s.by === 'outside') for (const [k, n] of x.rem) { const t = Math.min(n, toolAdded.get(k) || 0); if (t) { counts[fieldOfKey(k)].toolRemovedByOutside += t; toolAdded.set(k, (toolAdded.get(k) || 0) - t); } }
    }
  } else {
    for (const [k, n] of fin.bag) { const c = counts[fieldOfKey(k)]; c.final += n; c.added.unknown += n; }
    notes.push('원본을 찾지 못함(_vfxedit_backup/<파일>·stages/00-* 없음, --original 도 없음): 무엇이 새로 들어갔는지 모름');
  }
  const designNote = inp.humanDesign?.length ? `사람이 정한 설계 흔적: ${inp.humanDesign.join(', ')} (방향·승인은 사람 몫)` : '';
  const fields: FieldAi[] = [];
  for (const f of FIELDS) {
    if (f === 'images') { fields.push(imageField(fin, base, inp.decoGenImages || [])); continue; }
    if (f === 'music') { fields.push(musicField(fin, base)); continue; }
    const cn = f === 'chart' ? chartNote(fin, base, stepInfo) : null;
    fields.push(eventField(f, counts[f], !!base, f === 'effects' || f === 'decorations' ? designNote : '', cn?.text ?? null, cn?.by ?? null));
  }
  const decided = fields.filter((x) => !x.question && x.suggestion !== 'na');
  const order: AiLevel[] = ['none', 'minor', 'major'];
  const top = decided.reduce<AiLevel | null>((m, x) => (m === null || order.indexOf(x.suggestion) > order.indexOf(m) ? x.suggestion : m), null);
  const q = fields.some((x) => x.question);
  const overall = {
    suggestion: top, tag: top ? AI_TAG[top] : '(질문 칸을 채운 뒤 결정)', question: q,
    note: q ? `정해진 분야 중 가장 높은 단계는 ${top ? AI_TAG[top] : '없음'}. 질문 칸(음악 등)을 사람이 채운 뒤 가장 높은 단계를 태그로 고르는 것을 제안.` : '분야 중 가장 높은 단계를 태그로 고르는 것을 제안.',
  };
  const stages: StageStep[] = [];
  const ss = inp.stages || [];
  for (let i = 1; i < ss.length; i++) {
    const a = parse(ss[i - 1].text), b = parse(ss[i].text);
    const add: Record<string, number> = {}, rem: Record<string, number> = {};
    for (const [k, n] of diffBag(a.bag, b.bag)) { const f = b.field.get(k)!; add[f] = (add[f] || 0) + n; }
    for (const [k, n] of diffBag(b.bag, a.bag)) { const f = a.field.get(k)!; rem[f] = (rem[f] || 0) + n; }
    stages.push({ from: ss[i - 1].name, to: ss[i].name, added: add, removed: rem });
  }
  return {
    fields, overall,
    basis: {
      original: inp.originalSource ?? (hasOrig ? '(주어진 원본)' : null),
      transitions: stepInfo.map((x) => ({ by: x.s.by, cmd: x.s.cmd, time: x.s.time, what: x.s.what, added: [...x.add.values()].reduce((s, n) => s + n, 0), removed: [...x.rem.values()].reduce((s, n) => s + n, 0) })),
      notes,
    },
    stages, disclosure: disclosureText(fields, overall), rule: AI_RULE, disclaimer: AI_DISCLAIMER,
  };
}

/** 타일 경로(angleData) 변화와 바꾼 쪽 (by = null: 같음) */
function chartNote(fin: Parsed, base: Parsed | null, steps: { s: Transition; a: Parsed; b: Parsed }[]): { text: string; by: By[] | null } | null {
  if (!base) return null;
  if (fin.angles === base.angles) return { text: '타일 경로(angleData)는 원본과 같음', by: null };
  const by = [...new Set(steps.filter((x) => x.a.angles !== x.b.angles).map((x) => x.s.by))];
  return { text: `타일 경로(angleData)가 ${base.angles === '' ? '새로 만들어짐' : '원본과 다름'} — 만든·바꾼 쪽: ${by.map((b) => BY_KO[b]).join(', ') || '알 수 없음'}`, by: by.length ? by : ['unknown'] };
}

const PH = {
  none: { ko: '사용하지 않음', en: 'not used' },
  q: { ko: '[사람이 선택: No AI / Minor AI use / Major AI use]', en: '[choose: No AI / Minor AI use / Major AI use]' },
};

/** 이벤트로 셀 수 있는 분야(이펙트·장식 배치·코딩·채보)의 제안. 50% 기준은 "새로 들어간 것" 중 도구 몫 */
export function eventField(f: Field, c: FieldCount, hasBase: boolean, designNote = '', extra: string | null = null, pathBy: By[] | null = null): FieldAi {
  const name = FIELD_NAME[f];
  const nAdd = c.added.tool + c.added.outside + c.added.unknown, nRem = c.removed.tool + c.removed.outside + c.removed.unknown;
  const reasons: string[] = [];
  if (hasBase) reasons.push(`원본 ${c.original}개 → 현재 ${c.final}개 (원본 그대로 ${c.kept}, 새로 들어감 ${nAdd}: 도구 ${c.added.tool} · 바깥 ${c.added.outside} · 모름 ${c.added.unknown}, 빠짐 ${nRem})`);
  else reasons.push(`현재 ${c.final}개, 원본이 없어 출처를 모름`);
  if (c.toolRemovedByOutside) reasons.push(`도구가 넣은 것 중 ${c.toolRemovedByOutside}개를 바깥 편집이 지우거나 고침`);
  if (extra) reasons.push(extra);
  if (designNote && c.added.tool) reasons.push(designNote);
  const mk = (suggestion: AiLevel, question: boolean, confidence: FieldAi['confidence'], aiShare: number | null, phrase: { ko: string; en: string }, ask?: string): FieldAi =>
    ({ field: f, name, suggestion, tag: question ? '(사람이 선택)' : AI_TAG[suggestion], question, confidence, aiShare, reasons, ask, phrase, counts: c });
  if (!hasBase && c.final === 0) return mk('na', false, 'high', null, { ko: '해당 없음', en: 'n/a' });
  if (!hasBase) return mk('none', true, 'low', null, PH.q, `${name.ko}: 원본이 없어 도구 몫을 셀 수 없습니다. AI(이 도구 포함)를 얼마나 썼는지 골라 주세요.`);
  // 채보: 타일 경로가 바뀌었으면 경로가 채보의 몸통이므로 바꾼 쪽으로 정한다
  if (pathBy) {
    if (pathBy.length === 1 && pathBy[0] === 'tool') return mk('major', false, 'high', 1, { ko: '타일 경로를 AI 도구로 만들거나 바꿈', en: 'track path generated or changed with AI tools' });
    if (pathBy.includes('tool') || pathBy.includes('unknown')) return mk('none', true, 'low', null, PH.q, `${name.ko}: 타일 경로를 바꾼 걸음에 도구·모름이 섞여 있습니다. 채보를 누가 만들었는지 골라 주세요.`);
  }
  if (nAdd === 0 && nRem === 0 && !pathBy) {
    if (c.final === 0) return mk('na', false, 'high', null, { ko: '해당 없음', en: 'n/a' });
    return mk('none', false, 'mid', 0, { ko: '원본 그대로(이 도구로 손대지 않음)', en: 'unchanged from the original (not touched with AI tools)' });
  }
  const known = c.added.tool + c.added.outside;
  if (c.added.unknown > known) return mk('none', true, 'low', null, PH.q, `${name.ko}: 새로 들어간 ${nAdd}개 중 ${c.added.unknown}개는 누가 넣었는지 기록이 없습니다(편집 기록 빈틈). 직접 골라 주세요.`);
  const share = known ? c.added.tool / known : 0;
  const humanWork = c.added.outside + c.toolRemovedByOutside;
  if (share === 0) return mk('none', false, c.added.unknown ? 'mid' : 'high', 0, { ko: '도구 사용 없음(바깥 편집만)', en: 'no AI tools used (manual edits only)' });
  if (share >= 0.5) {
    const heavy = humanWork >= c.added.tool * 0.5;
    if (heavy) reasons.push('사람이 크게 고쳤다면 Minor 로 볼 수도 있음(경계)');
    return mk('major', false, heavy ? 'low' : c.added.unknown ? 'mid' : 'high', Math.round(share * 100) / 100,
      { ko: `AI 도구로 넣은 것이 약 ${Math.round(share * 100)}%${humanWork ? ', 사람이 검수·일부 수정' : ', 사람이 검수'}`, en: `about ${Math.round(share * 100)}% placed with AI tools${humanWork ? ', reviewed and partly edited by hand' : ', reviewed by hand'}` });
  }
  return mk('minor', false, c.added.unknown ? 'mid' : 'high', Math.round(share * 100) / 100,
    { ko: `AI 도구로 넣은 것이 약 ${Math.round(share * 100)}%, 나머지는 사람이 직접`, en: `about ${Math.round(share * 100)}% placed with AI tools, the rest made by hand` });
}

function imageField(fin: Parsed, base: Parsed | null, gen: string[]): FieldAi {
  const name = FIELD_NAME.images, norm = (s: string) => s.replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();
  const genSet = new Set(gen.map(norm));
  const imgs = [...fin.images];
  const fromOrig = base ? imgs.filter((x) => base.images.has(x)) : [];
  const fresh = imgs.filter((x) => !fromOrig.includes(x));
  const tool = fresh.filter((x) => genSet.has(norm(x))), other = fresh.filter((x) => !genSet.has(norm(x)));
  const reasons = [`레벨이 쓰는 이미지 ${imgs.length}개: 원본에 있던 것 ${fromOrig.length} · 새로 쓰인 것 ${fresh.length} (장식 생성기 deco-gen ${tool.length} · 출처 모름 ${other.length})`];
  if (other.length) reasons.push(`출처 모름: ${other.slice(0, 6).join(', ')}${other.length > 6 ? ` 외 ${other.length - 6}개` : ''}`);
  if (tool.length) reasons.push('deco-gen 이미지는 AI 에이전트가 코드로 그린 도형이다(생성형 그림 모델은 아님). 그래도 사람이 그린 것이 아니므로 AI 사용으로 셈');
  const base0 = { field: 'images' as Field, name, reasons };
  if (!imgs.length) return { ...base0, suggestion: 'na', tag: AI_TAG.na, question: false, confidence: 'high', aiShare: null, phrase: { ko: '해당 없음', en: 'n/a' } };
  if (!base) return { ...base0, suggestion: 'none', tag: '(사람이 선택)', question: true, confidence: 'low', aiShare: null, phrase: PH.q, ask: '그림·장식 이미지: 원본이 없어 어떤 이미지가 새로 쓰였는지 모릅니다. 직접 골라 주세요.' };
  if (other.length) return { ...base0, suggestion: tool.length ? 'minor' : 'none', tag: '(사람이 선택)', question: true, confidence: 'low', aiShare: null, phrase: PH.q,
    ask: `그림·장식 이미지: 새로 쓰인 이미지 ${other.length}개의 출처(직접 그림 / AI 생성 / 남의 것)를 알려 주세요.` };
  if (!fresh.length) return { ...base0, suggestion: 'none', tag: AI_TAG.none, question: false, confidence: 'mid', aiShare: 0, phrase: { ko: '원본 이미지 그대로', en: 'original images only' } };
  const share = tool.length / imgs.length;
  const lvl: AiLevel = share >= 0.5 ? 'major' : 'minor';
  return { ...base0, suggestion: lvl, tag: AI_TAG[lvl], question: false, confidence: 'mid', aiShare: Math.round(share * 100) / 100,
    phrase: { ko: `장식 이미지 ${tool.length}개를 AI 도구(코드로 그린 도형)로 만듦`, en: `${tool.length} decoration image(s) generated with an AI tool (code-drawn shapes)` } };
}

function musicField(fin: Parsed, base: Parsed | null): FieldAi {
  const name = FIELD_NAME.music, reasons: string[] = [];
  if (!fin.song) reasons.push('songFilename 이 비어 있음(곡 없음)');
  else if (base && base.song === fin.song) reasons.push(`곡 파일(${fin.song})은 원본 그대로. 이 도구들은 음악을 만들거나 고치지 않음`);
  else if (base) reasons.push(`곡 파일이 원본(${base.song || '없음'})과 다름 → ${fin.song}`);
  else reasons.push(`곡 파일: ${fin.song}`);
  reasons.push('곡 자체가 AI로 만들어졌는지는 파일로 알 수 없음');
  if (!fin.song) return { field: 'music', name, suggestion: 'na', tag: AI_TAG.na, question: false, confidence: 'mid', aiShare: null, reasons, phrase: { ko: '해당 없음', en: 'n/a' } };
  return { field: 'music', name, suggestion: 'none', tag: '(사람이 선택)', question: true, confidence: 'low', aiShare: null, reasons, phrase: PH.q,
    ask: `음악: 곡(${fin.song})을 AI로 만들거나 고쳤나요? 사람이 만든 곡을 그대로 썼다면 No AI 입니다.` };
}

/** 설명란 공개 문구 초안 (한국어·영어). 질문 칸은 선택지 자리로 남긴다 */
export function disclosureText(fields: FieldAi[], overall: AiResult['overall']): { ko: string; en: string } {
  const shown = fields.filter((f) => f.suggestion !== 'na');
  const line = (f: FieldAi, lang: 'ko' | 'en') => {
    const tag = f.question ? PH.q[lang] : AI_TAG[f.suggestion];
    const ph = f.question ? '' : ` — ${f.phrase[lang]}`;
    return `- ${f.name[lang]}: ${tag}${ph}`;
  };
  const tagKo = overall.question ? '[질문 칸을 채운 뒤 가장 높은 단계]' : overall.tag, tagEn = overall.question ? '[highest level after filling the blanks]' : overall.tag;
  return {
    ko: ['AI 사용 공개 (7th Beat Games 창작물 규칙)', ...shown.map((f) => line(f, 'ko')), `태그: ${tagKo}`].join('\n'),
    en: ['AI usage disclosure (per 7th Beat Games UGC rules)', ...shown.map((f) => line(f, 'en')), `Tag: ${tagEn}`].join('\n'),
  };
}

// ------------------------------------------------------------------ 보고서

export type ReleaseReport = {
  version: number; level: string; generatedAt: string;
  song: { title: string; artist: string; bpm: number; floors: number; lengthSec: number };
  vanilla: VanillaResult; photo: PhotoResult; ai: AiResult;
};

export function releaseCheck(text: string, ai: Omit<AiInput, 'final'> = {}, opt: { level?: string; generatedAt?: string; thresholds?: PhotoThresholds } = {}): ReleaseReport {
  const L = loadLevel(text), st = L.doc.settings || {};
  const strip = (s: any) => String(s ?? '').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
  return {
    version: RELEASE_CHECK_VERSION, level: opt.level ?? '', generatedAt: opt.generatedAt ?? new Date().toISOString(),
    song: { title: strip(st.song), artist: strip(st.artist), bpm: +st.bpm || 0, floors: L.ft.n - 1, lengthSec: r3(L.ft.t[L.ft.n - 1] ?? 0) },
    vanilla: vanillaCheck(L.doc), photo: photoCheck(L, opt.thresholds ?? PHOTO), ai: aiUsage({ ...ai, final: text }),
  };
}

const esc = (s: string) => s.replace(/\|/g, '\\|').replace(/\n/g, ' ');
const at = (w: Where) => `${w.sec.toFixed(2)}초 · 박 ${w.beat} · 타일 ${w.tile}`;

/** 사람이 읽을 RELEASE-CHECK.md */
export function renderMarkdown(R: ReleaseReport): string {
  const o: string[] = [];
  const V = R.vanilla, P = R.photo, A = R.ai;
  o.push(`# 출시 전 검사 — ${R.song.title || R.level}`, '');
  o.push(`- 레벨: \`${R.level}\``, `- 곡: ${R.song.artist ? R.song.artist + ' — ' : ''}${R.song.title || '(settings.song 비어 있음)'} · BPM ${R.song.bpm} · 타일 ${R.song.floors} · 약 ${mmss(R.song.lengthSec)}`, `- 만든 시각: ${R.generatedAt} · 검사기 v${R.version} (레벨은 읽기만 함)`, '');
  o.push('> 이 보고서는 자동 검사 결과와 **제안**이다. 출시 여부·경고 문구·AI 공개 수준은 사람이 최종 판단한다.', '');
  o.push('## 요약', '', '| 항목 | 결과 |', '|---|---|');
  o.push(`| 순정 플레이 | ${V.verdict === 'ok' ? '✅ ' : '⛔ '}${esc(V.label)} |`);
  o.push(`| 광과민성 | ${P.grade === 'high' ? '⛔' : P.grade === 'mid' ? '⚠️' : P.grade === 'low' ? 'ℹ️' : '✅'} 등급 **${P.gradeLabel}** · 1초 최대 ${P.stats.maxPerSec}회 · 경고 ${P.warnRecommended ? '**달 것을 권장**' : P.grade === 'low' ? '선택' : '불필요(추정)'} |`);
  o.push(`| AI 사용 | 태그 제안 **${esc(A.overall.tag)}**${A.overall.question ? ' · 사람이 채울 질문 칸 있음' : ''} |`, '');

  o.push('## 1. 순정 플레이 검사', '', `**${V.label}**`, '');
  o.push('Steam 창작마당은 모드 없이 순정 게임에서 플레이할 수 없는 레벨을 숨김 처리한다(7th Beat Games 창작물 규칙).', '');
  if (!V.findings.length) o.push('- 근거: requiredMods 없음, PACL2·모드 이벤트 없음, 모르는 이벤트 종류 없음.');
  else {
    o.push('| 수준 | 종류 | 무엇 | 개수 | 타일(예) | 설명 |', '|---|---|---|---|---|---|');
    for (const f of V.findings.slice(0, 40)) o.push(`| ${f.level === 'risk' ? '위험' : '주의'} | ${f.kind} | \`${esc(f.what)}\` | ${f.count} | ${f.floors.join(', ')} | ${esc(f.message)} |`);
    if (V.findings.length > 40) o.push(`| … | | | | | 외 ${V.findings.length - 40}종 (JSON 참고) |`);
  }
  if (V.verdict === 'risk') o.push('', '- 대응: 창작마당에 공개하려면 위험 항목을 순정 이벤트로 바꾼 별도 판을 만들거나, 모드 전용 판임을 밝히고 숨김 처리를 감수한다. PACL2 이벤트는 작업 수칙상 지우지 않는다(사본에서 따로 판단).');
  o.push('- 한계: 정적 검사다. 순정 이벤트라도 새 게임 버전에만 있는 기능, 모드가 바꾸는 동작은 게임에서 확인해야 한다.', '');

  o.push('## 2. 광과민성 검사', '', `**등급: ${P.gradeLabel}**${P.warnRecommended ? ' — 설명란 경고를 달 것을 권장' : ''}`, '');
  for (const r of P.reasons) o.push(`- ${r}`);
  o.push(`- 변화 종류별(섬광으로 센 것): ${Object.entries(P.stats.byKind).map(([k, n]) => `${k} ${n}`).join(', ') || '없음'}`);
  o.push(`- settings.seizureWarning(게임 안 경고): ${P.seizureWarningSetting === null ? '항목 없음' : P.seizureWarningSetting ? '켜짐' : '꺼짐'}`, '');
  if (P.segments.length) {
    o.push('### 위험·주의 구간', '', '초 = 편집기 초(vfx show 와 같음), 박 = 레벨 기본 BPM(박 0 = 타일 1), 타일 = 그 순간 지나간 타일.', '');
    o.push('| 등급 | 시작 | 끝 | 1초 최대 | 빨강 최대 | 변화 수 | 이유 | 예 |', '|---|---|---|---|---|---|---|---|');
    for (const s of P.segments.slice(0, 60)) o.push(`| ${GRADE_KO[s.grade]} | ${at(s.from)} | ${at(s.to)} | ${s.maxPerSec} | ${s.maxRedPerSec} | ${s.changes} | ${esc(s.reason)} | ${esc(s.examples.join(' / '))} |`);
    if (P.segments.length > 60) o.push(`| … | | | | | | 외 ${P.segments.length - 60}개 (JSON 참고) | |`);
    o.push('');
  }
  if (P.flickers.length) {
    o.push('### 자체 깜빡임 필터가 켜진 구간', '', '| 필터 | 세기 | 시작 | 끝 |', '|---|---|---|---|');
    for (const f of P.flickers.slice(0, 30)) o.push(`| ${f.filter} | ${f.strength === 'strong' ? '강' : '약'} | ${at(f.from)} | ${at(f.to)} |`);
    o.push('');
  }
  if (P.warning) o.push('### 설명란 경고 문구 초안', '', '한국어:', '', '```', P.warning.ko, '```', '', 'English:', '', '```', P.warning.en, '```', '');
  const T = P.thresholds;
  o.push(`- 기준: 1초 창에 섬광 ${T.maxFlashesPerSec}회 초과 = 위험, ${T.cautionPerSec}회 = 주의(WCAG 2.3.1 경계), 빨강 섬광(R/(R+G+B) ≥ ${T.redRatio}) 초당 2회 이상 = 주의, 큰 변화(≥${T.bigDelta}) 초당 ${T.sustainPerSec}회 이상이 ${T.sustainSec}초 넘게 = 주의, 강한 깜빡임 필터 = 주의. 밝기 변화 ${T.minDelta} 이상만 센다. 되돌아오는 Flash 펄스 = 섬광 1, 켜기·끄기·배경색 바뀜 같은 한 방향 변화 = 0.5.`);
  o.push(`- ${P.heuristic}`, '');

  o.push('## 3. AI 사용 표시 (제안)', '', `> ${A.rule}`, '', `> ${A.disclaimer}`, '');
  o.push('| 분야 | 제안 | 확신 | AI 몫 | 근거 |', '|---|---|---|---|---|');
  for (const f of A.fields) o.push(`| ${f.name.ko} | ${f.question ? '❓ 사람이 선택' : f.tag} | ${f.question ? '-' : f.confidence === 'high' ? '높음' : f.confidence === 'mid' ? '중간' : '낮음'} | ${f.aiShare === null ? '-' : Math.round(f.aiShare * 100) + '%'} | ${esc(f.reasons.join(' / '))} |`);
  o.push('', `- 태그 제안: **${A.overall.tag}** — ${A.overall.note}`, '');
  const qs = A.fields.filter((f) => f.question);
  if (qs.length) {
    o.push('### 질문 칸 (사람이 골라 주세요)', '');
    for (const f of qs) o.push(`- **${f.name.ko}** — ${f.ask ?? ''}`, '  - [ ] No AI  - [ ] Minor AI use  - [ ] Major AI use');
    o.push('');
  }
  o.push('### 설명란 공개 문구 초안', '', '한국어:', '', '```', A.disclosure.ko, '```', '', 'English:', '', '```', A.disclosure.en, '```', '');
  o.push('### 근거: 원본과 편집 기록', '', `- 원본: ${A.basis.original ?? '없음'}`);
  for (const n of A.basis.notes) o.push(`- ${n}`);
  if (A.basis.transitions.length) {
    const byN = (b: By) => A.basis.transitions.filter((t) => t.by === b).length;
    o.push(`- 걸음 ${A.basis.transitions.length}개: 도구 ${byN('tool')} · 바깥 ${byN('outside')} · 모름 ${byN('unknown')}`, '');
    o.push('| # | 누가 | 시각 | 더함 | 뺌 | 내용 |', '|---|---|---|---|---|---|');
    A.basis.transitions.slice(-40).forEach((t, i, arr) => o.push(`| ${A.basis.transitions.length - arr.length + i + 1} | ${BY_KO[t.by]} | ${t.time ?? ''} | ${t.added} | ${t.removed} | ${esc((t.what || t.cmd || '').slice(0, 90))} |`));
  }
  if (A.stages.length) {
    o.push('', '### 단계 스냅숏 사이 변화', '', '| 단계 | 더함 | 뺌 |', '|---|---|---|');
    const fmt = (r: Record<string, number>) => Object.entries(r).map(([k, n]) => `${FIELD_NAME[k as Field]?.ko ?? k} ${n}`).join(', ') || '-';
    for (const s of A.stages) o.push(`| ${s.from} → ${s.to} | ${fmt(s.added)} | ${fmt(s.removed)} |`);
  }
  o.push('', '---', '판정 기준과 한계: `notes/release-check.md`', '');
  return o.join('\n');
}
