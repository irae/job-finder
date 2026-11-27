<script setup lang="ts">
import type { DetailedRow, SingleChoiceDetail } from '../src/judgment/detailed.ts';

defineProps<{ row: DetailedRow; detail: SingleChoiceDetail }>();
const fixed = (value: number | null) => value === null ? '–' : value.toFixed(2);
</script>

<template>
  <div class="dist">
    <template v-for="entry in detail.entries" :key="entry.option">
      <span class="lv"></span>
      <span class="b" :class="{ pick: entry.chosen }"><span :style="{ width: `${entry.probability * 100}%` }"></span></span>
      <span class="p">{{ fixed(entry.probability) }}</span>
      <span class="lbl" :class="{ on: entry.chosen }" :title="entry.description ?? undefined">{{ entry.option }}</span>
    </template>
  </div>
  <div class="note">confidence {{ fixed(detail.confidence) }} <span v-if="row.state === 'Stale'" class="stale-mark" title="Stale: answered against an older version">(stale)</span></div>
</template>
