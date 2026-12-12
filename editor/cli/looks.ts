// vfx looks — look candidates (2~3 long-held SetFilter + Bloom + background colour + track colour + sometimes HallOfMirrors,
// colours derived from one base colour) drawn from a seed inside the map-DB ranges (src/core/looks.ts), and the look library
// skills/adofai-effects/looks/<tag>-NN.json.
//   vfx looks [--n 8] [--seed S] [--mood 몽환적|파스텔|2D|특이|어둡게] [--group pastel|flat|odd|dark|mix|none] [--mix [비율]]
//             [--no-diverse] [--oversample 12] [--role drop|calm|build|any] [--mode conservative|explore] [--point] [--at 박]
//             [--until 박] [--hom-prob 0~1] [--feel glitch,dreamy] [--intensity 1-5] [--scope all|drop] [--level L] [--json | --md]
//             [--random 1-5] [--filters N|a-b] [--keep-filters] [--base deco|classic]
//   (--base: 바닥 룩 기본 프리셋. deco(기본, 2026-12-11 사용자 결정: 주력 = 가벼운 필터 + 플랫 디자인·장식) = 안 준 값만
//    --filters 0-1 · --random 2 · --intensity 2(Bloom·필터 약하게) · --hom-prob 0. classic = 예전 기본(필터 2~3·강도 없음·HoM 통계 확률).
//    BASE_DEFAULTS 참고)
//   (--random: 랜덤성(모험도) 1~5, 기본 2. --mode conservative = --random 2(예전 기본), --mode explore = --random 3 (호환 별칭; 둘 다 주면
//    --random 이 단계, --mode 가 라이브러리 사용 여부). --filters: 필터 개수 0~4 또는 범위 "2-3" (src/core/looks.ts randomLevelOf ·
//    filterCountOf). 랜덤성(모험도)은 --intensity(강도)와 다른 축)
//   (--feel / --intensity: src/core/intensity.ts 로 느낌 → 묶음·분위기·필터 가중, 강도 → 필터·Bloom 세기 분위.
//    --level: chart_profile 연타·화면 밖 창이 [at, until) 에 있으면 강도를 streakStepDown 단계 낮추고 HallOfMirrors 를 끔)
//   vfx looks save <태그> --seed S --index i [같은 옵션] [--note 글]   |   vfx looks save <태그> --from 후보.json [--index i]
//   vfx looks list [--json]
//   vfx looks check <png…> [--max-y 235] [--min-contrast 2.5] [--box …] [--json]   (cli/lookcheck.ts: game capture after-check)
// Common: --stats <looks-stats.json> (default src/data/looks-stats.json, or VFX_LOOKS_STATS), --lib <folder> (default
// skills/adofai-effects/looks, or VFX_LOOKS_LIB). No level: the ops go into `vfx batch <레벨> @ops.json`.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateLooks, checkStats, normTag, riskCheck, statsGaps, parseFilterCount, GROUP_KEYS, GROUP_LABEL, RANDOM_LABEL } from '../src/core/looks.ts';
import type { LookStats, LibraryLook, Look, Role, Mode } from '../src/core/looks.ts';
import { parseFeels, feelToLookOptions, feelLookGroups, intensityToLookQuantile, stepDown, streakStepOf, FEEL_KEYS } from '../src/core/intensity.ts';
import { loadIntensityStats, defaultIntensityStatsPath, levelContext } from './accents.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));

class LooksError extends Error { hint: string; constructor(m: string, hint = '') { super(m); this.hint = hint; } }
const fail = (m: string, hint = ''): never => { throw new LooksError(m, hint); };

/** the editor folder (src: editor/cli, dist: editor/dist/js/cli) */
function editorRoot() {
  for (let d = HERE, i = 0; i < 5; i++, d = path.dirname(d)) if (fs.existsSync(path.join(d, 'package.json')) && fs.existsSync(path.join(d, 'src', 'core'))) return d;
  return path.resolve(HERE, '..');
}
export const defaultStatsPath = () => process.env.VFX_LOOKS_STATS || path.join(editorRoot(), 'src', 'data', 'looks-stats.json');
export const defaultLibDir = () => process.env.VFX_LOOKS_LIB || path.join(path.dirname(editorRoot()), 'skills', 'adofai-effects', 'looks');

export function loadStats(file: string): LookStats {
  if (!fs.existsSync(file)) fail(`룩 통계 파일이 없습니다: ${file}`, '맵 DB 로 node tools/gen-look-stats.mjs 를 먼저 돌려 src/data/looks-stats.json 을 만들거나, --stats <파일> 로 주세요.');
  let s: any;
  try { s = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e: any) { fail(`룩 통계 파일이 JSON 이 아닙니다: ${file} (${e.message})`, 'tools/gen-look-stats.mjs 로 다시 만드세요.'); }
  const bad = checkStats(s);
  if (bad.length) fail(`룩 통계 파일 형식이 맞지 않습니다: ${file}\n  ${bad.slice(0, 8).join('\n  ')}`, 'version 1 계약(src/core/looks.ts LookStats)대로 다시 만드세요.');
  return s;
}

/** library looks (*.json in dir, sorted by name). Unreadable files are skipped and reported in `skipped`. */
export function loadLibrary(dir: string): { looks: LibraryLook[]; skipped: string[] } {
  const looks: LibraryLook[] = [], skipped: string[] = [];
  if (!fs.existsSync(dir)) return { looks, skipped };
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.json')).sort()) {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
      if (!Array.isArray(j.filters) || !j.filters.length || !j.bloom || j.filters.some((x: any) => typeof x?.filter !== 'string' || typeof x?.intensity !== 'number')) throw new Error('filters·bloom 이 없음');
      // newer fields are optional (old files: filters + Bloom only); when present they must be usable
      const hex = (v: any) => typeof v === 'string' && /^[0-9a-f]{6}$/i.test(v);
      if (j.background != null && !hex(j.background.color)) throw new Error('background.color 가 6자리 hex 가 아님');
      if (j.track != null && (!hex(j.track.color) || typeof j.track.style !== 'string' || !j.track.style)) throw new Error('track 에 color(hex)·style 이 없음');
      if (j.hom != null && typeof j.hom !== 'boolean') throw new Error('hom 이 true/false 가 아님');
      if (j.group != null && !(GROUP_KEYS as readonly string[]).includes(j.group)) throw new Error(`group 이 ${GROUP_KEYS.join('·')} 중 하나가 아님`);
      if (j.point != null && !(typeof j.point.beats === 'number' && (typeof j.point.filter === 'string' || (typeof j.point.event === 'string' && j.point.params && j.point.revert)))) throw new Error('point 형식이 맞지 않음');
      looks.push({ ...j, file: f });
    } catch (e: any) { skipped.push(`${f}: ${e.message}`); }
  }
  return { looks, skipped };
}

