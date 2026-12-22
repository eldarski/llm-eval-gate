import { describe, expect, it } from 'vitest';
import { failure } from '../src/checks.ts';

const judge = (verdict: string) => async () => ({ text: verdict, latencyMs: 1 });

describe('checks', () => {
  it('exact ignores surrounding space, and case on request', async () => {
    expect(await failure({ type: 'exact', value: 'bug', ignore_case: false }, ' bug\n', undefined)).toBeUndefined();
    expect(await failure({ type: 'exact', value: 'bug', ignore_case: false }, 'Bug', undefined)).toMatch('expected "bug"');
    expect(await failure({ type: 'exact', value: 'bug', ignore_case: true }, 'Bug', undefined)).toBeUndefined();
  });

  it('regex', async () => {
    expect(await failure({ type: 'regex', pattern: '^\\d+$', flags: '' }, '42', undefined)).toBeUndefined();
    expect(await failure({ type: 'regex', pattern: '^\\d+$', flags: '' }, 'forty', undefined)).toMatch('no match');
  });

  it('json_schema fails for text that is not JSON and for JSON of the wrong shape', async () => {
    const check = { type: 'json_schema' as const, schema: { type: 'object', required: ['id'], properties: { id: { type: 'number' } } } };
    expect(await failure(check, '{"id": 1}', undefined)).toBeUndefined();
    expect(await failure(check, '{"id": "1"}', undefined)).toMatch('must be number');
    expect(await failure(check, 'Sure! {"id": 1}', undefined)).toMatch('not JSON');
  });

  it('judge reads the verdict, also with text around it', async () => {
    const check = { type: 'judge' as const, rubric: 'polite' };
    expect(await failure(check, 'x', judge('{"reason": "ok", "pass": true}'))).toBeUndefined();
    expect(await failure(check, 'x', judge('```json\n{"reason": "rude", "pass": false}\n```'))).toBe('judge: rude');
  });

  it('an unreadable verdict is an error, not a failed answer', async () => {
    await expect(failure({ type: 'judge', rubric: 'polite' }, 'x', judge('I think it is fine'))).rejects.toThrow('did not return a verdict');
  });
});
