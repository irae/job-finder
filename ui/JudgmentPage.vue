<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue';
import AppLayout from './AppLayout.vue';
import PageHeader from './PageHeader.vue';
import './judgment.css';

type Kind = 'noul' | 'score' | 'choice';
type Criterion = { id: number; name: string; description: string };
type Question = {
  id: number; kind: Kind; instructions: string; yes: string; no: string;
  dealBreaker: boolean; threshold: number; criteria: Criterion[];
};
type Prompt = {
  id: number; title: string; summary: string; context: string; questions: Question[];
  created: string; edited: string; archived: boolean; enabled: boolean;
};
type JevQuestion =
  | { type: 'noul'; instructions: string; criteria?: { true: string; false: string } }
  | { type: 'score'; instructions: string; criteria: string[] }
  | { type: 'choice'; instructions: string; criteria: Record<string, string | null> };
type Answer =
  | { type: 'noul'; noul: number }
  | { type: 'score'; score: number; legend: Record<number, string>; probabilities: Record<number, number>; confidence: number }
  | { type: 'choice'; choice: string; probabilities: Record<string, number>; confidence: number };
type Result =
  | { kind: 'noul'; yes: boolean }
  | { kind: 'score'; label: string; normalized: number | null }
  | { kind: 'choice'; option: string };
type Outcome =
  | { status: 'Skipped' | 'Failed'; reason: string }
  | { status: 'Answered'; state: string; questions: Record<number, JevQuestion>; answers: Record<number, Answer>; model: string };

const kinds: Record<Kind, string> = { noul: 'Yes / No', score: 'Rating', choice: 'Single choice' };
const nextId = () => crypto.getRandomValues(new Uint32Array(2)).reduce((id, part) => id * 2097152 + (part & 0x1fffff), 0) + 1;
const criterion = (name = '', description = ''): Criterion => ({ id: nextId(), name, description });
const newQuestion = (kind: Kind): Question => ({
  id: nextId(), kind, instructions: '', yes: '', no: '', dealBreaker: false, threshold: 0.70,
  criteria: kind === 'noul' ? [] : [criterion()],
});
const copy = (prompt: Prompt): Prompt => JSON.parse(JSON.stringify(prompt)) as Prompt;

function blankPrompt(): Prompt {
  return { id: nextId(), title: '', summary: '', context: '<Job>', questions: [], created: '', edited: '', archived: false, enabled: false };
}

const initial = blankPrompt();
const prompts = ref<Prompt[]>([]);
type PreviewJob = { title: string | null; company: string | null };
const samples = ref<(PreviewJob & { id: number })[]>([]);
const liveJobs = ref<(PreviewJob & { url: string; ready: boolean })[]>([]);
const source = ref<'live' | 'samples'>('live');
const jobs = computed(() => source.value === 'live'
  ? liveJobs.value.map(job => ({ ...job, key: job.url }))
  : samples.value.map(job => ({ ...job, key: String(job.id), ready: true })));
const selectedId = ref(initial.id);
const drafts = ref<Record<number, Prompt>>({ [initial.id]: initial });
const draft = computed(() => drafts.value[selectedId.value]);
const saved = computed(() => prompts.value.find(prompt => prompt.id === selectedId.value));
const dirty = computed(() => !saved.value || JSON.stringify(draft.value) !== JSON.stringify(saved.value));
const unsavedPrompt = computed(() => Object.values(drafts.value).find(draft => !prompts.value.some(prompt => prompt.id === draft.id)));
const library = computed(() => unsavedPrompt.value ? [...prompts.value, unsavedPrompt.value] : prompts.value);
const enabledPrompts = computed(() => prompts.value.filter(prompt => prompt.enabled && !prompt.archived));
const previewAll = ref(false);
const jobKey = ref('');
function selectFirstJob() {
  jobKey.value = jobs.value.find(job => job.ready)?.key ?? jobs.value[0]?.key ?? '';
}
const loading = ref(true);
const saving = ref(false);
const running = ref(false);
const batching = ref(false);
const batchReport = ref<{ jobs: number; prompts: number; results: { url: string; promptId: number; status: Outcome['status']; reason?: string }[] }>();
const batchError = ref('');