/** write <tag>-NN.json (NN = the next number for that tag). Returns the path. */
export function saveLook(dir: string, tag: string, look: Look & { source?: any; note?: string; group?: string }) {
  const t = normTag(tag);
  if (!t) fail(`태그가 비었습니다: "${tag}"`, '태그는 영문 소문자·숫자·- 로 씁니다. 예: dream-drop');
  if (!Array.isArray(look.filters) || !look.filters.length || !look.bloom) fail('저장할 룩에 filters·bloom 이 없습니다');
  fs.mkdirSync(dir, { recursive: true });
  const re = new RegExp(`^${t}-(\\d+)\\.json$`);
  const max = fs.readdirSync(dir).reduce((m, f) => { const x = re.exec(f); return x ? Math.max(m, +x[1]) : m; }, 0);
  const file = path.join(dir, `${t}-${String(max + 1).padStart(2, '0')}.json`);
  const body: any = { tag: t, filters: look.filters.map((f) => ({ filter: f.filter, intensity: f.intensity })), bloom: { intensity: look.bloom.intensity, threshold: look.bloom.threshold, color: look.bloom.color, ...(look.bloom.off ? { off: true } : {}) } };
  if (look.group && (GROUP_KEYS as readonly string[]).includes(look.group)) body.group = look.group;
  if (look.baseColor) body.baseColor = look.baseColor;
  if (look.background) body.background = { color: look.background.color };
  if (look.track) body.track = { color: look.track.color, secondary: look.track.secondary, style: look.track.style, colorType: look.track.colorType, ...(look.track.rel ? { rel: look.track.rel } : {}) };
  if (typeof look.hom === 'boolean') body.hom = look.hom;
  if (look.point) body.point = look.point.event ? { event: look.point.event, params: look.point.params, revert: look.point.revert, beats: look.point.beats } : { filter: look.point.filter, intensity: look.point.intensity, beats: look.point.beats };
  if (look.source) body.source = look.source;
  if (look.note) body.note = look.note;
  fs.writeFileSync(file, JSON.stringify(body, null, 2) + '\n', { flag: 'wx' });
  return file;
}

// ------------------------------------------------------------------ command line

const VALUE = new Set(['n', 'seed', 'mood', 'group', 'mix', 'oversample', 'role', 'mode', 'at', 'until', 'hom-prob', 'stats', 'lib', 'index', 'from', 'note', 'feel', 'intensity', 'scope', 'level', 'intensity-stats', 'random', 'filters', 'base']);
const BOOL = new Set(['json', 'pretty', 'point', 'help', 'no-diverse', 'md', 'keep-filters']);
/** value options whose value may be left out (then true) */
const OPTIONAL_VALUE = new Set(['mix']);
function parse(argv: string[]) {
  const pos: string[] = [], o: Record<string, any> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--') && a.length > 2) {
      const eq = a.indexOf('='), k = eq > 0 ? a.slice(2, eq) : a.slice(2);
      if (!VALUE.has(k) && !BOOL.has(k)) fail(`looks 에는 --${k} 옵션이 없습니다`, `옵션: ${[...VALUE, ...BOOL].map((x) => '--' + x).join(' ')}`);
      if (eq > 0) o[k] = a.slice(eq + 1);
      else if (BOOL.has(k)) o[k] = true;
      else if (OPTIONAL_VALUE.has(k) && (i + 1 >= argv.length || argv[i + 1].startsWith('--'))) o[k] = true;
      else { if (i + 1 >= argv.length) fail(`--${k} 뒤에 값이 필요합니다`); o[k] = argv[++i]; }
    } else pos.push(a);
  }
  return { pos, o };
}

