<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import { jevQuestions, promptIssues, questionIssue, type Criterion, type Prompt, type Question } from '../src/judgment/prompt.ts';
import type { Outcome } from '../src/judgment/evaluate.ts';
import type { ListedJob } from '../src/jobs/job.ts';
import type { PromptJudgment } from '../src/store/judgments.ts';
import { judgmentLines, questionLabel } from './answers.ts';
import JobRow from './JobRow.vue';
import JudgmentDebugTable from './JudgmentDebugTable.vue';
import JudgmentModeSwitch from './JudgmentModeSwitch.vue';
import { judgmentMode } from './judgment-mode.ts';
import { refreshCounts, refreshStatus, showToast } from './triage.ts';
import AppLayout from './AppLayout.vue';
import PageHeader from './PageHeader.vue';
import './judgment.css';

document.title = 'Judgment · Job Finder';

type Kind = Question['kind'];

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
const jobs = ref<{ url: string; title: string | null; company: string | null }[]>([]);
const source = ref<'starred' | 'examples'>('examples');
const selectedId = ref(initial.id);
const drafts = ref<Record<number, Prompt>>({ [initial.id]: initial });
const draft = computed(() => drafts.value[selectedId.value]);
const saved = computed(() => prompts.value.find(prompt => prompt.id === selectedId.value));
const dirty = computed(() => !saved.value || JSON.stringify(draft.value) !== JSON.stringify(saved.value));
const unsavedPrompt = computed(() => Object.values(drafts.value).find(draft => !prompts.value.some(prompt => prompt.id === draft.id)));
const hideArchived = ref(false);
const library = computed(() => (unsavedPrompt.value ? [...prompts.value, unsavedPrompt.value] : prompts.value)
  .filter(prompt => !hideArchived.value || !prompt.archived));
const promptsInUse = computed(() => prompts.value.filter(prompt => prompt.enabled && !prompt.archived));
const previewAll = ref(false);
const jobUrl = ref<string>();
const loading = ref(true);
const saving = ref(false);
const running = ref(false);
const runInProgress = ref(false);
type RunReport = {
  jobs: number; prompts: number; answered: number; reused: number; failed: number; notFetched: number; invalid: number;
  failures: { url: string; promptId: number; reason: string }[]; problems: { promptId: number; reason: string }[];
};
const runReport = ref<RunReport>();
const runError = ref('');
const starredCount = computed(() => source.value === 'starred' ? jobs.value.length : 0);
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;
const promptTitle = (id: number) => prompts.value.find(prompt => prompt.id === id)?.title || 'Prompt';

