// 정규화 박 (사용자 정의, techniques.original.md /공통): "bpm은 2n배로 낮춰서 150~300 bpm 사이 기준으로 얼불춤 180도를 한박이라 한다".
//   정규화 BPM = 실제 BPM(그 순간의 타일 BPM, SetSpeed 반영)을 2 로 거듭 나누거나 곱해 [150, 300) 에 넣은 값.
//   경계는 반열린 구간 하나로 정한다: 300 → 150, 150 → 150, 299.9 → 299.9, 600 → 150, 540 → 270, 120 → 240, 75 → 150.
//   1 정규화 박 = 정규화 BPM 에서 180° 타일 하나의 시간 = 60 / 정규화 BPM 초.
// 기법 매크로의 길이(beats·duration·inBeats …)를 이 박으로 읽고, 게임 필드(duration·angleOffset = 그 타일 BPM 의 박)로 바꿔 넣는다.
// 배치 위치(at 박 = 레벨 기본 BPM 박, 박 0 = 타일 1)는 바꾸지 않는다. 순수 함수(파일·DOM 없음).

export const NORM_LO = 150, NORM_HI = 300;

/** 실제 BPM → [150, 300) 의 정규화 BPM (2^n 배) */
export function normBpm(bpm: number): number {
  const b0 = Number(bpm);
  if (!(isFinite(b0) && b0 > 0)) throw new Error(`정규화 박: BPM 은 0 보다 큰 수입니다: ${bpm}`);
  let b = b0;
  while (b >= NORM_HI) b /= 2;
  while (b < NORM_LO) b *= 2;
  return b;
}

/** 1 정규화 박의 초 = 60 / normBpm(bpm) */
export const normBeatSec = (bpm: number) => 60 / normBpm(bpm);

/** 정규화 박 1 개가 게임 필드 박(fieldBpm 의 박) 몇 개인지. instantBpm = 그 순간 실제 BPM(기본 fieldBpm).
 *  fieldBpm = instantBpm 이면 2^n (예 540 → 2, 120 → 0.5, 200 → 1). */
export function normToFieldK(fieldBpm: number, instantBpm: number = fieldBpm): number {
  if (!(Number(fieldBpm) > 0)) throw new Error(`정규화 박: 필드 BPM 은 0 보다 큰 수입니다: ${fieldBpm}`);
  return Number(fieldBpm) / normBpm(instantBpm);
}

/** 정규화 박 n → 필드 박(fieldBpm 의 박) */
export const normToFieldBeats = (n: number, fieldBpm: number, instantBpm: number = fieldBpm) => n * normToFieldK(fieldBpm, instantBpm);
