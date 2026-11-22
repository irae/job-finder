<script setup lang="ts">
import { icons, type IconName } from './icons.ts';

defineProps<{ name: IconName; fill?: boolean }>();
</script>

<template>
  <svg class="ico" :class="{ fill }" viewBox="0 0 24 24" aria-hidden="true" v-html="icons[name]" />
</template>