async function runStarredJobs() {
  if (runInProgress.value || !promptsInUse.value.length || !starredCount.value ||
    !window.confirm(`Run ${plural(promptsInUse.value.length, 'Prompt')} in use on ${plural(starredCount.value, 'Starred Job')}? This may send the description from each Job Page and Profile content to JEV and use API credits.`)) return;
  runError.value = '';
  runReport.value = undefined;
  runInProgress.value = true;
  try {
    const report = await request<RunReport>('/api/judgment/run', 'POST', {});
    runReport.value = report;
    if (report.failed || report.problems.length) {
      showToast('x', `Run finished with problems · ${report.failed} failed · ${plural(report.problems.length, 'Prompt problem')}`);
    } else {
      showToast('runs', `Run complete · ${report.answered} answered · ${report.reused} reused`);
    }
    void refreshCounts();
    void refreshStatus();
  } catch (error) {
    runError.value = error instanceof Error ? error.message : 'Could not run Judgments.';
    showToast('x', `Run could not complete · ${runError.value}`);
  } finally {
    runInProgress.value = false;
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

const previewPrompts = computed(() => previewAll.value
  ? promptsInUse.value
  : saved.value && !saved.value.archived ? [saved.value] : []);
const runIssues = computed(() => promptIssues(draft.value));
const previewIssues = computed(() => previewAll.value ? [] : previewPrompts.value.flatMap(prompt => promptIssues(prompt)));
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
  const [library, picker] = await Promise.allSettled([
    request<Prompt[]>('/api/prompts'),
    request<{ source: typeof source.value; jobs: typeof jobs.value }>('/api/judgment/preview-jobs'),
  ]);
  if (library.status === 'fulfilled') {
    prompts.value = library.value;
    if (library.value.length) {
      drafts.value = {};
      openPrompt(library.value.find(prompt => prompt.enabled && !prompt.archived)
        ?? library.value.find(prompt => !prompt.archived) ?? library.value[0]);
    }
  } else notice.value = 'Could not load the Prompt library. Reload to try again.';
  if (picker.status === 'fulfilled') {
    jobs.value = picker.value.jobs;
    source.value = picker.value.source;
    jobUrl.value = picker.value.jobs[0]?.url;
  } else notice.value ||= 'Could not load preview Jobs. Reload to try again.';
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
      drafts.value[saved.id] = { ...copy(saved), ...changed };
    }
    notice.value = message;
    void refreshCounts();
    void refreshStatus();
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
  await persist({ ...copy(prompt), enabled }, enabled ? 'Prompt now in use in the Inbox.' : 'Prompt removed from the Inbox.', copy(draft.value));
  field.checked = drafts.value[prompt.id]?.enabled ?? prompt.enabled;
}

function ruleLabel(question: Question) {
  return question.kind === 'noul' ? (question.dealBreaker ? 'No is a deal breaker' : '') : question.kind === 'score' ? 'Counts toward Final Score' : 'Informational';
}

type PreviewResults = { results: { promptId: number; outcome: Outcome | null }[] };
const previewKey = computed(() => JSON.stringify([jobUrl.value, previewAll.value, previewPrompts.value.map(prompt =>
  [prompt.id, prompt.context, jevQuestions(prompt), promptIssues(prompt)])]));
const savedPreview = ref<{ key: string; outcomes: Record<number, Outcome | null> }>();
const lastRun = ref<{ key: string; outcomes: Record<number, Outcome> }>();
const previewError = ref('');

watch([previewKey, running, runInProgress], async ([key, isRunning, isRunInProgress], _, onCleanup) => {
  const url = jobUrl.value;
  if (url === undefined || isRunning || isRunInProgress) return;
  let current = true;
  onCleanup(() => { current = false; });
  const promptId = previewAll.value ? 'all' : previewPrompts.value[0]?.id;
  if (promptId === undefined || !previewPrompts.value.length) return;
  const { results } = await request<PreviewResults>('/api/judgment/preview/answer', 'POST', { promptId, jobUrl: url })
    .catch(() => ({ results: [] }));
  if (current) savedPreview.value = { key, outcomes: Object.fromEntries(results.map(({ promptId, outcome }) => [promptId, outcome])) };
});

async function runPreview() {
  const url = jobUrl.value;
  const promptId = previewAll.value ? 'all' : previewPrompts.value[0]?.id;
  if (running.value || url === undefined || promptId === undefined) return;
  running.value = true;
  previewError.value = '';
  const key = previewKey.value;
  lastRun.value = undefined;
  try {
    const { results } = await request<PreviewResults>('/api/judgment/preview', 'POST', { promptId, jobUrl: url });
    const outcomes: Record<number, Outcome> = {};
    for (const { promptId, outcome } of results) if (outcome) outcomes[promptId] = outcome;
    lastRun.value = { key, outcomes };
  } catch (error) {
    previewError.value = error instanceof Error ? error.message : 'Could not run preview.';
  } finally {
    running.value = false;
  }
}

