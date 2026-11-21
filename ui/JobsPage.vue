<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import type { ListedJob } from '../src/jobs/job.ts';
import AppLayout from './AppLayout.vue';
import PageHeader from './PageHeader.vue';

type JobsState =
  | { status: 'loading' }
  | { status: 'error' }
  | { status: 'ready'; jobs: ListedJob[] };

const state = ref<JobsState>({ status: 'loading' });
const route = useRoute();
const router = useRouter();
const view = computed(() => route.meta.view as string);
const viewTitle = computed(() => view.value[0]!.toUpperCase() + view.value.slice(1));
const hideDealBreakers = ref(route.query.hideDealBreakers === 'true');
const detailLink = (job: ListedJob) => ({ path: `/${view.value}/${job.id}`, query: hideDealBreakers.value ? { hideDealBreakers: 'true' } : {} });
const filterQuery = () => hideDealBreakers.value ? 'hideDealBreakers=true' : '';

function setFilter() {
  void router.replace({ query: hideDealBreakers.value ? { hideDealBreakers: 'true' } : {} });
  void loadJobs();
}
const starError = ref('');

async function toggleStar(job: ListedJob) {
  starError.value = '';
  try {
    const response = await fetch('/api/job/starred', {
      method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url: job.url, starred: !job.starred }),
    });
    if (!response.ok) throw new Error('Could not update Job');
    job.starred = !job.starred;
  } catch {
    starError.value = 'Could not update the star. Try again.';
  }
}
const postedDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' });

async function loadJobs() {
  state.value = { status: 'loading' };
  try {
    const response = await fetch(`/api/jobs?${filterQuery()}`);
    if (!response.ok) throw new Error('Could not load Jobs');
    const { jobs } = await response.json() as { jobs: ListedJob[] };
    if (!Array.isArray(jobs)) throw new Error('Expected a Jobs collection');
    state.value = { status: 'ready', jobs };
  } catch {
    state.value = { status: 'error' };
  }
}

onMounted(loadJobs);
</script>

<template>
  <AppLayout :count="state.status === 'ready' ? state.jobs.length : undefined">
    <PageHeader :title="viewTitle">
      <template v-if="state.status === 'ready'">
        {{ state.jobs.length }} {{ state.jobs.length === 1 ? 'Job' : 'Jobs' }} from Intake<template v-if="state.jobs[0]?.postedAt">
          · newest posted <time :datetime="state.jobs[0].postedAt">{{ postedDate.format(new Date(state.jobs[0].postedAt)) }}</time>
        </template>
      </template>
      <template v-else>Jobs received through Intake</template>
    </PageHeader>

      <label class="jobs-filter">
        <input v-model="hideDealBreakers" type="checkbox" :disabled="state.status === 'loading'" @change="setFilter"> Hide deal breakers
      </label>
      <p v-if="starError" role="alert">{{ starError }}</p>
      <section class="panel" aria-labelledby="list-title">
        <h2 id="list-title" class="panel-title">
          all jobs<template v-if="state.status === 'ready' && state.jobs.length"> · {{ state.jobs.length }} · newest posted first</template>
        </h2>
        <p v-if="state.status === 'loading'" class="panel-message" role="status">Loading Jobs…</p>
        <div v-else-if="state.status === 'error'" class="panel-message">
          <p role="alert"><strong>Couldn’t load Jobs.</strong> Make sure the Job Finder server is running, then try again.</p>
          <button class="retry" type="button" @click="loadJobs">Try again</button>
        </div>
        <div v-else-if="!state.jobs.length" class="panel-message" role="status">
          <p v-if="hideDealBreakers"><strong>No Jobs match this filter.</strong> Turn off Hide deal breakers to see all Jobs.</p>
          <p v-else><strong>No Jobs yet.</strong> Jobs will appear here after they’re submitted through Intake. Reload this page to check for new Jobs.</p>
        </div>
        <table v-else class="jobs-table" role="table" aria-labelledby="list-title">
          <thead role="rowgroup">
            <tr role="row">
              <th role="columnheader" scope="col">Title and posting link</th>
              <th role="columnheader" scope="col" class="company-heading">Company</th>
              <th role="columnheader" scope="col" class="posted-heading" aria-sort="descending">Date posted</th>
            </tr>
          </thead>
          <tbody role="rowgroup">
            <tr v-for="job in state.jobs" :key="job.url" role="row">
              <td class="job-title" role="cell">
                <button class="star-toggle" type="button" :aria-pressed="job.starred"
                  :aria-label="`${job.starred ? 'Unstar' : 'Star'} ${job.title?.trim() || job.url}`" @click="toggleStar(job)">{{ job.starred ? '★' : '☆' }}</button>
                <RouterLink class="detail-link" :to="detailLink(job)" :class="{ missing: !job.title?.trim() }">{{ job.title?.trim() || 'Title not given' }}</RouterLink>
                <a class="posting-link posting-url" :href="job.url" target="_blank" rel="noreferrer">
                  {{ job.url }}<span class="visually-hidden"> (opens in a new tab)</span>
                </a>
              </td>
              <td class="company" role="cell">
                <span :class="{ missing: !job.company?.trim() }">{{ job.company?.trim() || 'Company not given' }}</span>
              </td>
              <td class="posted" role="cell">
                <span class="posted-label" aria-hidden="true">Date posted </span>
                <time v-if="job.postedAt" :datetime="job.postedAt">{{ postedDate.format(new Date(job.postedAt)) }}</time>
                <span v-else class="missing">Not provided</span>
              </td>
            </tr>
          </tbody>
        </table>
      </section>
  </AppLayout>
</template>
