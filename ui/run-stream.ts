import { shallowRef } from 'vue';
import { refreshCounts, showToast } from './triage.ts';

import type { RefreshOptions, RefreshScope } from '../src/runs/refresh.ts';
import type { ActiveRunSnapshot, QueueSnapshot } from '../src/runs/runner.ts';
import type { SelectionBucket } from '../src/runs/selection.ts';

export type { ActiveRunSnapshot, QueueSnapshot };

export type PipelineRunStart = { all: true; workers: number } | { selections: string[]; workers: number };

export const selectionLabels: Record<SelectionBucket, string> = {
  'not-run': 'Not run', incomplete: 'Incomplete', stale: 'Stale', stopped: 'Stopped', invalid: 'Invalid',
};
export const selectionBuckets = Object.keys(selectionLabels) as SelectionBucket[];
export const refreshScopeLabels: Record<RefreshScope, string> = { visible: 'Visible Jobs', closed: 'Closed Jobs', inconclusive: 'Inconclusive', all: 'All' };

export function selectionSummary(selection: string) {
  if (selection === 'all') return 'All';
  return selection.split(',').filter(Boolean)
    .map(part => Object.hasOwn(selectionLabels, part) ? selectionLabels[part as SelectionBucket] : part).join(', ');
}

export const activeRun = shallowRef<ActiveRunSnapshot | null>(null);
export const lastRun = shallowRef<ActiveRunSnapshot | null>(null);
export const queue = shallowRef<QueueSnapshot | null>(null);
export const logs = shallowRef<string[]>([]);
export const sidebarRun = shallowRef<ActiveRunSnapshot | null>(null);
export const streamState = shallowRef<'idle' | 'connecting' | 'streaming' | 'error'>('idle');

let source: EventSource | null = null;
let opened = false;
let starting = false;
let rejectOpen: ((error: Error) => void) | null = null;
let resolveOpen: (() => void) | null = null;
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
  if (previous?.id !== run.id || previous.status !== run.status || remaining <= 0) publishSidebar();
  else sidebarTimer ??= setTimeout(publishSidebar, remaining);
  streamState.value = 'streaming';
}

function closeStream(state: 'idle' | 'error') {
  source?.close();
  source = null;
  opened = false;
  rejectOpen?.(new Error('Could not open the Run stream'));
  rejectOpen = null;
  resolveOpen = null;
  activeRun.value = null;
  publishSidebar();
  streamState.value = state;
}

function openStream() {
  const feed = source = new EventSource('/api/runs/stream');
  opened = false;
  streamState.value = 'connecting';
  feed.addEventListener('open', () => {
    if (source !== feed) return;
    opened = true;
    resolveOpen?.();
  });
  feed.addEventListener('queue', (message: MessageEvent<string>) => {
    if (source !== feed) return;
    queue.value = JSON.parse(message.data) as QueueSnapshot;
    streamState.value = 'streaming';
  });
  feed.addEventListener('state', (message: MessageEvent<string>) => {
    if (source !== feed) return;
    const state = JSON.parse(message.data) as { active: true; run: ActiveRunSnapshot } | { active: false; run: null };
    streamState.value = 'streaming';
    if (!state.active) {
      activeRun.value = null;
      publishSidebar();
      return;
    }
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
    activeRun.value = null;
    publishSidebar();
    streamState.value = 'streaming';
    void refreshCounts();
    showToast('runs', `Run #${run.id} ${run.status === 'completed' ? 'completed' : 'stopped'}.`);
  });
  feed.addEventListener('error', () => {
    if (source === feed) closeStream('error');
  });
  return feed;
}

export function connectIfRunning() {
  if (!source && typeof EventSource !== 'undefined') openStream();
}

async function ensureStream() {
  if (typeof EventSource === 'undefined') throw new Error('This browser does not support Run streaming');
  if (!source) openStream();
  if (opened) return;
  const feed = source!;
  await new Promise<void>((resolve, reject) => {
    rejectOpen = reject;
    resolveOpen = () => { rejectOpen = null; resolveOpen = null; resolve(); };
    if (opened && source === feed) resolveOpen();
  });
  if (source !== feed) throw new Error('Could not open the Run stream');
}

export const startRunWithStream = (options: PipelineRunStart) => startWithStream('start', options);
export const startRefreshRunWithStream = (options: RefreshOptions) => startWithStream('refresh/start', options);

async function startWithStream(action: 'start' | 'refresh/start', options: PipelineRunStart | RefreshOptions) {
  if (activeRun.value) throw new Error(activeRun.value.kind === 'refresh' ? 'A Refresh Run is already active' : 'A Pipeline Run is already active');
  if (starting) throw new Error('A Run is already starting');
  starting = true;
  try {
    await ensureStream();
    await postRun(action, options);
  } finally {
    starting = false;
  }
}

async function postRun(action: 'start' | 'refresh/start' | 'stop', body: PipelineRunStart | RefreshOptions | { runId: number; sessionsCount: number }) {
  const response = await fetch(`/api/runs/${action}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  if (!response.ok) {
    const result = await response.json().catch(() => null) as { error?: string } | null;
    throw new Error(result?.error ?? (action === 'refresh/start' ? 'Could not start the Refresh Run' : `Could not ${action} the Run`));
  }
}

export function stopRun({ id, sessionsCount }: Pick<ActiveRunSnapshot, 'id' | 'sessionsCount'>) {
  return postRun('stop', { runId: id, sessionsCount });
}

export function clearLastRun() {
  lastRun.value = null;
  if (!activeRun.value) logs.value = [];
}

export function resetRunStream() {
  closeStream('idle');
  clearLastRun();
  queue.value = null;
  starting = false;
}