const previewGroups = computed(() => previewPrompts.value.map(prompt => {
  const outcome = (savedPreview.value?.key === previewKey.value ? savedPreview.value.outcomes[prompt.id] : null)
    ?? (lastRun.value?.key === previewKey.value ? lastRun.value.outcomes[prompt.id] : null);
  const answer = outcome?.status === 'Answered' ? outcome : null;
  const judgment: PromptJudgment = {
    prompt, state: !outcome || outcome.status === 'Failed' ? 'Not judged' : outcome.status,
    answer, evaluatedAt: answer?.evaluatedAt ?? null,
  };
  return { prompt, outcome, judgment };
}));
const hasPreviewResults = computed(() => previewGroups.value.some(group => group.outcome));
const previewLines = computed(() => judgmentLines(previewGroups.value.map(group => group.judgment)));
const previewJob = computed<ListedJob | undefined>(() => {
  const job = jobs.value.find(job => job.url === jobUrl.value);
  if (!job) return;
  const ratings = previewLines.value.flatMap(line => line.normalized === null ? [] : [line.normalized]);
  const state = previewGroups.value.map(group => group.judgment.state).find(state => state === 'Not fetched' || state === 'Invalid') ?? null;
  return {
    ...job, id: job.url, read: true, starred: source.value === 'starred', archived: false, lastSeen: '', postedAt: null,
    locations: [], remote: null, hybrid: null, salary: null, state, incomplete: previewGroups.value.some(group => !group.judgment.answer),
    finalScore: ratings.length ? Math.round(100 * ratings.reduce((sum, value) => sum + value, 0) / ratings.length) : null,
    finalScoreStale: false, lastJudged: null,
  };
});

</script>

