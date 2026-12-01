<script setup lang="ts">
import { computed } from 'vue';
import AppSidebar from './AppSidebar.vue';
import AppToast from './AppToast.vue';
import { appStatus } from './triage.ts';

const pipelineDisabled = computed(() => appStatus.value?.pipelineEnabled === false);
const missingSummary = computed(() => {
  const missing = appStatus.value?.pipelineMissingBindings ?? [];
  return missing.length ? `Missing: ${missing.join(', ')}.` : 'Required Prompt bindings are missing.';
});
</script>

<template>
  <div class="shell">
    <AppSidebar />
    <main class="main">
      <div v-if="pipelineDisabled" class="pipeline-banner" role="status" aria-label="Pipeline disabled">
        <span class="pipeline-banner-badge">Pipeline disabled</span>
        <span class="pipeline-banner-text">{{ missingSummary }}</span>
        <RouterLink class="pipeline-banner-link" to="/pipeline">Configure Pipeline</RouterLink>
      </div>
      <slot />
    </main>
    <AppToast />
  </div>
</template>
