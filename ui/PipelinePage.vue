<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { finalScoreIssues, type Prompt } from '../src/judgment/prompt.ts';
import AppLayout from './AppLayout.vue';
import PageHeader from './PageHeader.vue';
import { showToast } from './triage.ts';

document.title = 'Pipeline · Job Finder';

const prompts = ref<Prompt[]>([]);
const selected = ref<number | null>(null);
const loaded = ref(false);
const saving = ref(false);
const failure = ref('');
const eligible = computed(() => prompts.value.filter(prompt => !finalScoreIssues(prompt).length));

async function request<T>(url: string, init?: RequestInit) {
  const response = await fetch(url, init);
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(typeof body.error === 'string' ? body.error : `Request failed (${response.status}).`);
  return body as T;
}

onMounted(async () => {
  try {
    const [library, pipeline] = await Promise.all([
      request<Prompt[]>('/api/prompts'),
      request<{ finalScorePromptId: number | null }>('/api/pipeline'),
    ]);
    prompts.value = library;
    selected.value = pipeline.finalScorePromptId;
  } catch (error) {
    failure.value = error instanceof Error ? error.message : 'Could not load the Pipeline.';
  }
  loaded.value = true;
});

async function choose(event: Event) {
  const input = event.target as HTMLSelectElement;
  const id = input.value ? Number(input.value) : null;
  saving.value = true;
  failure.value = '';
  try {
    const saved = await request<{ finalScorePromptId: number | null }>('/api/pipeline', {
      method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ finalScorePromptId: id }),
    });
    selected.value = saved.finalScorePromptId;
    const title = prompts.value.find(prompt => prompt.id === id)?.title;
    showToast('judgment', title ? `Final Score Prompt set to ${title}.` : 'Final Score Prompt cleared.');
  } catch (error) {
    failure.value = error instanceof Error ? error.message : 'Could not save the Pipeline.';
    input.value = selected.value === null ? '' : String(selected.value);
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <AppLayout>
    <PageHeader title="Pipeline">Choose the Prompt that turns the Judgments of Prompts in use into the Final Score.</PageHeader>
    <p v-if="!loaded" role="status">Loading Pipeline…</p>
    <template v-else>
      <p v-if="failure" role="alert">{{ failure }}</p>
      <section class="panel" aria-labelledby="final-score-title">
        <h2 id="final-score-title" class="panel-title">final score prompt</h2>
        <div class="profile-bar">
          <label>Final Score Prompt
            <select class="input-sm" :value="selected ?? ''" :disabled="saving" @change="choose">
              <option value="">None</option>
              <option v-for="prompt in eligible" :key="prompt.id" :value="prompt.id">{{ prompt.title || 'Untitled Prompt' }}</option>
            </select>
          </label>
        </div>
        <p v-if="!eligible.length" class="summary">
          No Prompts can be the Final Score Prompt yet. In <RouterLink to="/judgment">Judgment</RouterLink>, save a Prompt that
          includes the Outlet pill, has only Rating questions, and is neither archived nor in use in the Inbox.
        </p>
      </section>
    </template>
  </AppLayout>
</template>
