<script setup lang="ts">
import { useRoute } from 'vue-router';

defineProps<{ count?: number }>();
const route = useRoute();
const views = [
  ['inbox', 'Inbox'], ['unread', 'Unread'], ['starred', 'Starred'], ['archived', 'Archived'],
] as const;
</script>

<template>
  <header class="sidebar">
    <div class="brand">
      <span class="brand-mark" aria-hidden="true">J</span>
      <span class="brand-name">job-finder</span>
    </div>
    <nav aria-label="Work">
      <p class="nav-label">Work</p>
      <RouterLink v-for="[view, label] in views" :key="view" class="nav-item" :to="`/${view}`"
        :aria-current="route.meta.view === view ? 'page' : undefined">
        {{ label }}
        <span v-if="count !== undefined && route.meta.view === view" class="nav-count" aria-hidden="true">{{ count }}</span>
      </RouterLink>
      <RouterLink class="nav-item" to="/profile" :aria-current="route.meta.view === 'profile' ? 'page' : undefined">Profile</RouterLink>
      <RouterLink class="nav-item" to="/judgment" :aria-current="route.meta.view === 'judgment' ? 'page' : undefined">
        <svg aria-hidden="true" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor">
          <path d="M3 3h10v10H3zM5 8l2 2 4-4" />
        </svg>
        Judgment
      </RouterLink>
    </nav>
  </header>
</template>
