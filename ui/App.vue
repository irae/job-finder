<script setup lang="ts">
import JobsPage from './JobsPage.vue';
import JobDetailPage from './JobDetailPage.vue';
import JudgmentClaude from './prototypes/JudgmentClaude.vue';
import JudgmentCodex from './prototypes/JudgmentCodex.vue';
import JudgmentCodexV2 from './prototypes/JudgmentCodexV2.vue';
import JudgmentTaste from './prototypes/JudgmentTaste.vue';

if (window.location.pathname === '/') {
  window.history.replaceState(null, '', '/jobs' + window.location.search + window.location.hash);
}
const isJobs = window.location.pathname === '/jobs';
const isJob = window.location.pathname === '/job';
const proto = window.location.pathname.replace(/\/$/, '');
</script>

<template>
  <JobsPage v-if="isJobs" />
  <JobDetailPage v-else-if="isJob" />
  <JudgmentClaude v-else-if="proto === '/prototype/judgment/claude'" />
  <JudgmentCodex v-else-if="proto === '/prototype/judgment/codex'" />
  <JudgmentCodexV2 v-else-if="proto === '/prototype/judgment/codex-v2'" />
  <JudgmentTaste v-else-if="proto === '/prototype/judgment/taste'" />
  <main v-else-if="proto === '/prototype/judgment'">
    <h1>Judgment prototypes (#08)</h1>
    <ul>
      <li><a href="/prototype/judgment/claude">Claude</a></li>
      <li><a href="/prototype/judgment/codex">Codex</a></li>
      <li><a href="/prototype/judgment/codex-v2">Codex v2</a></li>
      <li><a href="/prototype/judgment/taste">pi-taste</a></li>
    </ul>
  </main>
  <main v-else>
    <h1>Page not found</h1>
    <a href="/jobs">Jobs</a>
  </main>
</template>
