<script setup lang="ts">
import { computed, nextTick, onMounted, ref, shallowRef, watch } from 'vue';
import type { Prompt } from '../src/judgment/prompt.ts';
import AppLayout from './AppLayout.vue';
import PageHeader from './PageHeader.vue';
import { plural } from './format.ts';
import { activeRun, lastRun, logs, startRunWithStream, stopRun, streamState, type ActiveRunSnapshot, type RunSelection } from './run-stream.ts';
import { dismissToast, toast } from './triage.ts';

type Estimate = {
  promptId: number; promptTitle: string; selection: RunSelection; matchingJobs: number;
  estimatedInputTokens: number; estimatedCostUsd: number; issues: string[];
  resumableRun: { id: number } | null; skippedMissingInUse?: number;
};
const selections = { 'not-judged': 'Not judged', stale: 'Stale', all: 'All' } satisfies Record<RunSelection, string>;
const selectionLabel = (selection: string) => selections[selection as RunSelection] ?? selection;
const statuses = { running: 'Running', stopping: 'Stopping…', stopped: 'Stopped', completed: 'Completed', 'finalization-failed': 'Finalization failed' };
const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 });
const dollars = (usd: number) => `$${usd.toFixed(4)}`;
const prompts = shallowRef<Prompt[]>([]);
const promptId = ref<number>();
const selection = ref<RunSelection>('not-judged');
const estimate = shallowRef<Estimate>();
const loadingPrompts = ref(true);
const promptError = ref('');
const estimateError = ref('');
const actionError = ref('');
const starting = ref(false);
const stopping = ref(false);
const finishedHere = shallowRef<ActiveRunSnapshot | null>(null);
const run = computed(() => activeRun.value ?? finishedHere.value);
const locked = computed(() => Boolean(activeRun.value) || starting.value || streamState.value === 'waiting');
const startDisabled = computed(() => locked.value || streamState.value === 'connecting' || !estimate.value?.matchingJobs || !!estimate.value.issues.length);
const resumeNote = computed(() => estimate.value?.resumableRun ? `This will resume unfinished Run #${estimate.value.resumableRun.id}.` : '');

async function get<T>(url: string, fallback: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(url, { signal });
  if (response.ok) return response.json() as Promise<T>;
  const result = await response.json().catch(() => null) as { error?: string } | null;
  throw new Error(result?.error ?? fallback);
}

onMounted(async () => {
  try {
    prompts.value = (await get<Prompt[]>('/api/prompts', 'Could not load Prompts')).filter(prompt => !prompt.archived);
    promptId.value = prompts.value[0]?.id;
  } catch (error) {
    promptError.value = error instanceof Error ? error.message : 'Could not load Prompts';
  } finally {
    loadingPrompts.value = false;
  }
});

watch([promptId, selection, finishedHere], async ([id, scope], _, onCleanup) => {
  estimate.value = undefined;
  estimateError.value = '';
  if (id === undefined) return;
  const request = new AbortController();
  onCleanup(() => request.abort());
  try {
    const result = await get<Estimate>(`/api/runs/estimate?promptId=${id}&selection=${scope}`, 'Could not estimate the Run', request.signal);
    if (!request.signal.aborted) estimate.value = result;
  } catch (error) {
    if (!request.signal.aborted) estimateError.value = error instanceof Error ? error.message : 'Could not estimate the Run';
  }
}, { flush: 'sync' });

watch(lastRun, result => {
  finishedHere.value = result;
  if (!result) return;
  actionError.value = '';
});

async function start() {
  const plan = estimate.value;
  if (startDisabled.value || !plan) return;
  const details = [
    `Start Run with ${plan.promptTitle}?`,
    `${selections[plan.selection]} · ${plural(plan.matchingJobs, 'Job')} · est. ${dollars(plan.estimatedCostUsd)}`,
    resumeNote.value,
  ].filter(Boolean).join('\n');
  if (!window.confirm(details)) return;
  if (plan.resumableRun && toast.value?.message === `Run #${plan.resumableRun.id} stopped.`) dismissToast();
  actionError.value = '';
  starting.value = true;
  try {
    await startRunWithStream(plan.promptId, plan.selection);
  } catch (error) {
    actionError.value = error instanceof Error ? error.message : 'Could not start the Run';
  } finally {
    starting.value = false;
  }
}