export const LOOKS_HELP = `vfx looks — 룩 후보(길게 켜 두는 필터 2~3개 + Bloom + 배경색 + 트랙 색 + 가끔 HallOfMirrors)를 맵 DB 통계 범위 안에서 시드로 뽑기

  vfx looks [--n 8] [--seed S] [--mood 말] [--group pastel|flat|odd|dark|mix|none] [--mix [pastel:2,flat:2,odd:2,dark:1]]
            [--no-diverse] [--oversample 12] [--role drop|calm|build|any] [--mode conservative|explore] [--point] [--at 박]
            [--until 박] [--hom-prob 0~1] [--feel 느낌,…] [--intensity 1-5] [--scope all|drop] [--level L] [--json | --md]
            [--random 1-5] [--filters N|a-b] [--keep-filters] [--base deco|classic]
      --base deco|classic = 바닥 룩 기본 프리셋(2026-12-11 사용자 결정: 프로젝트 주력은 가벼운 필터 + 플랫 디자인·장식).
        deco(기본): 직접 주지 않은 값만 --filters 0-1 · --random 2 · --intensity 2(필터 세기 약하게) + Bloom 세기 분위 p5~p25 · --hom-prob 0
          (--intensity·--level 을 직접 주면 그쪽 강도를 쓰고 Bloom 분위도 강도대로).
          센 필터 조합(필터 2~3개·HallOfMirrors)은 사용자가 원할 때만 --base classic 또는 --filters 2-3 등으로 직접 준다.
        classic: 예전 기본(필터 개수 통계대로 2~3개 중심 · 강도 없음 · HallOfMirrors 통계 확률). 옛 결과를 재현할 때 쓴다.
        직접 준 --filters · --random · --mode · --intensity · --hom-prob 는 base 와 상관없이 그대로 쓴다.
      --random 1~5 = 랜덤성(모험도): 얼마나 흔한 조합·값에서 벗어나도 되나. 강도(--intensity: 이벤트 수·Flash·흔들림·세기 분위)와 다른 축.
        1 밋밋하게: 상위 쌍만(제작자 수 상위; 필터 1개여도 상위 쌍의 필터만), 세기 p40~p60, 트랙 무채/같은 계열, HallOfMirrors 없음, 묶음 없음(말하면 그 묶음)
        2 기본(기본값): 제작자 ≥ 20 쌍, 세기 p25~p75, 색 derive — 예전 기본과 같은 결과
        3 탐험: 제작자 ≥ 5 쌍(pairs ∪ pairsLoose), 세기 p10~p90, 묶음 섞기·단색 배경 변형 — 라이브러리를 쓰지 않음
        4 모험: 드문 긴 필터도(가중 평평), DB 에 함께 쓰인 적 없는 조합도(basis.unpaired, combo.score 낮음), 트랙 보색·other 자주,
          HallOfMirrors 확률 올림. 4·5 는 묶음 필터 목록 밖의 extraFilters(5 는 강조용 필터도)를 묶음 가중 ×0.5 로 섞음
        5 실험적: 강조용 필터(Glitch·Invert·Pixelate …)도 길게, 세기 관측 전체(분위 키 끝), 배경·트랙 hue 완전 랜덤, 후보마다 experimental:true
        값은 통계 randomLevels(없으면 내장 기본값 + "경고:"). 안전 검사(화면 뜸·트랙 대비·밝은 배경 Bloom 길들이기·어두운 배경 상한·다양성)는
        모든 단계에서 그대로이고, 하얗게 뜨거나 트랙이 묻히는 후보(washout · risk high · trackContrast 2점)는 고르지 않음.
        라이브러리 변형(conservative)은 랜덤성 1·2 에서 라이브러리가 있을 때만(--mode explore 를 같이 주면 새 조합).
        옛 --mode: conservative = --random 2(예전 기본과 같음, 라이브러리가 있으면 그 변형), explore = --random 3. --random 과 같이 주면 --random 이 단계,
        --mode 는 라이브러리 사용 여부(explore = 안 씀)만 정함.
      --filters N | a-b: 동시에 켜 둘 긴 필터 개수 0~4 (범위면 시드로, 가중 통계 filterCount.dist). 0 = 필터 없이 Bloom·배경·트랙 색만
        (그 전 필터는 SetFilter Grayscale 끔 + disableOthers 로 정리; --keep-filters 면 SetFilter op 없음). 3·4개는 모든 쌍이 그 단계의
        쌍 풀에 있어야 함(4·5단계는 없는 쌍 허용, 점수 낮음). filterCount.rareFrom(기본 4) 이상은 "드묾"(후보 rare:true) + 화면 뜸·트랙 대비
        문턱을 더 엄격하게(어두운 쪽 36/52 · 밝은 쪽 225 · 트랙 대비 0.45). --filters 를 주면 라이브러리 변형 대신 새 조합.
      --feel: clean·glitch·dreamy·aggressive·retro·pop (깔끔·글리치·몽환·공격·레트로·귀여움/팝, 여러 개면 첫 느낌 우선).
        느낌 → 묶음(통계 feels.<k>.lookGroups.prefer; 여럿이면 mix 비율, 첫 느낌의 avoid 묶음은 뺌) · 분위기(--mood 를 안 줬을 때) ·
        필터 가중(느낌 필터 ×3/×2, 첫 느낌 avoidFilters 는 안 씀). --group·--mix·--mood 를 주면 그쪽이 우선.
      --intensity 1~5: 강도 통계(src/data/intensity-stats.json) filterIntensityQ ±15 분위로 필터 세기, bloomIntensity 가 bloomAll 에서
        놓인 분위 ±15 로 Bloom 세기(밝은 배경 Bloom 길들이기는 그대로). conservative 는 저장 룩 세기를 그 창 안으로 옮김.
        --scope all|drop: 강도 통계의 {all, drop} 값(기본 all). --intensity-stats <파일>.
      --level L: 레벨을 읽기만 함 — chart_profile 연타·화면 밖/가장자리 창이 [--at, --until(없으면 at+16)) 에 있으면 강도를
        streakStepDown(1) 단계 낮추고(--intensity 가 없으면 3 에서) HallOfMirrors 를 끔(시야 가림). 결과 safety.downgraded.
      묶음(기본 = 섞기 mix: 같은 비율, dark 는 최대 2개): pastel(파스텔·밝게) = 밝고 채도 낮은 배경·약한 필터·Bloom, 트랙은 배경보다 어둡게 ·
        flat(2D·플랫) = 블러 없는 Posterize·Drawing·Sharpen·Contrast 계열, Bloom 거의 없음 · odd(특이·글리치) = Invert·Neon·LED·Arcade·VHS·Glitch …
        (포인트 필터를 길게 쓰는 것은 basis.longPoint 에 근거 표시) · dark(어둡게) = 기존 어두운 룩 · none = 묶음 없는 예전 방식.
        --mood 가 묶음 말(파스텔·2D·플랫·특이·글리치·어둡게 …)이면 그 묶음, --group 이 우선. 범위는 통계 groups(없으면 내장 기본 해석 + 경고).
        묶음 필터가 묶음 안 pairs 짝이 없으면 1필터 + Bloom(basis.single).
      다양성(기본): 후보를 n×--oversample(기본 12)개 뽑아 hue·배경 명도·Bloom 세기·필터 집합·묶음 거리로 farthest-point n개.
        위험 high·화면 뜸(washout) warn 이상은 고르지 않음. 같은 시드 → 같은 결과(단 --n 이 다르면 다름). --no-diverse = 시드 순서 앞 n개.
      화면 뜸(washout, 게임 캡처 19장으로 맞춘 추정): 어두운 배경(배경색 휘도 ≤ 110, Invert 반영)은
        Y ≈ (Y배경+5)·exp(0.10·Bloom/100 + 0.20·Grayscale/100 − 1.20·Contrast/100) − 5 + 28(Drawing), Y ≥ 42 warn · ≥ 60 2점.
        밝은 배경은 Y0 = Y배경 + 0.8·Contrast/100·(Y배경−128), Y ≈ 255 − (255−Y0)·exp(−2.2·Bloom/100·gb) (gb: threshold 5 까지 1,
        그 위 1/(1+(thr−5)/7)), Y ≥ 235 warn · ≥ 245 2점. 상수(WASHOUT)는 통계 washout 이 있으면 덮어씀.
      밝은 화면 배경(휘도 > 110, Invert 반영)의 Bloom 은 끄거나(groups.pastel.bloom.offShare 확률) 세기 ≤ 40 · threshold 를
        groups.pastel.bloom.threshold 상단 절반(19 이상)으로 바꿈 — threshold 0~18 Bloom 을 밝은 배경에 만들지 않음(basis.bloomBright).
        끈 후보는 bloom.off:true, ops 의 Bloom 은 enabled:false.
      기본 mix 에서는 어두운 화면 배경(명도 ≤ 0.2, Invert 반영)을 n/4(8개면 2개)까지만 고름(묶음 비율을 못 채우면 풀고 notes 에 적음, 기본 해석).
      flat·odd 의 DB 배경이 거의 검정이면 후보의 약 절반은 내장 단색 배경(기본 해석, basis.group.variant altBg).
      배경을 바꾸는 후보는 settingsOps [{"op":"settings","set":{"showDefaultBGIfNoImage":false}}] 를 따로 줌(작업 복사본에만;
        vfx batch 에 ops 와 같이 넣거나 vfx settings <레벨> showDefaultBGIfNoImage=false).
      필터: 통계 longFilters 중 pairs(4초 이상 함께 켜진 쌍)로 이어지는 2~3개만(3개 = 세 쌍 모두 pairs, 제작자 20명 이상; triples 만으로는 안 됨).
      세기: 그 필터 intensityGen(이상값 뺀 범위; 없으면 intensity) p25~p75 · Bloom: bloomWithFilter[주 필터](n<10 이면 bloomAll) p25~p75 · 색: hue 자유, sat/val p25~p75.
      --role: dropShare 로 가중(drop = 드롭 쪽 필터). --mood: expressions.md §5 분위기 → 필터 가중(기본 해석).
      --mode conservative(기본) = 라이브러리 룩의 값만 분포 안에서 조금 바꿈(비어 있으면 explore 로 대체), explore = 새 조합.
      색 파생: 기준 색 하나(= Bloom 색) → 배경(CustomBackground) = 같은 hue 의 어두운 색(명도 derive.bgValRange, 상한 bgValMax),
        트랙(ColorTrack) = derive.trackRel 확률로 같은 계열 / 보색 / 무채색(sat·val 은 derive.trackSatRange·trackValRange, trackStyle 은
        styleShare 비율로 뽑고 색 종류는 최빈값, 둘 다 늘 명시, secondaryTrackColor 채움). 흰 Bloom 이면 기준 hue 를 따로 뽑고 배경은 저채도.
      HallOfMirrors: hallOfMirrors.probSuggested 확률로 켬(--hom-prob 로 덮어씀).
      --until 박: 그 박에 HallOfMirrors·룩 필터·Bloom 끄기 op 를 ops 에 더함(배경·트랙 색은 되돌리지 않음 → 다음 구간에서 바꿀 것).
      --point: 포인트 하나(pointFilters 0.5~1박, 또는 pointEvents ScreenTile·SetFrameRate·ScreenScroll 을 durBeatsShort(없으면 durBeats) p25~p75 동안)를
        켰다 되돌리는 op 를 pointOps 로 따로 붙임(되돌리기: 필터 끔 · ScreenTile 1x1 · SetFrameRate 끔 · ScreenScroll 0,0).
      통계에 확장 필드(background·trackColor·hallOfMirrors·pointEvents·derive)가 없으면 그 부분은 빼고 notes 에 "경고:" 로 적음.
      만들지 않는 것: SetFilterAdvanced, 카메라·트랙 이동·흔들림, 파티클·장식, ScalePlanets.
      같은 시드·옵션·통계·라이브러리 → 같은 결과(--seed 를 안 주면 새 시드를 만들어 출력에 적음).
      각 후보: filters · bloom · point · basis(쌍 맵/제작자 수, 분포 출처) · risk(규칙 기반 추정) · ops(vfx batch 에 그대로, --at 박 기준).
      넣기: vfx looks --seed S --json 의 candidates[i].ops 를 파일로 → vfx batch <레벨> @ops.json --dry-run → 게임 화면으로 비교.
  vfx looks save <태그> --seed S --index i [같은 옵션] [--note 글]    후보 i 를 라이브러리에 <태그>-NN.json 으로 저장
  vfx looks save <태그> --from <후보.json> [--index i]               후보 JSON(후보 하나 또는 --json 출력 전체)에서 저장
      conservative 후보는 라이브러리가 바뀌면 다시 뽑을 때 달라지니 --from 이 안전하다. 태그는 [a-z0-9-] 로 바뀜.
      다양성 선택 후보는 --n 에 따라 달라지므로 --seed 저장에는 뽑을 때와 같은 --n(·--group·--mix)을 준다. 저장 파일에 group 이 남는다.
      라이브러리에 룩이 있으면 --seed 저장에 --mode(뽑을 때의 modeUsed)가 꼭 필요하다(비어서 explore 로 뽑힌 후보는 --mode explore).
      --seed 저장에는 뽑을 때와 같은 --random · --filters 를 준다(저장 파일 source 에 남음).
  vfx looks list [--json]                                            라이브러리 룩 목록
  vfx looks check <png…> [--max-y 235] [--min-contrast 2.5] [--box x0,y0,x1,y1|full] [--json]
      게임 캡처 실측 검사(평균 휘도·트랙 대비). 걸린 후보는 빼고 보충 (vfx looks check --help)
  --md: 후보 표를 마크다운으로(README 용: 번호·묶음·필터·세기·Bloom·색·배경·트랙·risk)
  공통: --stats <looks-stats.json> (기본 editor/src/data/looks-stats.json) · --lib <폴더> (기본 skills/adofai-effects/looks)`;

