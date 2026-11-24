import { shallowRef } from 'vue';
import type { AgentStatus } from '../src/agent/hub.ts';

export type { AgentStatus };

export const agentStatus = shallowRef<AgentStatus>({ status: 'disconnected' });

let source: EventSource | null = null;
const applyCooldowns = new Map<string, number>();

export function connectAgentStream() {
  if (source || typeof EventSource === 'undefined') return;
  const feed = source = new EventSource('/api/agent/stream');
  feed.addEventListener('message', (message: MessageEvent<string>) => {
    if (source !== feed) return;
    try {
      agentStatus.value = JSON.parse(message.data) as AgentStatus;
    } catch {}
  });
  feed.addEventListener('error', () => {
    if (source === feed) agentStatus.value = { status: 'disconnected' };
  });
}

export async function disconnectAgent() {
  const response = await fetch('/api/agent/disconnect', { method: 'POST' });
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { error?: string } | null;
    throw new Error(body?.error ?? 'Could not disconnect Browser Agent');
  }
}

export function markApplyCooldown(url: string) {
  applyCooldowns.set(url, Date.now() + 15_000);
}

export function applyCooldownRemainingMs(url: string) {
  const until = applyCooldowns.get(url);
  if (!until) return 0;
  const remaining = until - Date.now();
  if (remaining <= 0) {
    applyCooldowns.delete(url);
    return 0;
  }
  return remaining;
}

export function resetAgentStream() {
  source?.close();
  source = null;
  agentStatus.value = { status: 'disconnected' };
  applyCooldowns.clear();
}
