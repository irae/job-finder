import { afterEach, expect, it, vi } from 'vitest';
import { evaluate } from '../../../src/judgment/evaluate.ts';
import { callJev, JevError } from '../../../src/judgment/jev.ts';

const input = { state: 'Olá 🚀', questions: {} };

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

it.each([
  ['7', 7000], ['Thu, 01 Jan 2026 00:00:05 GMT', 5000], ['Wed, 31 Dec 2025 23:59:00 GMT', 0],
  ['1.5', null], ['-1', null], ['Jan 2, 2026', null], ['garbage', null], [null, null],
])('reports HTTP 429 and parses Retry-After %j', async (header, retryAfterMs) => {
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-01-01T00:00:00Z'));
  vi.stubEnv('TYPESAFE_API_KEY', 'test-key');
  const fetch = vi.fn(async (_url: string, _options: RequestInit) => new Response('', { status: 429,
    headers: header === null ? {} : { 'Retry-After': header } }));
  vi.stubGlobal('fetch', fetch);
  await expect(callJev(input)).rejects.toBeInstanceOf(JevError);
  const body = fetch.mock.calls[0]![1].body as string;
  const result = await evaluate(callJev, input);
  expect(result).toEqual({ status: 'Failed', reason: 'JEV returned HTTP 429.', httpStatus: 429,
    retryAfterMs, errorKind: 'http', requestBytes: Buffer.byteLength(body) });
  expect(Buffer.byteLength(body)).toBeGreaterThan(body.length);
});

it.each([
  [async () => { throw new DOMException('timeout', 'TimeoutError'); }, 'timeout'],
  [async () => { throw new TypeError('offline'); }, 'network'],
  [async () => new Response('not JSON'), 'invalid_response'],
  [async () => Response.json({ answers: {} }), 'invalid_response'],
])('classifies failures at the JEV boundary as %j', async (fetch, errorKind) => {
  vi.stubEnv('TYPESAFE_API_KEY', 'test-key');
  vi.stubGlobal('fetch', fetch);
  expect(await evaluate(callJev, input)).toMatchObject({ status: 'Failed', errorKind, retryAfterMs: null, requestBytes: 57 });
});

it('retains the successful HTTP status from the real adapter', async () => {
  vi.stubEnv('TYPESAFE_API_KEY', 'test-key');
  vi.stubGlobal('fetch', async () => Response.json({ model: 'stub', answers: {} }, { status: 201 }));
  expect(await evaluate(callJev, input)).toMatchObject({ answer: { model: 'stub' }, httpStatus: 201, errorKind: null });
});

it('evaluates a legacy JEV stub and retains usage plus serialized request size', async () => {
  expect(await evaluate(async () => ({ model: 'stub', answers: {}, usage: { input_tokens: 7, output_tokens: 2 } }), input))
    .toMatchObject({ answer: { model: 'stub' }, inputTokens: 7, outputTokens: 2, httpStatus: null, retryAfterMs: null,
      errorKind: null, requestBytes: 57 });
});
