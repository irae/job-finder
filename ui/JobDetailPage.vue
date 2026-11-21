<script setup lang="ts">
import MarkdownIt from 'markdown-it';
import { computed, onMounted, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import type { JobDetail } from '../src/jobs/job.ts';
import type { PromptJudgment } from '../src/store/judgments.ts';
import { judgmentLines } from './answers.ts';
import AppLayout from './AppLayout.vue';
import PageHeader from './PageHeader.vue';
import { archive, restore, setFlags, settingsQuery, viewSettings, type Flags } from './triage.ts';

type DetailState =
  | { status: 'loading' | 'missing' | 'error' }
  | { status: 'ready'; job: JobDetail; previous: string | null; next: string | null; hidden: boolean; judgments: PromptJudgment[] };

const state = ref<DetailState>({ status: 'loading' });
const route = useRoute();
const view = computed(() => route.meta.view as string);
const jobId = computed(() => route.params.jobId as string);
const jobsLink = computed(() => `/${view.value}`);
const detailLink = (id: string) => `/${view.value}/${id}`;
const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' });
const markdown = new MarkdownIt({ html: false, breaks: true, linkify: false });

function locationFact(job: JobDetail) {
  const arrangement = job.hybrid ? 'Hybrid' : job.remote ? 'Remote' : null;
  return [arrangement, job.locations.join(', ')].filter(Boolean).join(' — ')
    || (job.remote === false ? 'Not remote' : '');
}

function salaryFact(salary: NonNullable<JobDetail['salary']>) {
  const { min, max, currency, period, estimated } = salary;
  const amount = min !== null && max !== null
    ? `${min.toLocaleString()}–${max.toLocaleString()}`
    : min !== null ? `From ${min.toLocaleString()}` : `Up to ${max?.toLocaleString()}`;
  return amount + (currency ? ` ${currency}` : '') + (period ? ` per ${period}` : '') + (estimated ? ' (estimated)' : '');
}

function experienceFact(job: JobDetail) {
  const { minYearsExp: min, maxYearsExp: max } = job;
  if (min !== null && max !== null) return `${min}–${max} years`;
  if (min !== null) return `${min}+ years`;
  return max !== null ? `Up to ${max} years` : '';
}

const actionError = ref('');

async function act(action: () => Promise<void>) {
  actionError.value = '';
  try { await action(); }
  catch (error) { actionError.value = error instanceof Error ? error.message : 'Could not update Job'; }
}

const readyJob = () => state.value.status === 'ready' ? state.value.job : null;
const setJobFlags = (flags: Partial<Flags>) => act(() => setFlags(readyJob()!, flags));

async function loadJob() {
  state.value = { status: 'loading' };
  try {
    const response = await fetch(`/api/job?id=${jobId.value}&view=${view.value}${settingsQuery(viewSettings(view.value))}`);
    if (response.status === 404) { state.value = { status: 'missing' }; return; }
    if (!response.ok) throw new Error('Could not load Job');
    const detail = await response.json() as { job: JobDetail; previous: string | null; next: string | null; hidden: boolean; judgments: PromptJudgment[] };
    state.value = { status: 'ready', ...detail };
    if (!detail.job.read) await setJobFlags({ read: true });
  } catch {
    state.value = { status: 'error' };
  }
}

onMounted(loadJob);
watch(jobId, loadJob);
</script>

<template>
  <AppLayout>
    <RouterLink class="back-link" :to="jobsLink">‹ Back to Jobs</RouterLink>
    <PageHeader :title="state.status === 'ready' ? (state.job.title?.trim() || 'Title not given') : 'Job'" />
    <p v-if="state.status === 'loading'" role="status">Loading Job…</p>
    <p v-else-if="state.status === 'missing'" role="status">Job not found. Return to Jobs to choose another.</p>
    <div v-else-if="state.status === 'error'">
      <p role="alert">Couldn’t load Job. Make sure the Job Finder server is running, then try again.</p>
      <button class="retry" type="button" @click="loadJob">Try again</button>
    </div>
    <template v-else-if="state.status === 'ready'">
      <div class="detail-actions">
        <a class="detail-primary" :href="state.job.url" target="_blank" rel="noreferrer" @click="setJobFlags({ read: true })">Open original posting <span class="visually-hidden">(opens in a new tab)</span></a>
        <span class="row-actions">
          <button class="star-toggle" type="button" :aria-pressed="state.job.starred"
            :aria-label="`${state.job.starred ? 'Unstar' : 'Star'} ${state.job.title?.trim() || state.job.url}`"
            @click="setJobFlags({ starred: !readyJob()!.starred })">{{ state.job.starred ? '★' : '☆' }}</button>
          <button class="read-toggle" type="button" @click="setJobFlags({ read: !readyJob()!.read })">{{ state.job.read ? 'Mark unread' : 'Mark read' }}</button>
          <button v-if="state.job.archived" type="button" :aria-label="`Restore ${state.job.title?.trim() || state.job.url}`" @click="act(() => restore(readyJob()!))">Restore</button>
          <button v-else type="button" :aria-label="`Archive ${state.job.title?.trim() || state.job.url}`" @click="act(() => archive(readyJob()!))">Archive</button>
        </span>
        <nav class="detail-navigation" aria-label="Job navigation">
          <RouterLink v-if="state.previous" :to="detailLink(state.previous)">Previous</RouterLink><span v-else aria-disabled="true">Previous</span>
          <RouterLink v-if="state.next" :to="detailLink(state.next)">Next</RouterLink><span v-else aria-disabled="true">Next</span>
        </nav>
      </div>
      <p v-if="actionError" role="alert">{{ actionError }}</p>
      <p v-if="state.hidden" role="status" class="missing">Not in this view’s list with its current filters. Opened directly.</p>
      <section class="panel detail-judgment" aria-labelledby="judgment-title">
        <h2 id="judgment-title" class="panel-title">judgment</h2>
        <p v-if="state.job.finalScore !== null" class="final-score" :class="{ 'is-stale': state.job.finalScoreStale }">
          Final Score <strong>{{ state.job.finalScore }}</strong><span v-if="state.job.finalScoreStale" class="stale">Stale</span>
        </p>
        <p v-if="state.job.state === 'Not fetched'" class="judgment-unusable">Not fetched · This Job has no Job Page yet, so it cannot be judged.</p>
        <p v-else-if="state.job.state === 'Invalid'" class="judgment-unusable">Invalid · Its Job Page has no usable description, so it is never judged.</p>
        <p v-else-if="!state.judgments.length" class="judgment-unusable missing">No Prompts are in use for the Inbox. Turn on Use in Inbox on the Judgment screen.</p>
        <ol v-else class="judgment-lines">
          <li v-for="line in judgmentLines(state.judgments)" :key="line.key" :class="{ 'is-stale': line.state === 'Stale', 'is-unjudged': line.state === 'Not judged' }">
            <span class="judgment-question">{{ line.question.instructions }}</span>
            <strong class="judgment-answer">{{ line.text }}</strong>
            <meter v-if="line.normalized !== null" min="0" max="1" :value="line.normalized" :aria-label="line.question.instructions"></meter>
            <span v-if="line.state === 'Stale'" class="stale">Stale</span>
            <span v-if="line.dealBreaker" class="judgment-flag">Deal breaker</span>
          </li>
        </ol>
      </section>
      <div class="detail-grid">
        <section class="panel detail-description" aria-labelledby="description-title">
          <h2 id="description-title" class="panel-title">description</h2>
          <div v-if="state.job.description" class="description-text" v-html="markdown.render(state.job.description)"></div>
          <p v-else class="missing">No Job Page description.</p>
        </section>
        <section class="panel detail-facts" aria-labelledby="facts-title">
          <h2 id="facts-title" class="panel-title">job</h2>
          <dl>
            <template v-if="state.job.company?.trim()"><dt>Company</dt><dd>{{ state.job.company }}</dd></template>
            <template v-if="state.job.postedAt"><dt>Date posted</dt><dd><time :datetime="state.job.postedAt">{{ date.format(new Date(state.job.postedAt)) }}</time></dd></template>
            <dt>Last seen</dt><dd><time :datetime="state.job.lastSeen">{{ date.format(new Date(state.job.lastSeen)) }}</time></dd>
            <template v-if="locationFact(state.job)"><dt>Location</dt><dd>{{ locationFact(state.job) }}</dd></template>
            <template v-if="state.job.salary"><dt>Salary</dt><dd>{{ salaryFact(state.job.salary) }}</dd></template>
            <template v-if="experienceFact(state.job)"><dt>Experience</dt><dd>{{ experienceFact(state.job) }}</dd></template>
          </dl>
        </section>
      </div>
    </template>
  </AppLayout>
</template>