async function runBatch() {
  if (batching.value || !enabledPrompts.value.length ||
    !window.confirm('Run every Prompt in use on all Jobs? This may send cached Job Pages and Profile content to JEV and use API credits.')) return;
  batchError.value = '';
  batchReport.value = undefined;
  batching.value = true;
  try {
    batchReport.value = await request<NonNullable<typeof batchReport.value>>('/api/judgment/batch', 'POST', {});
  } catch (error) {
    batchError.value = error instanceof Error ? error.message : 'Could not run Judgments.';
  } finally {
    batching.value = false;
  }
}
const titleField = ref<HTMLInputElement>();
const markdown = ref<HTMLTextAreaElement>();
const contextMode = ref<HTMLButtonElement>();
const editingMarkdown = ref(false);
const openQuestion = ref<number>();
const addingKind = ref<Kind>('noul');
const notice = ref('');
const libraryDate = new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const longDate = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeZone: 'UTC' });
const questionElements = new Map<number, HTMLButtonElement>();

function payload(question: Question): JevQuestion {
  const instructions = question.instructions.trim();
  if (question.kind === 'noul') {
    const criteria = { true: question.yes.trim(), false: question.no.trim() };
    return criteria.true || criteria.false ? { type: 'noul', instructions, criteria } : { type: 'noul', instructions };
  }
  if (question.kind === 'score') return { type: 'score', instructions, criteria: question.criteria.map(level => level.name.trim()) };
  return {
    type: 'choice',
    instructions,
    criteria: Object.fromEntries(question.criteria.map(option => [option.name.trim(), option.description.trim() || null])),
  };
}

function signature(prompt: Prompt) {
  return JSON.stringify([prompt.context, prompt.questions.map(question => [question.id, payload(question)])]);
}

function questionIssue(question: Question) {
  if (!question.instructions.trim()) return 'Add instructions.';
  if (question.kind === 'noul') return '';
  const names = question.criteria.map(c => c.name.trim());
  if (question.kind === 'score' && (!names.length || names.length > 10 || names.some(name => !name))) {
    return 'Describe 1–10 levels.';
  }
  if (question.kind === 'choice') {
    if (!names.length || names.length > 255 || names.some(name => !name)) return 'Name 1–255 options.';
    if (new Set(names).size !== names.length) return 'Give each option a unique name.';
  }
  return '';
}

function promptIssues(prompt: Prompt) {
  return [
    !prompt.context.includes('<Job>') ? 'Insert the Job pill.' : '',
    !prompt.questions.length ? 'Add a question.' : '',
    ...prompt.questions.map((question, index) => {
      const issue = questionIssue(question);
      return issue ? `Question ${index + 1} · ${issue}` : '';
    }),
  ].filter(Boolean);
}

const previewPrompts = computed(() => previewAll.value
  ? enabledPrompts.value.map(prompt => prompt.id === draft.value.id ? draft.value : prompt)
  : draft.value.archived ? [] : [draft.value]);
const runIssues = computed(() => promptIssues(draft.value));
const previewIssues = computed(() => !previewAll.value && !draft.value.archived ? runIssues.value : []);
const previewNeedsProfile = computed(() => previewPrompts.value.some(prompt => prompt.context.includes('<Profile>')));

const contextParts = computed(() => draft.value.context.split(/(<Job>|<Profile>)/g));

function openPrompt(prompt: Prompt) {
  drafts.value[prompt.id] ??= copy(prompt);
  selectedId.value = prompt.id;
  editingMarkdown.value = false;
  openQuestion.value = undefined;
  notice.value = '';
  previewAll.value = false;
}

