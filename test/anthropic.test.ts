import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { text } from 'node:stream/consumers';
import { afterEach, expect, it, vi } from 'vitest';
import { createCaller } from '../src/models.ts';

let server: Server;
afterEach(() => {
  server.close();
  vi.unstubAllEnvs();
});

it('sends the request, retries an overload, and times only the attempt that answered', async () => {
  const bodies: Record<string, unknown>[] = [];
  server = createServer(async (req, res) => {
    bodies.push(JSON.parse(await text(req)));
    res.setHeader('content-type', 'application/json');
    if (bodies.length === 1) {
      res.writeHead(529, { 'retry-after': '1' });
      return res.end('{"type":"error","error":{"type":"overloaded_error","message":"busy"}}');
    }
    const content = [{ type: 'thinking', thinking: '', signature: 's' }, { type: 'text', text: 'billing' }];
    res.end(JSON.stringify({ id: 'm', type: 'message', role: 'assistant', model: 'claude-haiku-5-5', stop_reason: 'end_turn', content, usage: { input_tokens: 1000, output_tokens: 100 } }));
  });
  await new Promise<void>(resolve => server.listen(0, resolve));
  vi.stubEnv('ANTHROPIC_API_KEY', 'test');
  vi.stubEnv('ANTHROPIC_BASE_URL', `http://localhost:${(server.address() as AddressInfo).port}`);

  const call = createCaller(
    { provider: 'anthropic', model: 'claude-haiku-5-5', max_tokens: 50, params: { output_config: { effort: 'low' } }, price: { input: 1, output: 10 } },
    '.',
  );
  const reply = await call({ prompt: 'Hello', vars: {} });

  expect(bodies).toHaveLength(2);
  expect(bodies[1]).toMatchObject({ model: 'claude-haiku-5-5', max_tokens: 50, output_config: { effort: 'low' }, messages: [{ role: 'user', content: 'Hello' }] });
  expect(reply.text).toBe('billing');
  expect(reply.costUsd).toBeCloseTo(0.002);
  expect(reply.latencyMs).toBeLessThan(900); // the retry waited 1 second
});
