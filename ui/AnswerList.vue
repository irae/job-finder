<script setup lang="ts">
import { resultText, type answerRows } from './answers.ts';

defineProps<{ rows: ReturnType<typeof answerRows> }>();
</script>

<template>
  <ol class="jpx2-answer-list">
    <li v-for="(row, index) in rows" :key="row.question.id" class="jpx2-answer">
      <span class="jpx2-ordinal">{{ String(index + 1).padStart(2, '0') }}</span>
      <span class="jpx2-answer-copy">
        <span class="jpx2-answer-label" :title="row.question.instructions">{{ row.question.instructions }}</span>
        <strong>{{ resultText(row.result, row.detail) }}</strong>
        <meter v-if="row.result.kind === 'score' && row.result.normalized !== null" class="jpx2-meter"
          min="0" max="1" :value="row.result.normalized" :aria-label="row.question.instructions"></meter>
        <span v-if="row.dealBreaker" class="jpx2-flag">Deal breaker</span>
      </span>
    </li>
  </ol>
</template>
