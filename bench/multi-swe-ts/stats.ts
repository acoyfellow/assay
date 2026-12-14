export interface WilsonCI {
  readonly rate: number;
  readonly low: number;
  readonly high: number;
}

export interface McNemarResult {
  readonly bOnlyFirst: number;
  readonly cOnlySecond: number;
  readonly concordantPass: number;
  readonly concordantFail: number;
  readonly pValue: number;
}

export interface BootstrapCI {
  readonly meanDelta: number;
  readonly low: number;
  readonly high: number;
}

export const wilson95 = (passed: number, total: number): WilsonCI => {
  if (total <= 0) return { rate: 0, low: 0, high: 0 };
  const z = 1.959963984540054;
  const z2 = z * z;
  const p = passed / total;
  const denom = 1 + z2 / total;
  const center = (p + z2 / (2 * total)) / denom;
  const half = (z * Math.sqrt((p * (1 - p) + z2 / (4 * total)) / total)) / denom;
  return {
    rate: Number((p * 100).toFixed(2)),
    low: Number((Math.max(0, center - half) * 100).toFixed(2)),
    high: Number((Math.min(1, center + half) * 100).toFixed(2)),
  };
};

const logFactorial = (n: number): number => {
  let sum = 0;
  for (let i = 2; i <= n; i++) sum += Math.log(i);
  return sum;
};

const binomProb = (n: number, k: number): number =>
  Math.exp(logFactorial(n) - logFactorial(k) - logFactorial(n - k) - n * Math.LN2);

export const mcnemarExact = (
  pairs: ReadonlyArray<{ readonly first: boolean; readonly second: boolean }>,
): McNemarResult => {
  let bOnlyFirst = 0;
  let cOnlySecond = 0;
  let concordantPass = 0;
  let concordantFail = 0;
  for (const { first, second } of pairs) {
    if (first && second) concordantPass += 1;
    else if (!first && !second) concordantFail += 1;
    else if (first && !second) bOnlyFirst += 1;
    else cOnlySecond += 1;
  }
  const n = bOnlyFirst + cOnlySecond;
  if (n === 0) {
    return { bOnlyFirst, cOnlySecond, concordantPass, concordantFail, pValue: 1 };
  }
  const k = Math.min(bOnlyFirst, cOnlySecond);
  let tail = 0;
  for (let i = 0; i <= k; i++) tail += binomProb(n, i);
  const pValue = Math.min(1, Number((2 * tail).toFixed(6)));
  return { bOnlyFirst, cOnlySecond, concordantPass, concordantFail, pValue };
};

export const percentile = (values: ReadonlyArray<number>, p: number): number => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx] ?? 0;
};

export const pairedBootstrapDeltaCI = (
  deltas: ReadonlyArray<number>,
  iterations = 2000,
  seed = 20260416,
): BootstrapCI => {
  if (deltas.length === 0) return { meanDelta: 0, low: 0, high: 0 };
  const meanDelta = deltas.reduce((a, b) => a + b, 0) / deltas.length;
  let state = seed >>> 0;
  const rand = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const samples: number[] = [];
  for (let it = 0; it < iterations; it++) {
    let sum = 0;
    for (let i = 0; i < deltas.length; i++) {
      const idx = Math.floor(rand() * deltas.length);
      sum += deltas[idx] ?? 0;
    }
    samples.push(sum / deltas.length);
  }
  samples.sort((a, b) => a - b);
  const low = samples[Math.floor(0.025 * samples.length)] ?? meanDelta;
  const high = samples[Math.floor(0.975 * samples.length)] ?? meanDelta;
  return {
    meanDelta: Number(meanDelta.toFixed(4)),
    low: Number(low.toFixed(4)),
    high: Number(high.toFixed(4)),
  };
};
