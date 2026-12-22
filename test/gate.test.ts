import { expect, it } from 'vitest';
import type { Config } from '../src/config.ts';
import { judgeResults } from '../src/gate.ts';
import type { Sample } from '../src/run.ts';
import { mulberry32, noiseProbability, mean } from '../src/stats.ts';

const config = (gate: Partial<Config['gate']>) =>
  ({
    target: { price: { input: 1, output: 1 } },
    gate: { false_alarm_rate: 0.05, pass_rate: { max_drop: 0 }, p95_latency_ms: {}, mean_cost_usd: {}, ...gate },
  }) as Config;

const samples = (n: number, of: (i: number) => Partial<Sample> & { pass?: boolean }) =>
  Array.from({ length: n }, (_, i): Sample => {
    const { pass = true, ...rest } = of(i);
    return { failures: pass ? [] : ['wrong'], latencyMs: 100, costUsd: 1, ...rest };
  });

/** 20 cases with 5 runs each. Case difficulty and latency differ, as in a real eval. */
function simulate(seed: number, drop: number) {
  const random = mulberry32(seed);
  return Array.from({ length: 20 }, (_, i) => {
    const rate = [1, 0.95, 0.9, 0.7][i % 4]!;
    const run = (p: number) => samples(5, () => ({ pass: random() < p, latencyMs: (200 + 100 * i) * (1 - Math.log(1 - random()) / 3) }));
    return { id: `${i}`, base: run(rate), head: run(rate - drop) };
  });
}
const blockedShare = (trials: number, drop: number, gate: Partial<Config['gate']>) =>
  mean(Float64Array.from({ length: trials }, (_, t) => (judgeResults(config(gate), simulate(1000 + t, drop)).passed ? 0 : 1)));

it('rarely blocks an unchanged version, although its pass rate is often lower by chance', () => {
  const gate = { pass_rate: { max_drop: 0 }, p95_latency_ms: { max_increase: 0 } };
  expect(blockedShare(100, 0, gate)).toBeLessThanOrEqual(0.08);
  const lower = Array.from({ length: 100 }, (_, t) => judgeResults(config(gate), simulate(1000 + t, 0)).metrics[0]!).filter(m => m.head < m.base!);
  expect(lower.length).toBeGreaterThan(30);
}, 120_000);

it('blocks a clear drop', () => {
  expect(blockedShare(50, 0.25, {})).toBeGreaterThan(0.9);
}, 120_000);

it('sees one case that breaks completely among cases that do not change', () => {
  const stable = Array.from({ length: 19 }, () => ({ base: [0, 0, 0, 0, 0], head: [0, 0, 0, 0, 0] }));
  const broken = { base: [0, 0, 0, 0, 0], head: [1, 1, 1, 1, 1] };
  expect(noiseProbability([...stable, broken], mean)).toBeCloseTo(1 / 252, 2); // 252 ways to deal 5 of 10 labels
});

it('finds a small steady change that the differences between cases would hide', () => {
  // Every run got worse by 1. Mixed across cases, that is nothing next to the gap between 1 and 900.
  const steady = [1, 900].map(value => ({ base: Array(5).fill(value), head: Array(5).fill(value + 1) }));
  expect(noiseProbability(steady, mean)).toBeLessThan(0.001);
});

it('blocks higher latency and cost, each beyond its own allowance', () => {
  const slower = [{ id: 'a', base: samples(20, i => ({ latencyMs: 100 + i })), head: samples(20, i => ({ latencyMs: 200 + i, costUsd: 1.1 })) }];
  const { metrics } = judgeResults(config({ p95_latency_ms: { max_increase: 0.2 }, mean_cost_usd: { max_increase: 0.2 } }), slower);
  expect(metrics.map(m => m.problems)).toEqual([[], ['worse than the base'], []]);
});

it('accepts a real drop that is smaller than the allowed drop', () => {
  const small = [{ id: 'a', base: samples(200, () => ({})), head: samples(200, i => ({ pass: i >= 10 })) }];
  expect(judgeResults(config({ pass_rate: { max_drop: 0.04 } }), small).passed).toBe(false);
  expect(judgeResults(config({ pass_rate: { max_drop: 0.06 } }), small).passed).toBe(true);
});

it('applies absolute limits without a base', () => {
  const only = [{ id: 'a', head: samples(10, i => ({ pass: i > 2 })) }];
  expect(judgeResults(config({ pass_rate: { min: 0.7 } }), only).passed).toBe(true);
  expect(judgeResults(config({ pass_rate: { min: 0.8 } }), only).passed).toBe(false);
});
