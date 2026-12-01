<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { descriptionCheckIssues, finalScoreIssues, type Prompt } from '../src/judgment/prompt.ts';
import {
  DEFAULT_PIPELINE_YAML,
  emptyBindings,
  missingPipelineBindings,
  ordinaryPromptIssues,
  parsePipelineYaml,
  type MissingBinding,
  type NormalizedPipeline,
  type OrdinaryScoringStep,
  type PipelineBindings,
} from '../src/pipeline/definition.ts';
import AppLayout from './AppLayout.vue';
import PageHeader from './PageHeader.vue';
import PipelineFlowchart from './PipelineFlowchart.vue';
import { refreshCounts, refreshStatus, showToast } from './triage.ts';
import './pipeline.css';

document.title = 'Pipeline · Job Finder';

type Counts = { passedFromIntake: number; passedFromJobPage: number; invalid: number; unchecked: number };
type PipelineResponse = {
  yaml: string;
  bindings: PipelineBindings;
  definition?: NormalizedPipeline;
  enabled: boolean;
  missingBindings: MissingBinding[];
  finalScorePromptId?: number | null;
  descriptionCheckPromptId?: number | null;
  inUsePromptIds?: number[];
  descriptionCounts?: Counts;
};

const countLabels = [
  ['passedFromIntake', 'passed from Intake'],
  ['passedFromJobPage', 'passed from Job Page'],
  ['invalid', 'Invalid'],
  ['unchecked', 'Unchecked'],
] as const;

const prompts = ref<Prompt[]>([]);
const counts = ref<Counts | null>(null);
const loaded = ref(false);
const loadError = ref(false);
const saving = ref(false);
const serverErrors = ref<string[]>([]);

const savedYaml = ref(DEFAULT_PIPELINE_YAML);
const savedBindings = ref<PipelineBindings>({ descriptionCheck: null, finalScore: null, steps: { scoring: [] } });
const draftYaml = ref(DEFAULT_PIPELINE_YAML);
const draftBindings = ref<PipelineBindings>({ descriptionCheck: null, finalScore: null, steps: { scoring: [] } });
const lastValidDefinition = ref<NormalizedPipeline | null>(null);

const cloneBindings = (bindings: PipelineBindings): PipelineBindings => ({
  descriptionCheck: bindings.descriptionCheck,
  finalScore: bindings.finalScore,
  steps: Object.fromEntries(Object.entries(bindings.steps).map(([k, v]) => [k, Array.isArray(v) ? [...v] : v])),
});

const parsedDraft = computed(() => parsePipelineYaml(draftYaml.value));
const activeDefinition = computed(() => (parsedDraft.value.ok ? parsedDraft.value.definition : lastValidDefinition.value));
const yamlErrors = computed(() => (parsedDraft.value.ok ? [] : parsedDraft.value.errors));

watch(parsedDraft, parsed => {
  if (!parsed.ok) return;
  lastValidDefinition.value = parsed.definition;
  const nextSteps: Record<string, number | number[] | null> = {};
  for (const id of parsed.definition.scoringStepIds) {
    const step = parsed.definition.byId[id] as OrdinaryScoringStep;
    const prev = draftBindings.value.steps[id];
    if (step.type === 'prompt') nextSteps[id] = typeof prev === 'number' ? prev : null;
    else nextSteps[id] = Array.isArray(prev) ? [...prev] : [];
  }
  draftBindings.value = {
    descriptionCheck: draftBindings.value.descriptionCheck,
    finalScore: draftBindings.value.finalScore,
    steps: nextSteps,
  };
}, { immediate: true });

function normalizedPayloadBindings(def: NormalizedPipeline, bindings: PipelineBindings): PipelineBindings {
  const steps: Record<string, number | number[] | null> = {};
  for (const id of def.scoringStepIds) {
    const step = def.byId[id] as OrdinaryScoringStep;
    const val = bindings.steps[id];
    steps[id] = step.type === 'prompt' ? (typeof val === 'number' ? val : null) : (Array.isArray(val) ? [...val] : []);
  }
  return { descriptionCheck: bindings.descriptionCheck, finalScore: bindings.finalScore, steps };
}