async function request<T>(url: string, method = 'GET', data?: unknown): Promise<T> {
  const response = await fetch(url, {
    method, headers: data === undefined ? undefined : { 'content-type': 'application/json' },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(typeof body?.error === 'string' ? body.error : `Request failed (${response.status}).`);
  }
  return response.json();
}

onMounted(async () => {
  loading.value = true;
  notice.value = '';
  const [library, sampleList, liveList] = await Promise.allSettled([
    request<Prompt[]>('/api/prompts'),
    request<typeof samples.value>('/api/judgment/samples'),
    request<typeof liveJobs.value>('/api/judgment/jobs'),
  ]);
  if (library.status === 'fulfilled') {
    prompts.value = library.value;
    if (library.value.length) {
      drafts.value = {};
      openPrompt(library.value[0]);
    }
  } else notice.value = 'Could not load the Prompt library. Reload to try again.';
  if (sampleList.status === 'fulfilled') samples.value = sampleList.value;
  else notice.value ||= 'Could not load saved samples.';
  if (liveList.status === 'fulfilled') liveJobs.value = liveList.value;
  else notice.value ||= 'Could not load live Jobs. Reload to try again.';
  if (!liveJobs.value.length) source.value = 'samples';
  selectFirstJob();
  loading.value = false;
});

async function createPrompt() {
  openPrompt(unsavedPrompt.value ?? blankPrompt());
  await nextTick();
  titleField.value?.focus();
}

async function persist(prompt: Prompt, message: string, draftBefore?: Prompt) {
  if (saving.value) return;
  saving.value = true;
  try {
    const saved = await request<Prompt>(`/api/prompts/${prompt.id}`, 'PUT', prompt);
    const index = prompts.value.findIndex(item => item.id === saved.id);
    if (index < 0) prompts.value.push(saved);
    else prompts.value[index] = saved;
    const current = drafts.value[saved.id];
    if (current) {
      const base = draftBefore ?? prompt;
      const changed = Object.fromEntries(Object.entries(current).filter(([key, value]) =>
        JSON.stringify(value) !== JSON.stringify(base[key as keyof Prompt])));
      drafts.value[saved.id] = { ...saved, ...changed };
    }
    notice.value = message;
  } catch (error) {
    notice.value = error instanceof Error ? error.message : 'Could not save Prompt.';
  } finally {
    saving.value = false;
  }
}

async function save() {
  if (!draft.value.title.trim() || draft.value.archived) return;
  const before = copy(draft.value);
  await persist({ ...before, title: before.title.trim() }, 'Prompt saved.', before);
}

async function discard() {
  if (saved.value) drafts.value[selectedId.value] = copy(saved.value);
  else {
    delete drafts.value[selectedId.value];
    openPrompt(prompts.value[0] ?? blankPrompt());
  }
  openQuestion.value = undefined;
  editingMarkdown.value = false;
  notice.value = 'Draft changes discarded.';
  await nextTick();
  titleField.value?.focus();
}

async function toggleArchive() {
  if (!saved.value || dirty.value) return;
  const prompt = copy(saved.value);
  prompt.archived = !prompt.archived;
  if (prompt.archived) prompt.enabled = false;
  await persist(prompt, prompt.archived ? 'Prompt archived.' : 'Prompt restored. Turn on Use in Inbox to include it.', copy(draft.value));
  await nextTick();
  document.getElementById('jpx2-archive')?.focus();
}

async function editContext() {
  editingMarkdown.value = true;
  await nextTick();
  markdown.value?.focus();
}

async function showPills() {
  editingMarkdown.value = false;
  await nextTick();
  contextMode.value?.focus();
}

async function insertPill(pill: '<Job>' | '<Profile>') {
  const field = markdown.value;
  if (!field) return;
  const text = draft.value.context;
  const start = editingMarkdown.value ? field.selectionStart : text.length;
  const end = editingMarkdown.value ? field.selectionEnd : text.length;
  draft.value.context = text.slice(0, start) + pill + text.slice(end);
  await editContext();
  field.setSelectionRange(start + pill.length, start + pill.length);
}

function bindQuestion(id: number, element: unknown) {
  if (element instanceof HTMLButtonElement) questionElements.set(id, element);
  else questionElements.delete(id);
}

async function addQuestion() {
  const question = newQuestion(addingKind.value);
  draft.value.questions.push(question);
  openQuestion.value = question.id;
  await nextTick();
  document.getElementById(`jpx2-instructions-${question.id}`)?.focus();
}

async function moveQuestion(index: number, offset: number) {
  const questions = draft.value.questions;
  const [question] = questions.splice(index, 1);
  questions.splice(index + offset, 0, question);
  await nextTick();
  questionElements.get(question.id)?.focus();
}

async function removeQuestion(index: number) {
  const [question] = draft.value.questions.splice(index, 1);
  if (openQuestion.value === question.id) openQuestion.value = undefined;
  await nextTick();
  const neighbor = draft.value.questions[index] ?? draft.value.questions[index - 1];
  if (neighbor) questionElements.get(neighbor.id)?.focus();
  else document.getElementById('jpx2-add-kind')?.focus();
}

async function setInboxEnabled(event: Event) {
  const prompt = saved.value;
  if (!prompt || prompt.archived) return;
  const field = event.target as HTMLInputElement;
  const enabled = field.checked;
  await persist({ ...copy(prompt), enabled }, enabled ? 'Prompt enabled in the Inbox.' : 'Prompt removed from the Inbox.', copy(draft.value));
  field.checked = drafts.value[prompt.id]?.enabled ?? prompt.enabled;
}

function ruleLabel(question: Question) {
  return question.kind === 'noul' ? (question.dealBreaker ? 'No is a deal breaker' : '') : 'Informational';
}

function resolve(answer: Answer, question: Question): Result {
  if (answer.type === 'noul') return { kind: 'noul', yes: answer.noul >= question.threshold };
  if (answer.type === 'choice') return { kind: 'choice', option: answer.choice };
  const lastIndex = question.criteria.length - 1;
  return {
    kind: 'score',
    label: answer.legend[Math.round(answer.score)],
    normalized: lastIndex ? answer.score / lastIndex : null,
  };
}

function answerRows(outcome: Outcome | undefined, prompt: Prompt) {
  if (outcome?.status !== 'Answered') return [];
  return prompt.questions.flatMap(question => {
    const raw = outcome.answers[question.id];
    if (!raw) return [];
    const result = resolve(raw, question);
    const dealBreaker = result.kind === 'noul' && !result.yes && question.dealBreaker;
    const detail = raw.type === 'noul' ? raw.noul.toFixed(2)
      : raw.type === 'choice' ? raw.probabilities[raw.choice].toFixed(2) : null;
    return [{ question, result, dealBreaker, detail }];
  });
}

function resultText(result: Result, detail: string | null) {
  if (result.kind === 'noul') return `${result.yes ? 'yes' : 'no'} · ${detail}`;
  if (result.kind === 'choice') return `${result.option} · ${detail}`;
  return `${result.label} · ${result.normalized?.toFixed(2) ?? 'Single level'}`;
}

type Preview = { jobKey: string; source: typeof source.value; title: string | null; groups: { prompt: Prompt; outcome: Outcome }[] };
const previews = ref<Record<string, Preview>>({});
const previewKey = computed(() => previewAll.value ? 'enabled' : String(selectedId.value));

async function runPreview() {
  const job = jobs.value.find(job => job.key === jobKey.value);
  if (running.value || !job?.ready) return;
  const jobSource = source.value;
  const target = jobSource === 'live' ? { jobUrl: job.key } : { jobId: Number(job.key) };
  running.value = true;
  const key = previewKey.value;
  const groups: Preview['groups'] = [];
  try {
    for (const prompt of previewPrompts.value.map(copy)) {
      let outcome: Outcome;
      try {
        outcome = await request<Outcome>('/api/judgment/preview', 'POST', { prompt, ...target });
      } catch (error) {
        outcome = { status: 'Failed', reason: error instanceof Error ? error.message : 'Could not run preview.' };
      }
      groups.push({ prompt, outcome });
    }
    previews.value[key] = { jobKey: job.key, source: jobSource, title: job.title, groups };
  } finally {
    running.value = false;
  }
}

const currentPreview = computed(() => previews.value[previewKey.value]);
const previewGroups = computed(() => currentPreview.value?.groups.map(group => {
  const sample = currentPreview.value;
  const prompt = previewPrompts.value.find(prompt => prompt.id === group.prompt.id);
  const stale = !prompt || sample.jobKey !== jobKey.value || sample.source !== source.value
    || signature(group.prompt) !== signature(prompt);
  return { ...group, title: prompt?.title || group.prompt.title, stale, rows: stale ? [] : answerRows(group.outcome, prompt) };
}) ?? []);
const previewMembershipChanged = computed(() => currentPreview.value && previewAll.value
  && previewPrompts.value.some(prompt => !currentPreview.value.groups.some(group => group.prompt.id === prompt.id)));

</script>

<template>
  <AppLayout>
    <PageHeader title="Judgment">Configure Prompts and try them on a sample Job.</PageHeader>
    <p v-if="loading" role="status">Loading Judgment…</p>
    <div v-else class="jpx2-root">
      <section class="jpx2-frame jpx2-library" aria-labelledby="jpx2-library-heading">
        <h2 id="jpx2-library-heading" class="jpx2-panel-title">prompt library</h2>
        <div class="jpx2-library-bar">
          <p class="jpx2-status">
            <span class="jpx2-dot" :class="{ 'jpx2-dot-paused': !enabledPrompts.length }" aria-hidden="true"></span>
            {{ enabledPrompts.length ? `${enabledPrompts.length} ${enabledPrompts.length === 1 ? 'Prompt' : 'Prompts'} in use in the Inbox` : 'No Prompts enabled in the Inbox' }}
          </p>
          <button type="button" class="jpx2-btn" @click="createPrompt">+ New Prompt</button>
        </div>
        <div class="jpx2-register">
          <button v-for="prompt in library" :key="prompt.id" type="button" class="jpx2-record"
            :aria-pressed="prompt.id === selectedId" @click="openPrompt(prompt)">
            <span class="jpx2-record-title">{{ prompt.title || 'Untitled Prompt' }}</span>
            <span class="jpx2-record-summary">{{ prompt.summary || 'No summary' }}</span>
            <span v-if="prompt.created" class="jpx2-meta">
              Created <time :datetime="prompt.created" :title="longDate.format(new Date(prompt.created))">{{ libraryDate.format(new Date(prompt.created)) }}</time>
              / Edited <time :datetime="prompt.edited" :title="longDate.format(new Date(prompt.edited))">{{ libraryDate.format(new Date(prompt.edited)) }}</time>
            </span>
            <span v-else class="jpx2-meta">Unsaved draft</span>
            <span v-if="prompt.archived || prompt.enabled" class="jpx2-record-tag">{{ prompt.archived ? 'Archived' : 'Inbox' }}</span>
          </button>
        </div>
      </section>

      <div class="jpx2-workspace">
        <div class="jpx2-author">
          <section class="jpx2-frame jpx2-panel" aria-labelledby="jpx2-editor-heading">
            <h2 id="jpx2-editor-heading" class="jpx2-panel-title">prompt editor</h2>
            <div class="jpx2-toolbar jpx2-editor-bar">
              <span class="jpx2-state" :class="{ 'jpx2-state-ready': !draft.archived && !runIssues.length }">
                {{ draft.archived ? 'Archived · read only' : runIssues.length ? 'Draft · needs work to run' : 'Ready to try' }}
              </span>
              <span v-if="dirty" class="jpx2-meta">Unsaved changes</span>
              <a class="jpx2-mobile-jump jpx2-link" href="#jpx2-station">Try on a Job ↓</a>
            </div>
            <div class="jpx2-metadata">
              <label class="jpx2-field">
                <span class="jpx2-label">Title</span>
                <input ref="titleField" v-model="draft.title" class="jpx2-input" :readonly="draft.archived" required placeholder="Name this Prompt">
              </label>
              <label class="jpx2-field">
                <span class="jpx2-label">Summary <span class="jpx2-meta">(optional)</span></span>
                <input v-model="draft.summary" class="jpx2-input" :readonly="draft.archived" placeholder="What are you trying to learn?">
              </label>
            </div>
            <div class="jpx2-toolbar jpx2-save-bar">
              <template v-if="!draft.archived">
                <button type="button" class="jpx2-btn jpx2-primary" :disabled="saving || !dirty || !draft.title.trim()" @click="save">Save Prompt</button>
                <button v-if="dirty" type="button" class="jpx2-btn jpx2-quiet-btn" :disabled="saving" @click="discard">Discard changes</button>
              </template>
              <div v-if="saved" class="jpx2-toolbar jpx2-edge jpx2-prompt-actions">
                <label v-if="!draft.archived" class="jpx2-check">
                  <input :checked="draft.enabled" :disabled="saving" class="jpx2-check-input" type="checkbox" role="switch" @change="setInboxEnabled"> Use in Inbox
                </label>
                <button id="jpx2-archive" type="button" class="jpx2-btn jpx2-quiet-btn"
                  :disabled="saving || dirty" @click="toggleArchive">{{ draft.archived ? 'Restore Prompt' : 'Archive Prompt' }}</button>
              </div>
            </div>
          </section>

          <section class="jpx2-frame jpx2-panel" aria-labelledby="jpx2-context-heading">
            <h2 id="jpx2-context-heading" class="jpx2-panel-title">context template</h2>
            <div v-if="!draft.archived" class="jpx2-toolbar jpx2-context-tools">
              <span class="jpx2-meta">Insert at cursor</span>
              <button type="button" class="jpx2-pill jpx2-pill-btn" @mousedown.prevent @click="insertPill('<Job>')">+ Job</button>
              <button type="button" class="jpx2-pill jpx2-pill-btn" @mousedown.prevent @click="insertPill('<Profile>')">+ Profile</button>
              <button v-if="editingMarkdown" type="button" class="jpx2-btn jpx2-edge" @click="showPills">Show pills</button>
              <button v-else ref="contextMode" type="button" class="jpx2-btn jpx2-edge" @click="editContext">Edit Markdown</button>
            </div>
            <textarea v-show="editingMarkdown && !draft.archived" ref="markdown" v-model="draft.context"
              class="jpx2-input jpx2-markdown" rows="5" aria-label="Context template Markdown" spellcheck="false"></textarea>
            <pre v-if="!editingMarkdown || draft.archived" class="jpx2-source" aria-label="Context template"><template v-for="(part, index) in contextParts" :key="index"><span v-if="part === '<Job>' || part === '<Profile>'" class="jpx2-pill">{{ part }}</span><template v-else>{{ part }}</template></template><span v-if="!draft.context" class="jpx2-meta">Empty context template</span></pre>
            <p class="jpx2-help">Job inserts the cached Job Page. Profile is optional. Both are saved as literal placeholders.</p>
          </section>

          <section class="jpx2-frame jpx2-questions" aria-labelledby="jpx2-questions-heading">
            <h2 id="jpx2-questions-heading" class="jpx2-panel-title">questions · {{ draft.questions.length }}</h2>
            <p v-if="!draft.questions.length" class="jpx2-empty">You can save a Prompt with zero questions. Add one to try it on a Job.</p>
            <ol v-else class="jpx2-question-list">
              <li v-for="(question, index) in draft.questions" :key="question.id" class="jpx2-question">
                <div class="jpx2-question-row">
                  <button :ref="element => bindQuestion(question.id, element)" type="button" class="jpx2-question-open"
                    :aria-expanded="openQuestion === question.id" :aria-controls="'jpx2-question-' + question.id"
                    @click="openQuestion = openQuestion === question.id ? undefined : question.id">
                    <span class="jpx2-ordinal">{{ String(index + 1).padStart(2, '0') }}</span>
                    <span class="jpx2-question-summary">
                      <strong class="jpx2-question-name">{{ question.instructions.trim() || 'New question' }}</strong>
                      <span class="jpx2-question-meta">
                        <span>{{ kinds[question.kind] }}</span>
                        <span v-if="ruleLabel(question)" class="jpx2-rule">{{ ruleLabel(question) }}</span>
                        <span v-if="questionIssue(question)" class="jpx2-rule">{{ questionIssue(question) }}</span>
                      </span>
                    </span>
                    <span class="jpx2-caret" aria-hidden="true">{{ openQuestion === question.id ? '−' : '+' }}</span>
                  </button>
                </div>
                <div v-show="openQuestion === question.id" :id="'jpx2-question-' + question.id" class="jpx2-question-body">
                  <fieldset class="jpx2-fieldset" :disabled="draft.archived">
                    <label class="jpx2-field">
                      <span class="jpx2-label">Instructions</span>
                      <textarea :id="'jpx2-instructions-' + question.id" v-model="question.instructions" class="jpx2-input" rows="2"
                        :aria-invalid="!question.instructions.trim()"></textarea>
                    </label>
                    <template v-if="question.kind === 'noul'">
                      <div class="jpx2-pair">
                        <label class="jpx2-field"><span class="jpx2-label">Yes description <span class="jpx2-meta">(optional)</span></span><input v-model="question.yes" class="jpx2-input"></label>
                        <label class="jpx2-field"><span class="jpx2-label">No description <span class="jpx2-meta">(optional)</span></span><input v-model="question.no" class="jpx2-input"></label>
                      </div>
                      <label class="jpx2-check"><input v-model="question.dealBreaker" class="jpx2-check-input" type="checkbox"> No is a deal breaker</label>
                      <p v-if="question.dealBreaker" class="jpx2-help">Ask what the Job must have. A no hides it when Hide deal breakers is on.</p>
                      <details class="jpx2-advanced">
                        <summary class="jpx2-disclosure">Advanced</summary>
                        <label class="jpx2-slider">
                          <span>JEV noul threshold <strong>{{ question.threshold.toFixed(2) }}</strong></span>
                          <input v-model.number="question.threshold" class="jpx2-range" type="range" min="0" max="1" step="0.01"
                            aria-label="JEV noul threshold" :aria-describedby="'jpx2-threshold-help-' + question.id">
                        </label>
                        <p :id="'jpx2-threshold-help-' + question.id" class="jpx2-help">At or above the threshold resolves to yes. Moving the slider updates existing preview answers live. Save to apply it to the Inbox.</p>
                      </details>
                    </template>
                    <template v-else>
                      <p class="jpx2-label">{{ question.kind === 'score' ? 'Levels, lowest to highest' : 'Options' }}</p>
                      <div v-for="(item, itemIndex) in question.criteria" :key="item.id" class="jpx2-criterion">
                        <label class="jpx2-criterion-label">
                          <span class="jpx2-ordinal">{{ itemIndex + 1 }}</span>
                          <input v-model="item.name" class="jpx2-input"
                            :aria-label="question.kind === 'score' ? 'Level ' + (itemIndex + 1) + ' description' : 'Option ' + (itemIndex + 1) + ' name'"
                            :placeholder="question.kind === 'score' ? 'Level description' : 'Option name'">
                        </label>
                        <input v-if="question.kind === 'choice'" v-model="item.description" class="jpx2-input"
                          :aria-label="'Option ' + (itemIndex + 1) + ' description'" placeholder="Description (optional)">
                        <button v-if="!draft.archived" type="button" class="jpx2-btn" :disabled="question.criteria.length === 1"
                          :aria-label="'Remove ' + (question.kind === 'score' ? 'level ' : 'option ') + (itemIndex + 1)"
                          @click="question.criteria.splice(itemIndex, 1)">×</button>
                      </div>
                      <button v-if="!draft.archived" type="button" class="jpx2-btn"
                        :disabled="question.criteria.length >= (question.kind === 'score' ? 10 : 255)"
                        @click="question.criteria.push(criterion())">+ Add {{ question.kind === 'score' ? 'level' : 'option' }}</button>
                    </template>
                  </fieldset>
                  <div v-if="!draft.archived" class="jpx2-toolbar jpx2-question-actions">
                    <button type="button" class="jpx2-btn" :disabled="index === 0" @click="moveQuestion(index, -1)">↑ Move up</button>
                    <button type="button" class="jpx2-btn" :disabled="index === draft.questions.length - 1" @click="moveQuestion(index, 1)">↓ Move down</button>
                    <button type="button" class="jpx2-btn jpx2-quiet-btn jpx2-edge" @click="removeQuestion(index)">Remove question</button>
                  </div>
                </div>
              </li>
            </ol>
            <div v-if="!draft.archived" class="jpx2-toolbar jpx2-add-row">
              <select id="jpx2-add-kind" v-model="addingKind" class="jpx2-input jpx2-select" aria-label="New question type">
                <option v-for="(label, kind) in kinds" :key="kind" :value="kind">{{ label }}</option>
              </select>
              <button type="button" class="jpx2-btn" @click="addQuestion">+ Add question</button>
            </div>
          </section>
          <p class="jpx2-notice" role="status">{{ notice }}</p>
        </div>

        <div class="jpx2-review">
          <section id="jpx2-station" class="jpx2-frame jpx2-panel jpx2-station" aria-labelledby="jpx2-preview-heading" tabindex="-1">
            <h2 id="jpx2-preview-heading" class="jpx2-panel-title">try on one job</h2>
            <label class="jpx2-field">
              <span class="jpx2-label">Job source</span>
              <select v-model="source" class="jpx2-input" @change="selectFirstJob">
                <option value="live">Live Jobs</option>
                <option value="samples">Saved public samples</option>
              </select>
            </label>
            <div class="jpx2-field">
              <label for="jpx2-job" class="jpx2-label">Job</label>
              <select id="jpx2-job" v-model="jobKey" class="jpx2-input" aria-describedby="jpx2-job-note">
                <option v-for="job in jobs" :key="job.key" :value="job.key" :disabled="!job.ready">{{ job.title || 'Untitled Job' }}{{ job.company ? ' / ' + job.company : '' }}{{ job.ready ? '' : ' — no successful cached page' }}</option>
              </select>
              <p id="jpx2-job-note" class="jpx2-picker-note">{{ !jobs.length ? 'No Jobs available.' : source === 'live' ? 'Only Jobs with a successful cached page can run.' : 'Uses saved public posting text.' }}</p>
            </div>
            <label class="jpx2-check">
              <input v-model="previewAll" class="jpx2-check-input" type="checkbox"> Preview all enabled Prompts
            </label>
            <p v-if="previewNeedsProfile" class="jpx2-help">Prompts with &lt;Profile&gt; send your saved Profile to JEV when you run the preview.</p>
            <button type="button" class="jpx2-btn jpx2-primary jpx2-run" :disabled="running || !jobs.some(job => job.key === jobKey && job.ready) || !previewPrompts.length || !!previewIssues.length"
              @click="runPreview">{{ running ? "Running preview…" : "Run preview" }}</button>
            <div v-if="previewIssues.length" class="jpx2-run-issues">
              <strong>Before you run</strong>
              <ul class="jpx2-issues-list"><li v-for="issue in previewIssues" :key="issue">{{ issue }}</li></ul>
            </div>
            <p v-if="!previewPrompts.length" class="jpx2-help">{{ previewAll ? 'Enable a saved Prompt with Use in Inbox.' : 'Restore this Prompt to run it again.' }}</p>
            <div v-if="currentPreview" class="jpx2-result" aria-live="polite">
              <div class="jpx2-result-header">
                <strong>Preview results</strong>
                <span class="jpx2-meta">{{ currentPreview.title }}</span>
              </div>
              <p v-if="previewMembershipChanged" class="jpx2-help">Run again to include newly enabled Prompts.</p>
              <section v-for="group in previewGroups" :key="group.prompt.id" class="jpx2-result-group">
                <h3 class="jpx2-group-title">{{ group.title || 'Untitled Prompt' }}</h3>
                <p v-if="group.stale" class="jpx2-help jpx2-rule-note">Outdated preview. Run again for current results.</p>
                <p v-else-if="group.outcome.status !== 'Answered'" class="jpx2-help">{{ group.outcome.status }} · {{ group.outcome.reason }}</p>
                <ol v-else class="jpx2-answer-list">
                  <li v-for="(row, index) in group.rows" :key="row.question.id" class="jpx2-answer">
                    <span class="jpx2-ordinal">{{ String(index + 1).padStart(2, '0') }}</span>
                    <span class="jpx2-answer-copy">
                      <span class="jpx2-answer-label">{{ row.question.instructions }}</span>
                      <strong>{{ resultText(row.result, row.detail) }}</strong>
                      <meter v-if="row.result.kind === 'score' && row.result.normalized !== null" class="jpx2-meter"
                        min="0" max="1" :value="row.result.normalized" :aria-label="row.question.instructions"></meter>
                      <span v-if="row.dealBreaker" class="jpx2-flag">Deal breaker</span>
                    </span>
                  </li>
                </ol>
                <template v-if="group.outcome.status === 'Answered'">
                  <details class="jpx2-expanded">
                    <summary class="jpx2-disclosure">Expanded context</summary>
                    <pre class="jpx2-expanded-text">{{ group.outcome.state }}</pre>
                  </details>
                  <details class="jpx2-expanded">
                    <summary class="jpx2-disclosure">Raw JEV answers</summary>
                    <pre class="jpx2-expanded-text">{{ JSON.stringify({ model: group.outcome.model, answers: group.outcome.answers }, null, 2) }}</pre>
                  </details>
                </template>
              </section>
            </div>
            <p v-else class="jpx2-help">Running a preview sends the selected Job and your questions to JEV. It does not change the Inbox.</p>
          </section>

          <section class="jpx2-frame jpx2-panel" aria-labelledby="jpx2-batch-heading">
            <h2 id="jpx2-batch-heading" class="jpx2-panel-title">run on all jobs</h2>
            <p class="jpx2-help">Evaluates each cached Job with each saved Prompt in use and updates the Inbox.</p>
            <button type="button" class="jpx2-btn" :disabled="batching || !enabledPrompts.length" @click="runBatch">
              {{ batching ? 'Running Judgments…' : 'Run on all Jobs' }}
            </button>
            <p v-if="batchError" class="jpx2-help" role="alert">{{ batchError }}</p>
            <template v-if="batchReport">
              <p class="jpx2-help" role="status">
                {{ batchReport.jobs }} Jobs / {{ batchReport.prompts }} Prompts:
                {{ batchReport.results.filter(result => result.status === 'Answered').length }} answered,
                {{ batchReport.results.filter(result => result.status === 'Skipped').length }} skipped,
                {{ batchReport.results.filter(result => result.status === 'Failed').length }} failed.
              </p>
              <details v-if="batchReport.results.some(result => result.status !== 'Answered')" class="jpx2-expanded">
                <summary class="jpx2-disclosure">Skipped and failed evaluations</summary>
                <ul class="jpx2-issues-list">
                  <li v-for="result in batchReport.results.filter(result => result.status !== 'Answered')" :key="result.promptId + ':' + result.url">
                    {{ prompts.find(prompt => prompt.id === result.promptId)?.title || 'Prompt' }} · {{ result.url }} · {{ result.status }}: {{ result.reason }}
                  </li>
                </ul>
              </details>
            </template>
          </section>

        </div>
      </div>
    </div>
  </AppLayout>
</template>
