<script setup lang="ts">
import { computed, nextTick, ref } from 'vue';
import AppLayout from '../AppLayout.vue';
import PageHeader from '../PageHeader.vue';
import './judgment-codex-v2.css';

type Kind = 'noul' | 'score' | 'choice';
type Criterion = { id: number; name: string; description: string };
type Question = {
  id: number; kind: Kind; instructions: string; yes: string; no: string;
  dealBreaker: boolean; threshold: number | null; criteria: Criterion[];
};
type Prompt = {
  id: number; title: string; summary: string; context: string; questions: Question[];
  created: string; edited: string; archived: boolean;
};
type Answer =
  | { id: number; kind: 'noul'; yes: number }
  | { id: number; kind: 'score'; index: number }
  | { id: number; kind: 'choice'; index: number };
type Outcome =
  | { status: 'Skipped' | 'Failed'; reason: string }
  | { status: 'Answered'; state: string; answers: Answer[]; model: string };

const kinds: Record<Kind, string> = { noul: 'Yes / No', score: 'Rating', choice: 'Single choice' };
let sequence = 0;
const nextId = () => ++sequence;
const criterion = (name = '', description = ''): Criterion => ({ id: nextId(), name, description });
const newQuestion = (kind: Kind): Question => ({
  id: nextId(), kind, instructions: '', yes: '', no: '', dealBreaker: false, threshold: null,
  criteria: kind === 'noul' ? [] : [criterion()],
});
const copy = (prompt: Prompt): Prompt => JSON.parse(JSON.stringify(prompt)) as Prompt;

const prompts = ref<Prompt[]>([
  {
    id: nextId(), title: 'Remote frontend fit', summary: 'Check hiring constraints and day-to-day fit.',
    created: '2026-11-12', edited: '2026-11-19', archived: false,
    context: '<Job>\n\n## Candidate background\n<Profile>',
    questions: [
      { ...newQuestion('noul'), instructions: 'Does the Job require on-site work every week?', yes: 'Weekly attendance is required.', no: 'Attendance is optional or less frequent.', dealBreaker: true },
      { ...newQuestion('score'), instructions: 'How well does the work match the Profile?', criteria: [criterion('Little overlap'), criterion('Some relevant work'), criterion('Strong match')], threshold: 0.5 },
      { ...newQuestion('choice'), instructions: 'Which area owns most of the work?', criteria: [criterion('Design systems', 'Shared components and accessibility'), criterion('Product UI'), criterion('Platform')] },
    ],
  },
  {
    id: nextId(), title: 'Job Page only', summary: 'Read the hiring terms without a Profile.',
    created: '2026-11-14', edited: '2026-11-17', archived: false, context: '<Job>',
    questions: [{ ...newQuestion('noul'), instructions: 'Does the Job give a salary range?' }],
  },
  {
    id: nextId(), title: 'Contract work', summary: 'An earlier experiment in contract roles.',
    created: '2026-11-08', edited: '2026-11-10', archived: true, context: '<Job>',
    questions: [{ ...newQuestion('noul'), instructions: 'Is the Job offered as a fixed-term contract?' }],
  },
]);

