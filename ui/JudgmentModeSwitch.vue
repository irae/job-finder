<script setup lang="ts">
import { judgmentMode, setJudgmentMode } from './judgment-mode.ts';
</script>

<template>
  <div class="seg" role="group" aria-label="Judgment view">
    <button type="button" data-mode="inbox" :aria-pressed="judgmentMode === 'inbox'" @click="setJudgmentMode('inbox')">Inbox-like</button>
    <button type="button" data-mode="detailed" :aria-pressed="judgmentMode === 'detailed'" @click="setJudgmentMode('detailed')">Detailed</button>
  </div>
</template>