/** 바닥 룩 기본 프리셋 (--base). 직접 준 옵션이 늘 우선. deco = 가벼운 필터 + 플랫 디자인·장식 위주(2026-12-11 사용자 결정, 기본) */
export const BASE_DEFAULTS = {
  deco: { filters: '0-1', random: 2, intensity: 2, homProb: 0, bloomPct: [5, 25] as [number, number] },
  classic: { filters: null, random: 2, intensity: null, homProb: null, bloomPct: null },
} as const;

type Ctx = { cwd: string; out: (s: string) => void; err: (s: string) => void };

/** --feel / --intensity / --scope / --level → generateLooks 옵션 (core/intensity.ts). 아무것도 없으면 빈 값(예전과 같은 결과). */
export function feelIntensity(o: Record<string, any>, absP: (p: string) => string, at: number, until?: number) {
  const out: { feels: string[]; mood?: string; group?: string; mix?: any; filterWeights?: Record<string, number>; strength?: any; level?: number; requested?: number; scope: 'all' | 'drop'; homOff: boolean; notes: string[]; safety?: any } = { feels: [], scope: o.scope === 'drop' ? 'drop' : 'all', homOff: false, notes: [] };
  if (o.scope != null && !['all', 'drop'].includes(o.scope)) fail(`--scope 는 all 또는 drop: ${o.scope}`);
  if (o.feel == null && o.intensity == null && o.level == null) return out;
  // cli/accents.ts throws its own error class: re-throw as LooksError (message + hint) so the exit code stays 2
  const wrap = <T>(f: () => T): T => { try { return f(); } catch (e: any) { if (e instanceof LooksError) throw e; return fail(e?.message ?? String(e), e?.hint ?? ''); } };
  const IS = wrap(() => loadIntensityStats(o['intensity-stats'] ? absP(o['intensity-stats']) : defaultIntensityStatsPath(), !!o['intensity-stats']));
  if (!IS) out.notes.push('경고: 강도 통계(src/data/intensity-stats.json)가 없어 느낌·강도를 기본 해석으로 씀');
  if (o.feel != null) {
    const fe = parseFeels(IS, o.feel);
    if (fe.unknown.length) fail(`모르는 느낌: ${fe.unknown.join(', ')}`, `느낌: ${FEEL_KEYS.join(', ')} (깔끔·글리치·몽환·공격·레트로·귀여움/팝)`);
    if (!fe.keys.length) fail('--feel 이 비었습니다');
    out.feels = fe.keys;
    const lo = feelToLookOptions(IS, fe.keys), lg = feelLookGroups(IS, fe.keys);
    out.mood = lo.mood; out.filterWeights = lo.filterWeights;
    if (lg.group) out.group = lg.group; else if (lg.mix) out.mix = lg.mix;
    out.notes.push(...lo.notes, `느낌 → 묶음: ${lg.group ?? (lg.mix ? Object.entries(lg.mix).map(([k, v]) => `${k}:${v}`).join(',') : '(없음 → 기본 mix)')} (${lg.from === 'stats' ? '통계 feels.lookGroups.prefer' : '기본 해석'}; --group·--mix 가 우선)`);
  }
  let level: number | undefined;
  if (o.intensity != null) { const v = Number(o.intensity); if (!Number.isInteger(v) || v < 1 || v > 5) fail(`--intensity 는 1~5 정수입니다: ${o.intensity}`); level = v; out.requested = v; }
  if (o.level) {
    const to = until ?? at + 16;
    const lv = wrap(() => levelContext(absP(o.level), at, to));
    const hits = lv.risk.filter((r) => r.to > at && r.from < to);
    const step = streakStepOf(IS);
    out.safety = { riskWindows: hits, downgraded: [] as any[], ...(until == null ? { note: `--until 이 없어 박 ${at}~${to} 만 봄` } : {}) };
    if (hits.length) {
      const from = level ?? 3, lvTo = stepDown(from, step);
      out.homOff = true;
      const rs = [...new Set(hits.map((h) => h.reason.replace(/\s*\d+타$/, '')))];
      out.safety.downgraded.push({ from: Math.max(at, Math.min(...hits.map((h) => h.from))), to: Math.min(to, Math.max(...hits.map((h) => h.to))), reason: `${rs.join('·')} 창 ${hits.length}개`, intensityFrom: from, intensityTo: lvTo, hom: true });
      out.notes.push(`연타·화면 밖 창 ${hits.length}개가 박 ${at}~${to} 에 있음: 룩은 구간 내내 켜져 있어 구간 전체 강도를 ${from}→${lvTo}(streakStepDown ${step}) 로 낮추고 HallOfMirrors 를 끔(시야 가림). 창 안의 짧은 강조는 vfx accents --level 이 따로 낮춤`);
      level = lvTo; if (out.requested == null) out.requested = from;
    } else out.notes.push(`레벨: 박 ${at}~${to} 에 연타·화면 밖 창 없음`);
  }
  if (level != null) {
    const q = intensityToLookQuantile(IS, level, out.scope);
    out.level = q.level;
    out.strength = { level: q.level, intensityPct: q.intensityPct, bloomIntensity: q.bloomIntensity, basis: `intensity-stats levels.${q.level}.filterIntensityQ ${q.filterQ}(${out.scope}) · bloomIntensity ${q.bloomIntensity} (${q.basis})` };
  }
  return out;
}

