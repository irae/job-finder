<script setup lang="ts">
import JobsPage from './JobsPage.vue';
import JobDetailPage from './JobDetailPage.vue';
import JudgmentPage from './JudgmentPage.vue';

if (window.location.pathname === '/') {
  window.history.replaceState(null, '', '/jobs' + window.location.search + window.location.hash);
}
const isJobs = window.location.pathname === '/jobs';
const isJob = window.location.pathname === '/job';
const isJudgment = window.location.pathname === '/judgment';
if (isJudgment) document.title = 'Judgment · Job Finder';
</script>

<template>
  <JobsPage v-if="isJobs" />
  <JobDetailPage v-else-if="isJob" />
  <JudgmentPage v-else-if="isJudgment" />
  <main v-else>
    <h1>Page not found</h1>
    <a href="/jobs">Jobs</a>
  </main>
</template>
