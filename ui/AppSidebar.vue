<script setup lang="ts">
import { onMounted } from 'vue';
import { useRoute } from 'vue-router';
import { counts, refreshCounts } from './triage.ts';

const route = useRoute();
const views = [
  ['inbox', 'Inbox'], ['unread', 'Unread'], ['starred', 'Starred'], ['archived', 'Archived'],
] as const;

onMounted(refreshCounts);
</script>

<template>
  <header class="sidebar">
    <div class="brand">
      <span class="brand-mark" aria-hidden="true">J</span>
      <span class="brand-name">job-finder</span>
    </div>
    <nav aria-label="Work">
      <div class="nav-group">
        <p class="nav-label">Triage</p>
        <RouterLink v-for="[view, label] in views" :key="view" class="nav-item" :to="`/${view}`"
          :aria-current="route.meta.view === view ? 'page' : undefined">
          {{ label }}
          <span v-if="counts && counts[view] !== undefined" class="nav-count">{{ counts[view] }}</span>
        </RouterLink>
      </div>
      <div class="nav-group">
        <p class="nav-label">Tuning</p>
        <RouterLink class="nav-item" to="/profile" :aria-current="route.meta.view === 'profile' ? 'page' : undefined">Profile</RouterLink>
        <RouterLink class="nav-item" to="/judgment" :aria-current="route.meta.view === 'judgment' ? 'page' : undefined">Judgment</RouterLink>
        <span class="nav-item" aria-disabled="true">Runs</span>
      </div>
    </nav>
  </header>
</template>
