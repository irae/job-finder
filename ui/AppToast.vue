<script setup lang="ts">
import { dismissToast, toast } from './triage.ts';

async function undo() {
  const current = toast.value;
  dismissToast();
  await current?.undo();
}
</script>

<template>
  <div v-if="toast" class="toast" role="status" aria-live="polite">
    <span class="msg">{{ toast.message }}</span>
    <button type="button" class="undo" @click="undo">Undo</button>
    <button type="button" class="x" aria-label="Dismiss" @click="dismissToast">×</button>
  </div>
</template>
