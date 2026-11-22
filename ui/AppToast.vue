<script setup lang="ts">
import AppIcon from './AppIcon.vue';
import { dismissToast, toast } from './triage.ts';

async function undo() {
  const current = toast.value;
  dismissToast();
  await current?.undo?.();
}
</script>

<template>
  <div v-if="toast" class="toast" role="status" aria-live="polite">
    <AppIcon :name="toast.icon" />
    <span class="msg">{{ toast.message }}</span>
    <button v-if="toast.undo" type="button" class="undo" @click="undo">Undo</button>
    <button type="button" class="x" aria-label="Dismiss" @click="dismissToast">×</button>
  </div>
</template>
