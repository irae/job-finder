<script setup lang="ts">
import { computed } from 'vue';
import type { PromptJudgment } from '../src/store/judgments.ts';
import { detailedJudgmentLines } from '../src/judgment/detailed.ts';
import { fmtUtcTimestamp } from './format.ts';
import RatingResult from './RatingResult.vue';
import SingleChoiceResult from './SingleChoiceResult.vue';
import YesNoResult from './YesNoResult.vue';

const props = defineProps<{ judgments: PromptJudgment[] }>();
const detailed = computed(() => detailedJudgmentLines(props.judgments));
</script>

<template>
  <div class="table-scroll">
    <table class="debug">
      <thead><tr><th>#</th><th>Question</th><th class="result-col">Result, Probability and Levels</th></tr></thead>
      <tbody>
        <tr v-for="row in detailed.rows" :key="row.key" :class="{ 'is-stale': row.state === 'Stale', 'is-final-score': row.finalScore }">
          <td class="n">{{ row.ordinal }}</td>
          <td class="q">
            <template v-if="row.instructions"><b>{{ row.displayName }}</b><span class="full-q">{{ row.instructions }}</span></template>
            <template v-else>{{ row.displayName }}</template>
            <div class="prompt">{{ row.promptTitle }} · {{ row.kind }}</div>
          </td>
          <td>
            <YesNoResult v-if="row.detail?.type === 'noul'" :row="row" :detail="row.detail" />
            <SingleChoiceResult v-else-if="row.detail?.type === 'choice'" :row="row" :detail="row.detail" />
            <RatingResult v-else-if="row.detail?.type === 'score'" :row="row" :detail="row.detail" />
            <div v-else class="missing">{{ row.result }} <span v-if="row.state === 'Stale'" class="stale-mark" title="Stale: answered against an older version">(stale)</span></div>
          </td>
        </tr>
      </tbody>
    </table>
  </div>
  <div class="debug-meta">
    <span v-for="item in detailed.meta" :key="item.title">{{ item.title }} · {{ item.state }}<template v-if="item.evaluatedAt"> · evaluated {{ fmtUtcTimestamp(item.evaluatedAt) }}</template><template v-if="item.model"> · {{ item.model }}</template><template v-if="item.lastFailure"> · {{ item.lastFailure.reason }} · {{ fmtUtcTimestamp(item.lastFailure.failedAt) }}</template></span>
  </div>
</template>
