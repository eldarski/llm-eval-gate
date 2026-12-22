import type { Config } from './config.ts';
import type { CaseResult, Sample } from './run.ts';
import { mean, noiseProbability, p95 } from './stats.ts';

export type Metric = {
  name: 'Pass rate' | 'p95 latency' | 'Mean cost';
  head: number;
  base?: number;
  /** How often noise alone gives a change this large (a p-value). Only for a metric that got worse than allowed. */
  noise?: number;
  problems: string[];
};

export type Verdict = { passed: boolean; metrics: Metric[]; significance: number };

export function judgeResults(config: Config, results: CaseResult[]): Verdict {
  const { gate } = config;
  // `badness` is a value where higher is worse, so every metric uses the same one-sided test.
  const specs = [
    {
      name: 'Pass rate' as const,
      badness: (s: Sample) => (s.failures.length ? 1 : 0),
      statistic: mean,
      display: (bad: number) => 1 - bad,
      limit: gate.pass_rate.min === undefined ? undefined : 1 - gate.pass_rate.min,
      allowed: gate.pass_rate.max_drop === undefined ? undefined : (base: number) => base + gate.pass_rate.max_drop!,
    },
    {
      name: 'p95 latency' as const,
      badness: (s: Sample) => s.latencyMs,
      statistic: p95,
      display: (ms: number) => ms,
      limit: gate.p95_latency_ms.max,
      allowed: relative(gate.p95_latency_ms.max_increase),
    },
    {
      name: 'Mean cost' as const,
      badness: (s: Sample) => s.costUsd ?? NaN,
      statistic: mean,
      display: (usd: number) => usd,
      limit: gate.mean_cost_usd.max,
      allowed: relative(gate.mean_cost_usd.max_increase),
    },
  ].filter(spec => spec.name !== 'Mean cost' || config.target.price);

  // Several tests give several chances of a false alarm, so they share the allowed rate (Bonferroni).
  const compared = specs.filter(spec => spec.allowed).length;
  const significance = gate.false_alarm_rate / Math.max(compared, 1);

  const metrics = specs.map(({ name, badness, statistic, display, limit, allowed }): Metric => {
    const pairs = results.map(r => ({ head: r.head.map(badness), base: r.base?.map(badness) ?? [] }));
    const head = statistic(Float64Array.from(pairs.flatMap(p => p.head)));
    const metric: Metric = { name, head: display(head), problems: [] };
    if (limit !== undefined && head > limit + 1e-12) metric.problems.push('over the absolute limit');

    const base = statistic(Float64Array.from(pairs.flatMap(p => p.base)));
    if (!results[0]!.base || Number.isNaN(base)) return metric;
    metric.base = display(base);
    if (allowed && head > allowed(base) + 1e-12) {
      metric.noise = noiseProbability(pairs, statistic);
      if (metric.noise <= significance) metric.problems.push('worse than the base');
    }
    return metric;
  });
  return { passed: metrics.every(m => !m.problems.length), metrics, significance };
}

const relative = (increase: number | undefined) => (increase === undefined ? undefined : (base: number) => base * (1 + increase));