const jobs = [
  { id: 1, title: 'UI Engineer', company: 'Tern Studio', page: 'UI Engineer at Tern Studio. Maintain shared Vue components and improve accessibility. On-site every Wednesday. The internal docs use the literal <Profile> marker.', probability: 0.70, rating: 0.5, choice: 0 },
  { id: 2, title: 'Frontend Generalist', company: 'Morrow Works', page: 'Frontend Generalist at Morrow Works. Maintain legacy checkout UI. Distributed team with optional office days.', probability: 0.69, rating: 0, choice: 1 },
  { id: 3, title: 'Web Engineer', company: 'Alder Relay', page: '', probability: 0, rating: 0, choice: 0 },
  { id: 4, title: 'UI Platform Engineer', company: 'Flint Assembly', page: 'UI Platform Engineer at Flint Assembly. Build tooling for product teams.', probability: 0, rating: 0, choice: 2 },
];
const profile = 'Synthetic Profile: builds Vue component libraries and reviews accessibility. Prefers remote work.';
const selectedId = ref(prompts.value[0].id);
const drafts = ref<Record<number, Prompt>>({ [selectedId.value]: copy(prompts.value[0]) });
const draft = computed(() => drafts.value[selectedId.value]);
const saved = computed(() => prompts.value.find(prompt => prompt.id === selectedId.value));
const dirty = computed(() => !saved.value || JSON.stringify(draft.value) !== JSON.stringify(saved.value));
const unsavedPrompt = computed(() => Object.values(drafts.value).find(draft => !prompts.value.some(prompt => prompt.id === draft.id)));
const library = computed(() => unsavedPrompt.value ? [...prompts.value, unsavedPrompt.value] : prompts.value);
const inboxId = ref<number | null>(selectedId.value);
const inboxPrompt = computed(() => prompts.value.find(prompt => prompt.id === inboxId.value));
const hideDealBreakers = ref(false);
const hideLowRatings = ref(false);
const jobId = ref(jobs[0].id);
const hasProfile = ref(true);
const selectedJob = computed(() => jobs.find(job => job.id === jobId.value) ?? jobs[0]);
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

function signature(prompt: Prompt) {
  return JSON.stringify([prompt.context, prompt.questions.map(q => [
    q.id, q.kind, q.instructions, q.yes, q.no, q.criteria.map(c => [c.name, c.description]),
  ])]);
}

function questionIssue(question: Question) {
  if (!question.instructions.trim()) return 'Add instructions.';
  if (question.kind === 'noul') return '';
  const names = question.criteria.map(c => c.name.trim());
  if (names.some(name => !name)) return question.kind === 'score' ? 'Describe each level.' : 'Name each option.';
  if (question.kind === 'choice' && new Set(names.map(name => name.toLowerCase())).size !== names.length) {
    return 'Give each option a unique name.';
  }
  return '';
}

const runIssues = computed(() => [
  !draft.value.context.includes('<Job>') ? 'Insert the Job pill.' : '',
  !draft.value.questions.length ? 'Add a question.' : '',
  ...draft.value.questions.map((q, index) => {
    const issue = questionIssue(q);
    return issue ? `Question ${index + 1} · ${issue}` : '';
  }),
].filter(Boolean));

const contextParts = computed(() => draft.value.context.split(/(<Job>|<Profile>)/g));

function openPrompt(prompt: Prompt) {
  drafts.value[prompt.id] ??= copy(prompt);
  selectedId.value = prompt.id;
  editingMarkdown.value = false;
  openQuestion.value = undefined;
  notice.value = '';
}

async function createPrompt() {
  openPrompt(unsavedPrompt.value ?? {
    id: nextId(), title: '', summary: '', context: '<Job>', questions: [],
    created: '', edited: '', archived: false,
  });
  await nextTick();
  titleField.value?.focus();
}

function save() {
  if (!draft.value.title.trim() || draft.value.archived) return;
  const now = new Date().toISOString();
  const prompt = copy(draft.value);
  prompt.title = prompt.title.trim();
  prompt.created ||= now;
  prompt.edited = now;
  const index = prompts.value.findIndex(item => item.id === prompt.id);
  if (index < 0) prompts.value.push(prompt);
  else prompts.value[index] = prompt;
  drafts.value[prompt.id] = copy(prompt);
  notice.value = 'Prompt saved in this session.';
}

async function discard() {
  if (saved.value) drafts.value[selectedId.value] = copy(saved.value);
  else {
    delete drafts.value[selectedId.value];
    openPrompt(prompts.value[0]);
  }
  openQuestion.value = undefined;
  editingMarkdown.value = false;
  notice.value = 'Draft changes discarded.';
  await nextTick();
  titleField.value?.focus();
}

