<script setup lang="ts">
import { computed } from 'vue';
import type { ratingGauges } from './answers.ts';

const props = defineProps<{ gauges: ReturnType<typeof ratingGauges>; max?: number; overflow?: 'on Job detail' | 'in Detailed' }>();
const shown = computed(() => props.max === undefined ? props.gauges : props.gauges.slice(0, props.max));
</script>

<template>
  <div v-if="gauges.length" class="gauges" aria-label="Ratings">
    <div v-for="gauge in shown" :key="gauge.key" class="gauge" :class="{ 'is-stale': gauge.stale }" :title="gauge.title">
      <span>{{ gauge.label }}</span>
      <i aria-hidden="true"><span :style="{ width: `${gauge.value}%`, '--level': gauge.color }"></span></i>
      <b>{{ gauge.value }}</b>
    </div>
    <small v-if="gauges.length > shown.length" class="note gauge-note">+{{ gauges.length - shown.length }} {{ overflow ?? 'on Job detail' }}</small>
  </div>
</template>
