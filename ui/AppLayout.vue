<script setup lang="ts">
import AppSidebar from './AppSidebar.vue';

defineProps<{ count?: number }>();
</script>

<template>
  <div class="shell">
    <AppSidebar :count="count" />
    <main class="main">
      <slot />
    </main>
  </div>
</template>
