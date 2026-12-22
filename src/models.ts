import { spawn } from 'node:child_process';
import Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import type { Model } from './config.ts';

export type Reply = { text: string; latencyMs: number; costUsd?: number };
export type Request = { prompt: string; vars: Record<string, string> };
export type Caller = (request: Request) => Promise<Reply>;

/** `root` is the checkout that a `command` runs in, so the base version runs the base code. */
export function createCaller(model: Model, root: string): Caller {
  const cost = (input: number, output: number) =>
    model.price && (input * model.price.input + output * model.price.output) / 1_000_000;

  if (model.provider === 'command') {
    return async request => {
      const start = performance.now();
      const reply = CommandReply.parse(JSON.parse(await run(model.command, JSON.stringify(request), root, model.timeout_ms)));
      const latencyMs = reply.latency_ms ?? performance.now() - start;
      if (model.price && (reply.input_tokens === undefined || reply.output_tokens === undefined)) {
        throw new Error('A command with a price must print input_tokens and output_tokens');
      }
      return { text: reply.text, latencyMs, costUsd: cost(reply.input_tokens ?? 0, reply.output_tokens ?? 0) };
    };
  }

  // The SDK retries rate limits, overload and network errors. Each attempt is timed on its own (below),
  // so a retry does not look like a slow model.
  let client: Anthropic | undefined;
  return async ({ prompt }) => {
    let start = 0;
    client ??= new Anthropic({ maxRetries: 5 });
    const timed = client.withOptions({
      fetch: (url, init) => {
        start = performance.now();
        return fetch(url, init);
      },
    });
    const message = await timed.messages.create({
      ...model.params,
      model: model.model,
      max_tokens: model.max_tokens,
      messages: [{ role: 'user', content: prompt }],
      stream: false,
    });
    // No fallback model: an answer from another model would hide what this version does.
    // A refusal has no text, so it fails its checks like any other wrong answer.
    const text = message.content.map(block => (block.type === 'text' ? block.text : '')).join('');
    return { text, latencyMs: performance.now() - start, costUsd: cost(message.usage.input_tokens, message.usage.output_tokens) };
  };
}

const CommandReply = z.object({
  text: z.string(),
  latency_ms: z.number().nonnegative().optional(),
  input_tokens: z.number().nonnegative().optional(),
  output_tokens: z.number().nonnegative().optional(),
});

function run(command: string[], stdin: string, cwd: string, timeout: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command[0]!, command.slice(1), { cwd, timeout, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => (stdout += chunk));
    child.stderr.on('data', chunk => (stderr += chunk));
    child.on('error', reject);
    child.on('close', (code, signal) =>
      code === 0 ? resolve(stdout) : reject(new Error(`${command.join(' ')} stopped with ${signal ?? `exit code ${code}`}: ${stderr.trim().slice(-500)}`)),
    );
    child.stdin.on('error', () => {}); // the program may exit without reading; its exit code decides
    child.stdin.end(stdin);
  });
}
