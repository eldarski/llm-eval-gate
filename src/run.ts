import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { failure } from './checks.ts';
import type { Case, Config, Model } from './config.ts';
import { createCaller, type Caller } from './models.ts';

export type Sample = { failures: string[]; latencyMs: number; costUsd?: number };
export type CaseResult = { id: string; head: Sample[]; base?: Sample[] };
export type Version = { target: Model; root: string };

/** Runs every case `config.runs` times on both versions. The new version's cases and checks apply to both. */
export async function runEval(config: Config, head: Version, base: Version | undefined): Promise<CaseResult[]> {
  const judge = config.judge && createCaller(config.judge, head.root);
  const askHead = asker(head);
  const askBase = base && asker(base);
  const results: CaseResult[] = config.cases.map(c => ({ id: c.id, head: [], ...(base && { base: [] }) }));

  const sample = async (ask: Caller, item: Case, into: Sample[]) => {
    const reply = await ask({ prompt: '', vars: item.vars });
    const failures: string[] = [];
    for (const check of item.checks) {
      const reason = await failure(check, reply.text, judge);
      if (reason !== undefined) failures.push(reason);
    }
    into.push({ failures, latencyMs: reply.latencyMs, costUsd: reply.costUsd });
  };

  // The versions alternate, so a slow minute at the provider affects both and not only one.
  const jobs: (() => Promise<void>)[] = [];
  for (let run = 0; run < config.runs; run++) {
    config.cases.forEach((item, i) => {
      const result = results[i]!;
      const pair = [() => sample(askHead, item, result.head)];
      if (askBase) pair.push(() => sample(askBase, item, result.base!));
      jobs.push(...((run + i) % 2 ? pair.reverse() : pair));
    });
  }
  await inParallel(jobs, config.concurrency);
  return results;
}

/** Fills the version's own prompt template, then calls the version's own model. */
function asker({ target, root }: Version): Caller {
  const call = createCaller(target, root);
  const template = target.prompt === undefined ? '' : readFileSync(join(root, target.prompt), 'utf8');
  return ({ vars }) => call({ prompt: fill(template, vars), vars });
}

export function fill(template: string, vars: Record<string, string>): string {
  return template.replace(/\{\{\s*([\w-]+)\s*\}\}/g, (_, name: string) => {
    const value = vars[name];
    if (value === undefined) throw new Error(`The prompt uses {{${name}}}, but the case does not set it`);
    return value;
  });
}

/** Stops at the first error: a partly failed eval has no trustworthy verdict. */
async function inParallel(jobs: (() => Promise<void>)[], limit: number): Promise<void> {
  const queue = jobs.values();
  let stopped = false;
  const worker = async () => {
    for (const job of queue) {
      if (stopped) return;
      try {
        await job();
      } catch (error) {
        stopped = true;
        throw error;
      }
    }
  };
  await Promise.all(Array.from({ length: limit }, worker));
}
