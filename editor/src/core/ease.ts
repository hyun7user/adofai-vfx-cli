// Penner easing functions by ADOFAI ease name (unknown names fall back to Linear).
const PI = Math.PI, c1 = 1.70158, c2 = c1 * 1.525, c3 = c1 + 1, c4 = (2 * PI) / 3, c5 = (2 * PI) / 4.5;
const bounceOut = (x: number) => {
  const n1 = 7.5625, d1 = 2.75;
  if (x < 1 / d1) return n1 * x * x;
  if (x < 2 / d1) return n1 * (x -= 1.5 / d1) * x + 0.75;
  if (x < 2.5 / d1) return n1 * (x -= 2.25 / d1) * x + 0.9375;
  return n1 * (x -= 2.625 / d1) * x + 0.984375;
};
const E: Record<string, (x: number) => number> = {
  Linear: (x: number) => x,
  InSine: (x: number) => 1 - Math.cos((x * PI) / 2), OutSine: (x: number) => Math.sin((x * PI) / 2), InOutSine: (x: number) => -(Math.cos(PI * x) - 1) / 2,
  InQuad: (x: number) => x * x, OutQuad: (x: number) => 1 - (1 - x) * (1 - x), InOutQuad: (x: number) => (x < 0.5 ? 2 * x * x : 1 - (-2 * x + 2) ** 2 / 2),
  InCubic: (x: number) => x ** 3, OutCubic: (x: number) => 1 - (1 - x) ** 3, InOutCubic: (x: number) => (x < 0.5 ? 4 * x ** 3 : 1 - (-2 * x + 2) ** 3 / 2),
  InQuart: (x: number) => x ** 4, OutQuart: (x: number) => 1 - (1 - x) ** 4, InOutQuart: (x: number) => (x < 0.5 ? 8 * x ** 4 : 1 - (-2 * x + 2) ** 4 / 2),
  InQuint: (x: number) => x ** 5, OutQuint: (x: number) => 1 - (1 - x) ** 5, InOutQuint: (x: number) => (x < 0.5 ? 16 * x ** 5 : 1 - (-2 * x + 2) ** 5 / 2),
  InExpo: (x: number) => (x === 0 ? 0 : 2 ** (10 * x - 10)), OutExpo: (x: number) => (x === 1 ? 1 : 1 - 2 ** (-10 * x)),
  InOutExpo: (x: number) => (x === 0 ? 0 : x === 1 ? 1 : x < 0.5 ? 2 ** (20 * x - 10) / 2 : (2 - 2 ** (-20 * x + 10)) / 2),
  InCirc: (x: number) => 1 - Math.sqrt(1 - x * x), OutCirc: (x: number) => Math.sqrt(1 - (x - 1) ** 2),
  InOutCirc: (x: number) => (x < 0.5 ? (1 - Math.sqrt(1 - (2 * x) ** 2)) / 2 : (Math.sqrt(1 - (-2 * x + 2) ** 2) + 1) / 2),
  InBack: (x: number) => c3 * x ** 3 - c1 * x * x, OutBack: (x: number) => 1 + c3 * (x - 1) ** 3 + c1 * (x - 1) ** 2,
  InOutBack: (x: number) => (x < 0.5 ? ((2 * x) ** 2 * ((c2 + 1) * 2 * x - c2)) / 2 : ((2 * x - 2) ** 2 * ((c2 + 1) * (x * 2 - 2) + c2) + 2) / 2),
  InElastic: (x: number) => (x === 0 ? 0 : x === 1 ? 1 : -(2 ** (10 * x - 10)) * Math.sin((x * 10 - 10.75) * c4)),
  OutElastic: (x: number) => (x === 0 ? 0 : x === 1 ? 1 : 2 ** (-10 * x) * Math.sin((x * 10 - 0.75) * c4) + 1),
  InOutElastic: (x: number) => (x === 0 ? 0 : x === 1 ? 1 : x < 0.5 ? -(2 ** (20 * x - 10) * Math.sin((20 * x - 11.125) * c5)) / 2 : (2 ** (-20 * x + 10) * Math.sin((20 * x - 11.125) * c5)) / 2 + 1),
  InBounce: (x: number) => 1 - bounceOut(1 - x), OutBounce: bounceOut,
  InOutBounce: (x: number) => (x < 0.5 ? (1 - bounceOut(1 - 2 * x)) / 2 : (1 + bounceOut(2 * x - 1)) / 2),
  Flash: (x: number) => x, InFlash: (x: number) => x * x, OutFlash: (x: number) => 1 - (1 - x) * (1 - x), InOutFlash: (x: number) => (x < 0.5 ? 2 * x * x : 1 - (-2 * x + 2) ** 2 / 2),
};
export function ease(name: string | undefined, x: number): number { return (E[name || 'Linear'] || E.Linear)(Math.min(1, Math.max(0, x))); }
