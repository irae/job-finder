<script setup lang="ts">
import { computed, nextTick, reactive, ref, shallowRef, watch } from 'vue';
import type { RefreshRunEstimate, RefreshScope } from '../src/runs/refresh.ts';
import type { RunEstimate } from '../src/runs/runner.ts';
import type { SelectionBucket } from '../src/runs/selection.ts';
import AppLayout from './AppLayout.vue';
import PageHeader from './PageHeader.vue';
import { fmtUtcTimestamp, plural } from './format.ts';
import { setJudgmentMode } from './judgment-mode.ts';
import {
  activeRun, lastRun, logs, queue, refreshScopeLabels, selectionBuckets as buckets, selectionLabels, selectionSummary,
  startRefreshRunWithStream, startRunWithStream, stopRun, streamState,
  type ActiveRunSnapshot,
} from './run-stream.ts';
import { dismissToast, toast } from './triage.ts';

const origins: Record<string, string> = { intake: 'Intake', run: 'Run', preview: 'Preview', refresh: 'Refresh Run' };
const statuses = { running: 'Running', stopping: 'Stopping…', stopped: 'Stopped', completed: 'Completed', 'finalization-failed': 'Finalization failed' };
const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 });
const dollars = (usd: number) => `$${usd.toFixed(4)}`;
const checked = reactive<Record<SelectionBucket, boolean>>({
  'not-run': true, incomplete: true, stale: true, stopped: false, invalid: false,
});
const all = ref(false);
const workers = ref(4);
const estimate = shallowRef<RunEstimate>();
const loadingEstimate = ref(true);
const estimateError = ref('');
const actionError = ref('');
const starting = ref<'pipeline' | 'refresh' | null>(null);
const stopping = ref(false);
const finishedHere = shallowRef<ActiveRunSnapshot | null>(null);
const run = computed(() => activeRun.value ?? finishedHere.value);
const locked = computed(() => Boolean(activeRun.value) || starting.value !== null);
const workersValid = computed(() => Number.isInteger(workers.value) && workers.value >= 1 && workers.value <= 8);
const selectionKey = () => all.value ? 'all' : buckets.filter(bucket => checked[bucket]).join(',');
const startDisabled = computed(() => locked.value || !workersValid.value || loadingEstimate.value || !estimate.value?.pipelineEnabled
  || !(estimate.value.matchingJobs || estimate.value.resumableRun));
const resumeNote = computed(() => estimate.value?.resumableRun ? `This will resume unfinished Run #${estimate.value.resumableRun.id}.` : '');
const estimateLine = computed(() => estimate.value
  ? `up to ${number.format(estimate.value.estimatedCalls)} JEV calls · est. ${dollars(estimate.value.estimatedCostUsd)}` : '');
const refreshScope = ref<RefreshScope>('visible');
const skipCheckedWithinDays = ref(7);
const refreshEstimate = shallowRef<RefreshRunEstimate>();
const loadingRefresh = ref(false);
const refreshError = ref('');
const daysValid = computed(() => refreshScope.value === 'inconclusive' || (Number.isSafeInteger(skipCheckedWithinDays.value) && skipCheckedWithinDays.value >= 0));
const refreshDisabled = computed(() => locked.value || !workersValid.value || !daysValid.value || loadingRefresh.value || !refreshEstimate.value?.matchingJobs);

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

