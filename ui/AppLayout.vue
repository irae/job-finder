<script setup lang="ts">
import AppSidebar from './AppSidebar.vue';
import AppToast from './AppToast.vue';
</script>

<template>
  <div class="shell">
    <AppSidebar />
    <main class="main">
      <slot />
    </main>
    <AppToast />
  </div>
</template>
