<script setup lang="ts">
import { computed, nextTick, reactive, ref, shallowRef, watch } from 'vue';
import type { RunEstimate } from '../src/runs/runner.ts';
import AppLayout from './AppLayout.vue';
import PageHeader from './PageHeader.vue';
import { fmtUtcTimestamp, plural } from './format.ts';
import { setJudgmentMode } from './judgment-mode.ts';
import {
  activeRun, lastRun, logs, queue, selectionSummary, startRunWithStream, stopRun, streamState,
  type ActiveRunSnapshot,
} from './run-stream.ts';
import { dismissToast, toast } from './triage.ts';

const buckets = ['not-run', 'incomplete', 'stale', 'stopped', 'invalid'] as const;
type Bucket = typeof buckets[number];
const labels: Record<Bucket, string> = {
  'not-run': 'Not run', incomplete: 'Incomplete', stale: 'Stale', stopped: 'Stopped', invalid: 'Invalid',
};
const origins: Record<string, string> = { intake: 'Intake', run: 'Run', preview: 'Preview' };
const statuses = { running: 'Running', stopping: 'Stopping…', stopped: 'Stopped', completed: 'Completed', 'finalization-failed': 'Finalization failed' };
const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 });
const dollars = (usd: number) => `$${usd.toFixed(4)}`;
const checked = reactive<Record<Bucket, boolean>>({
  'not-run': true, incomplete: true, stale: true, stopped: false, invalid: false,
});
const all = ref(false);
const workers = ref(4);
const estimate = shallowRef<RunEstimate>();
const loadingEstimate = ref(true);
const estimateError = ref('');
const actionError = ref('');
const starting = ref(false);
const stopping = ref(false);
const finishedHere = shallowRef<ActiveRunSnapshot | null>(null);
const run = computed(() => activeRun.value ?? finishedHere.value);
const locked = computed(() => Boolean(activeRun.value) || starting.value);
const workersValid = computed(() => Number.isInteger(workers.value) && workers.value >= 1 && workers.value <= 8);
const selectionKey = () => all.value ? 'all' : buckets.filter(bucket => checked[bucket]).join(',');
const startDisabled = computed(() => locked.value || !workersValid.value || loadingEstimate.value || !estimate.value?.pipelineEnabled
  || !(estimate.value.matchingJobs || estimate.value.resumableRun));
const resumeNote = computed(() => estimate.value?.resumableRun ? `This will resume unfinished Run #${estimate.value.resumableRun.id}.` : '');
const estimateLine = computed(() => estimate.value
  ? `up to ${number.format(estimate.value.estimatedCalls)} JEV calls · est. ${dollars(estimate.value.estimatedCostUsd)}` : '');

async function get<T>(url: string, fallback: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(url, { signal });
  if (response.ok) return response.json() as Promise<T>;
  const result = await response.json().catch(() => null) as { error?: string } | null;
  throw new Error(result?.error ?? fallback);
}

watch([selectionKey, finishedHere], async ([key], _, onCleanup) => {
  estimate.value = undefined;
  estimateError.value = '';
  if (!key) { loadingEstimate.value = false; return; }
  loadingEstimate.value = true;
  const request = new AbortController();
  onCleanup(() => request.abort());
  try {
    const query = key === 'all' ? 'all=true' : `selections=${key}`;
    const result = await get<RunEstimate>(`/api/runs/estimate?${query}`, 'Could not estimate the Run', request.signal);
    if (!request.signal.aborted && selectionKey() === key) estimate.value = result;
  } catch (error) {
    if (!request.signal.aborted) estimateError.value = error instanceof Error ? error.message : 'Could not estimate the Run';
  } finally {
    if (!request.signal.aborted) loadingEstimate.value = false;
  }
}, { immediate: true });

watch(lastRun, result => {
  finishedHere.value = result;
  if (result) actionError.value = '';
});

