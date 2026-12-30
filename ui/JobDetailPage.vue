<script setup lang="ts">
import MarkdownIt from 'markdown-it';
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { isConfirmedApplied, isStarted, type Flags, type JobDetail } from '../src/jobs/job.ts';
import type { PromptJudgment } from '../src/store/judgments.ts';
import { agentStatus, applyCooldownRemainingMs, markApplyCooldown } from './agent-stream.ts';
import { judgmentLines, ratingGauges } from './answers.ts';
import AppIcon from './AppIcon.vue';
import AppLayout from './AppLayout.vue';
import ApplyPairingPanel from './ApplyPairingPanel.vue';
import ApplyBlockerPill from './ApplyBlockerPill.vue';
import { experienceFact, fmtDate, hostOf, jobName, salaryFact, whereText } from './format.ts';
import JobPipelineDebug, { type PipelineDebug } from './JobPipelineDebug.vue';
import JudgmentDebugTable from './JudgmentDebugTable.vue';
import { judgmentMode } from './judgment-mode.ts';
import JudgmentModeSwitch from './JudgmentModeSwitch.vue';
import JudgmentTags from './JudgmentTags.vue';
import PageHeader from './PageHeader.vue';
import RatingGauges from './RatingGauges.vue';
import { archive, refreshCounts, requestJudgment, restore, setFlags, settingsQuery, viewSettings } from './triage.ts';

type Detail = { job: JobDetail; previous: string | null; next: string | null; hidden: boolean; position: number | null; total: number; judgments: PromptJudgment[]; debug: PipelineDebug };
type DetailState =
  | { status: 'loading' | 'missing' | 'error' }
  | ({ status: 'ready' } & Detail);

const state = ref<DetailState>({ status: 'loading' });
const route = useRoute();
const view = computed(() => route.meta.view as string);
const listView = computed(() => (route.meta.listView as string | undefined) ?? view.value);
const jobId = computed(() => route.params.jobId as string);
const viewTitle = computed(() => view.value[0]!.toUpperCase() + view.value.slice(1));
const detailLink = (id: string) => `/${view.value}/${id}`;
const markdown = new MarkdownIt({ html: false, breaks: true, linkify: false });

function locationFact(job: JobDetail) {
  const arrangement = job.hybrid ? 'Hybrid' : job.remote ? 'Remote' : null;
  return [arrangement, job.locations.join(', ')].filter(Boolean).join(' · ') || (job.remote === false ? 'Not remote' : '');
}

const actionError = ref('');

async function act(action: () => Promise<void>) {
  actionError.value = '';
  try { await action(); }
  catch (error) { actionError.value = error instanceof Error ? error.message : 'Could not update Job'; }
}

const readyJob = () => state.value.status === 'ready' ? state.value.job : null;
const setJobFlags = (flags: Partial<Flags>) => act(async () => {
  const hadBlocker = !!readyJob()?.applyBlocker;
  await setFlags(readyJob()!, flags);
  if (flags.applied !== undefined && hadBlocker) await loadJob(true);
});

let request = 0;
async function loadJob(silent = false) {
  const current = ++request;
  if (!silent) state.value = { status: 'loading' };
  try {
    const baseSettings = viewSettings(listView.value);
    const detailSettings = view.value === 'judgment' ? { ...baseSettings, hideDealBreakers: false, incomplete: true, questionFilters: {} } : baseSettings;
    const response = await fetch(`/api/jobs/${jobId.value}?view=${listView.value}${settingsQuery(detailSettings)}`);
    if (current !== request) return;
    if (response.status === 404) { state.value = { status: 'missing' }; return; }
    if (!response.ok) throw new Error('Could not load Job');
    const detail = await response.json() as Detail;
    if (current !== request) return;
    state.value = { status: 'ready', ...detail };
    if (!detail.job.read && !silent) await setJobFlags({ read: true });
  } catch {
    if (current === request && !silent) state.value = { status: 'error' };
  }
}

const judging = ref<'missing' | 'stale' | null>(null);
const applyState = ref<'idle' | 'sending' | 'sent' | 'error'>('idle');
const showPairingPanel = ref(false);
const pairingRequestId = ref(0);
let cooldownTimer: ReturnType<typeof setTimeout> | undefined;

function clearCooldownTimer() {
  clearTimeout(cooldownTimer);
  cooldownTimer = undefined;
}

