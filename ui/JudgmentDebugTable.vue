<script setup lang="ts">
import { computed } from 'vue';
import type { PromptJudgment } from '../src/store/judgments.ts';
import { detailedJudgmentLines } from './answers.ts';
import { fmtUtcTimestamp } from './format.ts';

const props = defineProps<{ judgments: PromptJudgment[] }>();
const detailed = computed(() => detailedJudgmentLines(props.judgments));
const fixed = (value: number | null) => value === null ? '–' : value.toFixed(2);
</script>

<template>
  <div class="table-scroll">
    <table class="debug">
      <thead><tr><th>#</th><th>Question</th><th class="result-col">Result, Probability and Levels</th></tr></thead>
      <tbody>
        <tr v-for="row in detailed.rows" :key="row.key" :class="{ 'is-stale': row.state === 'Stale' }">
          <td class="n">{{ row.ordinal }}</td>
          <td class="q">
            <template v-if="row.instructions"><b>{{ row.displayName }}</b><span class="full-q">{{ row.instructions }}</span></template>
            <template v-else>{{ row.displayName }}</template>
            <div class="prompt">{{ row.promptTitle }} · {{ row.kind }}</div>
          </td>
          <td>
            <template v-if="row.detail?.type === 'noul'">
              <div class="result-line">Result: {{ row.result }}</div>
              <div>
                <span class="pbar"><span :style="{ width: `${row.detail.probability * 100}%` }"></span><i :style="{ left: `${row.detail.threshold * 100}%` }"></i></span>p {{ fixed(row.detail.probability) }} <span class="threshold-detail">· threshold {{ fixed(row.detail.threshold) }}</span>
                <span v-for="flag in row.flags" :key="flag" class="flag" :class="{ db: flag === 'Deal breaker' }">{{ flag }}</span>
              </div>
            </template>
            <template v-else-if="!row.detail">
              <span class="missing">{{ row.result }}</span>
              <div v-if="row.flags.length"><span v-for="flag in row.flags" :key="flag" class="flag" :class="{ db: flag === 'Deal breaker' }">{{ flag }}</span></div>
            </template>
            <template v-else-if="row.detail?.type === 'choice'">
              <div class="dist">
                <template v-for="entry in row.detail.entries" :key="entry.option">
                  <span class="lv"></span>
                  <span class="b" :class="{ pick: entry.chosen }"><span :style="{ width: `${entry.probability * 100}%` }"></span></span>
                  <span class="p">{{ fixed(entry.probability) }}</span>
                  <span class="lbl" :class="{ on: entry.chosen }">{{ entry.option }}</span>
                </template>
              </div>
              <div class="note">confidence {{ fixed(row.detail.confidence) }}</div>
              <div v-if="row.flags.length"><span v-for="flag in row.flags" :key="flag" class="flag" :class="{ db: flag === 'Deal breaker' }">{{ flag }}</span></div>
            </template>
            <template v-else-if="row.detail?.type === 'score'">
              <div class="dist">
                <template v-for="entry in row.detail.entries" :key="entry.level">
                  <span class="lv">{{ entry.level }}</span>
                  <span class="b" :class="{ pick: entry.chosen }"><span :style="{ width: `${entry.probability * 100}%` }"></span></span>
                  <span class="p">{{ fixed(entry.probability) }}</span>
                  <span class="lbl" :class="{ on: entry.chosen }" :title="entry.label">{{ entry.label }}</span>
                </template>
              </div>
              <div class="note">score {{ fixed(row.detail.score) }} of 0–{{ row.detail.maxLevel }} · normalized {{ row.detail.normalized === null ? 'single level' : fixed(row.detail.normalized) }} · confidence {{ fixed(row.detail.confidence) }}</div>
              <div v-if="row.flags.length"><span v-for="flag in row.flags" :key="flag" class="flag" :class="{ db: flag === 'Deal breaker' }">{{ flag }}</span></div>
            </template>
          </td>
        </tr>
      </tbody>
    </table>
  </div>
  <div class="debug-meta">
    <span v-for="item in detailed.meta" :key="item.title">{{ item.title }} · {{ item.state }}<template v-if="item.evaluatedAt"> · evaluated {{ fmtUtcTimestamp(item.evaluatedAt) }}</template><template v-if="item.model"> · {{ item.model }}</template></span>
  </div>
</template>
