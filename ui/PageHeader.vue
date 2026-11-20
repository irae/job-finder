<script setup lang="ts">
defineProps<{ title: string }>();
</script>

<template>
  <header class="page-header">
    <h1>{{ title }}</h1>
    <p class="summary"><slot /></p>
  </header>
</template>
