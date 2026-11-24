// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
  agentStatus,
  applyCooldownRemainingMs,
  connectAgentStream,
  disconnectAgent,
  markApplyCooldown,
  resetAgentStream,
} from '../../../ui/agent-stream.ts';

class FakeEventSource extends EventTarget {
  static sources: FakeEventSource[] = [];
  closed = false;

  constructor(readonly url: string) {
    super();
    FakeEventSource.sources.push(this);
  }

  close() { this.closed = true; }

  send(data: unknown) {
    this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(data) }));
  }
}

beforeEach(() => {
  vi.stubGlobal('EventSource', FakeEventSource);
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ ok: true })));
});

afterEach(() => {
  resetAgentStream();
  FakeEventSource.sources = [];
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

test('shares one SSE connection and tracks disconnected, handshake, and connected states', () => {
  connectAgentStream();
  connectAgentStream();
  expect(FakeEventSource.sources).toHaveLength(1);
  const source = FakeEventSource.sources[0]!;
  expect(source.url).toBe('/api/agent/stream');
  expect(agentStatus.value).toEqual({ status: 'disconnected' });

  source.send({ status: 'handshake', otp: '042918', name: 'Codex', expiresAt: '2026-11-24T20:03:00.000Z' });
  expect(agentStatus.value).toEqual({
    status: 'handshake',
    otp: '042918',
    name: 'Codex',
    expiresAt: '2026-11-24T20:03:00.000Z',
  });

  source.send({ status: 'connected', name: 'Codex', connectedAt: '2026-11-24T20:01:00.000Z' });
  expect(agentStatus.value).toEqual({
    status: 'connected',
    name: 'Codex',
    connectedAt: '2026-11-24T20:01:00.000Z',
  });

  source.dispatchEvent(new Event('error'));
  expect(agentStatus.value).toEqual({ status: 'disconnected' });
  expect(source.closed).toBe(false);
});

test('disconnectAgent posts to /api/agent/disconnect and throws on failure', async () => {
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(Response.json({ ok: true }))
    .mockResolvedValueOnce(Response.json({ error: 'Server error' }, { status: 500 }));
  vi.stubGlobal('fetch', fetchMock);

  await disconnectAgent();
  expect(fetchMock).toHaveBeenCalledWith('/api/agent/disconnect', { method: 'POST' });

  await expect(disconnectAgent()).rejects.toThrow('Server error');
});

test('tracks 15-second apply cooldown per Job URL independently', () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-24T20:00:00.000Z'));

  const urlA = 'https://example.com/jobs/a';
  const urlB = 'https://example.com/jobs/b';

  expect(applyCooldownRemainingMs(urlA)).toBe(0);
  markApplyCooldown(urlA);
  expect(applyCooldownRemainingMs(urlA)).toBe(15_000);
  expect(applyCooldownRemainingMs(urlB)).toBe(0);

  vi.advanceTimersByTime(10_000);
  expect(applyCooldownRemainingMs(urlA)).toBe(5_000);

  vi.advanceTimersByTime(5_000);
  expect(applyCooldownRemainingMs(urlA)).toBe(0);
});