async function stop(event: MouseEvent) {
  if (stopping.value) return;
  const { runId, sessionsCount } = (event.currentTarget as HTMLButtonElement).dataset;
  stopping.value = true;
  actionError.value = '';
  try {
    await stopRun({ id: Number(runId), sessionsCount: Number(sessionsCount) });
  } catch (error) {
    actionError.value = error instanceof Error ? error.message : 'Could not stop the Run';
    stopping.value = false;
  }
}

const now = ref(Date.now());
let receivedAt = now.value;
watch(activeRun, (snapshot, previous, onCleanup) => {
  now.value = receivedAt = Date.now();
  if (!snapshot || previous?.id !== snapshot.id || previous.sessionsCount !== snapshot.sessionsCount) stopping.value = false;
  if (!snapshot) return;
  if (previous?.id !== snapshot.id) finishedHere.value = null;
  if (snapshot.status === 'finalization-failed') return;
  const timer = setInterval(() => { now.value = Date.now(); }, 1000);
  onCleanup(() => clearInterval(timer));
}, { immediate: true });

function duration(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

const elapsed = computed(() => (run.value?.elapsedMs ?? 0) + (activeRun.value && activeRun.value.status !== 'finalization-failed' ? Math.max(0, now.value - receivedAt) : 0));
const eta = computed(() => {
  const current = activeRun.value;
  if (current?.status !== 'running') return '';
  if (!current.processed || !elapsed.value) return 'ETA —';
  const remainingMs = elapsed.value * (current.total - current.processed) / current.processed;
  return `ETA ${duration(Math.ceil(remainingMs / 1000) * 1000)}`;
});
const retrySeconds = computed(() => run.value?.waitingRetry
  ? Math.max(0, Math.ceil((Date.parse(run.value.waitingRetry.retryAt) - now.value) / 1000)) : 0);

const logArea = ref<HTMLTextAreaElement>();
watch(logs, async () => {
  const before = logArea.value;
  if (before && before.scrollHeight - before.scrollTop - before.clientHeight > 24) return;
  await nextTick();
  if (logArea.value) logArea.value.scrollTop = logArea.value.scrollHeight;
}, { immediate: true });
</script>

<template>
  <AppLayout>
    <PageHeader title="Runs">Judge Inbox Jobs with one saved Prompt.</PageHeader>
    <section class="panel run-monitor" aria-labelledby="new-run-title">
      <h2 id="new-run-title" class="panel-title">new run · Inbox Jobs</h2>
      <form class="run-form" @submit.prevent="start">
        <label>Prompt
          <select v-model="promptId" name="prompt" class="input-sm" :disabled="locked || !prompts.length">
            <option v-if="!prompts.length" :value="undefined">{{ loadingPrompts ? 'Loading Prompts…' : 'No Prompts available' }}</option>
            <option v-for="prompt in prompts" :key="prompt.id" :value="prompt.id">{{ prompt.title }}</option>
          </select>
        </label>
        <label>Selection
          <select v-model="selection" name="selection" class="input-sm" :disabled="locked">
            <option v-for="(label, scope) in selections" :key="scope" :value="scope">{{ label }}</option>
          </select>
        </label>
        <button type="submit" class="btn-primary" :disabled="startDisabled"
          :title="activeRun ? 'Parallel runs are disabled for now' : undefined">{{ starting ? 'Starting…' : 'Start Run' }}</button>
        <span v-if="estimate?.matchingJobs && !estimate.issues.length" class="run-note">
          {{ number.format(estimate.matchingJobs) }} {{ estimate.matchingJobs === 1 ? 'Job' : 'Jobs' }} · ~{{ number.format(estimate.estimatedInputTokens) }} tokens · est. {{ dollars(estimate.estimatedCostUsd) }}
        </span>
      </form>
      <p v-if="promptError || estimateError" class="run-error" role="alert">{{ promptError || estimateError }}</p>
      <p v-else-if="estimate?.issues.length" class="run-error" role="alert">{{ estimate.issues.join(' ') }}</p>
      <p v-else-if="estimate && !estimate.matchingJobs" class="run-note">No matching Jobs for this Selection.</p>
      <p v-else-if="promptId !== undefined && !estimate" class="run-note">Estimating…</p>
      <p v-else-if="!loadingPrompts && !prompts.length" class="run-note">Save a Prompt on the <RouterLink to="/judgment">Judgment</RouterLink> page first.</p>
      <p v-if="estimate?.skippedMissingInUse && !estimate.issues.length" class="run-note">
        Skipping {{ plural(estimate.skippedMissingInUse, 'Job') }} with Not judged In use Prompts.
      </p>
      <p v-if="resumeNote && estimate?.matchingJobs" class="run-note">{{ resumeNote }}</p>
      <p v-if="actionError" class="run-error" role="alert">{{ actionError }}</p>
      <p v-else-if="streamState === 'error'" class="run-error" role="alert">Run stream disconnected. Reload to check the Run status.</p>

      <section v-if="run" class="run-live" aria-labelledby="run-title">
        <div class="runs-head">
          <h3 id="run-title">Run #{{ run.id }} · {{ run.promptTitle }} · {{ selectionLabel(run.selection) }}</h3>
          <span class="run-note"><strong class="run-status" :class="run.status">{{ statuses[run.status] }}</strong> · {{ plural(run.sessionsCount, 'session') }}</span>
        </div>
        <p v-if="run.status === 'finalization-failed'" class="run-error" role="alert">Could not save the Run’s final status. Restart the server to recover the Run.</p>
        <p v-if="run.waitingRetry" class="run-note">429 wait · Retrying in {{ retrySeconds }}s</p>
        <dl class="stat-strip">
          <div class="stat"><dt class="k">Progress</dt><dd class="v">{{ number.format(run.processed) }} / {{ number.format(run.total) }} <small>{{ run.total ? Math.round(run.processed / run.total * 100) : 0 }}%</small></dd></div>
          <div class="stat"><dt class="k">Answered</dt><dd class="v">{{ number.format(run.answered) }}</dd></div>
          <div class="stat"><dt class="k">Reused</dt><dd class="v">{{ number.format(run.reused) }}</dd></div>
          <div class="stat" :class="{ 'is-error': run.failed }"><dt class="k">Errors</dt><dd class="v">{{ number.format(run.failed) }}</dd></div>
          <div class="stat"><dt class="k">Tokens</dt><dd class="v">{{ number.format(run.inputTokens) }} in <small>{{ number.format(run.outputTokens) }} out</small></dd></div>
          <div class="stat"><dt class="k">Est. cost</dt><dd class="v">{{ dollars(run.inputTokens * 0.042 / 1_000_000) }}</dd></div>
          <div class="stat"><dt class="k">Run time</dt><dd class="v">{{ duration(elapsed) }} <small v-if="eta">{{ eta }}</small></dd></div>
        </dl>
        <textarea ref="logArea" aria-label="Run event and error log" wrap="off" readonly :value="logs.join('\n')" />
        <button v-if="run.status === 'running' || run.status === 'stopping'" :key="`${run.id}:${run.sessionsCount}`"
          class="btn-primary run-stop" type="button" :data-run-id="run.id" :data-sessions-count="run.sessionsCount"
          :disabled="stopping || run.status === 'stopping'" @click="stop">
          {{ stopping || run.status === 'stopping' ? 'Stopping…' : 'Stop Run' }}
        </button>
      </section>
    </section>
  </AppLayout>
</template>
