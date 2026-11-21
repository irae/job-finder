<script setup lang="ts">
defineProps<{ count?: number }>();
const onJudgment = window.location.pathname === '/judgment';
</script>

<template>
  <header class="sidebar">
    <div class="brand">
      <span class="brand-mark" aria-hidden="true">J</span>
      <span class="brand-name">job-finder</span>
    </div>
    <nav aria-label="Work">
      <p class="nav-label">Work</p>
      <a class="nav-item" :aria-current="onJudgment ? undefined : 'page'" href="/jobs">
        <svg aria-hidden="true" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor">
          <path d="M2 4h1m2 0h9M2 8h1m2 0h9M2 12h1m2 0h9" />
        </svg>
        Jobs
        <span v-if="count !== undefined" class="nav-count" aria-hidden="true">{{ count }}</span>
      </a>
      <a class="nav-item" :aria-current="onJudgment ? 'page' : undefined" href="/judgment">
        <svg aria-hidden="true" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor">
          <path d="M3 3h10v10H3zM5 8l2 2 4-4" />
        </svg>
        Judgment
      </a>
    </nav>
  </header>
</template>
