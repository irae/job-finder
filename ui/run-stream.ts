import { shallowRef } from 'vue';

import type { ActiveRunSnapshot } from '../src/runs/runner.ts';
import type { RunSelection } from '../src/store/runs.ts';

export type { ActiveRunSnapshot, RunSelection };

export const activeRun = shallowRef<ActiveRunSnapshot | null>(null);
export const lastRun = shallowRef<ActiveRunSnapshot | null>(null);
export const logs = shallowRef<string[]>([]);
export const sidebarRun = shallowRef<ActiveRunSnapshot | null>(null);
export const streamState = shallowRef<'idle' | 'connecting' | 'waiting' | 'streaming' | 'error'>('idle');

let source: EventSource | null = null;
let pendingStart: EventSource | null = null;
let rejectOpen: ((error: Error) => void) | null = null;
let sidebarTimer: ReturnType<typeof setTimeout> | undefined;
let sidebarUpdatedAt = 0;

function publishSidebar() {
  clearTimeout(sidebarTimer);
  sidebarTimer = undefined;
  sidebarUpdatedAt = Date.now();
  sidebarRun.value = activeRun.value;
}

function updateRun(run: ActiveRunSnapshot) {
  const previous = activeRun.value;
  activeRun.value = run;
  const remaining = 10_000 - (Date.now() - sidebarUpdatedAt);
  if (previous?.id !== run.id || (previous.status === 'stopping') !== (run.status === 'stopping') || remaining <= 0) {
    publishSidebar();
  } else {
    sidebarTimer ??= setTimeout(publishSidebar, remaining);
  }
  streamState.value = 'streaming';
}

function closeStream(state: 'idle' | 'error') {
  source?.close();
  source = null;
  rejectOpen?.(new Error('Could not open the Run stream'));
  rejectOpen = null;
  activeRun.value = null;
  publishSidebar();
  streamState.value = state;
}

function openStream(startKey?: string) {
  const feed = source = new EventSource(`/api/runs/stream${startKey ? `?wait=true&startKey=${startKey}` : ''}`);
  streamState.value = 'connecting';
  feed.addEventListener('state', (message: MessageEvent<string>) => {
    if (source !== feed) return;
    const state = JSON.parse(message.data) as { active: true; run: ActiveRunSnapshot } | { active: false; run: null };
    if (!state.active) return closeStream('idle');
    if (!activeRun.value) clearLastRun();
    updateRun(state.run);
  });
  feed.addEventListener('log', (message: MessageEvent<string>) => {
    if (source !== feed) return;
    const { event, run } = JSON.parse(message.data) as {
      event: { at: string; kind: string; message: string }; run: ActiveRunSnapshot;
    };
    const line = `${event.at.slice(11, 19)} ${event.kind.toUpperCase()} ${event.message.replace(/[\r\n]+/g, ' ')}`;
    logs.value = [...logs.value.slice(-999), line];
    updateRun(run);
  });
  feed.addEventListener('end', (message: MessageEvent<string>) => {
    if (source !== feed) return;
    const { run } = JSON.parse(message.data) as { active: false; run: ActiveRunSnapshot };
    lastRun.value = run;
    closeStream('idle');
  });
  feed.addEventListener('error', () => {
    if (source === feed) closeStream('error');
  });
  return feed;
}

export function connectIfRunning() {
  if (!source && typeof EventSource !== 'undefined') openStream();
}

export async function startRunWithStream(promptId: number, selection: RunSelection) {
  if (typeof EventSource === 'undefined') throw new Error('This browser does not support Run streaming');
  if (activeRun.value || pendingStart) throw new Error('Parallel runs are disabled for now');
  closeStream('idle');
  const startKey = crypto.getRandomValues(new Uint32Array(4)).join('-');
  const feed = pendingStart = openStream(startKey);
  try {
    await new Promise<void>((resolve, reject) => {
      rejectOpen = reject;
      feed.addEventListener('open', () => {
        if (source !== feed) return;
        rejectOpen = null;
        if (streamState.value === 'connecting') streamState.value = 'waiting';
        resolve();
      }, { once: true });
    });
    if (source !== feed) throw new Error('Could not open the Run stream');
    await postRun('start', { promptId, selection, startKey });
  } catch (error) {
    if (source === feed && !(error instanceof RunRequestError && error.status === 409)) closeStream('error');
    throw error;
  } finally {
    if (pendingStart === feed) pendingStart = null;
  }
}

class RunRequestError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

async function postRun(action: 'start' | 'stop', start?: { promptId: number; selection: RunSelection; startKey: string }) {
  const response = await fetch(`/api/runs/${action}`, {
    method: 'POST', ...(start && {
      headers: { 'Content-Type': 'application/json', 'X-Run-Start-Key': start.startKey },
      body: JSON.stringify({ promptId: start.promptId, selection: start.selection }),
    }),
  });
  if (!response.ok) {
    const result = await response.json().catch(() => null) as { error?: string } | null;
    throw new RunRequestError(result?.error ?? `Could not ${action} the Run`, response.status);
  }
}

export function stopRun() {
  return postRun('stop');
}

export function clearLastRun() {
  lastRun.value = null;
  if (!activeRun.value) logs.value = [];
}

export function resetRunStream() {
  closeStream('idle');
  clearLastRun();
  pendingStart = null;
}
