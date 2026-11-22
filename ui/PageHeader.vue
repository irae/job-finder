<script setup lang="ts">
defineProps<{ title: string; crumbLabel?: string; crumbTo?: string }>();
</script>

<template>
  <header class="page-header">
    <h1><template v-if="crumbLabel && crumbTo"><RouterLink class="crumb" :to="crumbTo">{{ crumbLabel }}</RouterLink> <span class="crumb">/</span></template> {{ title }}</h1>
    <p class="summary"><slot /></p>
  </header>
</template>