watch([refreshScope, () => refreshScope.value === 'inconclusive' ? 0 : skipCheckedWithinDays.value, workers, finishedHere], async ([scope, days, count], _, onCleanup) => {
  refreshEstimate.value = undefined;
  refreshError.value = '';
  loadingRefresh.value = false;
  if (!daysValid.value || !workersValid.value) return;
  loadingRefresh.value = true;
  const request = new AbortController();
  onCleanup(() => request.abort());
  try {
    const result = await get<RefreshRunEstimate>(`/api/runs/refresh/estimate?scope=${scope}&skipCheckedWithinDays=${days}&workers=${count}`,
      'Could not estimate the Refresh Run', request.signal);
    if (!request.signal.aborted) refreshEstimate.value = result;
  } catch (error) {
    if (!request.signal.aborted) refreshError.value = error instanceof Error ? error.message : 'Could not estimate the Refresh Run';
  } finally {
    if (!request.signal.aborted) loadingRefresh.value = false;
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
  starting.value = 'pipeline';
  try {
    await startRunWithStream(plan.selection === 'all'
      ? { all: true, workers: workers.value }
      : { selections: plan.selection.split(','), workers: workers.value });
  } catch (error) {
    actionError.value = error instanceof Error ? error.message : 'Could not start the Run';
  } finally {
    starting.value = null;
  }
}

async function startRefresh() {
  const plan = refreshEstimate.value;
  if (refreshDisabled.value || !plan) return;
  const { scope, skipCheckedWithinDays: days, workers, matchingJobs, skippedFinal } = plan;
  const recency = {
    visible: `not checked in ${days} days`,
    closed: `not checked in ${days} days`,
    inconclusive: 'days window does not apply',
    all: `Visible and Closed Jobs not checked in ${days} days, plus Inconclusive whenever checked`,
  }[scope];
  const details = [
    'Start a Refresh Run?',
    `${refreshScopeLabels[scope]} · ${recency} · ${workers} workers · ${matchingJobs} Jobs`,
  ];
  if (skippedFinal) details.push(`${plural(skippedFinal, 'Closed Job')} skipped: result is final`);
  if (!window.confirm(details.join('\n'))) return;
  actionError.value = '';
  starting.value = 'refresh';
  try {
    await startRefreshRunWithStream({ scope, skipCheckedWithinDays: days, workers });
  } catch (error) {
    actionError.value = error instanceof Error ? error.message : 'Could not start the Refresh Run';
  } finally {
    starting.value = null;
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

const reasonGroups = computed(() => {
  if (run.value?.kind !== 'refresh') return [];
  const { closedReasons, inconclusiveReasons } = run.value.refresh.counters;
  return ([['Closed', closedReasons], ['Inconclusive', inconclusiveReasons]] as const).map(([name, counts]) => ({
    name, reasons: Object.entries(counts).sort(([a, x], [b, y]) => y - x || a.localeCompare(b)),
  })).filter(group => group.reasons.length);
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
    <PageHeader title="Runs / Queue">Score selected Jobs, re-check their Job Pages, and watch the live Queue.</PageHeader>
    <div class="panel run-monitor">
      <div class="run-form">
        <label>Workers
          <input v-model.number="workers" name="workers" class="input-sm" type="number" min="1" max="8" step="1" :disabled="locked" aria-describedby="run-worker-note">
        </label>
        <p id="run-worker-note" class="run-note">Shared by Pipeline Runs and Refresh Runs. Only one Run can be active at a time.</p>
      </div>
      <p v-if="!workersValid" class="run-error" role="alert">Workers must be from 1 to 8.</p>
      <div class="run-options">
        <section aria-labelledby="new-run-title">
          <h2 id="new-run-title" class="panel-title">Pipeline Run</h2>
          <form class="run-form" @submit.prevent="start">
            <fieldset class="run-checks">
              <legend>Selection</legend>
              <label v-for="bucket in buckets" :key="bucket">
                <input v-model="checked[bucket]" type="checkbox" :name="bucket" :disabled="locked || all">
                {{ selectionLabels[bucket] }}
                <span class="num">{{ estimate ? number.format(estimate.counts[bucket]) : '—' }}</span>
              </label>
              <label>
                <input v-model="all" type="checkbox" name="all" :disabled="locked">
                All
                <span class="num">{{ estimate ? number.format(estimate.counts.all) : '—' }}</span>
              </label>
            </fieldset>
            <button type="submit" class="btn-primary" :disabled="startDisabled">{{ starting === 'pipeline' ? 'Starting…' : 'Start Run' }}</button>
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
          <p v-if="resumeNote && (estimate?.matchingJobs || estimate?.resumableRun)" class="run-note">{{ resumeNote }}</p>
        </section>
        <section aria-labelledby="refresh-run-title">
          <h2 id="refresh-run-title" class="panel-title">Refresh Run</h2>
          <form class="run-form" @submit.prevent="startRefresh">
            <fieldset class="run-checks refresh-scopes">
              <legend>Scope</legend>
              <div>
                <label><input v-model="refreshScope" name="scope" type="radio" value="visible" :disabled="locked" aria-describedby="refresh-visible"> {{ refreshScopeLabels.visible }}</label>
                <p id="refresh-visible" class="run-note">Inbox, Starred, Started, and Applied. Skips Archived, Closed, Stopped, Invalid, and Unchecked Jobs.</p>
              </div>
              <div>
                <label><input v-model="refreshScope" name="scope" type="radio" value="closed" :disabled="locked" aria-describedby="refresh-closed"> {{ refreshScopeLabels.closed }}</label>
                <p id="refresh-closed" class="run-note">Closed Jobs whose result is not final, including auto-archived Jobs. Skips Stopped Jobs.</p>
              </div>
              <div>
                <label><input v-model="refreshScope" name="scope" type="radio" value="inconclusive" :disabled="locked" aria-describedby="refresh-inconclusive"> {{ refreshScopeLabels.inconclusive }}</label>
                <p id="refresh-inconclusive" class="run-note">Jobs whose last check was Inconclusive, Jobs whose 429 retry time has passed, and Unchecked Jobs. Skips Jobs still waiting for a 429 retry, Stopped and Invalid Jobs, and Closed Jobs whose result is final.</p>
              </div>
              <div>
                <label><input v-model="refreshScope" name="scope" type="radio" value="all" :disabled="locked" aria-describedby="refresh-all"> {{ refreshScopeLabels.all }}</label>
                <p id="refresh-all" class="run-note">Visible Jobs, Closed Jobs, and Inconclusive together. Manually Archived Closed Jobs stay Archived if they reopen.</p>
              </div>
            </fieldset>
            <label v-if="refreshScope !== 'inconclusive'" class="refresh-days">Skip Jobs checked within the last
              <input v-model.number="skipCheckedWithinDays" name="skipCheckedWithinDays" class="input-sm" type="number" min="0" step="1"
                :disabled="locked" aria-describedby="refresh-days-note"> days
            </label>
            <p id="refresh-days-note" class="run-note"><template v-if="refreshScope === 'inconclusive'">The days window does not apply to this scope.</template>
              <template v-else>Only checks that read the page or closed the Job count. Use 0 to check all matching Jobs.</template>
              <template v-if="refreshScope === 'all'"> The window does not apply to the Inconclusive part of All.</template>
            </p>
            <button type="submit" class="btn-primary" :disabled="refreshDisabled">{{ starting === 'refresh' ? 'Starting…' : 'Start Refresh Run' }}</button>
            <span v-if="loadingRefresh" class="run-note" role="status">Counting Jobs…</span>
            <span v-else-if="refreshEstimate" class="run-note">{{ number.format(refreshEstimate.matchingJobs) }} matching {{ refreshEstimate.matchingJobs === 1 ? 'Job' : 'Jobs' }}</span>
          </form>
          <p v-if="!daysValid" class="run-error" role="alert">Enter 0 or a whole number of days.</p>
          <p v-else-if="refreshError" class="run-error" role="alert">{{ refreshError }}</p>
          <template v-if="refreshEstimate">
            <p v-if="!refreshEstimate.descriptionCheckAvailable" class="run-note">No Description Check is available. Meaningful changes will be reported as Inconclusive.</p>
            <p v-if="!refreshEstimate.pipelineEnabled" class="run-note">The Pipeline is disabled. Updates are saved. Once the Pipeline is enabled, the next Pipeline Run that includes them scores them.</p>
          </template>
        </section>
      </div>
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
          <h2 id="run-title">{{ run.kind === 'refresh' ? `Refresh Run #${run.id} · ${refreshScopeLabels[run.refresh.scope]}` : `Run #${run.id} · ${selectionSummary(run.selection)}` }}</h2>
          <span class="run-note">
            <strong class="run-status" :class="run.status">{{ statuses[run.status] }}</strong>
            · {{ plural(run.sessionsCount, 'session') }} · {{ plural(run.workers, 'worker') }} · {{ progress }}
          </span>
        </div>
        <p v-if="run.status === 'finalization-failed'" class="run-error" role="alert">Could not save the Run’s final status. Restart the server to recover the Run.</p>
        <p v-if="jevWait" class="run-note">{{ jevWait }}</p>
        <dl v-if="run.kind === 'refresh'" class="stat-strip">
          <div class="stat"><dt class="k">Open</dt><dd class="v">{{ number.format(run.refresh.counters.open) }}</dd></div>
          <div class="stat"><dt class="k">Updated (enqueued)</dt><dd class="v">{{ number.format(run.refresh.counters.updated) }} ({{ number.format(run.refresh.counters.enqueued) }})</dd></div>
          <div class="stat"><dt class="k">Closed</dt><dd class="v">{{ number.format(run.refresh.counters.closed) }}</dd></div>
          <div class="stat"><dt class="k">Reopened</dt><dd class="v">{{ number.format(run.refresh.counters.reopened) }}</dd></div>
          <div class="stat"><dt class="k">Deferred (429)</dt><dd class="v">{{ number.format(run.refresh.counters.deferred) }}</dd></div>
          <div class="stat"><dt class="k">Inconclusive</dt><dd class="v">{{ number.format(run.refresh.counters.inconclusive) }}</dd></div>
          <div class="stat"><dt class="k">Fallback JEV calls</dt><dd class="v">{{ number.format(run.refresh.counters.jevCalls) }}</dd></div>
          <div class="stat"><dt class="k">Skipped</dt><dd class="v">{{ number.format(run.refresh.counters.skipped) }}</dd></div>
          <div class="stat"><dt class="k">Run time</dt><dd class="v">{{ duration(elapsed) }} <small v-if="eta">{{ eta }}</small></dd></div>
        </dl>
        <dl v-else class="stat-strip">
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
        <section v-for="{ name, reasons } in reasonGroups" :key="name" class="run-reasons">
          <h3>{{ name }} by reason</h3>
          <ul class="description-counts" :aria-label="`${name} by reason`">
            <li v-for="[reason, count] in reasons" :key="reason"><span class="num">{{ number.format(count) }}</span> {{ reason }}</li>
          </ul>
        </section>
        <p v-if="run.kind === 'refresh'" class="run-note">Enqueued also counts Jobs that got their Description from Intake, which are not Updated. A Job can count as both Reopened and Updated.</p>
        <textarea ref="logArea" aria-label="Run event and error log" wrap="off" readonly :value="logs.join('\n')" />
        <button v-if="run.status === 'running' || run.status === 'stopping'" :key="`${run.id}:${run.sessionsCount}`"
          class="btn-primary run-stop" type="button" :data-run-id="run.id" :data-sessions-count="run.sessionsCount"
          :disabled="stopping || run.status === 'stopping'" @click="stop">
          {{ stopping || run.status === 'stopping' ? 'Stopping…' : 'Stop Run' }}
        </button>
      </section>
    </div>
  </AppLayout>
</template>