async function toggleArchive() {
  if (!saved.value || dirty.value) return;
  const prompt = saved.value;
  prompt.archived = !prompt.archived;
  drafts.value[prompt.id] = copy(prompt);
  if (prompt.archived && inboxId.value === prompt.id) {
    inboxId.value = null;
    notice.value = 'Prompt archived. Inbox filters are paused.';
  } else {
    notice.value = prompt.archived ? 'Prompt archived.' : 'Prompt restored.';
  }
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

function removeCriterion(question: Question, index: number) {
  question.criteria.splice(index, 1);
  if (question.criteria.length === 1) question.threshold = null;
}

function ruleLabel(question: Question) {
  if (question.kind === 'noul' && question.dealBreaker) return 'Deal breaker ≥0.70';
  if (question.kind === 'score' && question.threshold !== null) return `Flag below ${question.threshold.toFixed(2)}`;
  if (question.kind === 'choice') return 'Informational';
  return '';
}

function run(prompt: Prompt, job: typeof jobs[number], includeProfile: boolean): Outcome {
  if (!job.page) return { status: 'Skipped', reason: 'Missing cached Job Page.' };
  if (prompt.context.includes('<Profile>') && !includeProfile) return { status: 'Skipped', reason: 'Missing Profile content.' };
  if (job.id === 4) return { status: 'Failed', reason: 'The simulated Judge returned no response.' };
  return {
    status: 'Answered',
    model: 'mock/judge',
    state: prompt.context.replace(/<Job>|<Profile>/g, pill => pill === '<Job>' ? job.page : profile),
    answers: prompt.questions.map(q => {
      if (q.kind === 'noul') return { kind: q.kind, id: q.id, yes: job.probability };
      const index = q.kind === 'score'
        ? Math.round((q.criteria.length - 1) * job.rating)
        : job.choice % q.criteria.length;
      return { kind: q.kind, id: q.id, index };
    }),
  };
}

function makePreview() {
  const prompt = copy(draft.value);
  return { prompt, jobId: jobId.value, hasProfile: hasProfile.value, outcome: run(prompt, selectedJob.value, hasProfile.value) };
}

const previews = ref<Record<number, ReturnType<typeof makePreview>>>({ [selectedId.value]: makePreview() });
const currentPreview = computed(() => previews.value[selectedId.value]);
const previewStale = computed(() => {
  const sample = currentPreview.value;
  return sample && (sample.jobId !== jobId.value || signature(sample.prompt) !== signature(draft.value)
    || (sample.prompt.context.includes('<Profile>') && sample.hasProfile !== hasProfile.value));
});
const previewQuestions = computed(() => previewStale.value ? currentPreview.value?.prompt.questions : draft.value.questions);

function normalized(answer: Extract<Answer, { kind: 'score' }>, question: Question) {
  return question.criteria.length > 1 ? answer.index / (question.criteria.length - 1) : null;
}

function flag(answer: Answer, question: Question): Kind | null {
  if (answer.kind === 'noul' && question.dealBreaker && answer.yes >= 0.70) return 'noul';
  if (answer.kind === 'score' && question.threshold !== null) {
    const value = normalized(answer, question);
    if (value !== null && value < question.threshold) return 'score';
  }
  return null;
}

function answerText(answer: Answer, question: Question) {
  if (answer.kind === 'noul') return `Yes ${answer.yes.toFixed(2)} / No ${(1 - answer.yes).toFixed(2)}`;
  const name = question.criteria[answer.index]?.name;
  if (answer.kind === 'choice') return name;
  const value = normalized(answer, question);
  return `Level ${answer.index + 1}/${question.criteria.length} · ${name}${value === null ? '' : ` (${value.toFixed(2)})`}`;
}

function findQuestion(questions: Question[] | undefined, id: number) {
  return questions?.find(question => question.id === id);
}

const batches = ref<Record<number, { prompt: Prompt; results: Record<number, Outcome> }[]>>({});
const lastRun = computed(() => batches.value[draft.value.id]?.at(-1));

function runAll() {
  if (!saved.value || dirty.value || saved.value.archived || runIssues.value.length) return;
  const prompt = copy(saved.value);
  (batches.value[prompt.id] ??= []).push({
    prompt,
    results: Object.fromEntries(jobs.map(job => [job.id, run(prompt, job, true)])),
  });
  notice.value = 'Simulated all-Jobs run complete.';
}

function inboxResult(job: typeof jobs[number]) {
  const prompt = inboxPrompt.value;
  if (!prompt) return { label: 'Filters paused', hidden: false };
  const history = batches.value[prompt.id];
  if (!history) return { label: 'No result', hidden: false };
  const currentSignature = signature(prompt);
  const batch = history.findLast(batch => signature(batch.prompt) === currentSignature);
  if (!batch) return { label: 'Outdated result', hidden: false };
  const outcome = batch.results[job.id];
  if (outcome.status !== 'Answered') return { label: outcome.reason, hidden: false };
  const flags = outcome.answers.map(answer => {
    const question = findQuestion(prompt.questions, answer.id);
    return question ? flag(answer, question) : null;
  });
  const reasons = [
    hideDealBreakers.value && flags.includes('noul') ? 'Deal breaker' : '',
    hideLowRatings.value && flags.includes('score') ? 'Low rating' : '',
  ].filter(Boolean);
  return { label: reasons.join(' + ') || 'Current result', hidden: reasons.length > 0 };
}

function outcomeLabel(outcome: Outcome) {
  return outcome.status === 'Answered' ? outcome.status : `${outcome.status} · ${outcome.reason}`;
}
</script>

<template>
  <AppLayout>
    <PageHeader title="Judgment">Configure Prompts and try them on synthetic Jobs. Prototype changes reset on reload.</PageHeader>
    <div class="jpx2-root">
      <section class="panel jpx2-library" aria-labelledby="jpx2-library-heading">
        <h2 id="jpx2-library-heading" class="panel-title">prompt library</h2>
        <div class="jpx2-library-bar">
          <p v-if="inboxPrompt" class="jpx2-status"><span class="jpx2-dot" aria-hidden="true"></span> Inbox uses <strong>{{ inboxPrompt.title }}</strong></p>
          <p v-else class="jpx2-status"><span class="jpx2-dot jpx2-dot-paused" aria-hidden="true"></span> Inbox filters paused</p>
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
            <span v-if="prompt.archived || prompt.id === inboxId" class="jpx2-record-tag">{{ prompt.archived ? 'Archived' : 'Inbox' }}</span>
          </button>
        </div>
      </section>

      <div class="jpx2-workspace">
        <div class="jpx2-author">
          <section class="panel jpx2-panel" aria-labelledby="jpx2-editor-heading">
            <h2 id="jpx2-editor-heading" class="panel-title">prompt editor</h2>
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
                <button type="button" class="jpx2-btn jpx2-primary" :disabled="!dirty || !draft.title.trim()" @click="save">Save Prompt</button>
                <button v-if="dirty" type="button" class="jpx2-btn jpx2-quiet-btn" @click="discard">Discard changes</button>
              </template>
              <button v-if="saved" id="jpx2-archive" type="button" class="jpx2-btn jpx2-quiet-btn jpx2-edge"
                :disabled="dirty" @click="toggleArchive">{{ draft.archived ? 'Restore Prompt' : 'Archive Prompt' }}</button>
            </div>
          </section>

          <section class="panel jpx2-panel" aria-labelledby="jpx2-context-heading">
            <h2 id="jpx2-context-heading" class="panel-title">context template</h2>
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

          <section class="panel jpx2-questions" aria-labelledby="jpx2-questions-heading">
            <h2 id="jpx2-questions-heading" class="panel-title">questions · {{ draft.questions.length }}</h2>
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
                      <label class="jpx2-check"><input v-model="question.dealBreaker" class="jpx2-check-input" type="checkbox"> Mark as deal breaker</label>
                      <p v-if="question.dealBreaker" class="jpx2-help jpx2-rule-note"><strong>Yes means deal breaker.</strong> Ask about the unwanted condition. Recommended flag at Yes probability ≥ 0.70.</p>
                    </template>
                    <template v-else>
                      <p class="jpx2-label">{{ question.kind === 'score' ? 'Levels, least to most acceptable' : 'Options' }}</p>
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
                          @click="removeCriterion(question, itemIndex)">×</button>
                      </div>
                      <button v-if="!draft.archived" type="button" class="jpx2-btn"
                        :disabled="question.criteria.length >= (question.kind === 'score' ? 10 : 255)"
                        @click="question.criteria.push(criterion())">+ Add {{ question.kind === 'score' ? 'level' : 'option' }}</button>
                      <template v-if="question.kind === 'score'">
                        <label class="jpx2-check">
                          <input class="jpx2-check-input" type="checkbox" :checked="question.threshold !== null" :disabled="question.criteria.length < 2"
                            @change="question.threshold = ($event.target as HTMLInputElement).checked ? 0.5 : null">
                          Set acceptable threshold
                        </label>
                        <label v-if="question.threshold !== null" class="jpx2-slider">
                          <span>Threshold {{ question.threshold.toFixed(2) }}</span>
                          <input v-model.number="question.threshold" class="jpx2-range" type="range" min="0" max="1" step="0.01" aria-label="Acceptable threshold">
                        </label>
                        <p class="jpx2-help">{{ question.criteria.length === 1 ? 'Add a second level to set a threshold.' : 'Divide the zero-based level index by the last index. Scores strictly below the threshold are flagged.' }}</p>
                      </template>
                      <p v-else class="jpx2-help">Single choice is informational. Use a separate Yes / No question to flag an unwanted condition.</p>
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
          <section id="jpx2-station" class="panel jpx2-panel jpx2-station" aria-labelledby="jpx2-preview-heading" tabindex="-1">
            <h2 id="jpx2-preview-heading" class="panel-title">try on one job</h2>
            <div class="jpx2-field">
              <label for="jpx2-job" class="jpx2-label">Synthetic Job</label>
              <select id="jpx2-job" v-model.number="jobId" class="jpx2-input">
                <option v-for="job in jobs" :key="job.id" :value="job.id">{{ job.title }} / {{ job.company }}</option>
              </select>
            </div>
            <label v-if="draft.context.includes('<Profile>')" class="jpx2-check">
              <input v-model="hasProfile" class="jpx2-check-input" type="checkbox"> Provide synthetic Profile
            </label>
            <button type="button" class="jpx2-btn jpx2-primary jpx2-run" :disabled="draft.archived || runIssues.length > 0"
              @click="previews[draft.id] = makePreview()">Run preview</button>
            <div v-if="runIssues.length && !draft.archived" class="jpx2-run-issues">
              <strong>Before you run</strong>
              <ul class="jpx2-issues-list"><li v-for="issue in runIssues" :key="issue">{{ issue }}</li></ul>
            </div>
            <p v-if="draft.archived" class="jpx2-help">Restore this Prompt to run it again.</p>
            <div v-if="currentPreview" class="jpx2-result">
              <p v-if="previewStale" class="jpx2-rule-note jpx2-help">Previous preview. Run again to see the current draft and inputs.</p>
              <div class="jpx2-result-header" aria-live="polite">
                <strong>{{ currentPreview.outcome.status === 'Answered' ? 'Simulated answers' : currentPreview.outcome.status }}</strong>
                <span v-if="currentPreview.outcome.status === 'Answered'" class="jpx2-meta">{{ currentPreview.outcome.model }}</span>
              </div>
              <p v-if="currentPreview.jobId !== jobId" class="jpx2-meta jpx2-result-job">{{ jobs.find(job => job.id === currentPreview.jobId)?.title }}</p>
              <template v-if="currentPreview.outcome.status === 'Answered'">
                <ol class="jpx2-answer-list">
                  <template v-for="(answer, index) in currentPreview.outcome.answers" :key="answer.id">
                    <li v-for="question in [findQuestion(previewQuestions, answer.id)]" :key="answer.id" class="jpx2-answer">
                      <template v-if="question">
                        <span class="jpx2-ordinal">{{ String(index + 1).padStart(2, '0') }}</span>
                        <span class="jpx2-answer-copy">
                          <span class="jpx2-answer-label">{{ question.instructions }}</span>
                          <strong>{{ answerText(answer, question) }}</strong>
                          <span v-if="flag(answer, question)" class="jpx2-flag">{{ answer.kind === 'noul' ? 'Flagged · deal breaker' : 'Flagged · below threshold' }}</span>
                        </span>
                      </template>
                    </li>
                  </template>
                </ol>
                <details class="jpx2-expanded">
                  <summary class="jpx2-disclosure">Expanded context</summary>
                  <pre class="jpx2-expanded-text">{{ currentPreview.outcome.state }}</pre>
                </details>
              </template>
              <p v-else class="jpx2-help" role="status">{{ currentPreview.outcome.reason }}</p>
            </div>
            <p v-else class="jpx2-help">Preview answers appear here. They never affect Inbox filters.</p>
          </section>

          <section class="panel jpx2-panel" aria-labelledby="jpx2-inbox-heading">
            <h2 id="jpx2-inbox-heading" class="panel-title">inbox simulation</h2>
            <div class="jpx2-field">
              <label for="jpx2-inbox-prompt" class="jpx2-label">Inbox Prompt</label>
              <select id="jpx2-inbox-prompt" v-model.number="inboxId" class="jpx2-input">
                <option :value="null">None · filters paused</option>
                <template v-for="prompt in prompts" :key="prompt.id">
                  <option v-if="!prompt.archived" :value="prompt.id">{{ prompt.title }}</option>
                </template>
              </select>
            </div>
            <label class="jpx2-check"><input v-model="hideDealBreakers" class="jpx2-check-input" type="checkbox"> Hide Jobs with any deal breaker</label>
            <label class="jpx2-check"><input v-model="hideLowRatings" class="jpx2-check-input" type="checkbox"> Hide Jobs with any rating below threshold</label>
            <details class="jpx2-expanded">
              <summary class="jpx2-disclosure">Show visibility for {{ jobs.length }} Jobs</summary>
              <ul class="jpx2-effect-list">
                <li v-for="job in jobs" :key="job.id" class="jpx2-effect">
                  <strong>{{ job.title }}</strong>
                  <span :class="{ 'jpx2-rule': inboxResult(job).hidden }">{{ inboxResult(job).hidden ? 'Hidden' : 'Visible' }} · {{ inboxResult(job).label }}</span>
                </li>
              </ul>
            </details>
            <button type="button" class="jpx2-btn jpx2-batch" :disabled="dirty || draft.archived || runIssues.length > 0"
              @click="runAll">Simulate all-Jobs run</button>
            <p class="jpx2-help">Uses the saved Prompt from the editor. Changing its template or questions makes earlier answers outdated. Filter rule edits reuse answers.</p>
            <details v-if="lastRun" class="jpx2-expanded">
              <summary class="jpx2-disclosure">Last all-Jobs run</summary>
              <ul class="jpx2-effect-list">
                <li v-for="job in jobs" :key="job.id" class="jpx2-effect">
                  <strong>{{ job.title }}</strong>
                  <span>{{ outcomeLabel(lastRun.results[job.id]) }}</span>
                </li>
              </ul>
            </details>
          </section>
        </div>
      </div>
    </div>
  </AppLayout>
</template>
