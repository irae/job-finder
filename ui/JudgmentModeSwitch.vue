<script setup lang="ts">
import { computed } from 'vue';
import { judgmentMode, setJudgmentMode } from './judgment-mode.ts';

const props = defineProps<{ debug?: boolean }>();
const shown = computed(() => judgmentMode.value === 'debug' && !props.debug ? 'detailed' : judgmentMode.value);
</script>

<template>
  <div class="seg" role="group" aria-label="Judgment view">
    <button type="button" data-mode="inbox" :aria-pressed="shown === 'inbox'" @click="setJudgmentMode('inbox')">Inbox-like</button>
    <button type="button" data-mode="detailed" :aria-pressed="shown === 'detailed'" @click="setJudgmentMode('detailed')">Detailed</button>
    <button v-if="debug" type="button" data-mode="debug" :aria-pressed="shown === 'debug'" @click="setJudgmentMode('debug')">Debug</button>
  </div>
</template>