const dirty = computed(() => {
  if (draftYaml.value !== savedYaml.value) return true;
  const def = activeDefinition.value;
  if (!def) return true;
  return JSON.stringify(normalizedPayloadBindings(def, draftBindings.value)) !== JSON.stringify(normalizedPayloadBindings(def, savedBindings.value));
});

const scoringSteps = computed<OrdinaryScoringStep[]>(() => {
  const def = activeDefinition.value;
  if (!def) return [];
  return def.scoringStepIds.map(id => def.byId[id] as OrdinaryScoringStep);
});

const draftMissing = computed(() => activeDefinition.value ? missingPipelineBindings(activeDefinition.value, draftBindings.value) : []);
const draftEnabled = computed(() => parsedDraft.value.ok && draftMissing.value.length === 0);

const descriptionCheckEligible = computed(() => prompts.value.filter(prompt => !descriptionCheckIssues(prompt).length));
const finalScoreEligible = computed(() => prompts.value.filter(prompt => !finalScoreIssues(prompt).length));
const ordinaryEligible = computed(() => prompts.value.filter(prompt => !ordinaryPromptIssues(prompt).length));

function boundOwner(promptId: number, ignore?: { kind: 'description-check' | 'final-score' | 'step'; stepId?: string }): string | null {
  if (ignore?.kind !== 'description-check' && draftBindings.value.descriptionCheck === promptId) return 'Description Check';
  if (ignore?.kind !== 'final-score' && draftBindings.value.finalScore === promptId) return 'Final Score';
  for (const step of scoringSteps.value) {
    if (ignore?.kind === 'step' && ignore.stepId === step.id) continue;
    const val = draftBindings.value.steps[step.id];
    if (val === promptId || (Array.isArray(val) && val.includes(promptId))) return step.id;
  }
  return null;
}

function isStepMissing(stepId: string): boolean {
  return draftMissing.value.some(item => item.kind === 'step' && item.stepId === stepId);
}

const isCheckMissing = computed(() => draftMissing.value.some(item => item.kind === 'description-check'));
const isFinalMissing = computed(() => draftMissing.value.some(item => item.kind === 'final-score'));

function setSingleBinding(target: 'descriptionCheck' | 'finalScore', event: Event) {
  const raw = (event.target as HTMLSelectElement).value;
  const id = raw ? Number(raw) : null;
  draftBindings.value = { ...draftBindings.value, [target]: id };
  serverErrors.value = [];
}

function setPromptStepBinding(stepId: string, event: Event) {
  const raw = (event.target as HTMLSelectElement).value;
  const id = raw ? Number(raw) : null;
  draftBindings.value = {
    ...draftBindings.value,
    steps: { ...draftBindings.value.steps, [stepId]: id },
  };
  serverErrors.value = [];
}

function stepArrayIds(stepId: string): number[] {
  const val = draftBindings.value.steps[stepId];
  return Array.isArray(val) ? val : [];
}

function toggleArrayBinding(stepId: string, promptId: number, event: Event) {
  const checked = (event.target as HTMLInputElement).checked;
  const current = stepArrayIds(stepId);
  const next = checked
    ? [...new Set([...current, promptId])].sort((a, b) => a - b)
    : current.filter(id => id !== promptId);
  draftBindings.value = {
    ...draftBindings.value,
    steps: { ...draftBindings.value.steps, [stepId]: next },
  };
  serverErrors.value = [];
}

async function request<T>(url: string, init?: RequestInit) {
  const response = await fetch(url, init);
  const body = await response.json().catch(error => {
    if (response.ok) throw error;
    return {};
  });
  if (!response.ok) {
    const errors = Array.isArray(body.errors) && body.errors.every((e: unknown) => typeof e === 'string') ? body.errors as string[] : null;
    const message = typeof body.error === 'string' ? body.error : `Request failed (${response.status}).`;
    const err = new Error(message) as Error & { errors?: string[] };
    if (errors) err.errors = errors;
    throw err;
  }
  return body as T;
}