function syncApplyCooldown() {
  clearCooldownTimer();
  const job = readyJob();
  const remaining = job ? applyCooldownRemainingMs(job.url) : 0;
  if (remaining > 0) {
    applyState.value = 'sent';
    cooldownTimer = setTimeout(() => {
      cooldownTimer = undefined;
      if (applyState.value === 'sent') applyState.value = 'idle';
    }, remaining);
  } else {
    applyState.value = 'idle';
  }
}

async function applyJob() {
  const job = readyJob();
  if (!job) return;
  if (applyState.value === 'sending' || applyCooldownRemainingMs(job.url) > 0) return;
  applyState.value = 'sending';
  try {
    const response = await fetch(`/api/jobs/${job.id}/apply`, { method: 'POST' });
    if (readyJob()?.id !== job.id) return;
    if (!response.ok) {
      applyState.value = 'error';
      return;
    }
    const result = await response.json() as { dispatched: boolean; applied: 'apply-clicked' };
    const reload = !!job.applyBlocker || job.closed;
    job.read = true;
    job.applied = result.applied;
    void refreshCounts();
    if (reload) await loadJob(true);
    if (!result.dispatched) {
      showPairingPanel.value = true;
      pairingRequestId.value += 1;
      applyState.value = 'idle';
    } else {
      markApplyCooldown(job.url);
      syncApplyCooldown();
    }
  } catch {
    if (readyJob()?.id === job.id) applyState.value = 'error';
  }
}

async function judge(mode: 'missing' | 'stale') {
  const job = readyJob();
  if (!job || judging.value) return;
  judging.value = mode;
  try {
    if (await requestJudgment(job, mode)) {
      void refreshCounts();
      await loadJob(true);
    }
  } finally {
    judging.value = null;
  }
}

const hasStale = computed(() => state.value.status === 'ready'
  && (state.value.job.finalScoreStale || state.value.judgments.some(judgment => judgment.state === 'Stale')));
const inUseJudgments = computed(() => state.value.status === 'ready' ? state.value.judgments.filter(judgment => !judgment.finalScore) : []);
const lines = computed(() => state.value.status === 'ready' ? judgmentLines(state.value.judgments) : []);
const triageFact = (job: JobDetail) => [job.read ? 'Read' : 'Unread', job.starred && 'Starred', isStarted(job.applied) && 'Started', isConfirmedApplied(job.applied) && 'Applied', job.archived && 'Archived'].filter(Boolean).join(' · ');

onMounted(() => loadJob());
watch([jobId, view], () => {
  clearCooldownTimer();
  applyState.value = 'idle';
  showPairingPanel.value = false;
  void refreshCounts();
  void loadJob();
});
watch(() => agentStatus.value.status, status => {
  if (status === 'connected') showPairingPanel.value = false;
});
watch(() => state.value.status === 'ready' ? state.value.job.url : null, () => syncApplyCooldown());
onUnmounted(() => { request++; clearCooldownTimer(); });
</script>

