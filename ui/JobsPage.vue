<script setup lang="ts">
import { onMounted, ref } from 'vue';
import type { ListedJob } from '../src/jobs/job.ts';

type JobsState =
  | { status: 'loading' }
  | { status: 'error' }
  | { status: 'ready'; jobs: ListedJob[] };

const state = ref<JobsState>({ status: 'loading' });
const seenDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
const seenTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

async function loadJobs() {
  state.value = { status: 'loading' };
  try {
    const response = await fetch('/jobs');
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
  <div class="shell">
    <header class="sidebar">
      <div class="brand">
        <span class="brand-mark" aria-hidden="true">J</span>
        <span class="brand-name">job-finder</span>
      </div>
      <nav aria-label="Work">
        <p class="nav-label">Work</p>
        <a class="nav-item" aria-current="page" href="/">
          <svg aria-hidden="true" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor">
            <path d="M2 4h1m2 0h9M2 8h1m2 0h9M2 12h1m2 0h9" />
          </svg>
          Jobs
          <span v-if="state.status === 'ready'" class="nav-count" aria-hidden="true">{{ state.jobs.length }}</span>
        </a>
      </nav>
    </header>

    <main class="main">
      <header class="page-header">
        <h1>Jobs</h1>
        <p class="summary">
          <template v-if="state.status === 'ready'">
            {{ state.jobs.length }} {{ state.jobs.length === 1 ? 'Job' : 'Jobs' }} from Intake<template v-if="state.jobs.length">
              · newest seen <time :datetime="state.jobs[0].lastSeen">{{ seenDate.format(new Date(state.jobs[0].lastSeen)) }}</time>
            </template>
          </template>
          <template v-else>Jobs received through Intake</template>
        </p>
      </header>

      <section class="panel" aria-labelledby="list-title">
        <h2 id="list-title" class="panel-title">
          all jobs<template v-if="state.status === 'ready' && state.jobs.length"> · {{ state.jobs.length }} · newest seen first</template>
        </h2>
        <p v-if="state.status === 'loading'" class="panel-message" role="status">Loading Jobs…</p>
        <div v-else-if="state.status === 'error'" class="panel-message">
          <p role="alert"><strong>Couldn’t load Jobs.</strong> Make sure the Job Finder server is running, then try again.</p>
          <button class="retry" type="button" @click="loadJobs">Try again</button>
        </div>
        <div v-else-if="!state.jobs.length" class="panel-message" role="status">
          <p><strong>No Jobs yet.</strong> Jobs will appear here after they’re submitted through Intake. Reload this page to check for new Jobs.</p>
        </div>
        <table v-else class="jobs-table" role="table" aria-labelledby="list-title">
          <thead role="rowgroup">
            <tr role="row">
              <th role="columnheader" scope="col">Title and posting link</th>
              <th role="columnheader" scope="col" class="company-heading">Company</th>
              <th role="columnheader" scope="col" class="seen-heading" aria-sort="descending">Last seen</th>
            </tr>
          </thead>
          <tbody role="rowgroup">
            <tr v-for="job in state.jobs" :key="job.url" role="row">
              <td class="job-title" role="cell">
                <a class="posting-link" :href="job.url" target="_blank" rel="noreferrer">
                  <span :class="{ missing: !job.title?.trim() }">{{ job.title?.trim() || 'Title not given' }}</span>
                  <span class="posting-url">{{ job.url }}</span>
                  <span class="visually-hidden"> (opens in a new tab)</span>
                </a>
              </td>
              <td class="company" role="cell">
                <span :class="{ missing: !job.company?.trim() }">{{ job.company?.trim() || 'Company not given' }}</span>
              </td>
              <td class="seen" role="cell">
                <span class="seen-label" aria-hidden="true">Last seen </span>
                <time :datetime="job.lastSeen" :title="seenTime.format(new Date(job.lastSeen))">{{ seenDate.format(new Date(job.lastSeen)) }}</time>
              </td>
            </tr>
          </tbody>
        </table>
      </section>
    </main>
  </div>
</template>
