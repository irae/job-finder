<script setup lang="ts">
import JobsPage from './JobsPage.vue';

if (window.location.pathname === '/') {
  window.history.replaceState(null, '', '/jobs' + window.location.search + window.location.hash);
}
const isJobs = window.location.pathname === '/jobs';
</script>

<template>
  <JobsPage v-if="isJobs" />
  <main v-else>
    <h1>Page not found</h1>
    <a href="/jobs">Jobs</a>
  </main>
</template>
