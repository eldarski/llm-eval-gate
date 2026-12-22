export type Pair = { base: number[]; head: number[] };

type Statistic = (xs: Float64Array) => number;

export const mean: Statistic = xs => xs.reduce((a, b) => a + b, 0) / xs.length;

/** The smallest value that at least 95% of the values do not exceed (nearest rank). */
export const p95: Statistic = xs => xs.toSorted()[Math.ceil(0.95 * xs.length) - 1]!;

const ITERATIONS = 10_000;

/**
 * One-sided permutation test: how often would run-to-run noise alone make `head` exceed `base` by this much?
 *
 * If the two versions behave the same, then within one case it does not matter which version a run came from.
 * So the labels are shuffled inside each case, never across cases: an easy case and a hard case, or a short and a
 * long prompt, are not comparable. The test makes no assumption about the distribution, so it works for pass/fail,
 * for skewed latencies and for a percentile.
 */
export function noiseProbability(cases: Pair[], statistic: Statistic): number {
  const base = new Float64Array(cases.reduce((n, c) => n + c.base.length, 0));
  const head = new Float64Array(cases.reduce((n, c) => n + c.head.length, 0));
  const pools = cases.map(c => ({ runs: [...c.base, ...c.head], split: c.base.length }));
  const difference = () => {
    let b = 0;
    let h = 0;
    for (const { runs, split } of pools) {
      for (let i = 0; i < runs.length; i++) {
        if (i < split) base[b++] = runs[i]!;
        else head[h++] = runs[i]!;
      }
    }
    return statistic(head) - statistic(base);
  };

  const observed = difference();
  if (observed <= 0) return 1;
  const random = mulberry32(1); // fixed seed: the same results always give the same verdict
  let asLarge = 0;
  for (let i = 0; i < ITERATIONS; i++) {
    for (const { runs } of pools) shuffle(runs, random);
    if (difference() >= observed - 1e-12) asLarge++;
  }
  return (asLarge + 1) / (ITERATIONS + 1);
}

function shuffle(xs: number[], random: () => number): void {
  for (let i = xs.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [xs[i], xs[j]] = [xs[j]!, xs[i]!];
  }
}

export function mulberry32(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}
