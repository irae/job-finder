<script setup lang="ts">
import type { judgmentLines } from './answers.ts';

defineProps<{ lines: ReturnType<typeof judgmentLines> }>();
</script>

<template>
  <ol class="judgment-lines">
    <li v-for="line in lines" :key="line.key" :class="{ 'is-stale': line.state === 'Stale', 'is-unjudged': line.state === 'Not judged' }">
      <span class="judgment-question">{{ line.question.instructions }}</span>
      <strong class="judgment-answer">{{ line.text }}</strong>
      <meter v-if="line.normalized !== null" min="0" max="1" :value="line.normalized" :aria-label="line.question.instructions"></meter>
      <span v-if="line.state === 'Stale'" class="stale">Stale</span>
      <span v-if="line.dealBreaker" class="judgment-flag">Deal breaker</span>
    </li>
  </ol>
</template>
