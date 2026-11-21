<script setup lang="ts">
import { onMounted, ref } from 'vue';
import type { JobDetail } from '../src/jobs/job.ts';
import AppLayout from './AppLayout.vue';
import PageHeader from './PageHeader.vue';

type DetailState =
  | { status: 'loading' | 'missing' | 'error' }
  | { status: 'ready'; job: JobDetail; previous: string | null; next: string | null };

const state = ref<DetailState>({ status: 'loading' });
const params = new URLSearchParams(window.location.search);
const url = params.get('url');
const hideDealBreakers = params.get('hideDealBreakers') === 'true';
const jobsLink = hideDealBreakers ? '/jobs?hideDealBreakers=true' : '/jobs';
const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' });
const detailLink = (url: string) => `/job?url=${encodeURIComponent(url)}${hideDealBreakers ? '&hideDealBreakers=true' : ''}`;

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
  if (!url) { state.value = { status: 'missing' }; return; }
  state.value = { status: 'loading' };
  try {
    const response = await fetch(`/api${detailLink(url)}`);
    if (response.status === 404) { state.value = { status: 'missing' }; return; }
    if (!response.ok) throw new Error('Could not load Job');
    const detail = await response.json() as { job: JobDetail; previous: string | null; next: string | null };
    state.value = { status: 'ready', ...detail };
  } catch {
    state.value = { status: 'error' };
  }
}

onMounted(loadJob);
</script>

<template>
  <AppLayout>
    <a class="back-link" :href="jobsLink">‹ Back to Jobs</a>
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
          <a v-if="state.previous" :href="detailLink(state.previous)">Previous</a><span v-else aria-disabled="true">Previous</span>
          <a v-if="state.next" :href="detailLink(state.next)">Next</a><span v-else aria-disabled="true">Next</span>
        </nav>
      </div>
      <div class="detail-grid">
        <section class="panel detail-description" aria-labelledby="description-title">
          <h2 id="description-title" class="panel-title">description</h2>
          <p v-if="state.job.description" class="description-text">{{ state.job.description }}</p>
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
    </template>
  </AppLayout>
</template>