async function start() {
  const plan = estimate.value;
  if (startDisabled.value || !plan) return;
  const scope = selectionSummary(plan.selection);
  const details = [
    'Start a Pipeline Run?',
    `${scope} · ${plural(workers.value, 'worker')} · ${plural(plan.matchingJobs, 'Job')}`,
    estimateLine.value,
    resumeNote.value,
  ].filter(Boolean).join('\n');
  if (!window.confirm(details)) return;
  if (plan.resumableRun && toast.value?.message === `Run #${plan.resumableRun.id} stopped.`) dismissToast();
  actionError.value = '';
  starting.value = true;
  try {
    await startRunWithStream(plan.selection === 'all'
      ? { all: true, workers: workers.value }
      : { selections: plan.selection.split(','), workers: workers.value });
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
  if (!snapshot || snapshot.status === 'finalization-failed') return;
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
  return `ETA ${duration(Math.ceil(elapsed.value * (current.total - current.processed) / current.processed / 1000) * 1000)}`;
});
const jevWait = computed(() => {
  const wait = run.value?.waitingRetry;
  if (!wait) return '';
  if (wait.probing) return 'checking JEV availability';
  const seconds = Math.max(0, Math.ceil((Date.parse(wait.retryAt) - now.value) / 1000));
  return `JEV 429 wait · retrying in ${seconds}s`;
});
const progress = computed(() => {
  const current = run.value;
  if (!current) return '';
  return `${number.format(current.processed)} / ${number.format(current.total)} ${current.total ? Math.round(current.processed / current.total * 100) : 0}%`;
});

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
    <PageHeader title="Runs / Queue">Run the current Pipeline over selected Jobs, and watch the live Queue.</PageHeader>
    <section class="panel run-monitor" aria-labelledby="new-run-title">
      <h2 id="new-run-title" class="panel-title">Pipeline Run</h2>
      <form class="run-form" @submit.prevent="start">
        <fieldset class="run-checks">
          <legend>Selection</legend>
          <label v-for="bucket in buckets" :key="bucket">
            <input v-model="checked[bucket]" type="checkbox" :name="bucket" :disabled="locked || all">
            {{ labels[bucket] }}
            <span class="num">{{ estimate ? number.format(estimate.counts[bucket]) : '—' }}</span>
          </label>
          <label>
            <input v-model="all" type="checkbox" name="all" :disabled="locked">
            All
            <span class="num">{{ estimate ? number.format(estimate.counts.all) : '—' }}</span>
          </label>
        </fieldset>
        <label>Workers
          <input v-model.number="workers" name="workers" class="input-sm" type="number" min="1" max="8" step="1" :disabled="locked">
        </label>
        <button type="submit" class="btn-primary" :disabled="startDisabled">{{ starting ? 'Starting…' : 'Start Run' }}</button>
        <span v-if="loadingEstimate" class="run-note" role="status"><span class="judge-loader" aria-hidden="true"></span> Counting Jobs and estimating…</span>
        <span v-else-if="estimateLine && estimate?.pipelineEnabled" class="run-note">{{ estimateLine }}</span>
      </form>
      <p v-if="estimate && !estimate.pipelineEnabled" class="run-error" role="alert">
        The Pipeline is disabled. <RouterLink to="/pipeline">Configure it on Pipeline</RouterLink> before starting.
      </p>
      <p v-else-if="estimateError" class="run-error" role="alert">{{ estimateError }}</p>
      <p v-else-if="estimate?.issues.length" class="run-error" role="alert">{{ estimate.issues.join(' ') }}</p>
      <p v-else-if="!selectionKey()" class="run-note">Choose at least one selection.</p>
      <p v-else-if="estimate && !estimate.matchingJobs && !estimate.resumableRun" class="run-note">No matching Jobs for this selection.</p>
      <p v-if="!workersValid" class="run-error" role="alert">Workers must be from 1 to 8.</p>
      <p v-if="resumeNote && (estimate?.matchingJobs || estimate?.resumableRun)" class="run-note">{{ resumeNote }}</p>
      <p v-if="actionError" class="run-error" role="alert">{{ actionError }}</p>
      <p v-else-if="streamState === 'error'" class="run-error" role="alert">Live Queue disconnected. Reload to restore it.</p>

      <section class="run-queue" aria-labelledby="queue-title">
        <h2 id="queue-title" class="panel-title">Queue</h2>
        <p v-if="!queue && streamState === 'connecting'" class="run-note" role="status"><span class="judge-loader" aria-hidden="true"></span> Connecting to the Queue…</p>
        <p v-else-if="!queue" class="run-note">Waiting for the live Queue.</p>
        <template v-else>
          <ul class="description-counts" aria-label="Description Check counts">
            <li><span class="num">{{ number.format(queue.descriptionCounts.passedFromIntake) }}</span> passed from Intake</li>
            <li><span class="num">{{ number.format(queue.descriptionCounts.passedFromJobPage) }}</span> passed from Job Page</li>
            <li><span class="num">{{ number.format(queue.descriptionCounts.invalid) }}</span> Invalid</li>
            <li><span class="num">{{ number.format(queue.descriptionCounts.unchecked) }}</span> Unchecked</li>
          </ul>
          <p class="run-note">Intake queue · {{ number.format(queue.intakeQueueDepth) }}</p>
          <p class="run-note">
            {{ plural(queue.deferred.count, 'deferred Job Page') }}
            <template v-if="queue.deferred.earliestRefreshAfter"> · next retry {{ fmtUtcTimestamp(queue.deferred.earliestRefreshAfter) }}</template>
          </p>
          <p v-if="!queue.inFlight.length" class="run-note">No Jobs in flight.</p>
          <ul v-else class="run-inflight">
            <li v-for="job in queue.inFlight" :key="job.jobId">
              {{ job.title?.trim() || job.url }} · {{ origins[job.origin] ?? job.origin }} · {{ job.step ?? '—' }}
              · <RouterLink :to="`/judgment/${job.jobId}`" @click="setJudgmentMode('debug')">Debug</RouterLink>
            </li>
          </ul>
        </template>
      </section>

      <section v-if="run" class="run-live" aria-labelledby="run-title">
        <div class="runs-head">
          <h2 id="run-title">Run #{{ run.id }} · {{ selectionSummary(run.selection) }}</h2>
          <span class="run-note">
            <strong class="run-status" :class="run.status">{{ statuses[run.status] }}</strong>
            · {{ plural(run.sessionsCount, 'session') }} · {{ plural(run.workers, 'worker') }} · {{ progress }}
          </span>
        </div>
        <p v-if="run.status === 'finalization-failed'" class="run-error" role="alert">Could not save the Run’s final status. Restart the server to recover the Run.</p>
        <p v-if="jevWait" class="run-note">{{ jevWait }}</p>
        <dl class="stat-strip">
          <div class="stat"><dt class="k">Finished</dt><dd class="v">{{ number.format(run.jobsFinished) }}</dd></div>
          <div class="stat"><dt class="k">Stopped</dt><dd class="v">{{ number.format(run.jobsStopped) }}</dd></div>
          <div class="stat" :class="{ 'is-error': run.jobsError }"><dt class="k">Error</dt><dd class="v">{{ number.format(run.jobsError) }}</dd></div>
          <div class="stat"><dt class="k">Deferred</dt><dd class="v">{{ number.format(run.jobsDeferred) }}</dd></div>
          <div class="stat"><dt class="k">Answered</dt><dd class="v">{{ number.format(run.answered) }}</dd></div>
          <div class="stat"><dt class="k">Reused</dt><dd class="v">{{ number.format(run.reused) }}</dd></div>
          <div class="stat" :class="{ 'is-error': run.failed }"><dt class="k">Failed</dt><dd class="v">{{ number.format(run.failed) }}</dd></div>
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