<template>
  <AppLayout>
    <PageHeader :title="state.status === 'ready' ? (state.job.title?.trim() || 'Title not given') : 'Job'"
      :crumb-label="viewTitle" :crumb-to="`/${view}`">
      <template v-if="state.status === 'ready'">{{ [state.job.company?.trim(), whereText(state.job), state.job.postedAt && `Posted ${fmtDate(state.job.postedAt)}`].filter(Boolean).join(' · ') }}</template>
    </PageHeader>
    <p v-if="state.status === 'loading'" role="status">Loading Job…</p>
    <p v-else-if="state.status === 'missing'" role="status">Job not found. Return to Jobs to choose another.</p>
    <div v-else-if="state.status === 'error'">
      <p role="alert">Couldn’t load Job. Make sure the Job Finder server is running, then try again.</p>
      <button class="retry" type="button" @click="loadJob()">Try again</button>
    </div>
    <template v-else-if="state.status === 'ready'">
      <div class="detail-actions">
        <a class="btn-primary" :href="state.job.url" target="_blank" rel="noreferrer" @click="setJobFlags({ read: true })"><AppIcon name="ext" /> Open original posting <span class="visually-hidden">(opens in a new tab)</span></a>
        <button class="btn-apply" :class="{ 'is-sent': applyState === 'sent' }" type="button"
          :disabled="applyState === 'sending' || applyState === 'sent' || isConfirmedApplied(state.job.applied)"
          @click="applyJob">{{ applyState === 'sent' ? 'Sent' : 'Apply' }}</button>
        <span v-if="applyState === 'error'" class="apply-feedback is-error" role="alert">Error</span>
        <button class="act star" type="button" :aria-pressed="state.job.starred" :disabled="state.job.state === 'Invalid' && !state.job.closed"
          :title="state.job.state === 'Invalid' && !state.job.closed ? 'An Invalid Job cannot be Starred' : undefined"
          :aria-label="`${state.job.starred ? 'Unstar' : 'Star'} ${jobName(state.job)}`"
          @click="setJobFlags({ starred: !readyJob()!.starred })"><AppIcon name="star" :fill="state.job.starred" /><span>{{ state.job.starred ? 'Starred' : 'Star' }}</span></button>
        <button class="act read-toggle" type="button" @click="setJobFlags({ read: !readyJob()!.read })"><AppIcon :name="state.job.read ? 'unread' : 'read'" /><span>{{ state.job.read ? 'Mark unread' : 'Mark read' }}</span></button>
        <button v-if="state.job.archived" class="act" type="button" :aria-label="`Restore ${jobName(state.job)}`" @click="act(() => restore(readyJob()!))"><AppIcon name="restore" /><span>Restore</span></button>
        <button v-else class="act" type="button" :aria-label="`Archive ${jobName(state.job)}`" @click="act(() => archive(readyJob()!))"><AppIcon name="archive" /><span>Archive</span></button>
        <button class="act applied" type="button" :aria-pressed="isConfirmedApplied(state.job.applied)"
          :disabled="isConfirmedApplied(state.job.applied) && view !== 'applied'"
          :aria-label="`${isConfirmedApplied(state.job.applied) ? 'Unmark applied' : 'Mark applied'} ${jobName(state.job)}`"
          @click="setJobFlags({ applied: isConfirmedApplied(state.job.applied) ? null : 'user-confirmed' })"><AppIcon name="applied" /><span>{{ isConfirmedApplied(state.job.applied) ? 'Applied' : 'Mark applied' }}</span></button>
        <span class="spacer"></span>
        <span v-if="state.position !== null" class="pos num">{{ state.position }} of {{ state.total }}</span>
        <RouterLink v-if="state.previous" class="act" :to="detailLink(state.previous)"><AppIcon name="left" />Previous</RouterLink>
        <span v-else class="act" aria-disabled="true"><AppIcon name="left" />Previous</span>
        <RouterLink v-if="state.next" class="act" :to="detailLink(state.next)">Next<AppIcon name="right" /></RouterLink>
        <span v-else class="act" aria-disabled="true">Next<AppIcon name="right" /></span>
      </div>
      <p v-if="actionError" role="alert">{{ actionError }}</p>
      <ApplyPairingPanel v-if="showPairingPanel" :request-id="pairingRequestId" @dismiss="showPairingPanel = false" />
      <p v-if="state.hidden" role="status" class="hidden-note">Not in this view’s list with its current filters. Opened directly.</p>
      <section class="panel judgment-panel" aria-labelledby="judgment-title">
        <h2 id="judgment-title" class="panel-title">judgment</h2>
        <div v-if="state.job.closed || state.job.descriptionUpdatedAt || state.job.applyBlocker" class="tags">
          <span v-if="state.job.closed" class="tag closed-tag tone-neutral" :title="`Close reason: ${state.job.closedReason}`">Closed</span>
          <span v-if="state.job.descriptionUpdatedAt" class="tag updated-tag tone-neutral-blue" :title="`Description updated ${fmtDate(state.job.descriptionUpdatedAt)}`">Updated <time :datetime="state.job.descriptionUpdatedAt">{{ fmtDate(state.job.descriptionUpdatedAt) }}</time></span>
          <ApplyBlockerPill :blocker="state.job.applyBlocker" :reason="state.job.applyBlockerReason" />
        </div>
        <div class="judgment-head">
          <span v-if="judging === 'stale'" class="score-judging" role="status"><span class="judge-loader" aria-hidden="true"></span> Refreshing…</span>
          <component v-else-if="hasStale || state.job.finalScore !== null" :is="hasStale ? 'button' : 'span'" class="final"
            :class="{ 'is-stale': hasStale, 'score-refresh': hasStale }"
            :type="hasStale ? 'button' : undefined"
            :aria-label="hasStale ? (state.job.finalScoreStale && state.job.finalScore !== null ? `Refresh Stale score ${state.job.finalScore}` : 'Refresh Stale answers') : undefined"
            :title="hasStale ? 'Refresh Stale answers' : undefined"
            @click="hasStale && judge('stale')">
            <span class="n num">{{ state.job.finalScore ?? '–' }}</span>
            <span v-if="state.job.finalScore !== null" class="of"> /100</span>
            <span v-if="state.job.finalScore !== null" class="score-bar" aria-hidden="true"><span :style="{ width: `${state.job.finalScore}%` }"></span></span>
            <span v-if="hasStale && !state.job.finalScoreStale" class="score-label"> Stale</span>
          </component>
          <span class="final-label">{{ state.job.finalScore === null ? 'No Final Score' : 'Final Score' }}{{ state.job.finalScoreStale ? ' · Stale' : '' }}</span>
          <JudgmentModeSwitch debug />
        </div>
        <JobPipelineDebug v-if="judgmentMode === 'debug'" :debug="state.debug" :state="state.job.state" />
        <p v-if="state.job.closed && state.job.state" class="judgment-unusable">Closed · This Job has no checked description, so it cannot be judged.</p>
        <p v-else-if="state.job.state === 'Unchecked'" class="judgment-unusable">Unchecked · This Job has no checked description yet, so it cannot be judged.</p>
        <p v-else-if="state.job.state === 'Invalid'" class="judgment-unusable">Invalid · Its Job Page has no usable description, so it is never judged.</p>
        <p v-else-if="!state.judgments.length" class="judgment-unusable missing">No Prompts are in use. Bind an ordinary Prompt on the Pipeline screen.</p>
        <JudgmentDebugTable v-else-if="judgmentMode === 'detailed' || judgmentMode === 'debug'" :judgments="inUseJudgments" />
        <div v-else class="judgment-summary">
          <div><JudgmentTags :lines="lines" :final-score="state.job.finalScore" :name="jobName(state.job)" interactive :judging="judging" @judge="judge" /></div>
          <RatingGauges :gauges="ratingGauges(lines)" />
        </div>
      </section>
      <div class="detail-grid">
        <section class="panel detail-facts" aria-labelledby="facts-title">
          <h2 id="facts-title" class="panel-title">job</h2>
          <dl>
            <template v-if="state.job.company?.trim()"><dt>Company</dt><dd>{{ state.job.company }}</dd></template>
            <template v-if="state.job.postedAt"><dt>Date posted</dt><dd><time :datetime="state.job.postedAt">{{ fmtDate(state.job.postedAt) }}</time></dd></template>
            <dt>Last seen</dt><dd><time :datetime="state.job.lastSeen">{{ fmtDate(state.job.lastSeen) }}</time></dd>
            <template v-if="locationFact(state.job)"><dt>Location</dt><dd>{{ locationFact(state.job) }}</dd></template>
            <template v-if="state.job.salary && salaryFact(state.job.salary)"><dt>Salary</dt><dd>{{ salaryFact(state.job.salary) }}</dd></template>
            <template v-if="experienceFact(state.job)"><dt>Experience</dt><dd>{{ experienceFact(state.job) }}</dd></template>
            <template v-if="state.job.closed"><dt>Closed</dt><dd>{{ [state.job.closedAt && fmtDate(state.job.closedAt), state.job.closedReason].filter(Boolean).join(' · ') }}</dd></template>
            <dt>Triage</dt><dd>{{ triageFact(state.job) }}</dd>
            <dt>Posting</dt><dd><a class="posting-link" :href="state.job.url" target="_blank" rel="noreferrer" @click="setJobFlags({ read: true })">{{ hostOf(state.job.url) }} <AppIcon name="ext" /><span class="visually-hidden"> (opens in a new tab)</span></a></dd>
          </dl>
        </section>
        <section class="panel detail-description" aria-labelledby="description-title">
          <h2 id="description-title" class="panel-title">description · from the Job Page</h2>
          <div v-if="state.job.description" class="description-text" v-html="markdown.render(state.job.description)"></div>
          <p v-else class="missing">No Job Page description.</p>
        </section>
      </div>
    </template>
  </AppLayout>
</template>
