<script setup lang="ts">
import type { DetailedRow, YesNoDetail } from '../src/judgment/detailed.ts';

defineProps<{ row: DetailedRow; detail: YesNoDetail }>();
const fixed = (value: number) => value.toFixed(2);
</script>

<template>
  <div class="result-line">Result: {{ row.result }}</div>
  <div v-if="row.dealBreaker !== null" class="deal-breaker" :class="{ 'is-yes': row.dealBreaker }">Deal breaker: {{ row.dealBreaker ? 'yes' : 'no' }}</div>
  <div><span class="pbar"><span :style="{ width: `${detail.probability * 100}%` }"></span><i :style="{ left: `${detail.threshold * 100}%` }"></i></span>p {{ fixed(detail.probability) }}</div>
  <div class="note">threshold {{ fixed(detail.threshold) }} <span v-if="row.state === 'Stale'" class="stale-mark" title="Stale: answered against an older version">(stale)</span></div>
</template>
