<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { descriptionCheckIssues, finalScoreIssues, type Prompt } from '../src/judgment/prompt.ts';
import AppLayout from './AppLayout.vue';
import PageHeader from './PageHeader.vue';
import { showToast } from './triage.ts';

document.title = 'Pipeline · Job Finder';

type Pipeline = { finalScorePromptId: number | null; descriptionCheckPromptId: number | null };
type Slot = keyof Pipeline;

type Counts = { passedFromIntake: number; passedFromJobPage: number; invalid: number; unchecked: number };
type PipelineResponse = Partial<Pipeline> & { descriptionCounts?: Counts };

const prompts = ref<Prompt[]>([]);
const counts = ref<Counts | null>(null);
const countLabels = [['passedFromIntake', 'passed from Intake'], ['passedFromJobPage', 'passed from Job Page'], ['invalid', 'Invalid'], ['unchecked', 'Unchecked']] as const;
const selected = ref<Pipeline>({ finalScorePromptId: null, descriptionCheckPromptId: null });
const loaded = ref(false);
const loadError = ref(false);
const saving = ref(false);
const failure = ref('');
const eligible = computed(() => prompts.value.filter(prompt => !finalScoreIssues(prompt).length && prompt.id !== selected.value.descriptionCheckPromptId));
const checkEligible = computed(() => prompts.value.filter(prompt => !descriptionCheckIssues(prompt).length && prompt.id !== selected.value.finalScorePromptId));
const names: Record<Slot, string> = { finalScorePromptId: 'Final Score Prompt', descriptionCheckPromptId: 'Description Check Prompt' };

async function request<T>(url: string, init?: RequestInit) {
  const response = await fetch(url, init);
  const body = await response.json().catch(error => {
    if (response.ok) throw error;
    return {};
  });
  if (!response.ok) throw new Error(typeof body.error === 'string' ? body.error : `Request failed (${response.status}).`);
  return body as T;
}

async function loadPipeline() {
  loaded.value = false;
  loadError.value = false;
  failure.value = '';
  try {
    const [library, pipeline] = await Promise.all([request<Prompt[]>('/api/prompts'), request<PipelineResponse>('/api/pipeline')]);
    prompts.value = library;
    selected.value = { finalScorePromptId: pipeline.finalScorePromptId ?? null, descriptionCheckPromptId: pipeline.descriptionCheckPromptId ?? null };
    counts.value = pipeline.descriptionCounts ?? null;
  } catch {
    loadError.value = true;
  }
  loaded.value = true;
}
onMounted(() => { void loadPipeline(); });

async function choose(slot: Slot, event: Event) {
  const input = event.target as HTMLSelectElement;
  const id = input.value ? Number(input.value) : null;
  saving.value = true;
  failure.value = '';
  try {
    const saved = await request<PipelineResponse>('/api/pipeline', {
      method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ [slot]: id }),
    });
    selected.value = { ...selected.value, [slot]: saved[slot] ?? null };
    counts.value = saved.descriptionCounts ?? counts.value;
    const title = prompts.value.find(prompt => prompt.id === id)?.title;
    showToast('judgment', title ? `${names[slot]} set to ${title}.` : `${names[slot]} cleared.`);
  } catch (error) {
    failure.value = error instanceof Error ? error.message : 'Could not save the Pipeline.';
    input.value = selected.value[slot] === null ? '' : String(selected.value[slot]);
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <AppLayout>
    <PageHeader title="Pipeline">Choose the Prompt that checks each Job's description and the Prompt that turns the Judgments of Prompts in use into the Final Score.</PageHeader>
    <p v-if="!loaded" role="status">Loading Pipeline…</p>
    <div v-else-if="loadError">
      <p role="alert">Couldn’t load Pipeline. Make sure the Job Finder server is running, then try again.</p>
      <button class="retry" type="button" @click="loadPipeline">Try again</button>
    </div>
    <template v-else>
      <p v-if="failure" role="alert">{{ failure }}</p>
      <section class="panel" aria-labelledby="final-score-title">
        <h2 id="final-score-title" class="panel-title">pipeline prompts</h2>
        <div class="profile-bar">
          <label>Final Score Prompt
            <select class="input-sm" aria-label="Final Score Prompt" :value="selected.finalScorePromptId ?? ''" :disabled="saving" @change="choose('finalScorePromptId', $event)">
              <option value="">None</option>
              <option v-for="prompt in eligible" :key="prompt.id" :value="prompt.id">{{ prompt.title || 'Untitled Prompt' }}</option>
            </select>
          </label>
          <label>Description Check Prompt
            <select class="input-sm" aria-label="Description Check Prompt" :value="selected.descriptionCheckPromptId ?? ''" :disabled="saving"
              @change="choose('descriptionCheckPromptId', $event)">
              <option value="">None</option>
              <option v-for="prompt in checkEligible" :key="prompt.id" :value="prompt.id">{{ prompt.title || 'Untitled Prompt' }}</option>
            </select>
          </label>
        </div>
        <ul v-if="counts" class="description-counts" aria-label="Description Check counts">
          <li v-for="[key, label] in countLabels" :key="key"><span class="num">{{ counts[key] }}</span> {{ label }}</li>
        </ul>
        <p v-if="!eligible.length" class="summary">
          No Prompts can be the Final Score Prompt yet. In <RouterLink to="/judgment">Judgment</RouterLink>, save a Prompt that
          includes the Outlet pill, has only Rating questions, and is neither archived nor in use in the Inbox.
        </p>
        <p v-if="!checkEligible.length" id="description-check-empty" class="summary">
          No Prompts can be the Description Check Prompt yet. In <RouterLink to="/judgment">Judgment</RouterLink>, save a Prompt with
          exactly one Yes / No question whose Context template uses the Job pill and at most the Job Metadata pill, and is neither
          archived, in use in the Inbox, nor the Final Score Prompt.
        </p>
      </section>
    </template>
  </AppLayout>
</template>