export async function runLooks(argv: string[], io: Ctx): Promise<number> {
  if (argv[0] === 'check') { const { runLookCheck } = await import('./lookcheck.ts'); return runLookCheck(argv.slice(1), io); }
  let jsonMode = argv.includes('--json'), pretty = argv.includes('--pretty');
  const line = (s = '') => io.out(s + '\n');
  const json = (v: any) => line(JSON.stringify(v, null, pretty ? 2 : undefined));
  try {
    const { pos, o } = parse(argv);
    jsonMode = !!o.json; pretty = !!o.pretty;
    if (o.help || pos[0] === 'help') { line(LOOKS_HELP); return 0; }
    const sub = pos[0] === 'save' || pos[0] === 'list' || pos[0] === 'generate' ? pos.shift()! : 'generate';
    const absP = (p: string) => path.resolve(io.cwd, p);
    const libDir = o.lib ? absP(o.lib) : defaultLibDir();
    if (sub === 'list') {
      if (pos.length) fail(`list 인자가 너무 많습니다: ${pos.join(' ')}`);
      const { looks, skipped } = loadLibrary(libDir);
      if (jsonMode) { json({ ok: true, lib: libDir, looks, skipped }); return 0; }
      line(`라이브러리 ${libDir}: 룩 ${looks.length}개`);
      for (const L of looks) line(`  ${L.file}  ${L.filters.map((f) => `${f.filter} ${f.intensity}`).join(' + ')}  · Bloom ${L.bloom.off ? '끔' : `${L.bloom.intensity}/${L.bloom.threshold} #${L.bloom.color}`}${L.background ? `  · 배경 #${L.background.color}` : ''}${L.track ? `  · 트랙 #${L.track.color} ${L.track.style}` : ''}${L.hom ? '  · HoM' : ''}${L.point ? `  · 포인트 ${L.point.event ?? L.point.filter} ${L.point.beats}박` : ''}${!L.background && !L.track && L.hom == null ? '  (옛 형식: 필터+Bloom)' : ''}${L.note ? `  (${L.note})` : ''}`);
      for (const s of skipped) line(`  건너뜀: ${s}`);
      if (!looks.length) line('  (비어 있음: vfx looks save <태그> --seed S --index i 로 쌓습니다)');
      return 0;
    }
    if (sub === 'save' && o.from) {
      const tag = pos[0] ?? fail('저장할 태그가 필요합니다', '예: vfx looks save dream-drop --from cand.json');
      let j: any;
      try { j = JSON.parse(fs.readFileSync(absP(o.from), 'utf8')); } catch (e: any) { fail(`--from 파일을 읽을 수 없습니다: ${o.from} (${e.message})`); }
      let c = j;
      if (Array.isArray(j?.candidates)) {
        if (o.index == null) fail('--from 이 후보 목록이면 --index 가 필요합니다');
        c = j.candidates.find((x: any) => x.index === Number(o.index)) ?? fail(`후보 ${o.index} 가 없습니다 (0~${j.candidates.length - 1})`);
      }
      const file = saveLook(libDir, tag, { ...c, source: { seed: c.seed ?? j.seed ?? null, index: c.index ?? null, mode: c.mode ?? j.modeUsed ?? null, statsVersion: j.statsVersion ?? 1, from: path.basename(o.from) }, note: o.note });
      if (jsonMode) json({ ok: true, saved: file, look: JSON.parse(fs.readFileSync(file, 'utf8')) }); else line(`저장: ${file}`);
      return 0;
    }
    // generate (and save --seed --index, which regenerates the same list)
    if (sub === 'generate' && pos.length) fail(`알 수 없는 looks 명령: ${pos[0]}`, 'vfx looks [옵션] · vfx looks save <태그> … · vfx looks list');
    const role = (o.role ?? 'any') as Role;
    if (!['drop', 'calm', 'build', 'any'].includes(role)) fail(`--role 은 drop·calm·build·any 중 하나입니다: ${o.role}`);
    if (o.mode != null && !['conservative', 'explore'].includes(o.mode)) fail(`--mode 는 conservative·explore 중 하나입니다: ${o.mode}`, '옛 별칭: conservative = --random 2, explore = --random 3');
    // 랜덤성(모험도): --random 이 있으면 그 단계, 없으면 옛 --mode 별칭(conservative 2 = 예전 기본 · explore 3), 둘 다 없으면 2
    const base = o.base ?? 'deco';
    if (!(base in BASE_DEFAULTS)) fail(`--base 는 deco·classic 중 하나입니다: ${o.base}`, 'deco = 가벼운 바닥 룩(필터 0~1·강도 2·HoM 없음, 기본) · classic = 예전 기본');
    const B = BASE_DEFAULTS[base as keyof typeof BASE_DEFAULTS];
    const baseIntensity = B.intensity != null && o.intensity == null && o.level == null;
    if (baseIntensity) o.intensity = String(B.intensity);
    if (B.homProb != null && o['hom-prob'] == null) o['hom-prob'] = String(B.homProb);
    let random = B.random;
    if (o.random != null) { const v = Number(o.random); if (!Number.isInteger(v) || v < 1 || v > 5) fail(`--random 은 1~5 정수입니다: ${o.random}`, '1 밋밋하게 · 2 기본 · 3 탐험 · 4 모험 · 5 실험적'); random = v; }
    else if (o.mode != null) random = o.mode === 'conservative' ? 2 : 3;
    let filters: [number, number] | undefined;
    if (o.filters == null && B.filters != null) filters = parseFilterCount(B.filters);
    if (o.filters != null) { try { filters = parseFilterCount(o.filters); } catch (e: any) { fail(e.message, '예: --filters 2 · --filters 2-3 · --filters 0 (필터 없이 Bloom·배경·트랙만)'); } }
    // 라이브러리 변형(conservative): 랜덤성 1·2 에서만, --mode explore 면 안 씀
    const mode: Mode = random <= 2 && o.mode !== 'explore' ? 'conservative' : 'explore';
    const num = (k: string, d: number) => { if (o[k] == null) return d; const v = Number(o[k]); if (!isFinite(v)) fail(`--${k} 는 숫자입니다: ${o[k]}`); return v; };
    const n = num('n', 8), at = num('at', 0);
    const until = o.until != null ? num('until', 0) : undefined;
    if (until != null && !(until > at)) fail(`--until(${until}) 은 --at(${at}) 보다 뒤 박이어야 합니다`, '구간이 끝나는 박을 줍니다. 예: --at 64 --until 96');
    const homProb = o['hom-prob'] != null ? num('hom-prob', 0) : undefined;
    if (homProb != null && !(homProb >= 0 && homProb <= 1)) fail(`--hom-prob 는 0~1 입니다: ${o['hom-prob']}`);
    const fi = feelIntensity(o, absP, at, until);
    // deco: Bloom 세기 분위를 묶음 분포의 아래쪽(p5~p25)으로 — 강도 2 만으로는 dark·odd 묶음 Bloom 이 150~270 으로 남음
    if (baseIntensity && B.bloomPct && fi.strength) { fi.strength.bloomPct = B.bloomPct; fi.strength.basis += ` · 바닥 룩 기본 deco: Bloom 분위 p${B.bloomPct[0]}~p${B.bloomPct[1]}`; }
    if (sub === 'save') {
      if (o.seed == null || o.index == null) fail('save 에는 --seed 와 --index 가 필요합니다 (또는 --from 후보.json)', '예: vfx looks save dream-drop --seed 42 --index 3 --mode explore');
    }
    const seed = o.seed != null ? String(o.seed) : Date.now().toString(36);
    const statsFile = o.stats ? absP(o.stats) : defaultStatsPath();
    const stats = loadStats(statsFile);
    const { looks: library, skipped } = loadLibrary(libDir);
    // save --seed without --mode: the default (conservative) falls back to explore only while the library is empty, so after the
    // first save the same command would silently regenerate a different (conservative) list. Make the mode explicit then.
    if (sub === 'save' && o.mode == null && random <= 2 && filters == null && library.length) fail('라이브러리에 룩이 있으면 save --seed 에는 --mode 가 필요합니다 (후보를 뽑았을 때의 modeUsed)', '예: vfx looks save dream-drop --seed 42 --index 3 --random 2 --mode explore (라이브러리가 비어 explore 로 뽑힌 후보도 --mode explore). conservative 후보는 --from 이 안전합니다.');
    const index = sub === 'save' ? num('index', 0) : -1;
    const oversample = o.oversample != null ? num('oversample', 12) : undefined;
    if (oversample != null && !(oversample >= 1 && oversample <= 40)) fail(`--oversample 은 1~40 입니다: ${o.oversample}`);
    const gopt = { random, ...(filters ? { filters } : {}), ...(o['keep-filters'] ? { clearFilters: false } : {}), group: o.group ?? fi.group, mix: o.mix ?? fi.mix, diverse: !o['no-diverse'], oversample, ...(fi.filterWeights ? { filterWeights: fi.filterWeights } : {}), ...(fi.strength ? { strength: fi.strength } : {}) };
    let res: ReturnType<typeof generateLooks>;
    try { res = generateLooks({ stats, n: sub === 'save' ? Math.max(n, index + 1) : n, seed, mood: o.mood ?? fi.mood, role, mode, library, at, point: !!o.point, until, homProb: fi.homOff ? 0 : homProb, ...gopt }); res.notes.unshift(...fi.notes); }
    catch (e: any) { if (/묶음|--mix|mix|until/.test(e?.message ?? '')) fail(e.message, '묶음: pastel·flat·odd·dark·mix·none (파스텔·2D·플랫·특이·글리치·어둡게). 비율: --mix pastel:2,flat:2,odd:2,dark:1'); throw e; }
    if (sub === 'save') {
      const c = res.candidates.find((x) => x.index === index) ?? fail(`후보 ${index} 가 없습니다 (뽑힌 후보 0~${res.candidates.length - 1})`);
      const file = saveLook(libDir, pos[0] ?? fail('저장할 태그가 필요합니다', '예: vfx looks save dream-drop --seed 42 --index 3'), { ...c, source: { seed, index, mode: res.modeUsed, role, ...(o.mood ? { mood: o.mood } : {}), ...(o.group ? { group: o.group } : {}), ...(o.mix != null ? { mix: o.mix } : {}), ...(o['no-diverse'] ? { diverse: false } : {}), ...(oversample != null ? { oversample } : {}), ...(o.point ? { point: true } : {}), ...(o.n != null ? { n } : {}), ...(homProb != null ? { homProb } : {}), ...(o.feel ? { feel: fi.feels } : {}), ...(fi.level != null ? { intensity: fi.level } : {}), random, ...(filters ? { filters: filters[0] === filters[1] ? filters[0] : `${filters[0]}-${filters[1]}` } : {}), ...(o['keep-filters'] ? { keepFilters: true } : {}), base, statsVersion: stats.version }, note: o.note });
      const warn = res.modeUsed === 'conservative' ? 'conservative 후보: 라이브러리가 바뀐 뒤에 다시 뽑았다면 처음 본 후보와 다를 수 있음(--from 이 안전)' : null;
      if (jsonMode) json({ ok: true, saved: file, look: JSON.parse(fs.readFileSync(file, 'utf8')), ...(warn ? { warning: warn } : {}) });
      else { line(`저장: ${file}`); if (warn) line(`주의: ${warn}`); }
      return 0;
    }
    if (o.md) {
      line(`<!-- vfx looks --seed ${seed} --n ${n} --random ${random}${filters ? ` --filters ${filters[0] === filters[1] ? filters[0] : `${filters[0]}-${filters[1]}`}` : ''}${o.group ? ` --group ${o.group}` : ''}${o.mix != null ? ` --mix${o.mix === true ? '' : ' ' + o.mix}` : ''}${o['no-diverse'] ? ' --no-diverse' : ''} · mode ${res.modeUsed} · 랜덤성(모험도) ${random}(${res.random?.label ?? RANDOM_LABEL[random]}) -->`);
      line('| 번호 | index | 묶음 | 필터 · 세기 | 필터 수 | Bloom 세기/threshold | Bloom(기준) 색 | 배경 | 트랙 색 · 스타일 (관계) | HoM | risk |');
      line('|---|---|---|---|---|---|---|---|---|---|---|');
      res.candidates.forEach((c, i) => line(`| ${i + 1} | ${c.index} | ${c.group ? `${c.group} (${GROUP_LABEL[c.group]})${(c.basis as any)?.group?.variant === 'altBg' ? ' · 단색 배경 변형(기본 해석)' : ''}` : '-'} | ${c.filters.map((f) => `${f.filter} ${f.intensity}`).join(' + ') || '(필터 없음)'}${c.basis?.single ? ' (1필터)' : ''}${c.basis?.unpaired ? ` (DB 에 없는 쌍 ${c.basis.unpaired.join('·')})` : ''} | ${c.filters.length}${c.rare ? ' 드묾' : ''}${c.experimental ? ' · 실험적' : ''} | ${c.bloom.off ? '끔 (밝은 배경)' : `${c.bloom.intensity}/${c.bloom.threshold}`} | ${c.bloom.color === 'ffffff' ? '흰색' : '#' + c.bloom.color} | ${c.background ? '#' + c.background.color : '-'} | ${c.track ? `#${c.track.color} ${c.track.style}${c.track.rel ? ` (${c.track.rel})` : ''}` : '-'} | ${c.hom ? '켬' : '-'} | ${c.risk.level === 'ok' ? 'ok' : `${c.risk.level}: ${c.risk.reasons.map((r) => r.rule).join(',')}`} |`));
      return 0;
    }
    const fiOut = { ...(fi.feels.length ? { feel: fi.feels } : {}), ...(fi.level != null ? { intensity: { level: fi.level, requested: fi.requested, scope: fi.scope, ...(fi.strength ? { filterPct: fi.strength.intensityPct, bloomIntensity: fi.strength.bloomIntensity, basis: fi.strength.basis } : {}) } } : {}), ...(fi.safety ? { safety: fi.safety } : {}) };
    if (jsonMode) { json({ ok: true, base, stats: statsFile, statsVersion: stats.version, lib: libDir, librarySize: library.length, ...(skipped.length ? { librarySkipped: skipped } : {}), at, ...(until != null ? { until } : {}), ...fiOut, ...res }); return 0; }
    line(`룩 후보 ${res.candidates.length}개 · 바닥 룩 기본 ${base} · seed ${seed} · 랜덤성(모험도) ${random}(${res.random?.label ?? RANDOM_LABEL[random]})${filters ? ` · 필터 개수 ${filters[0] === filters[1] ? filters[0] : `${filters[0]}~${filters[1]}`}` : ''} · mode ${res.modeUsed}${o.random == null && o.mode != null ? ` (--mode ${o.mode} = --random ${random})` : ''} · 박 ${at}${until != null ? `~${until}` : ''} · 통계 맵 ${stats.source?.maps ?? '?'}개`);
    if (res.mood) line(`분위기: ${res.mood.note}`);
    if (fi.feels.length || fi.level != null) line(`느낌·강도: ${fi.feels.join('·') || '-'} · 강도 ${fi.level ?? '-'}${fi.requested != null && fi.requested !== fi.level ? ` (요청 ${fi.requested}, 위험 창으로 낮춤)` : ''}`);
    for (const d of fi.safety?.downgraded ?? []) line(`낮춤: 박 ${d.from}~${d.to} ${d.reason} · 강도 ${d.intensityFrom}→${d.intensityTo}${d.hom ? ' · HallOfMirrors 끔' : ''}`);
    for (const nt of res.notes) line(`메모: ${nt}`);
    const rows = [['#', '묶음', '필터 수', '필터', 'Bloom 세기/thr/색', '배경', '트랙', 'HoM', '포인트', '근거(쌍 제작자)', '위험(추정)']];
    for (const c of res.candidates) rows.push([
      String(c.index), c.group ?? '-', `${c.filters.length}${c.rare ? ' 드묾' : ''}${c.experimental ? ' 실험적' : ''}`, c.filters.map((f) => `${f.filter} ${f.intensity}`).join(' + ') || '(없음)', c.bloom.off ? `끔(밝은 배경) #${c.bloom.color}` : `${c.bloom.intensity}/${c.bloom.threshold} #${c.bloom.color}`,
      c.background ? '#' + c.background.color : '-', c.track ? `#${c.track.color} ${c.track.rel ?? ''} ${c.track.style}`.replace(/  +/g, ' ') : '-', c.hom ? '켬' : '-',
      c.point ? (c.point.event ? `${c.point.event} ${JSON.stringify(c.point.params).replace(/[{}"]/g, '')} ${c.point.beats}박` : `${c.point.filter} ${c.point.intensity} ${c.point.beats}박`) : '-',
      c.basis.noFilters ? '필터 없음' : c.basis.single ? '1필터' : c.basis.pairs ? c.basis.pairs.map((p: any) => p.authors).join(',') + (c.basis.unpaired ? ' 없는쌍' : '') + (c.basis.triple ? ` (3중 ${c.basis.triple.authors})` : '') + (c.basis.longPoint ? ' 포인트장기' : '') : (c.from ?? '라이브러리'),
      c.risk.level === 'ok' ? 'ok' : `${c.risk.level}: ${c.risk.reasons.map((r) => r.rule).join(',')}`,
    ]);
    const w = rows[0].map((_, i) => Math.max(...rows.map((r) => [...r[i]].reduce((s, ch) => s + (/[가-힣]/.test(ch) ? 2 : 1), 0))));
    for (const r of rows) line(r.map((v, i) => (i === r.length - 1 ? v : v + ' '.repeat(w[i] - [...v].reduce((s, ch) => s + (/[가-힣]/.test(ch) ? 2 : 1), 0)))).join('  ').trimEnd());
    for (const c of res.candidates) for (const r of c.risk.reasons) line(`  #${c.index} ${r.text}${r.estimated ? ' (추정)' : ''}`);
    if (res.diverse?.on) line(`다양성: 후보 ${res.diverse.pool}개에서 ${res.candidates.length}개 · 쌍별 최소 거리 ${res.diverse.minDist} · 고른 묶음 ${JSON.stringify(res.diverse.picked)}`);
    if (res.candidates.some((c) => c.settingsOps)) line('설정: 배경 op 가 있는 후보는 settingsOps(showDefaultBGIfNoImage=false)를 작업 복사본에 같이 적용 (--json 의 candidates[i].settingsOps → vfx batch, 또는 vfx settings <레벨> showDefaultBGIfNoImage=false)');
    const ax = `${base !== 'deco' ? `--base ${base} ` : ''}--random ${random}${filters ? ` --filters ${filters[0] === filters[1] ? filters[0] : `${filters[0]}-${filters[1]}`}` : ''}`;
    line(`ops: vfx looks --seed ${seed} ${ax} --mode ${res.modeUsed} … --json 의 candidates[i].ops(+pointOps) → vfx batch <레벨> @ops.json --dry-run`);
    line(`저장: vfx looks save <태그> --seed ${seed} --index i ${ax} --mode ${res.modeUsed} --n ${n} (같은 옵션)`);
    return 0;
  } catch (e: any) {
    if (!(e instanceof LooksError)) {
      if (e instanceof Error && /longFilters/.test(e.message)) e = new LooksError(e.message, '통계 파일을 확인하세요.');
      else { io.err(`내부 오류: ${e?.stack || e}\n`); return 3; }
    }
    if (jsonMode) json({ ok: false, error: e.message, hint: e.hint });
    else { io.err(`오류: ${e.message}\n`); if (e.hint) io.err(`고치는 법: ${e.hint}\n`); }
    return 2;
  }
}

export { riskCheck, statsGaps };
