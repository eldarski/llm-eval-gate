import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { z } from 'zod';

const Price = z.strictObject({ input: z.number().nonnegative(), output: z.number().nonnegative() });

/** A model called through the Anthropic API, or any program that reads JSON on stdin and prints JSON. */
const Model = z.discriminatedUnion('provider', [
  z.strictObject({
    provider: z.literal('anthropic'),
    model: z.string(),
    max_tokens: z.number().int().positive().default(16_000),
    /** Extra request fields, for example `output_config: { effort: low }`. */
    params: z.record(z.string(), z.unknown()).default({}),
    /** A template with {{variables}}, relative to the repository root. */
    prompt: z.string().optional(),
    /** USD per million tokens. Without it, cost is not measured. */
    price: Price.optional(),
  }),
  z.strictObject({
    provider: z.literal('command'),
    command: z.array(z.string()).min(1),
    timeout_ms: z.number().int().positive().default(120_000),
    prompt: z.string().optional(),
    price: Price.optional(),
  }),
]);

const Check = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('exact'), value: z.string(), ignore_case: z.boolean().default(false) }),
  z.strictObject({ type: z.literal('regex'), pattern: z.string(), flags: z.string().default('') }),
  z.strictObject({ type: z.literal('json_schema'), schema: z.record(z.string(), z.unknown()) }),
  z.strictObject({ type: z.literal('judge'), rubric: z.string() }),
]);

/** `max` is an absolute limit on the new version. `max_increase: 0.2` allows it to be 20% above the base. */
const Ceiling = z.strictObject({ max: z.number().positive().optional(), max_increase: z.number().nonnegative().optional() });

const Config = z
  .strictObject({
    target: Model,
    judge: Model.optional(),
    runs: z.number().int().positive().default(5),
    concurrency: z.number().int().positive().default(4),
    gate: z
      .strictObject({
        /** The chance of blocking an unchanged version, over all compared metrics together. */
        false_alarm_rate: z.number().gt(0).lt(1).default(0.05),
        pass_rate: z
          .strictObject({ min: z.number().min(0).max(1).optional(), max_drop: z.number().min(0).max(1).optional() })
          .default({ max_drop: 0 }),
        p95_latency_ms: Ceiling.default({}),
        mean_cost_usd: Ceiling.default({}),
      })
      .prefault({}),
    cases: z
      .array(z.strictObject({ id: z.string(), vars: z.record(z.string(), z.string()).default({}), checks: z.array(Check).min(1) }))
      .min(1),
  })
  .superRefine((config, ctx) => {
    const problem = (message: string) => ctx.addIssue({ code: 'custom', message });
    const ids = config.cases.map(c => c.id);
    for (const id of new Set(ids.filter((id, i) => ids.indexOf(id) !== i))) problem(`Case id "${id}" is used twice`);
    if (config.target.provider === 'anthropic' && !config.target.prompt) problem('target.prompt is required');
    if (!config.judge && config.cases.some(c => c.checks.some(k => k.type === 'judge'))) problem('A judge check needs a `judge` model');
    const cost = config.gate.mean_cost_usd;
    if ((cost.max !== undefined || cost.max_increase !== undefined) && !config.target.price) problem('A cost limit needs target.price');
  });

export type Config = z.infer<typeof Config>;
export type Model = z.infer<typeof Model>;
export type Check = z.infer<typeof Check>;
export type Case = Config['cases'][number];

export function loadConfig(root: string, path: string): Config {
  const result = Config.safeParse(parse(readFileSync(join(root, path), 'utf8')));
  if (!result.success) throw new Error(`${path} is not valid:\n${z.prettifyError(result.error)}`);
  return result.data;
}
