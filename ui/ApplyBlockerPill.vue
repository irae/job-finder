<script setup lang="ts">
import { computed } from 'vue';
import type { ApplyBlocker } from '../src/jobs/job.ts';
import { applyBlockerPill } from './answers.ts';

const props = defineProps<{ blocker?: ApplyBlocker | null; reason?: string | null }>();
const pill = computed(() => applyBlockerPill(props.blocker ?? null, props.reason ?? null));
</script>

<template>
  <span v-if="pill" class="tag elig tone-negative" :title="pill.why">{{ pill.label }}</span>
</template>