function applyResponse(pipeline: PipelineResponse) {
  const yaml = typeof pipeline.yaml === 'string' ? pipeline.yaml : DEFAULT_PIPELINE_YAML;
  const parsed = parsePipelineYaml(yaml);
  const def = pipeline.definition ?? (parsed.ok ? parsed.definition : null);
  const bindings = pipeline.bindings
    ? cloneBindings(pipeline.bindings)
    : def ? emptyBindings(def) : { descriptionCheck: null, finalScore: null, steps: {} };
  if (def) lastValidDefinition.value = def;
  savedYaml.value = yaml;
  savedBindings.value = cloneBindings(bindings);
  draftYaml.value = yaml;
  draftBindings.value = cloneBindings(bindings);
  counts.value = pipeline.descriptionCounts ?? counts.value;
}

async function loadPipeline() {
  loaded.value = false;
  loadError.value = false;
  serverErrors.value = [];
  try {
    const [library, pipeline] = await Promise.all([
      request<Prompt[]>('/api/prompts'),
      request<PipelineResponse>('/api/pipeline'),
    ]);
    prompts.value = library;
    applyResponse(pipeline);
  } catch {
    loadError.value = true;
  }
  loaded.value = true;
}
onMounted(() => { void loadPipeline(); });

async function savePipeline() {
  if (saving.value) return;
  saving.value = true;
  serverErrors.value = [];
  try {
    const payloadBindings = parsedDraft.value.ok
      ? normalizedPayloadBindings(parsedDraft.value.definition, draftBindings.value)
      : draftBindings.value;
    const saved = await request<PipelineResponse>('/api/pipeline', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ yaml: draftYaml.value, bindings: payloadBindings }),
    });
    applyResponse(saved);
    void refreshStatus();
    void refreshCounts();
    showToast('pipeline', saved.enabled ? 'Pipeline saved and enabled.' : 'Pipeline saved (disabled until all required bindings are set).');
  } catch (error) {
    const typed = error as Error & { errors?: string[] };
    serverErrors.value = typed.errors?.length ? typed.errors : [typed.message || 'Could not save the Pipeline.'];
  } finally {
    saving.value = false;
  }
}

function discardChanges() {
  draftYaml.value = savedYaml.value;
  draftBindings.value = cloneBindings(savedBindings.value);
  serverErrors.value = [];
}

const displayedErrors = computed(() => serverErrors.value.length ? serverErrors.value : yamlErrors.value);
</script>

