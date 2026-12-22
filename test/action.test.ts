import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { text } from 'node:stream/consumers';
import { afterEach, beforeEach, expect, it } from 'vitest';

// These tests run the bundled action the way GitHub runs it: as a process, with inputs in the environment.
const ACTION = resolve('dist/index.cjs');
const MODEL = `
import { text } from 'node:stream/consumers';
const { prompt } = JSON.parse(await text(process.stdin));
if (prompt.includes('CRASH')) { console.error('no such model'); process.exit(1); }
console.log(JSON.stringify({ text: prompt.includes('good') ? 'yes' : 'no | @someone \`x\`', latency_ms: 5 }));
`;
const EVAL = `
target: { provider: command, command: [node, model.mjs], prompt: prompt.txt }
cases:
  - { id: one, vars: { q: a }, checks: [{ type: exact, value: 'yes' }] }
  - { id: two, vars: { q: b }, checks: [{ type: exact, value: 'yes' }] }
`;

let dir: string;
beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), 'gate-'))));
afterEach(() => rmSync(dir, { recursive: true }));

function version(name: string, prompt: string, config = EVAL): string {
  const root = join(dir, name);
  mkdirSync(root);
  writeFileSync(join(root, 'model.mjs'), MODEL);
  writeFileSync(join(root, 'prompt.txt'), prompt);
  if (config) writeFileSync(join(root, 'eval-gate.yml'), config);
  return root;
}

async function act(cwd: string, env: Record<string, string> = {}) {
  const child = spawn(process.execPath, [ACTION], { cwd, env: { PATH: process.env.PATH, ...env } });
  const [out, code] = await Promise.all([text(child.stdout), new Promise(done => child.on('close', done))]);
  return { out, code };
}

it('passes when both versions are equally good', async () => {
  const { code, out } = await act(version('head', 'good {{q}}'), { 'INPUT_BASE-DIR': version('base', 'good, older {{q}}') });
  expect(out).toContain('passed');
  expect(code).toBe(0);
});

it('blocks a prompt change that breaks the answers, using the prompt of each version', async () => {
  const { code, out } = await act(version('head', 'worse {{q}}'), { 'INPUT_BASE-DIR': version('base', 'good {{q}}') });
  expect(out).toMatch(/Pass rate \| 100\.0% \| 0\.0% \| \*\*worse than the base/);
  expect(code).toBe(1);
});

it('does not block a pull request that repairs a bad base', async () => {
  const { code } = await act(version('head', 'good {{q}}'), { 'INPUT_BASE-DIR': version('base', 'worse {{q}}') });
  expect(code).toBe(0);
});

it('has nothing to compare with when the pull request adds the eval', async () => {
  const { code, out } = await act(version('head', 'worse {{q}}'), { 'INPUT_BASE-DIR': version('base', 'good {{q}}', '') });
  expect(out).toContain('No base to compare with');
  expect(code).toBe(0);
});

it('reports exit code 2, not a verdict, when the model cannot be called', async () => {
  const { code, out } = await act(version('head', 'CRASH {{q}}'));
  expect(out).toMatch(/::error::The eval could not run: .*no such model/);
  expect(code).toBe(2);
});

it.each([
  ['a misspelled setting', EVAL.replace('cases:', 'run: 3\ncases:'), 'Unrecognized key'],
  ['a repeated case id', EVAL.replace('id: two', 'id: one'), 'used twice'],
  ['a judge check without a judge', EVAL.replace("type: exact, value: 'yes'", 'type: judge, rubric: polite'), 'needs a `judge`'],
  ['a cost limit without a price', EVAL.replace('cases:', 'gate: { mean_cost_usd: { max: 1 } }\ncases:'), 'needs target.price'],
])('refuses %s', async (_, config, message) => {
  const { code, out } = await act(version('head', 'good {{q}}', config));
  expect(out).toContain(message);
  expect(code).toBe(2);
});

it('refuses a prompt variable that a case does not set', async () => {
  const { code, out } = await act(version('head', 'good {{question}}'));
  expect(out).toContain('The prompt uses {{question}}');
  expect(code).toBe(2);
});

async function github(run: (env: Record<string, string>) => Promise<void>, status = 200) {
  const comments: { id: number; body: string }[] = [{ id: 1, body: 'A person wrote this' }];
  const server = createServer(async (req, res) => {
    const body = await text(req);
    res.writeHead(status, { 'content-type': 'application/json' });
    if (req.method === 'POST') comments.push({ id: comments.length + 1, ...JSON.parse(body) });
    if (req.method === 'PATCH') Object.assign(comments.find(c => req.url!.endsWith(`/comments/${c.id}`))!, JSON.parse(body));
    res.end(JSON.stringify(comments));
  });
  await new Promise<void>(done => server.listen(0, done));
  const event = join(dir, 'event.json');
  writeFileSync(event, JSON.stringify({ pull_request: { number: 7 } }));
  await run({
    GITHUB_API_URL: `http://localhost:${(server.address() as AddressInfo).port}`,
    GITHUB_REPOSITORY: 'o/r',
    GITHUB_EVENT_PATH: event,
    GITHUB_STEP_SUMMARY: join(dir, 'summary.md'),
    'INPUT_GITHUB-TOKEN': 'token',
  });
  server.close();
  return comments;
}

it('writes one comment on the pull request and updates it on the next push', async () => {
  const comments = await github(async env => {
    await act(version('head', 'worse {{q}}'), env);
    await act(version('fixed', 'good {{q}}'), env);
  });
  expect(comments).toHaveLength(2);
  expect(comments[0]!.body).toBe('A person wrote this');
  expect(comments[1]!.body).not.toContain('### Cases that fail'); // the second report replaced the first
  expect(readFileSync(join(dir, 'summary.md'), 'utf8')).toContain('### Cases that fail');
});

it('keeps model output inside its table cell', async () => {
  const { out } = await act(version('head', 'worse {{q}}'));
  expect(out).toContain(`| \`expected "yes", got "no \\| @someone 'x'"\` |`);
});

it('keeps the verdict when the token may not comment, as in a pull request from a fork', async () => {
  await github(async env => {
    const { code, out } = await act(version('head', 'good {{q}}'), env);
    expect(out).toContain('::warning::No comment on the pull request: GitHub answered 403');
    expect(code).toBe(0);
  }, 403);
});