<template>
  <AppLayout>
    <PageHeader title="Judgment">Configure Prompts and try them on a Job.</PageHeader>
    <p v-if="loading" role="status">Loading Judgment…</p>
    <div v-else class="jpx2-root">
      <section class="jpx2-frame jpx2-library" aria-labelledby="jpx2-library-heading">
        <h2 id="jpx2-library-heading" class="jpx2-panel-title">prompt library</h2>
        <div class="jpx2-library-bar">
          <p class="jpx2-status">
            <span class="jpx2-dot" :class="{ 'jpx2-dot-paused': !promptsInUse.length }" aria-hidden="true"></span>
            {{ promptsInUse.length ? `${promptsInUse.length} ${promptsInUse.length === 1 ? 'Prompt' : 'Prompts'} in use in the Inbox` : 'No Prompts in use in the Inbox' }}
          </p>
          <label class="jpx2-check jpx2-edge"><input v-model="hideArchived" class="jpx2-check-input jpx2-hide-archived" type="checkbox"> Hide archived</label>
          <button type="button" class="jpx2-btn" @click="createPrompt">+ New Prompt</button>
        </div>
        <div class="jpx2-register">
          <button v-for="prompt in library" :key="prompt.id" type="button" class="jpx2-record"
            :class="{ 'is-archived': prompt.archived }" :aria-pressed="prompt.id === selectedId" @click="openPrompt(prompt)">
            <span class="jpx2-record-title">{{ prompt.title || 'Untitled Prompt' }}</span>
            <span class="jpx2-record-summary">{{ prompt.summary || 'No summary' }}</span>
            <span v-if="prompt.created" class="jpx2-meta">
              {{ plural(prompt.questions.length, 'Question') }} · Created <time :datetime="prompt.created" :title="longDate.format(new Date(prompt.created))">{{ libraryDate.format(new Date(prompt.created)) }}</time>
              / Edited <time :datetime="prompt.edited" :title="longDate.format(new Date(prompt.edited))">{{ libraryDate.format(new Date(prompt.edited)) }}</time>
            </span>
            <span v-else class="jpx2-meta">Unsaved draft</span>
            <span v-if="prompt.archived || prompt.enabled" class="jpx2-record-tag" :class="{ 'is-archived': prompt.archived }">{{ prompt.archived ? 'Archived' : 'In use' }}</span>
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
              <a class="jpx2-mobile-jump jpx2-link" href="#review">Try on a Job ↓</a>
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
            <p class="jpx2-help">Job inserts the description from the Job's Job Page. Profile is optional. Both are saved as literal placeholders.</p>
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
                      <strong class="jpx2-question-name" :title="question.instructions">{{ (openQuestion === question.id ? question.instructions.trim() : questionLabel(question)) || 'New question' }}</strong>
                      <span v-if="openQuestion !== question.id && question.displayName?.trim()" class="jpx2-question-full">{{ question.instructions }}</span>
                      <span class="jpx2-question-meta">
                        <span>{{ kinds[question.kind] }}</span>
                        <span v-if="ruleLabel(question)" class="jpx2-rule">{{ ruleLabel(question) }}</span>
                        <span>{{ question.kind === 'noul' ? `threshold ${question.threshold.toFixed(2)}` : plural(question.criteria.length, question.kind === 'score' ? 'level' : 'option') }}</span>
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
                    <label class="jpx2-field">
                      <span class="jpx2-label">Display name <span class="jpx2-meta">(optional)</span></span>
                      <input v-model="question.displayName" class="jpx2-input" aria-label="Display name"
                        :placeholder="questionLabel({ ...question, displayName: '' })">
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
                        <p :id="'jpx2-threshold-help-' + question.id" class="jpx2-help">At or above the threshold resolves to yes. Save to apply it to the Inbox and to previews.</p>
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

        <div id="review" class="jpx2-review">
          <section id="jpx2-station" class="jpx2-frame jpx2-panel jpx2-station" aria-labelledby="jpx2-preview-heading" tabindex="-1">
            <h2 id="jpx2-preview-heading" class="jpx2-panel-title">try on one job</h2>
            <div class="jpx2-field">
              <label for="jpx2-job" class="jpx2-label">Preview Job</label>
              <select id="jpx2-job" v-model="jobUrl" class="jpx2-input" aria-describedby="jpx2-job-note">
                <option v-for="job in jobs" :key="job.url" :value="job.url">{{ job.title?.trim() || job.url }} / {{ job.company?.trim() || 'Company not given' }}</option>
              </select>
              <p id="jpx2-job-note" class="jpx2-picker-note">{{ !jobs.length ? 'No preview Jobs available.' : source === 'starred' ? 'Previewing your starred Jobs.' : 'No starred Jobs yet. Preview uses five checked-in examples.' }}</p>
            </div>
            <label class="jpx2-check">
              <input v-model="previewAll" class="jpx2-check-input" type="checkbox"> Preview all Prompts in use
            </label>
            <p v-if="previewNeedsProfile" class="jpx2-help">Prompts with &lt;Profile&gt; send your saved Profile to JEV when you run the preview.</p>
            <button type="button" class="jpx2-btn jpx2-primary jpx2-run" :disabled="running || dirty || jobUrl === undefined || !previewPrompts.length || !!previewIssues.length"
              @click="runPreview">{{ running ? "Running preview…" : "Run preview" }}</button>
            <p v-if="dirty" class="jpx2-help jpx2-save-note">Save before previewing</p>
            <div v-if="previewIssues.length" class="jpx2-run-issues">
              <strong>Before you run</strong>
              <ul class="jpx2-issues-list"><li v-for="issue in previewIssues" :key="issue">{{ issue }}</li></ul>
            </div>
            <p v-if="!previewPrompts.length" class="jpx2-help">{{ previewAll ? 'Turn on Use in Inbox for a saved Prompt.' : 'Restore this Prompt to run it again.' }}</p>
            <p v-if="previewError" class="jpx2-run-issues" role="alert">{{ previewError }}</p>
            <div v-if="hasPreviewResults && previewJob" class="jpx2-result" aria-live="polite">
              <div class="jpx2-result-header">
                <strong>Preview results</strong>
                <JudgmentModeSwitch />
              </div>
              <template v-for="group in previewGroups" :key="group.prompt.id">
                <p v-if="group.outcome?.status === 'Failed'" class="jpx2-run-issues" role="alert">
                  <strong>JEV call failed</strong> · <template v-if="previewGroups.length > 1">{{ group.prompt.title }} · </template>{{ group.outcome.reason }} Nothing was saved; run the preview again to retry.
                </p>
                <p v-else-if="group.outcome && group.outcome.status !== 'Answered'" class="jpx2-help">
                  <template v-if="previewGroups.length > 1">{{ group.prompt.title }} · </template>{{ group.outcome.status }} · {{ group.outcome.reason }}
                </p>
              </template>
              <template v-if="judgmentMode === 'inbox'">
                <div class="preview-row"><JobRow :job="previewJob" :lines="previewLines" view="starred" static /></div>
                <p class="jpx2-help">{{ previewAll ? 'How this Job reads in the Inbox.' : 'How this Job reads in the Inbox, with this Prompt’s answers only.' }}</p>
              </template>
              <template v-else>
                <section v-for="group in previewGroups" :key="group.prompt.id" class="jpx2-result-group">
                  <h3 v-if="previewGroups.length > 1" class="jpx2-group-title">{{ group.prompt.title || 'Untitled Prompt' }}</h3>
                  <JudgmentDebugTable :judgments="[group.judgment]" />
                  <template v-if="group.outcome?.status === 'Answered'">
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
              </template>
            </div>
            <p v-else class="jpx2-help">A preview sends the Job description and your questions to JEV if there is no matching answer. Its answers count in the Inbox like a Run's.</p>
          </section>

          <section class="jpx2-frame jpx2-panel jpx2-starred-run" aria-labelledby="jpx2-run-heading">
            <h2 id="jpx2-run-heading" class="jpx2-panel-title">run on all starred jobs</h2>
            <p class="jpx2-help">Judges each Starred Job with each saved Prompt in use. Jobs that are not Starred are never sent to JEV.</p>
            <button type="button" class="jpx2-btn jpx2-run" :disabled="runInProgress || !promptsInUse.length || !starredCount" @click="runStarredJobs">
              {{ runInProgress ? 'Running Judgments…' : 'Run on all Starred Jobs' }}
            </button>
            <p v-if="source !== 'starred'" class="jpx2-help">Star at least one Job to run.</p>
            <p v-if="runError" class="jpx2-run-issues" role="alert">{{ runError }}</p>
            <template v-if="runReport">
              <div class="run-report" role="status">
                <strong>{{ plural(runReport.jobs, 'Job') }} × {{ plural(runReport.prompts, 'Prompt') }}</strong>
                <dl>
                  <div><dt>answered</dt><dd class="num">{{ runReport.answered }}</dd></div>
                  <div><dt>reused</dt><dd class="num">{{ runReport.reused }}</dd></div>
                  <div><dt>failed</dt><dd class="num">{{ runReport.failed }}</dd></div>
                  <div><dt>Not fetched</dt><dd class="num">{{ runReport.notFetched }}</dd></div>
                  <div><dt>Invalid</dt><dd class="num">{{ runReport.invalid }}</dd></div>
                </dl>
              </div>
              <p v-for="problem in runReport.problems" :key="problem.promptId" class="jpx2-run-issues" role="alert">
                <strong>{{ promptTitle(problem.promptId) }} was not run</strong> · {{ problem.reason }}
              </p>
              <div v-if="runReport.failures.length" class="jpx2-run-issues" role="alert">
                <strong>JEV calls failed</strong> · Nothing was saved for them. Run again to retry.
                <ul class="jpx2-issues-list">
                  <li v-for="failure in runReport.failures" :key="failure.promptId + ':' + failure.url">
                    {{ promptTitle(failure.promptId) }} · {{ failure.url }} · {{ failure.reason }}
                  </li>
                </ul>
              </div>
            </template>
          </section>

        </div>
      </div>
    </div>
  </AppLayout>
</template>