<template>
  <AppLayout>
    <PageHeader title="Pipeline">Compose the YAML dependency graph from Intake to Final Score and bind saved Prompts to each step.</PageHeader>
    <p v-if="!loaded" role="status">Loading Pipeline…</p>
    <div v-else-if="loadError">
      <p role="alert">Couldn’t load Pipeline. Make sure the Job Finder server is running, then try again.</p>
      <button class="retry" type="button" @click="loadPipeline">Try again</button>
    </div>
    <div v-else class="pl-root">
      <div class="pl-status-bar">
        <span class="pl-badge" :class="draftEnabled ? 'is-enabled' : 'is-disabled'">
          <span class="pl-badge-dot" aria-hidden="true"></span>
          {{ draftEnabled ? 'Enabled' : `Disabled · ${draftMissing.length || yamlErrors.length} issue${(draftMissing.length || yamlErrors.length) === 1 ? '' : 's'}` }}
        </span>
        <span v-if="dirty" class="pl-dirty-note">Unsaved changes</span>
      </div>

      <PipelineFlowchart v-if="activeDefinition"
        :definition="activeDefinition"
        :bindings="draftBindings"
        :prompts="prompts"
        :stale="!parsedDraft.ok" />

      <div class="pl-workspace">
        <section class="panel" aria-labelledby="pipeline-bindings-title">
          <h2 id="pipeline-bindings-title" class="panel-title">prompt bindings</h2>
          <div class="pl-bindings-body">
            <div class="pl-binding-group" :class="{ 'is-missing': isCheckMissing }">
              <div class="pl-binding-head">
                <label for="pl-description-check" class="pl-binding-label">Description Check Prompt</label>
                <span v-if="activeDefinition" class="pl-binding-meta">
                  Shared by {{ activeDefinition.intakeCheckId }} and {{ activeDefinition.pageCheckId }}
                </span>
              </div>
              <select id="pl-description-check" class="input-sm pl-binding-select" aria-label="Description Check Prompt"
                :value="draftBindings.descriptionCheck ?? ''" :disabled="saving"
                @change="setSingleBinding('descriptionCheck', $event)">
                <option value="">None</option>
                <option v-for="prompt in descriptionCheckEligible" :key="prompt.id" :value="prompt.id"
                  :disabled="boundOwner(prompt.id, { kind: 'description-check' }) !== null">
                  {{ prompt.title || 'Untitled Prompt' }}<template v-if="boundOwner(prompt.id, { kind: 'description-check' })"> (bound to {{ boundOwner(prompt.id, { kind: 'description-check' }) }})</template>
                </option>
              </select>
              <p v-if="isCheckMissing" class="pl-binding-missing">Required — select a Description Check Prompt to enable the Pipeline.</p>
              <p v-if="!descriptionCheckEligible.length" id="description-check-empty" class="pl-help">
                No Prompts can be the Description Check Prompt yet. In <RouterLink to="/judgment">Judgment</RouterLink>, save a Prompt with
                exactly one Yes / No question whose Context template uses the Job pill and at most the Job Metadata pill.
              </p>
            </div>

            <div v-for="step in scoringSteps" :key="step.id"
              class="pl-binding-group" :class="{ 'is-missing': isStepMissing(step.id) }" :data-binding-step="step.id">
              <div class="pl-binding-head">
                <label :for="`pl-step-${step.id}`" class="pl-binding-label">{{ step.id }}</label>
                <span class="pl-binding-meta">
                  {{ step.type === 'prompt' ? 'single prompt' : `prompt array · ${stepArrayIds(step.id).length} selected` }}
                  <span v-if="step.stopIfDealBreakers" class="pl-stop-tag">stop-if-deal-breakers</span>
                </span>
              </div>

              <select v-if="step.type === 'prompt'" :id="`pl-step-${step.id}`" class="input-sm pl-binding-select"
                :aria-label="`Prompt for ${step.id}`"
                :value="typeof draftBindings.steps[step.id] === 'number' ? draftBindings.steps[step.id] : ''"
                :disabled="saving"
                @change="setPromptStepBinding(step.id, $event)">
                <option value="">None</option>
                <option v-for="prompt in ordinaryEligible" :key="prompt.id" :value="prompt.id"
                  :disabled="boundOwner(prompt.id, { kind: 'step', stepId: step.id }) !== null">
                  {{ prompt.title || 'Untitled Prompt' }}<template v-if="boundOwner(prompt.id, { kind: 'step', stepId: step.id })"> (bound to {{ boundOwner(prompt.id, { kind: 'step', stepId: step.id }) }})</template>
                </option>
              </select>

              <div v-else :id="`pl-step-${step.id}`" class="pl-multi-list" role="group" :aria-label="`Prompts for ${step.id}`">
                <label v-for="prompt in ordinaryEligible" :key="prompt.id" class="pl-multi-option"
                  :class="{ 'is-disabled': boundOwner(prompt.id, { kind: 'step', stepId: step.id }) !== null }">
                  <input type="checkbox"
                    :checked="stepArrayIds(step.id).includes(prompt.id)"
                    :disabled="saving || boundOwner(prompt.id, { kind: 'step', stepId: step.id }) !== null"
                    @change="toggleArrayBinding(step.id, prompt.id, $event)">
                  <span>{{ prompt.title || 'Untitled Prompt' }}</span>
                  <span v-if="boundOwner(prompt.id, { kind: 'step', stepId: step.id })" class="pl-multi-owner">
                    bound to {{ boundOwner(prompt.id, { kind: 'step', stepId: step.id }) }}
                  </span>
                </label>
              </div>

              <p v-if="isStepMissing(step.id)" class="pl-binding-missing">
                Required — {{ step.type === 'prompt' ? 'pick a Prompt' : 'select at least one Prompt' }} for {{ step.id }}.
              </p>
              <p v-if="!ordinaryEligible.length" class="pl-help">
                No eligible scoring Prompts yet. In <RouterLink to="/judgment">Judgment</RouterLink>, save a Prompt with the Job pill, no Outlet pill, and at least one valid question.
              </p>
            </div>

            <div class="pl-binding-group" :class="{ 'is-missing': isFinalMissing }">
              <div class="pl-binding-head">
                <label for="pl-final-score" class="pl-binding-label">Final Score Prompt</label>
                <span v-if="activeDefinition" class="pl-binding-meta">Step {{ activeDefinition.finalScoreId }}</span>
              </div>
              <select id="pl-final-score" class="input-sm pl-binding-select" aria-label="Final Score Prompt"
                :value="draftBindings.finalScore ?? ''" :disabled="saving"
                @change="setSingleBinding('finalScore', $event)">
                <option value="">None</option>
                <option v-for="prompt in finalScoreEligible" :key="prompt.id" :value="prompt.id"
                  :disabled="boundOwner(prompt.id, { kind: 'final-score' }) !== null">
                  {{ prompt.title || 'Untitled Prompt' }}<template v-if="boundOwner(prompt.id, { kind: 'final-score' })"> (bound to {{ boundOwner(prompt.id, { kind: 'final-score' }) }})</template>
                </option>
              </select>
              <p v-if="isFinalMissing" class="pl-binding-missing">Required — select a Final Score Prompt to enable the Pipeline.</p>
              <p v-if="!finalScoreEligible.length" id="final-score-empty" class="pl-help">
                No Prompts can be the Final Score Prompt yet. In <RouterLink to="/judgment">Judgment</RouterLink>, save a Prompt that
                includes the Outlet pill and has only Rating questions.
              </p>
            </div>

            <div v-if="counts" class="pl-counts-bar">
              <ul class="description-counts" aria-label="Description Check counts">
                <li v-for="[key, label] in countLabels" :key="key"><span class="num">{{ counts[key] }}</span> {{ label }}</li>
              </ul>
            </div>
          </div>
        </section>

        <section class="panel" aria-labelledby="pipeline-yaml-title">
          <h2 id="pipeline-yaml-title" class="panel-title">pipeline yaml</h2>
          <div class="pl-editor-body">
            <div class="pl-yaml-actions">
              <button type="button" class="btn-primary" :disabled="saving || !dirty" @click="savePipeline">
                {{ saving ? 'Saving…' : 'Save Pipeline' }}
              </button>
              <button v-if="dirty" type="button" class="btn" :disabled="saving" @click="discardChanges">Discard changes</button>
            </div>
            <textarea v-model="draftYaml" class="pl-yaml-editor" aria-label="Pipeline YAML"
              :aria-invalid="displayedErrors.length > 0" spellcheck="false" @input="serverErrors = []"></textarea>
            <div v-if="displayedErrors.length" class="pl-errors" role="alert">
              <strong>{{ serverErrors.length ? 'Could not save Pipeline' : 'YAML validation errors' }}</strong>
              <ul>
                <li v-for="err in displayedErrors" :key="err">{{ err }}</li>
              </ul>
            </div>
            <p class="pl-help">
              Steps are a dependency graph using <code>requires</code> (all-of) and <code>requires-one-of</code> (any-of).
              Do not put Prompt IDs in YAML — declare <code>input: prompt</code> or <code>input: prompt-list</code> and bind Prompts on the left.
            </p>
          </div>
        </section>
      </div>
    </div>
  </AppLayout>
</template>
