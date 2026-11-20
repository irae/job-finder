<script setup lang="ts">
import JobsPage from './JobsPage.vue';
import JobDetailPage from './JobDetailPage.vue';

if (window.location.pathname === '/') {
  window.history.replaceState(null, '', '/jobs' + window.location.search + window.location.hash);
}
const isJobs = window.location.pathname === '/jobs';
const isJob = window.location.pathname === '/job';
</script>

<template>
  <JobsPage v-if="isJobs" />
  <JobDetailPage v-else-if="isJob" />
  <main v-else>
    <h1>Page not found</h1>
    <a href="/jobs">Jobs</a>
  </main>
</template>
