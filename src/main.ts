import { appendFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { comment } from './comment.ts';
import { loadConfig } from './config.ts';
import { judgeResults } from './gate.ts';
import { report } from './report.ts';
import { runEval } from './run.ts';

/** Exit code 0: passed. 1: blocked. 2: the eval could not run, so there is no verdict. */
async function main(): Promise<number> {
  const { values } = parseArgs({ options: { config: { type: 'string' }, base: { type: 'string' } } });
  const { env } = process;
  const path = values.config ?? (env.INPUT_CONFIG || 'eval-gate.yml');
  const baseDir = values.base ?? env['INPUT_BASE-DIR'];
  const root = process.cwd();

  const config = loadConfig(root, path);
  if (baseDir && !existsSync(baseDir)) throw new Error(`The base directory "${baseDir}" does not exist`);
  // A pull request that adds the first config has nothing to compare with.
  const baseRoot = baseDir && existsSync(join(baseDir, path)) ? resolve(baseDir) : undefined;
  const base = baseRoot ? { target: loadConfig(baseRoot, path).target, root: baseRoot } : undefined;

  const results = await runEval(config, { target: config.target, root }, base);
  const verdict = judgeResults(config, results);
  const text = report(config, results, verdict);

  console.log(text);
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, text);
  if (env['INPUT_GITHUB-TOKEN']) {
    // The verdict must not depend on the comment: a pull request from a fork has a read-only token.
    await comment(text, path, env['INPUT_GITHUB-TOKEN'], env).catch(error => console.log(`::warning::No comment on the pull request: ${error.message}`));
  }
  return verdict.passed ? 0 : 1;
}

main().then(
  code => (process.exitCode = code),
  error => {
    console.log(`::error::The eval could not run: ${String(error?.message ?? error).replaceAll('%', '%25').replaceAll('\n', '%0A')}`);
    process.exitCode = 2;
  },
);
