import type { Config } from './config.ts';
import type { Metric, Verdict } from './gate.ts';
import type { CaseResult, Sample } from './run.ts';

const SHOWN_CASES = 10;

const format: Record<Metric['name'], (value: number) => string> = {
  'Pass rate': v => `${(v * 100).toFixed(1)}%`,
  'p95 latency': v => `${Math.round(v)} ms`,
  'Mean cost': v => `$${v.toFixed(6)}`,
};

export function report(config: Config, results: CaseResult[], verdict: Verdict): string {
  const compared = results[0]!.base !== undefined;
  const lines = [
    `## LLM eval gate: ${verdict.passed ? 'passed' : 'blocked'}`,
    '',
    `${results.length} cases, ${config.runs} runs each${compared ? ', on this branch and on the base' : '. No base to compare with, so only absolute limits apply.'}`,
    '',
    '| Metric | Base | This branch | Result |',
    '|---|---:|---:|---|',
    ...verdict.metrics.map(m => `| ${m.name} | ${m.base === undefined ? '-' : format[m.name](m.base)} | ${format[m.name](m.head)} | ${result(m)} |`),
  ];

  const changed = results
    .map(r => ({ id: r.id, head: passes(r.head), base: r.base && passes(r.base), reason: r.head.flatMap(s => s.failures)[0] }))
    .filter(r => (r.base === undefined ? r.head < config.runs : r.head !== r.base))
    .sort((a, b) => a.head - (a.base ?? 0) - (b.head - (b.base ?? 0)));
  if (changed.length) {
    lines.push(
      '',
      compared ? '### Cases that changed' : '### Cases that fail',
      '',
      '| Case | Base | This branch | First failure on this branch |',
      '|---|---:|---:|---|',
      ...changed
        .slice(0, SHOWN_CASES)
        .map(r => `| ${code(r.id)} | ${r.base === undefined ? '-' : `${r.base}/${config.runs}`} | ${r.head}/${config.runs} | ${r.reason ? code(r.reason) : ''} |`),
    );
    if (changed.length > SHOWN_CASES) lines.push('', `${changed.length - SHOWN_CASES} more not shown.`);
  }
  if (compared) {
    lines.push('', `<sub>A metric blocks when it is worse than allowed and noise alone would give a change this large at most ${percent(verdict.significance)} of the time.</sub>`);
  }
  return `${lines.join('\n')}\n`;
}

function result(m: Metric): string {
  const noise = m.noise === undefined ? '' : ` (noise alone does this ${m.noise < 0.001 ? 'less than 0.1%' : percent(m.noise)} of the time)`;
  if (m.problems.length) return `**${m.problems.join(', ')}**${noise}`;
  return m.noise === undefined ? 'ok' : `ok, within noise${noise}`;
}

const percent = (p: number) => `${Number((p * 100).toPrecision(2))}%`;
const passes = (samples: Sample[]) => samples.filter(s => !s.failures.length).length;

/** Model output is untrusted: as inline code it cannot add links, mentions or table cells. */
function code(text: string): string {
  const flat = text.replace(/\s+/g, ' ').replaceAll('`', "'").replaceAll('|', '\\|').trim();
  return `\`${flat.length > 120 ? `${flat.slice(0, 119)}…` : flat}\``;
}
