<script setup lang="ts">
import MarkdownIt from 'markdown-it';
import { computed, onMounted, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import type { JobDetail } from '../src/jobs/job.ts';
import type { Prompt } from '../src/judgment/prompt.ts';
import type { SavedOutcome } from '../src/store/judgments.ts';
import AnswerList from './AnswerList.vue';
import { answerRows } from './answers.ts';
import AppLayout from './AppLayout.vue';
import PageHeader from './PageHeader.vue';

type Group = { prompt: Prompt; state: 'current' | 'stale' | 'missing'; outcome: SavedOutcome | null; evaluatedAt: string | null };
type DetailState =
  | { status: 'loading' | 'missing' | 'error' }
  | { status: 'ready'; job: JobDetail; previous: string | null; next: string | null; hidden: boolean; judgments: Group[] };

const state = ref<DetailState>({ status: 'loading' });
const route = useRoute();
const view = computed(() => route.meta.view as string);
const jobId = computed(() => route.params.jobId as string);
const hideDealBreakers = computed(() => route.query.hideDealBreakers === 'true');
const query = computed(() => hideDealBreakers.value ? { hideDealBreakers: 'true' } : {});
const jobsLink = computed(() => ({ path: `/${view.value}`, query: query.value }));
const detailLink = (id: string) => ({ path: `/${view.value}/${id}`, query: query.value });
const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' });
const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' });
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

async function loadJob() {
  state.value = { status: 'loading' };
  try {
    const response = await fetch(`/api/job?id=${jobId.value}${hideDealBreakers.value ? '&hideDealBreakers=true' : ''}`);
    if (response.status === 404) { state.value = { status: 'missing' }; return; }
    if (!response.ok) throw new Error('Could not load Job');
    const detail = await response.json() as { job: JobDetail; previous: string | null; next: string | null; hidden: boolean; judgments: Group[] };
    state.value = { status: 'ready', ...detail };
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
        <a class="detail-primary" :href="state.job.url" target="_blank" rel="noreferrer">Open original posting <span class="visually-hidden">(opens in a new tab)</span></a>
        <nav class="detail-navigation" aria-label="Job navigation">
          <RouterLink v-if="state.previous" :to="detailLink(state.previous)">Previous</RouterLink><span v-else aria-disabled="true">Previous</span>
          <RouterLink v-if="state.next" :to="detailLink(state.next)">Next</RouterLink><span v-else aria-disabled="true">Next</span>
        </nav>
      </div>
      <p v-if="state.hidden" role="status" class="missing">Hidden from the filtered Jobs list because a deal breaker resolved to no. Opened directly.</p>
      <div class="detail-grid">
        <section class="panel detail-description" aria-labelledby="description-title">
          <h2 id="description-title" class="panel-title">description</h2>
          <div v-if="state.job.description && state.job.descriptionMarkdown" class="description-text" v-html="markdown.render(state.job.description)"></div>
          <p v-else-if="state.job.description" class="description-text plain">{{ state.job.description }}</p>
          <p v-else class="missing">No description was submitted for this Job.</p>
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
      <section class="panel jpx2-root detail-judgments" aria-labelledby="judgments-title">
        <h2 id="judgments-title" class="panel-title">judgments</h2>
        <p v-if="!state.judgments.length" class="missing">No Prompts are in use for the Inbox. Turn on Use in Inbox on the Judgment screen.</p>
        <section v-for="group in state.judgments" :key="group.prompt.id" class="jpx2-result-group">
          <h3 class="jpx2-group-title">{{ group.prompt.title }}</h3>
          <p v-if="group.state === 'missing'" class="jpx2-help">Missing · Not judged yet. The Job stays visible.</p>
          <p v-else-if="group.state === 'stale'" class="jpx2-help">Stale · The Prompt or its inputs changed since the last run, so the old answers no longer count. The Job stays visible.</p>
          <p v-else-if="group.outcome && group.outcome.status !== 'Answered'" class="jpx2-help">{{ group.outcome.status }} · {{ group.outcome.reason }} The Job stays visible.</p>
          <template v-else-if="group.outcome">
            <p class="jpx2-help">Answered by {{ group.outcome.model }}<template v-if="group.evaluatedAt"> · evaluated <time :datetime="group.evaluatedAt">{{ dateTime.format(new Date(group.evaluatedAt)) }}</time></template></p>
            <AnswerList :rows="answerRows(group.outcome.answers, group.prompt)" />
            <details class="jpx2-expanded">
              <summary class="jpx2-disclosure">Raw JEV answers</summary>
              <pre class="jpx2-expanded-text">{{ JSON.stringify({ model: group.outcome.model, answers: group.outcome.answers }, null, 2) }}</pre>
            </details>
          </template>
        </section>
      </section>
    </template>
  </AppLayout>
</template>
